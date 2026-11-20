import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AuthContext } from '../../common/auth/auth.decorators';
import { AppError } from '../../common/errors/app-error';
import { isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { Paginated, buildMeta, pageQuery } from '../../common/pagination/pagination';
import { TimezoneService } from '../../common/timezone/timezone.service';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { parseObjectId } from '../../common/validation/object-id';
import {
  HotelDocument,
  Room,
  RoomDocument,
} from '../../database/schemas/hotel-catalog.schema';
import {
  DateRange,
  anyRangeContainsNight,
  expandNights,
  findOverlap,
  findSelfOverlap,
  isCalendarDate,
  isOpenOn,
  isValidRange,
  nightCount,
  rangeContainsNight,
  sortRanges,
} from './date-ranges';
import {
  CreateRoomDto,
  DateRangeDto,
  RoomStatusQueryDto,
  UpdateAvailabilityDto,
  UpdateRoomDto,
} from './dto/room.dto';
import { HotelAccessService } from './hotel-access.service';
import { RoomView, toRoomView } from './hotel-views';
import { MAX_STAY_NIGHTS } from './hotels.service';
import { OccupiedNight, ROOM_OCCUPANCY, RoomOccupancyPort } from './ports/room-occupancy.port';

/** Far enough ahead to mean "every night from today on" in a string comparison of ISO dates. */
const END_OF_TIME = '9999-12-31';

export type RoomNightStatus = 'available' | 'booked' | 'blocked';

export interface RoomNightView {
  date: string;
  status: RoomNightStatus;
  /** `booked`: the reservation reference; absent while the booking is only a hold. */
  reference?: string;
  /** `booked`: true while the night is held for an unpaid booking (Pending Payment). */
  held?: boolean;
  /** `blocked`: `deactivated`, `outside_availability`, or the moderator's own reason. */
  reason?: string;
}

export interface RoomStatusView {
  roomId: string;
  roomNumber: string;
  type: string;
  isActive: boolean;
  /** Over the whole range: booked if any night is, else blocked if any night is, else available. */
  status: RoomNightStatus;
  reason?: string;
  references: string[];
  nights: RoomNightView[];
}

export interface RoomStatusPage extends Paginated<RoomStatusView> {
  meta: Paginated<RoomStatusView>['meta'] & { from: string; to: string; nights: number };
}

/**
 * Rooms, availability windows, blocked ranges and the status view (P5): HTL-03 to HTL-06
 * and HTL-08. All ranges are `[from, to)` calendar dates (OQ-9).
 *
 * "Occupied" is P6's definition and arrives through `ROOM_OCCUPANCY`; nothing here reads
 * `room_nights` itself or writes it. Every guard that depends on occupancy (deactivate,
 * block, shrink a window) reads it inside the same transaction as the room write, and
 * a conflict is 409 `ROOM_UNAVAILABLE` with the nights and references that caused it.
 */
@Injectable()
export class RoomsService {
  constructor(
    @InjectModel(Room.name) private readonly rooms: Model<RoomDocument>,
    private readonly access: HotelAccessService,
    private readonly transactions: TransactionRunner,
    private readonly timezone: TimezoneService,
    @Inject(ROOM_OCCUPANCY) private readonly occupancy: RoomOccupancyPort,
  ) {}

  /** HTL-03: the room number is unique within the hotel; the unique index decides a race. */
  async create(hotelId: string, dto: CreateRoomDto, auth: AuthContext): Promise<RoomView> {
    const hotel = await this.access.requireOwnedHotel(hotelId, auth);
    if (await this.rooms.exists({ hotelId: hotel._id, roomNumber: dto.roomNumber })) {
      throw duplicateRoomNumber();
    }
    try {
      const room = await this.rooms.create({
        hotelId: hotel._id,
        roomNumber: dto.roomNumber,
        type: dto.type,
        beds: dto.beds,
        maxOccupancy: dto.maxOccupancy,
        pricePerNightMinor: dto.pricePerNightMinor,
        isActive: true,
        availability: [],
        blocked: [],
        everReserved: false,
      });
      return toRoomView(room);
    } catch (error) {
      if (isDuplicateKeyError(error)) throw duplicateRoomNumber();
      throw error;
    }
  }

  /**
   * HTL-05 / HTL-06: beds, occupancy, price, type and the active flag. A price change
   * never touches an existing reservation (bookings snapshot the price). Deactivating a
   * room is rejected while any Confirmed or unexpired held night is still ahead.
   */
  async update(hotelId: string, roomId: string, dto: UpdateRoomDto, auth: AuthContext): Promise<RoomView> {
    const hotel = await this.access.requireOwnedHotel(hotelId, auth);
    const room = await this.requireRoom(hotel, roomId);

    const set: Partial<Room> = {};
    if (dto.type !== undefined) set.type = dto.type;
    if (dto.beds !== undefined) set.beds = dto.beds;
    if (dto.maxOccupancy !== undefined) set.maxOccupancy = dto.maxOccupancy;
    if (dto.pricePerNightMinor !== undefined) set.pricePerNightMinor = dto.pricePerNightMinor;
    if (dto.isActive !== undefined) set.isActive = dto.isActive;
    if (Object.keys(set).length === 0) {
      throw new AppError('VALIDATION_FAILED', 'Nothing to update.', [
        { field: 'body', issue: 'must contain at least one editable field' },
      ]);
    }

    const updated = await this.transactions.run(async (session) => {
      const current = await this.rooms.findOne({ _id: room._id, hotelId: hotel._id }, null, { session }).lean().exec();
      if (!current) throw new AppError('NOT_FOUND', 'Room not found.');
      if (set.isActive === false && current.isActive) {
        const occupied = await this.occupiedAhead(hotel, room._id, session);
        if (occupied.length > 0) throw roomUnavailable('deactivate', room, occupied);
      }
      const result = await this.rooms
        .findOneAndUpdate(
          { _id: room._id, hotelId: hotel._id },
          { $set: set },
          { new: true, runValidators: true, session },
        )
        .exec();
      if (!result) throw new AppError('NOT_FOUND', 'Room not found.');
      return result;
    });
    return toRoomView(updated);
  }

  /**
   * HTL-06: deletion only for a room that has never been reserved. The guard is in the
   * query (`everReserved` not true), so a first hold taken a moment earlier makes the
   * delete match nothing instead of orphaning its nights.
   */
  async remove(hotelId: string, roomId: string, auth: AuthContext): Promise<{ id: string; deleted: true }> {
    const hotel = await this.access.requireOwnedHotel(hotelId, auth);
    const id = parseObjectId(roomId, 'roomId');

    const result = await this.rooms
      .deleteOne({ _id: id, hotelId: hotel._id, everReserved: { $ne: true } })
      .exec();
    if (result.deletedCount === 1) return { id: String(id), deleted: true };

    const room = await this.rooms.findOne({ _id: id, hotelId: hotel._id }).lean().exec();
    if (!room) throw new AppError('NOT_FOUND', 'Room not found.');
    throw new AppError(
      'ROOM_UNAVAILABLE',
      `Room ${room.roomNumber} has been reserved before and cannot be deleted. Deactivate it instead.`,
      [{ roomId: String(id), roomNumber: room.roomNumber, issue: 'has been reserved' }],
    );
  }

  /**
   * HTL-04: adds one availability window. It may not overlap another window of the room;
   * windows that only touch (`to` of one is `from` of the next) are fine. The overlap
   * guard is in the update filter, so two simultaneous adds cannot both succeed.
   */
  async addWindow(hotelId: string, roomId: string, dto: DateRangeDto, auth: AuthContext): Promise<RoomView> {
    const hotel = await this.access.requireOwnedHotel(hotelId, auth);
    const room = await this.requireRoom(hotel, roomId);
    assertRange(dto, 'availability');

    const pushed = await this.rooms
      .updateOne(
        {
          _id: room._id,
          hotelId: hotel._id,
          availability: { $not: { $elemMatch: { from: { $lt: dto.to }, to: { $gt: dto.from } } } },
        },
        { $push: { availability: { from: dto.from, to: dto.to } } },
      )
      .exec();

    const fresh = await this.requireRoom(hotel, roomId);
    if (pushed.modifiedCount === 0) {
      const clash = findOverlap(dto, fresh.availability);
      throw new AppError('VALIDATION_FAILED', 'That window overlaps an existing availability window.', [
        {
          field: 'availability',
          issue: clash
            ? `overlaps the window ${clash.from} to ${clash.to}`
            : 'overlaps an existing window',
        },
      ]);
    }
    return toRoomView(fresh);
  }

  /**
   * HTL-05 / HTL-06: replaces the availability windows and/or the blocked ranges.
   *
   *  - windows must not overlap each other, and every Confirmed or unexpired held night
   *    must stay inside one ("availability cannot be removed for dates with confirmed
   *    reservations", HTL-05);
   *  - blocked ranges must not overlap each other, and none may cover a Confirmed or
   *    unexpired held night (HTL-06).
   *
   * Only nights from today (hotel zone) on are considered: a completed stay is history.
   */
  async updateAvailability(
    hotelId: string,
    roomId: string,
    dto: UpdateAvailabilityDto,
    auth: AuthContext,
  ): Promise<RoomView> {
    const hotel = await this.access.requireOwnedHotel(hotelId, auth);
    const room = await this.requireRoom(hotel, roomId);
    if (dto.availability === undefined && dto.blocked === undefined) {
      throw new AppError('VALIDATION_FAILED', 'Nothing to update.', [
        { field: 'body', issue: 'must contain availability, blocked, or both' },
      ]);
    }

    const windows = dto.availability?.map((range) => ({ from: range.from, to: range.to }));
    const blocked = dto.blocked?.map((range) => ({
      from: range.from,
      to: range.to,
      ...(range.reason ? { reason: range.reason } : {}),
    }));
    if (windows) assertRanges(windows, 'availability');
    if (blocked) assertRanges(blocked, 'blocked');

    const updated = await this.transactions.run(async (session) => {
      const current = await this.rooms
        .findOne({ _id: room._id, hotelId: hotel._id })
        .session(session)
        .exec();
      if (!current) throw new AppError('NOT_FOUND', 'Room not found.');

      const occupied = await this.occupiedAhead(hotel, current._id, session);
      if (blocked) {
        const hit = occupied.filter((night) => anyRangeContainsNight(blocked, night.date));
        if (hit.length > 0) throw roomUnavailable('block', current, hit);
      }
      if (windows) {
        const uncovered = occupied.filter((night) => !anyRangeContainsNight(windows, night.date));
        if (uncovered.length > 0) throw roomUnavailable('remove availability from', current, uncovered);
      }

      if (windows) current.availability = sortRanges(windows);
      if (blocked) current.blocked = sortRanges(blocked);
      await current.save({ session });
      return current;
    });
    return toRoomView(updated);
  }

  /**
   * HTL-08: each room's status for `[from, to)`: Available, Booked (with the reservation
   * reference) or Blocked. Rooms are paged ten at a time in natural room-number order.
   *
   * Per night: booked beats blocked beats available. A night is blocked when the room is
   * deactivated, falls in a blocked range, or lies outside every availability window; the
   * `reason` says which. A held night shows as booked with `held: true` and no reference,
   * because the reference is only issued at confirmation.
   */
  async statusReport(hotelId: string, query: RoomStatusQueryDto, auth: AuthContext): Promise<RoomStatusPage> {
    const hotel = await this.access.requireOwnedHotel(hotelId, auth);
    assertReportRange(query.from, query.to);

    const window = pageQuery(query);
    const [total, rooms, occupied] = await Promise.all([
      this.rooms.countDocuments({ hotelId: hotel._id }).exec(),
      this.rooms
        .find({ hotelId: hotel._id })
        .collation({ locale: 'en', numericOrdering: true })
        .sort({ roomNumber: 1 })
        .skip(window.skip)
        .limit(window.limit)
        .lean()
        .exec(),
      this.occupancy.occupiedNights(hotel._id, query.from, query.to),
    ]);

    const nights = expandNights(query.from, query.to);
    const byRoom = new Map<string, Map<string, OccupiedNight>>();
    for (const night of occupied) {
      const map = byRoom.get(night.roomId) ?? new Map<string, OccupiedNight>();
      map.set(night.date, night);
      byRoom.set(night.roomId, map);
    }

    const data = rooms.map((room): RoomStatusView => {
      const taken = byRoom.get(String(room._id));
      const perNight = nights.map((date): RoomNightView => {
        const booking = taken?.get(date);
        if (booking) {
          return {
            date,
            status: 'booked',
            ...(booking.reference ? { reference: booking.reference } : {}),
            ...(booking.state === 'held' ? { held: true } : {}),
          };
        }
        const reason = blockedReason(room, date);
        return reason ? { date, status: 'blocked', reason } : { date, status: 'available' };
      });

      const firstBlocked = perNight.find((night) => night.status === 'blocked');
      const overall: RoomNightStatus = perNight.some((night) => night.status === 'booked')
        ? 'booked'
        : firstBlocked
          ? 'blocked'
          : 'available';
      const references = [
        ...new Set(perNight.flatMap((night) => (night.reference ? [night.reference] : []))),
      ];

      return {
        roomId: String(room._id),
        roomNumber: room.roomNumber,
        type: room.type,
        isActive: room.isActive,
        status: overall,
        ...(overall === 'blocked' && firstBlocked?.reason ? { reason: firstBlocked.reason } : {}),
        references,
        nights: perNight,
      };
    });

    return {
      data,
      meta: { ...buildMeta(total, window.page), from: query.from, to: query.to, nights: nights.length },
    };
  }

  private async requireRoom(hotel: HotelDocument, roomId: string): Promise<RoomDocument> {
    const room = await this.rooms
      .findOne({ _id: parseObjectId(roomId, 'roomId'), hotelId: hotel._id })
      .exec();
    if (!room) throw new AppError('NOT_FOUND', 'Room not found.');
    return room;
  }

  /** Occupied nights of one room from today (hotel zone) on, read inside the caller's transaction. */
  private async occupiedAhead(
    hotel: HotelDocument,
    roomId: Types.ObjectId,
    session: ClientSession,
  ): Promise<OccupiedNight[]> {
    const today = this.timezone.dateInZone(new Date(), hotel.timeZone);
    const nights = await this.occupancy.occupiedNights(hotel._id, today, END_OF_TIME, session);
    return nights.filter((night) => night.roomId === String(roomId));
  }
}

function blockedReason(
  room: { isActive: boolean; availability: readonly DateRange[]; blocked: ReadonlyArray<DateRange & { reason?: string }> },
  night: string,
): string | undefined {
  if (!room.isActive) return 'deactivated';
  const block = room.blocked.find((range) => rangeContainsNight(range, night));
  if (block) return block.reason ?? 'blocked';
  if (!isOpenOn(room, night)) return 'outside_availability';
  return undefined;
}

/** One range: both ends real dates and `from` before `to`. */
function assertRange(range: DateRange, field: string): void {
  if (!isValidRange(range)) throw rangeError([{ field, range }]);
}

/** A list: every range valid, and no two overlapping each other. */
function assertRanges(ranges: readonly DateRange[], field: string): void {
  const bad = ranges
    .map((range, index) => ({ field: `${field}[${index}]`, range }))
    .filter((entry) => !isValidRange(entry.range));
  if (bad.length > 0) throw rangeError(bad);

  const clash = findSelfOverlap(ranges);
  if (clash) {
    throw new AppError('VALIDATION_FAILED', `The ${field} ranges overlap each other.`, [
      {
        field,
        issue: `${clash[0].from} to ${clash[0].to} overlaps ${clash[1].from} to ${clash[1].to}`,
      },
    ]);
  }
}

function rangeError(entries: Array<{ field: string; range: DateRange }>): AppError {
  return new AppError(
    'VALIDATION_FAILED',
    'Each range needs real YYYY-MM-DD dates with from before to.',
    entries.map(({ field, range }) => ({
      field,
      issue: isCalendarDate(range.from) && isCalendarDate(range.to)
        ? 'from must be before to'
        : 'from and to must be real dates, YYYY-MM-DD',
    })),
  );
}

function assertReportRange(from: string, to: string): void {
  const problems: Array<{ field: string; issue: string }> = [];
  if (!isCalendarDate(from)) problems.push({ field: 'from', issue: 'must be a real date, YYYY-MM-DD' });
  if (!isCalendarDate(to)) problems.push({ field: 'to', issue: 'must be a real date, YYYY-MM-DD' });
  if (problems.length === 0) {
    if (to <= from) problems.push({ field: 'to', issue: 'must be after from' });
    else if (nightCount(from, to) > MAX_STAY_NIGHTS) {
      problems.push({ field: 'to', issue: `must be at most ${MAX_STAY_NIGHTS} nights after from` });
    }
  }
  if (problems.length > 0) {
    throw new AppError('VALIDATION_FAILED', 'The date range is not valid.', problems);
  }
}

function duplicateRoomNumber(): AppError {
  return new AppError('DUPLICATE', 'That room number is already used in this hotel.', [
    { field: 'roomNumber', issue: 'must be unique within the hotel' },
  ]);
}

/** 409 ROOM_UNAVAILABLE naming the nights and reservations in the way (HTL-05, HTL-06). */
function roomUnavailable(action: string, room: RoomDocument, nights: OccupiedNight[]): AppError {
  const shown = nights.slice(0, 10);
  return new AppError(
    'ROOM_UNAVAILABLE',
    `Room ${room.roomNumber} cannot ${action} nights that are reserved.`,
    [
      {
        roomId: String(room._id),
        roomNumber: room.roomNumber,
        conflictingNights: nights.length,
        nights: shown.map((night) => ({
          date: night.date,
          held: night.state === 'held',
          ...(night.reference ? { reference: night.reference } : {}),
        })),
      },
    ],
  );
}
