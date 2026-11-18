import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AuthenticatedUser } from '../auth/authenticated-user';
import { AppFailure } from '../common/errors/app-failure';
import {
  Page,
  PageQueryDto,
  buildPage,
  pageQuery,
  paginate,
} from '../common/pagination/pagination';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { FxSnapshot, FxRatesService } from '../reference/fx/fx-rates.service';
import { ReferenceService } from '../reference/reference.service';
import { City, Country } from '../reference/schemas/reference.schemas';
import { User } from '../users/schemas/user.schema';
import { MAX_DAYS, RateQuote, isCalendarDate, recalculate } from './common/recalculate';
import {
  ActivityDto,
  AddDayDto,
  BudgetSummaryQueryDto,
  CreateBudgetDto,
  CreateItineraryDto,
  CreateTransportCostDto,
  DisplayQueryDto,
  PublicSearchDto,
  ReorderDaysDto,
  UpdateActivityDto,
  UpdateBudgetDto,
  UpdateDayDto,
  UpdateItineraryDto,
  UpdateTransportCostDto,
} from './dto/itinerary.dto';
import type {
  ComputedItinerary,
  ItineraryDay,
  ItineraryDoc,
} from './itinerary.types';
import { Itinerary } from './schemas/itinerary.schema';

/** A stored itinerary read with `.lean()`: plain data, ready for `recalculate`. */
type StoredItinerary = ItineraryDoc & { _id: Types.ObjectId };

/** `$lookup` runs against the physical collection name, not the model name. */
const USERS_COLLECTION = 'users';

const ID_RE = /^[0-9a-fA-F]{24}$/;

/**
 * Itineraries (P8): the aggregate, its child collections and the computed view.
 *
 * Every read and mutation goes through `recalculate()`. Child updates use
 * positional operators on the embedded `_id`s (docs/design/itineraries.md §1)
 * rather than rewriting the whole aggregate.
 *
 * FX is P1's: ITN-18 converts at read time with `FxRatesService.getSnapshot()`
 * and `common/money/money.ts`; there is no second cache and no conversion on
 * write. Booking prices are never converted (PAY-04).
 */
@Injectable()
export class ItinerariesService {
  constructor(
    @InjectModel(Itinerary.name) private readonly model: Model<Itinerary>,
    @InjectModel(Country.name) private readonly countries: Model<Country>,
    @InjectModel(City.name) private readonly cities: Model<City>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly reference: ReferenceService,
    private readonly fx: FxRatesService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /* ------------------------------------------------ ITN-01 / 03 / 20 */

  async create(caller: AuthenticatedUser, dto: CreateItineraryDto): Promise<ComputedItinerary> {
    const countries = await this.assertCountries(dto.countries);
    this.assertDate('startDate', dto.startDate);

    const created = await this.model.create({
      userId: caller._id,
      title: dto.title,
      countries,
      startDate: dto.startDate,
      visibility: dto.visibility ?? 'private',
      version: 1,
      days: [],
      transportCosts: [],
      isHidden: false,
    });

    return this.view(
      created.toObject() as unknown as StoredItinerary,
      await this.quote(undefined, caller.preferredCurrency),
    );
  }

  async list(caller: AuthenticatedUser, query: PageQueryDto) {
    const page = await paginate<Itinerary>(
      this.model,
      { userId: caller._id },
      query,
      { sort: { updatedAt: -1, _id: 1 } },
    );
    const quote = await this.quote(undefined, caller.preferredCurrency);
    return this.mapPage(page, quote);
  }

  async get(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    query: DisplayQueryDto = {},
  ): Promise<ComputedItinerary> {
    const doc = await this.model.findById(id).lean().exec();
    // Absent -> 404; present but private to someone else -> 403 (P8 §6 "private itinerary 403").
    if (!doc) throw AppFailure.notFound('Itinerary');
    if (String(doc.userId) !== String(caller._id)) {
      throw AppFailure.forbidden('This itinerary is private.');
    }
    return this.view(doc as unknown as StoredItinerary, await this.quote(query.display, caller.preferredCurrency));
  }

  async update(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dto: UpdateItineraryDto,
  ): Promise<ComputedItinerary> {
    const set: Record<string, unknown> = {};
    if (dto.title !== undefined) set.title = dto.title;
    if (dto.countries !== undefined) set.countries = await this.assertCountries(dto.countries);
    if (dto.startDate !== undefined) {
      this.assertDate('startDate', dto.startDate);
      set.startDate = dto.startDate;
    }
    if (dto.visibility !== undefined) set.visibility = dto.visibility;

    if (Object.keys(set).length === 0) {
      throw AppFailure.validation(
        'body',
        'must contain at least one of title, countries, startDate or visibility',
      );
    }

    await this.mustOwn(caller, id);
    await this.model.updateOne({ _id: id, userId: caller._id }, { $set: set, $inc: { version: 1 } });
    return this.get(caller, id);
  }

  async remove(caller: AuthenticatedUser, id: Types.ObjectId): Promise<{ deleted: true }> {
    const removed = await this.model.findOneAndDelete({ _id: id, userId: caller._id }).lean().exec();
    if (!removed) throw AppFailure.notFound('Itinerary');
    return { deleted: true };
  }

  /* --------------------------------------------------- ITN-05 / 07 / 08 */

  async addDay(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dto: AddDayDto,
  ): Promise<ComputedItinerary> {
    const doc = await this.mustOwn(caller, id);
    if (doc.days.length >= MAX_DAYS) {
      throw AppFailure.validation('days', 'must be at most 60');
    }
    const cityId = await this.assertCity(dto.cityId);

    await this.model.updateOne(
      { _id: id, userId: caller._id },
      {
        $push: {
          days: {
            order: doc.days.length + 1,
            cityId,
            notes: dto.notes,
            activities: [],
            budgets: [],
            linkedBookings: [],
          },
        },
        $inc: { version: 1 },
      },
    );
    return this.get(caller, id);
  }

  async updateDay(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dayId: string,
    dto: UpdateDayDto,
  ): Promise<ComputedItinerary> {
    const set: Record<string, unknown> = {};
    if (dto.cityId !== undefined) set['days.$.cityId'] = await this.assertCity(dto.cityId);
    if (dto.notes !== undefined) set['days.$.notes'] = dto.notes;

    if (Object.keys(set).length === 0) {
      throw AppFailure.validation('body', 'must contain at least one of cityId or notes');
    }

    const result = await this.model.updateOne(
      { _id: id, userId: caller._id, 'days._id': this.objectId(dayId, 'dayId') },
      { $set: set, $inc: { version: 1 } },
    );
    if (result.matchedCount === 0) throw AppFailure.notFound('Day');
    return this.get(caller, id);
  }

  async deleteDay(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dayId: string,
  ): Promise<ComputedItinerary> {
    const doc = await this.mustOwn(caller, id);
    const remaining = this.renumber(
      doc.days.filter((d) => String(d._id) !== String(dayId)),
    );
    if (remaining.length === doc.days.length) throw AppFailure.notFound('Day');

    await this.model.updateOne(
      { _id: id, userId: caller._id },
      { $set: { days: remaining }, $inc: { version: 1 } },
    );
    return this.get(caller, id);
  }

  async reorderDays(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dto: ReorderDaysDto,
  ): Promise<ComputedItinerary> {
    const doc = await this.mustOwn(caller, id);
    const ordered = [...doc.days].sort((a, b) => a.order - b.order);
    const index = ordered.findIndex((d) => String(d._id) === String(dto.dayId));
    if (index < 0) throw AppFailure.notFound('Day');

    const [moved] = ordered.splice(index, 1);
    const target = Math.min(Math.max(1, dto.newOrder), ordered.length + 1);
    ordered.splice(target - 1, 0, moved);

    // The version predicate makes the guard atomic: a stale client matches nothing.
    const updated = await this.model
      .findOneAndUpdate(
        { _id: id, userId: caller._id, version: dto.version },
        {
          $set: { days: ordered.map((day, position) => ({ ...day, order: position + 1 })) },
          $inc: { version: 1 },
        },
        { new: true },
      )
      .lean()
      .exec();

    if (!updated) {
      throw new AppFailure('VERSION_CONFLICT', 'The itinerary changed; reload and retry.', [
        { currentVersion: doc.version },
      ]);
    }
    return this.view(updated as unknown as StoredItinerary, await this.quote(undefined, caller.preferredCurrency));
  }

  /* --------------------------------------------------------- ITN-10 */

  async addActivity(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dayId: string,
    dto: ActivityDto,
  ): Promise<ComputedItinerary> {
    const doc = await this.mustOwn(caller, id);
    const day = this.findDay(doc, dayId);
    const currency = await this.activityCurrency(dto, caller);

    await this.model.updateOne(
      { _id: id, userId: caller._id, 'days._id': day._id },
      {
        $push: {
          'days.$.activities': {
            name: dto.name,
            description: dto.description,
            time: dto.time,
            costMinor: dto.costMinor,
            currency,
            images: [],
          },
        },
        $inc: { version: 1 },
      },
    );
    return this.get(caller, id);
  }

  async updateActivity(
    caller: AuthenticatedUser,
    activityId: string,
    dto: UpdateActivityDto,
  ): Promise<ComputedItinerary> {
    const { doc, day, activity } = await this.findActivity(caller, activityId);
    const set: Record<string, unknown> = {};
    if (dto.name !== undefined) set['days.$[d].activities.$[a].name'] = dto.name;
    if (dto.description !== undefined) set['days.$[d].activities.$[a].description'] = dto.description;
    if (dto.time !== undefined) set['days.$[d].activities.$[a].time'] = dto.time;
    if (dto.costMinor !== undefined) set['days.$[d].activities.$[a].costMinor'] = dto.costMinor;
    if (dto.currency !== undefined) {
      set['days.$[d].activities.$[a].currency'] =
        await this.reference.assertSupportedCurrency(dto.currency);
    } else if (dto.costMinor !== undefined && !activity.currency) {
      set['days.$[d].activities.$[a].currency'] = caller.preferredCurrency;
    }

    if (Object.keys(set).length === 0) {
      throw AppFailure.validation(
        'body',
        'must contain at least one of name, description, time, costMinor or currency',
      );
    }

    await this.model.updateOne(
      { _id: doc._id, userId: caller._id, 'days.activities._id': activity._id },
      { $set: set, $inc: { version: 1 } },
      {
        arrayFilters: [
          { 'd._id': day._id },
          { 'a._id': activity._id },
        ],
      },
    );
    return this.get(caller, doc._id);
  }

  async deleteActivity(
    caller: AuthenticatedUser,
    activityId: string,
  ): Promise<ComputedItinerary> {
    const { doc, day } = await this.findActivity(caller, activityId);

    await this.model.updateOne(
      { _id: doc._id, userId: caller._id, 'days._id': day._id },
      { $pull: { 'days.$.activities': { _id: this.objectId(activityId, 'activity') } } as never, $inc: { version: 1 } },
    );
    return this.get(caller, doc._id);
  }

  /* --------------------------------------------------------- ITN-14 */

  async addBudget(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dayId: string,
    dto: CreateBudgetDto,
  ): Promise<ComputedItinerary> {
    const doc = await this.mustOwn(caller, id);
    const day = this.findDay(doc, dayId);
    const currency = await this.reference.assertSupportedCurrency(dto.currency);

    await this.model.updateOne(
      { _id: id, userId: caller._id, 'days._id': day._id },
      {
        $push: {
          'days.$.budgets': {
            category: dto.category,
            amountMinor: dto.amountMinor,
            currency,
          },
        },
        $inc: { version: 1 },
      },
    );
    return this.get(caller, id);
  }

  async updateBudget(
    caller: AuthenticatedUser,
    budgetId: string,
    dto: UpdateBudgetDto,
  ): Promise<ComputedItinerary> {
    const { doc, day } = await this.findBudget(caller, budgetId);
    const set: Record<string, unknown> = {};
    if (dto.category !== undefined) set['days.$[d].budgets.$[b].category'] = dto.category;
    if (dto.amountMinor !== undefined) set['days.$[d].budgets.$[b].amountMinor'] = dto.amountMinor;
    if (dto.currency !== undefined) {
      set['days.$[d].budgets.$[b].currency'] =
        await this.reference.assertSupportedCurrency(dto.currency);
    }
    if (Object.keys(set).length === 0) {
      throw AppFailure.validation(
        'body',
        'must contain at least one of category, amountMinor or currency',
      );
    }

    await this.model.updateOne(
      { _id: doc._id, userId: caller._id, 'days.budgets._id': this.objectId(budgetId, 'budget') },
      { $set: set, $inc: { version: 1 } },
      {
        arrayFilters: [
          { 'd._id': day._id },
          { 'b._id': this.objectId(budgetId, 'budget') },
        ],
      },
    );
    return this.get(caller, doc._id);
  }

  async deleteBudget(
    caller: AuthenticatedUser,
    budgetId: string,
  ): Promise<ComputedItinerary> {
    const { doc, day } = await this.findBudget(caller, budgetId);

    await this.model.updateOne(
      { _id: doc._id, userId: caller._id, 'days._id': day._id },
      {
        $pull: { 'days.$.budgets': { _id: this.objectId(budgetId, 'budget') } } as never,
        $inc: { version: 1 },
      },
    );
    return this.get(caller, doc._id);
  }

  /** ITN-14 + ITN-18: the computed totals only, converted at read time. */
  async budgetSummary(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    query: BudgetSummaryQueryDto,
  ) {
    const doc = await this.mustOwn(caller, id);
    const quote = await this.quote(query.display, caller.preferredCurrency);
    return recalculate(doc, quote).totals;
  }

  /* --------------------------------------------------------- ITN-16 */

  async addTransportCost(
    caller: AuthenticatedUser,
    id: Types.ObjectId,
    dto: CreateTransportCostDto,
  ): Promise<ComputedItinerary> {
    const doc = await this.mustOwn(caller, id);
    const day = this.findDay(doc, dto.dayId);
    const currency = await this.reference.assertSupportedCurrency(dto.currency);

    await this.model.updateOne(
      { _id: id, userId: caller._id },
      {
        $push: {
          transportCosts: {
            mode: dto.mode,
            fromCityId: dto.fromCityId,
            toCityId: dto.toCityId,
            amountMinor: dto.amountMinor,
            currency,
            dayId: day._id,
          },
        },
        $inc: { version: 1 },
      },
    );
    return this.get(caller, id);
  }

  async updateTransportCost(
    caller: AuthenticatedUser,
    transportId: string,
    dto: UpdateTransportCostDto,
  ): Promise<ComputedItinerary> {
    const { doc, transport } = await this.findTransportCost(caller, transportId);
    const set: Record<string, unknown> = {};
    if (dto.mode !== undefined) set['transportCosts.$.mode'] = dto.mode;
    if (dto.fromCityId !== undefined) set['transportCosts.$.fromCityId'] = dto.fromCityId;
    if (dto.toCityId !== undefined) set['transportCosts.$.toCityId'] = dto.toCityId;
    if (dto.amountMinor !== undefined) set['transportCosts.$.amountMinor'] = dto.amountMinor;
    if (dto.currency !== undefined) {
      set['transportCosts.$.currency'] = await this.reference.assertSupportedCurrency(dto.currency);
    }
    if (dto.dayId !== undefined) {
      set['transportCosts.$.dayId'] = this.findDay(doc, dto.dayId)._id;
    }
    if (Object.keys(set).length === 0) {
      throw AppFailure.validation(
        'body',
        'must contain at least one of mode, fromCityId, toCityId, amountMinor, currency or dayId',
      );
    }

    await this.model.updateOne(
      { _id: doc._id, userId: caller._id, 'transportCosts._id': transport._id },
      { $set: set, $inc: { version: 1 } },
    );
    return this.get(caller, doc._id);
  }

  async deleteTransportCost(
    caller: AuthenticatedUser,
    transportId: string,
  ): Promise<ComputedItinerary> {
    const { doc } = await this.findTransportCost(caller, transportId);

    await this.model.updateOne(
      { _id: doc._id, userId: caller._id },
      {
        $pull: { transportCosts: { _id: this.objectId(transportId, 'transport') } } as never,
        $inc: { version: 1 },
      },
    );
    return this.get(caller, doc._id);
  }

  /* ---------------------------------------------------- ITN-20 / 21 */

  /** Public detail: public, not hidden, owner active. Never private data. */
  async publicDetail(id: Types.ObjectId, query: DisplayQueryDto = {}): Promise<ComputedItinerary> {
    const doc = await this.model
      .findOne({ _id: id, visibility: 'public', isHidden: false })
      .lean()
      .exec();
    if (!doc || !(await this.ownerIsActive(doc.userId))) {
      throw AppFailure.notFound('Public itinerary');
    }
    return this.view(
      doc as unknown as StoredItinerary,
      await this.quote(query.display, this.config.platformCurrency),
    );
  }

  /** ITN-21: keyword in title/country/city, duration and country/city filters. */
  async publicSearch(query: PublicSearchDto) {
    if (query.minDays && query.maxDays && query.minDays > query.maxDays) {
      throw AppFailure.validation('minDays', 'must not be greater than maxDays');
    }

    const match: Record<string, unknown> = { visibility: 'public', isHidden: false };
    if (query.country) match.countries = query.country.toUpperCase();
    if (query.city) match['days.cityId'] = query.city;
    if (query.search) {
      const pattern = new RegExp(escapeRegExp(query.search), 'i');
      match.$or = [{ title: pattern }, { countries: pattern }, { 'days.cityId': pattern }];
    }
    if (query.minDays !== undefined || query.maxDays !== undefined) {
      const size = { $size: '$days' };
      const bounds: unknown[] = [];
      if (query.minDays !== undefined) bounds.push({ $gte: [size, query.minDays] });
      if (query.maxDays !== undefined) bounds.push({ $lte: [size, query.maxDays] });
      match.$expr = bounds.length === 1 ? bounds[0] : { $and: bounds };
    }

    const { page, limit, skip } = pageQuery(query);
    const [facet] = await this.model
      .aggregate<{ data: StoredItinerary[]; total: Array<{ count: number }> }>([
        { $match: match },
        {
          $lookup: {
            from: USERS_COLLECTION,
            localField: 'userId',
            foreignField: '_id',
            as: 'owner',
          },
        },
        { $match: { 'owner.status': 'active' } },
        { $sort: { updatedAt: -1, _id: 1 } },
        {
          $facet: {
            data: [{ $skip: skip }, { $limit: limit }],
            total: [{ $count: 'count' }],
          },
        },
      ])
      .exec();

    const total = facet?.total[0]?.count ?? 0;
    const envelope = buildPage(facet?.data ?? [], total, page);
    const quote = await this.quote(undefined, this.config.platformCurrency);
    return { data: envelope.data.map((row) => this.view(row, quote)), meta: envelope.meta };
  }

  /** ITN-21: a private, attributed, independent copy of a public itinerary. */
  async clone(caller: AuthenticatedUser, id: Types.ObjectId): Promise<ComputedItinerary> {
    const source = await this.model
      .findOne({ _id: id, visibility: 'public', isHidden: false })
      .lean()
      .exec();
    if (!source || !(await this.ownerIsActive(source.userId))) {
      throw AppFailure.notFound('Public itinerary');
    }

    const created = await this.model.create({
      userId: caller._id,
      title: source.title,
      countries: source.countries,
      startDate: source.startDate,
      visibility: 'private',
      version: 1,
      isHidden: false,
      sourceItineraryId: source._id,
      sourceAuthorId: source.userId,
      days: source.days.map((day) => ({
        order: day.order,
        cityId: day.cityId,
        notes: day.notes,
        activities: day.activities.map((activity) => ({
          name: activity.name,
          description: activity.description,
          time: activity.time,
          costMinor: activity.costMinor,
          currency: activity.currency,
          images: [],
        })),
        budgets: day.budgets.map((budget) => ({
          category: budget.category,
          amountMinor: budget.amountMinor,
          currency: budget.currency,
        })),
        linkedBookings: [],
      })),
      transportCosts: source.transportCosts.map((cost) => ({
        mode: cost.mode,
        fromCityId: cost.fromCityId,
        toCityId: cost.toCityId,
        amountMinor: cost.amountMinor,
        currency: cost.currency,
        dayId: cost.dayId,
      })),
    });

    return this.view(
      created.toObject() as unknown as StoredItinerary,
      await this.quote(undefined, caller.preferredCurrency),
    );
  }

  /* --------------------------------------------------------- ITN-18 */

  /** The cached daily rates with their date; 404 when the seed or the first fetch never ran. */
  async exchangeRates(): Promise<FxSnapshot> {
    const snapshot = await this.fx.getSnapshot();
    if (!snapshot) throw AppFailure.notFound('Exchange-rate cache');
    return snapshot;
  }

  /* --------------------------------------------------------- helpers */

  private async mustOwn(caller: AuthenticatedUser, id: Types.ObjectId): Promise<StoredItinerary> {
    const doc = await this.model.findOne({ _id: id, userId: caller._id }).lean().exec();
    // Present but not yours is a 404 for a write (api-conventions §6).
    if (!doc) throw AppFailure.notFound('Itinerary');
    return doc as unknown as StoredItinerary;
  }

  private view(doc: StoredItinerary, quote: RateQuote): ComputedItinerary {
    return recalculate({ ...doc, userId: String(doc.userId) }, quote);
  }

  private mapPage(page: Page<Itinerary>, quote: RateQuote) {
    return {
      data: (page.data as unknown as StoredItinerary[]).map((row) => this.view(row, quote)),
      meta: page.meta,
    };
  }

  /** The read-time rate table: one snapshot per request, never a second cache. */
  private async quote(display?: string, fallback?: string): Promise<RateQuote> {
    const code = await this.reference.assertSupportedCurrency(
      display ?? fallback ?? this.config.platformCurrency,
    );
    const snapshot = await this.fx.getSnapshot();
    if (!snapshot) return { displayCurrency: code, rates: {}, available: false };
    return {
      displayCurrency: code,
      rates: snapshot.rates,
      rateDate: snapshot.date,
      available: true,
    };
  }

  private async ownerIsActive(userId: unknown): Promise<boolean> {
    return Boolean(await this.users.exists({ _id: userId, status: 'active' }));
  }

  private async assertCountries(codes: string[]): Promise<string[]> {
    const unique = [...new Set(codes.map((code) => code.trim().toUpperCase()))];
    const known = new Set(
      (await this.countries.distinct('_id', { _id: { $in: unique } }).exec()).map(String),
    );
    const missing = unique.filter((code) => !known.has(code));
    if (missing.length > 0) {
      throw AppFailure.validation(
        'countries',
        `must be codes from Countries.csv (unknown: ${missing.join(', ')})`,
      );
    }
    return unique;
  }

  private async assertCity(cityId: string): Promise<string> {
    const code = cityId.trim();
    if (!(await this.cities.exists({ _id: code }))) {
      throw AppFailure.validation('cityId', `"${code}" is not a city id from Cities.csv`);
    }
    return code;
  }

  private assertDate(field: string, value: string): void {
    if (!isCalendarDate(value)) {
      throw AppFailure.validation(field, 'must be a real date in YYYY-MM-DD format');
    }
  }

  private async activityCurrency(
    dto: ActivityDto,
    caller: AuthenticatedUser,
  ): Promise<string | undefined> {
    if (dto.costMinor === undefined && dto.currency === undefined) return undefined;
    return this.reference.assertSupportedCurrency(dto.currency ?? caller.preferredCurrency);
  }

  private findDay(doc: StoredItinerary, dayId: string): ItineraryDay {
    const day = doc.days.find((candidate) => String(candidate._id) === String(dayId));
    if (!day) throw AppFailure.notFound('Day');
    return day;
  }

  private async findActivity(caller: AuthenticatedUser, activityId: string) {
    const doc = await this.model
      .findOne({ userId: caller._id, 'days.activities._id': this.objectId(activityId, 'activity') })
      .lean()
      .exec();
    if (!doc) throw AppFailure.notFound('Activity');
    const stored = doc as unknown as StoredItinerary;
    for (const day of stored.days) {
      const activity = day.activities.find((a) => String(a._id) === String(activityId));
      if (activity) return { doc: stored, day, activity };
    }
    throw AppFailure.notFound('Activity');
  }

  private async findBudget(caller: AuthenticatedUser, budgetId: string) {
    const doc = await this.model
      .findOne({ userId: caller._id, 'days.budgets._id': this.objectId(budgetId, 'budget') })
      .lean()
      .exec();
    if (!doc) throw AppFailure.notFound('Budget entry');
    const stored = doc as unknown as StoredItinerary;
    for (const day of stored.days) {
      const budget = day.budgets.find((b) => String(b._id) === String(budgetId));
      if (budget) return { doc: stored, day, budget };
    }
    throw AppFailure.notFound('Budget entry');
  }

  private async findTransportCost(caller: AuthenticatedUser, transportId: string) {
    const doc = await this.model
      .findOne({
        userId: caller._id,
        'transportCosts._id': this.objectId(transportId, 'transport'),
      })
      .lean()
      .exec();
    if (!doc) throw AppFailure.notFound('Transport cost');
    const stored = doc as unknown as StoredItinerary;
    const transport = stored.transportCosts.find(
      (candidate) => String(candidate._id) === String(transportId),
    );
    if (!transport) throw AppFailure.notFound('Transport cost');
    return { doc: stored, transport };
  }

  private objectId(value: string, field: string): Types.ObjectId {
    if (!ID_RE.test(value)) throw AppFailure.validation(field, 'must be a valid id');
    return new Types.ObjectId(value);
  }

  /** `order` is always contiguous 1..N; delete and reorder share this one renumbering. */
  private renumber(days: ItineraryDay[]): ItineraryDay[] {
    return [...days]
      .sort((a, b) => a.order - b.order)
      .map((day, index) => ({ ...day, order: index + 1 }));
  }
}

/** A keyword is matched literally, never as a regular expression. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
