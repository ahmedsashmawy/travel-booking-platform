import { hash as hashPassword } from '@node-rs/argon2';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, FilterQuery, Model, Types } from 'mongoose';

import { AppError } from '../../common/errors/app-error';
import { Paginated, paginate } from '../../common/pagination/pagination';
import { TimezoneService } from '../../common/timezone/timezone.service';
import { parseObjectId } from '../../common/validation/object-id';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { Env } from '../../config/env';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { AuditWriter } from '../audit/audit-writer.service';
import { SessionsService } from '../auth/sessions.service';
import { MailService } from '../mail/mail.service';
import { NotificationWriter } from '../notifications/notification-writer.service';
import { PaymentsService } from '../payments/payments.service';
import {
  AccountView,
  AccountsQueryDto,
  CreateModeratorDto,
  ProviderStatusView,
} from './dto/admin.dto';
import { ProviderSummary, ProvidersService } from './providers.service';

const ACCOUNT_PROJECTION =
  '-passwordHash -failedLoginAttempts -lockedUntil -emailVerifiedAt -consentAcceptedAt -mustChangePassword -updatedAt -__v';

interface BookingNotice {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  reference?: string;
}

interface NotifyResult {
  bookings: number;
  users: number;
  moderators: number;
}

/**
 * Admin account surface (P2): ACC-14 list, ACC-15/16 suspension and reactivation,
 * ACC-13 moderator creation, ACC-15 provider lifecycle.
 *
 * Suspension revokes every session so a live access cookie dies immediately (PLAN.md 8.6);
 * it never touches bookings or content, which is deactivation (ACC-12), a different state.
 * ACC-12 deactivated accounts cannot be reactivated here.
 */
@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly sessions: SessionsService,
    private readonly notifications: NotificationWriter,
    private readonly audit: AuditWriter,
    private readonly transactions: TransactionRunner,
    private readonly providers: ProvidersService,
    private readonly timezone: TimezoneService,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env>,
    private readonly payments: PaymentsService,
  ) {}

  /** ACC-14: paginated, searchable by name or email, filterable by role and status. */
  async listAccounts(query: AccountsQueryDto): Promise<Paginated<AccountView>> {
    const filter: FilterQuery<User> = {};
    if (query.role) filter.role = query.role;
    if (query.status) filter.status = query.status;
    if (query.search) {
      filter.$or = [{ name: new RegExp(escapeRegex(query.search), 'i') }, { email: new RegExp(escapeRegex(query.search), 'i') }];
    }
    const page = await paginate<UserDocument>(
      this.users,
      filter,
      query.page,
      { createdAt: -1 },
      ACCOUNT_PROJECTION,
    );
    const rows = page.data as unknown as AccountRow[];
    return { data: rows.map(toAccountView), meta: page.meta };
  }

  /** ACC-15/16: suspend a traveller or moderator. Idempotent and transactional. */
  async suspend(actorId: Types.ObjectId, id: Types.ObjectId): Promise<AccountView> {
    const account = await this.transactions.run(async (session) => {
      const current = await this.users.findById(id).session(session).lean().exec();
      if (!current) throw new AppError('NOT_FOUND', 'Account not found.');
      if (current.role === 'admin') {
        throw new AppError('FORBIDDEN', 'Administrator accounts cannot be suspended.');
      }
      if (current.status === 'deactivated') {
        throw new AppError('VERSION_CONFLICT', 'A deactivated account cannot be suspended.', [
          { currentStatus: 'deactivated' },
        ]);
      }
      if (current.status === 'suspended') return current;

      const result = await this.users
        .updateOne({ _id: id, status: current.status }, { $set: { status: 'suspended' } }, { session })
        .exec();
      if (result.modifiedCount !== 1) {
        throw new AppError('VERSION_CONFLICT', 'The account changed while you were acting on it.', [
          { currentStatus: current.status },
        ]);
      }

      await this.sessions.revokeAll(id, undefined, session);
      await this.notifications.notify(id, 'account_suspended', { status: 'suspended' }, { session });
      await this.audit.record(
        actorId,
        'account_suspended',
        'user',
        id,
        { previousStatus: current.status, role: current.role },
        { session },
      );
      return { ...current, status: 'suspended' as const };
    });
    return toAccountView(account as unknown as AccountRow);
  }

  /**
   * ACC-15/16 reactivation. Only suspended (or already active) non-admin accounts may be
   * reactivated. An ACC-12 deactivated account is a different state and cannot be brought
   * back here: doing so would undo the hiding of its posts and reviews.
   */
  async reactivate(actorId: Types.ObjectId, id: Types.ObjectId): Promise<AccountView> {
    const current = await this.users.findById(id).lean().exec();
    if (!current) throw new AppError('NOT_FOUND', 'Account not found.');
    if (current.role === 'admin') {
      throw new AppError('FORBIDDEN', 'Administrator accounts cannot be reactivated.');
    }
    if (current.status === 'deactivated') {
      throw new AppError('VERSION_CONFLICT', 'A deactivated account cannot be reactivated here.', [
        { currentStatus: 'deactivated' },
      ]);
    }
    if (current.status === 'active') return toAccountView(current as unknown as AccountRow);

    const updated = await this.users
      .findOneAndUpdate(
        { _id: id, status: current.status },
        { $set: { status: 'active', failedLoginAttempts: 0 }, $unset: { lockedUntil: 1 } },
        { new: true, projection: ACCOUNT_PROJECTION },
      )
      .lean()
      .exec();
    if (!updated) {
      throw new AppError('VERSION_CONFLICT', 'The account changed while you were acting on it.', [
        { currentStatus: current.status },
      ]);
    }
    this.logger.log(`admin ${actorId.toString()} reactivated account ${id.toString()}`);
    return toAccountView(updated as unknown as AccountRow);
  }

  /** ACC-13: provider-first creation of a moderator with the admin-set temp password. */
  async createModerator(actorId: Types.ObjectId, dto: CreateModeratorDto): Promise<AccountView> {
    const providerId = parseObjectId(dto.providerId, 'providerId');
    const provider = await this.providers.find(dto.providerType, providerId);

    const email = dto.email.toLowerCase();
    if (await this.users.exists({ email })) {
      throw new AppError('DUPLICATE', 'That email is already registered.', [
        { field: 'email', issue: 'is already registered' },
      ]);
    }

    const passwordHash = await hashPassword(dto.password);
    const now = new Date();
    const created = await this.transactions.run(async (session) => {
      const [row] = await this.users.create(
        [
          {
            name: dto.name,
            email,
            passwordHash,
            preferredCurrency: (this.config.get<string>('PLATFORM_CURRENCY') ?? 'USD').toUpperCase(),
            role: 'moderator',
            providerType: dto.providerType,
            providerId,
            status: 'active',
            mustChangePassword: true,
            consentAcceptedAt: now,
            emailVerifiedAt: now,
            failedLoginAttempts: 0,
          },
        ],
        { session },
      );
      await this.audit.record(
        actorId,
        'moderator_created',
        'user',
        row._id,
        {
          email,
          providerType: dto.providerType,
          providerId: providerId.toString(),
          providerName: provider.name,
        },
        { session },
      );
      return row;
    });

    await this.sendInvitation(created.email, created.name, dto.password, dto.providerType, provider.name);
    return toAccountView(created as unknown as AccountRow);
  }

  /**
   * ACC-15 provider half. Flips isActive, releases open pending_payment holds, notifies
   * the bound moderators and users with upcoming Confirmed bookings, and writes the audit
   * row, all in one transaction. Confirmed bookings stay valid; search/booking refusal is
   * the owning lanes' read of isActive.
   */
  async deactivateProvider(
    actorId: Types.ObjectId,
    type: 'airline' | 'hotel',
    id: Types.ObjectId,
  ): Promise<ProviderStatusView> {
    const { provider, expiredIds } = await this.transactions.run(async (session) => {
      const state = await this.providers.setActive(type, id, false, session);
      if (!state.changed) return { provider: state.provider, expiredIds: [] as Types.ObjectId[] };

      const expiredBookingIds = await this.providers.releasePendingHoldIds(type, id, session);
      const notified = await this.notifyProviderParties(type, id, session);
      await this.audit.record(
        actorId,
        'provider_deactivated',
        type,
        id,
        {
          previousStatus: 'active',
          providerName: state.provider.name,
          releasedHolds: expiredBookingIds.length,
          affectedBookings: notified.bookings,
          affectedUsers: notified.users,
          notifiedModerators: notified.moderators,
        },
        { session },
      );
      return { provider: state.provider, expiredIds: expiredBookingIds };
    });

    const bookingType = type === 'airline' ? 'flight' : 'hotel';
    for (const bookingId of expiredIds) {
      await this.payments.cancelIntentForBooking(bookingType, String(bookingId)).catch((error) =>
        this.logger.warn(
          `PaymentIntent cancel failed for ${bookingType} hold ${String(bookingId)}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }

    this.logger.log(`admin ${actorId.toString()} deactivated ${type} ${id.toString()}`);
    return toProviderView(type, provider);
  }

  /** ACC-15 reactivation reverses the search/booking rules only. */
  async reactivateProvider(type: 'airline' | 'hotel', id: Types.ObjectId): Promise<ProviderStatusView> {
    const state = await this.providers.setActive(type, id, true);
    return toProviderView(type, state.provider);
  }

  /** One in-app row per affected party, inside the caller's transaction. */
  private async notifyProviderParties(
    type: 'airline' | 'hotel',
    providerId: Types.ObjectId,
    session: ClientSession,
  ): Promise<NotifyResult> {
    const moderators = await this.users
      .find({ role: 'moderator', providerType: type, providerId })
      .select('_id')
      .session(session)
      .lean()
      .exec();
    for (const moderator of moderators) {
      await this.notifications.notify(moderator._id, 'provider_deactivated', {}, { session });
    }

    const bookings =
      type === 'airline'
        ? await this.upcomingFlightBookings(providerId, session)
        : await this.upcomingHotelBookings(providerId, session);

    const users = new Set<string>();
    for (const booking of bookings) {
      users.add(booking.userId.toString());
      await this.notifications.notify(
        booking.userId,
        'provider_deactivated',
        {
          ...(booking.reference ? { reference: booking.reference } : {}),
          bookingType: type === 'airline' ? 'flight' : 'hotel',
          bookingId: String(booking._id),
          status: 'confirmed',
        },
        { session },
      );
    }
    return { bookings: bookings.length, users: users.size, moderators: moderators.length };
  }

  /** Confirmed flights on this airline whose first segment has not departed yet. */
  private async upcomingFlightBookings(
    providerId: Types.ObjectId,
    session: ClientSession,
  ): Promise<BookingNotice[]> {
    const flightIds = (
      await this.connection
        .collection('flights')
        .find({ airlineId: providerId }, { projection: { _id: 1 }, session })
        .toArray()
    ).map((row) => row._id as Types.ObjectId);
    if (flightIds.length === 0) return [];

    return (await this.connection
      .collection('flight_bookings')
      .find(
        {
          status: 'confirmed',
          segments: { $elemMatch: { flightId: { $in: flightIds }, departureUtc: { $gt: new Date() } } },
        },
        { projection: { reference: 1, userId: 1 }, session },
      )
      .toArray()) as unknown as BookingNotice[];
  }

  /** Confirmed stays whose check-out is today or later in the hotel's own zone. */
  private async upcomingHotelBookings(
    providerId: Types.ObjectId,
    session: ClientSession,
  ): Promise<BookingNotice[]> {
    const hotel = await this.connection
      .collection('hotels')
      .findOne({ _id: providerId }, { projection: { timeZone: 1 }, session });
    const today = this.timezone.dateInZone(new Date(), hotel?.timeZone ?? 'UTC');
    return (await this.connection
      .collection('hotel_bookings')
      .find(
        { status: 'confirmed', hotelId: providerId, checkOut: { $gte: today } },
        { projection: { reference: 1, userId: 1 }, session },
      )
      .toArray()) as unknown as BookingNotice[];
  }

  private async sendInvitation(
    to: string,
    name: string,
    password: string,
    providerType: string,
    providerName: string,
  ): Promise<void> {
    const loginUrl = `${(this.config.get<string>('APP_BASE_URL') ?? 'http://localhost:3000').replace(/\/+$/, '')}/login`;
    try {
      await this.mail.send({
        to,
        subject: `Your ${providerType} moderator account`,
        text: [
          `Hello ${name},`,
          '',
          `An administrator created a ${providerType} moderator account for you, for ${providerName}.`,
          '',
          `Email: ${to}`,
          `Temporary password: ${password}`,
          '',
          `Sign in at ${loginUrl}. You will be asked to change this password on first login.`,
          '',
          'The Travel Planning & Booking Platform',
        ].join('\n'),
      });
    } catch (error) {
      this.logger.warn(`Moderator invitation to ${to} could not be sent: ${(error as Error).message}`);
    }
  }
}

interface AccountRow extends Pick<User, 'name' | 'email' | 'role' | 'status' | 'createdAt'> {
  _id: Types.ObjectId;
  providerType?: User['providerType'];
  providerId?: Types.ObjectId;
}

function toAccountView(row: AccountRow): AccountView {
  return {
    _id: row._id.toString(),
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    ...(row.providerType ? { providerType: row.providerType } : {}),
    ...(row.providerId ? { providerId: row.providerId.toString() } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toProviderView(type: 'airline' | 'hotel', provider: ProviderSummary): ProviderStatusView {
  return {
    _id: provider._id.toString(),
    type,
    name: provider.name,
    isActive: provider.isActive,
  };
}
