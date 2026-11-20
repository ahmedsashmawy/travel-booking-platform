import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import { HotelFailure } from '../hotel-failure';
import { isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { parseObjectId } from '../../common/validation/object-id';
import { HOTEL_BOOKING_MODEL, HotelBookingModel } from '../schemas/hotel-booking.schema';
import { ROOM_NIGHT_MODEL, RoomNightModel } from '../schemas/room-night.schema';
import { Room } from '../../database/schemas/hotel-catalog.schema';
import { isCalendarDate } from '../../modules/hotels/date-ranges';
import type { OccupiedNight } from '../../modules/hotels/ports/room-occupancy.port';
import { isRoomOpenForStay, occupiedFilter } from './availability';
import { expandNights } from './nights';

/**
 * Room inventory — `docs/design/modules.md` 4, owner P6. The only code that
 * reads or writes `room_nights`, and the only definition of "occupied":
 * search (HTL-11/12), available rooms (HTL-15) and P5's HTL-08 all call
 * `availableRooms` / `availableRoomsByHotel` and never query `room_nights` themselves.
 *
 * - Writes take the caller's session as a **required** argument (`PLAN.md` 8.0),
 *   so no write can quietly run outside the transaction.
 * - The unique `{roomId, date}` index is the concurrency guarantee, not a read:
 *   a duplicate key aborts the caller's transaction and becomes ROOM_UNAVAILABLE,
 *   rolling back the booking the caller inserted in the same session.
 * - `confirm` and `release` find their rows by the booking's `{roomId, date}`
 *   keys plus `bookingId`, so they use the unique index; the plan's index table
 *   has no `{bookingId}` index on this collection.
 */

/** P5's `rooms` model, registered and exported by HotelsModule. */
export const ROOM_MODEL = Room.name;

/** A lean `rooms` document. */
export type RoomRecord = Room & { _id: Types.ObjectId };

export interface Stay {
  roomId: Types.ObjectId | string;
  from: string;
  to: string;
}

type BookingKeys = Pick<HotelBookingModel, 'status' | 'hotelId' | 'checkIn' | 'checkOut' | 'holdExpiresAt'> & {
  _id: Types.ObjectId;
  rooms: Array<{ roomId: Types.ObjectId }>;
};

function stayNights(from: string, to: string): string[] {
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    throw HotelFailure.validation('checkIn', 'and checkOut must be YYYY-MM-DD dates');
  }
  const nights = expandNights(from, to);
  if (nights.length === 0) {
    throw HotelFailure.validation('checkOut', 'must be after checkIn');
  }
  return nights;
}

@Injectable()
export class RoomInventoryService {
  constructor(
    @InjectModel(ROOM_NIGHT_MODEL) private readonly roomNights: Model<RoomNightModel>,
    @InjectModel(HOTEL_BOOKING_MODEL) private readonly bookings: Model<HotelBookingModel>,
    @InjectModel(ROOM_MODEL) private readonly rooms: Model<RoomRecord>,
  ) {}

  /**
   * Holds every night of every stay for this booking, or nothing (HTL-18).
   *
   * The caller has already inserted the Pending Payment booking in `session`;
   * the held rows take its `hotelId` and `holdExpiresAt`, so the booking and
   * its rows can never disagree about when the hold ends.
   */
  async reserve(bookingId: Types.ObjectId, stays: readonly Stay[], session: ClientSession): Promise<void> {
    if (stays.length === 0) {
      throw HotelFailure.validation('rooms', 'must contain at least one room');
    }
    const booking = await this.loadBooking(bookingId, session);
    if (booking.status !== 'pending_payment') {
      throw HotelFailure.noHold(String(bookingId));
    }

    const targets = stays.map((stay, i) => ({
      roomId: parseObjectId(stay.roomId, `rooms[${i}].roomId`),
      nights: stayNights(stay.from, stay.to),
    }));
    const roomIds = targets.map((t) => t.roomId);
    if (new Set(roomIds.map(String)).size !== roomIds.length) {
      throw HotelFailure.validation('rooms', 'must not repeat a room');
    }

    // Window, blocked range, active flag and hotel are not covered by the unique
    // index, so they are checked here, inside the same transaction as the insert.
    const rooms = await this.rooms
      .find({ _id: { $in: roomIds }, hotelId: booking.hotelId })
      .session(session)
      .lean<RoomRecord[]>();
    const byId = new Map(rooms.map((room) => [String(room._id), room]));
    const closed = targets.filter((t) => {
      const room = byId.get(String(t.roomId));
      return !room || !isRoomOpenForStay(room, t.nights);
    });
    if (closed.length > 0) {
      throw HotelFailure.roomUnavailable(closed.map((t) => String(t.roomId)));
    }

    // The sweep runs every 30 s, so a lapsed hold may still sit on a key we need.
    // A lapsed hold is free by definition (availability.ts), so it is removed first.
    await this.roomNights.deleteMany(
      {
        $or: targets.map((t) => ({ roomId: t.roomId, date: { $in: t.nights } })),
        state: 'held',
        expiresAt: { $lte: new Date() },
      },
      { session },
    );

    const rows = targets.flatMap((t) =>
      t.nights.map((date) => ({
        roomId: t.roomId,
        hotelId: booking.hotelId,
        date,
        bookingId,
        state: 'held' as const,
        expiresAt: booking.holdExpiresAt,
      })),
    );
    try {
      await this.roomNights.insertMany(rows, { session, ordered: true });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw HotelFailure.roomUnavailable(roomIds.map(String));
      }
      throw err;
    }

    // Mark reserved for HTL-06 deletion guard AND bump `lockVersion` on every reserve
    // so Snapshot Isolation serializes concurrent room block/deactivation edits.
    await this.rooms.updateMany(
      { _id: { $in: roomIds } },
      { $set: { everReserved: true }, $inc: { lockVersion: 1 } },
      { session },
    );
  }

  /**
   * Turns the booking's held rows into booked rows (HTL-17), inside P7's
   * confirm transaction. If any row is gone — the hold lapsed and another
   * booking took the night — the count falls short and the transaction aborts.
   */
  async confirm(bookingId: Types.ObjectId, session: ClientSession): Promise<void> {
    const booking = await this.loadBooking(bookingId, session);
    const { filter, expectedRows } = this.rowsOf(booking);

    const result = await this.roomNights.updateMany(
      { ...filter, state: 'held' },
      { $set: { state: 'booked' }, $unset: { expiresAt: 1 } },
      { session },
    );
    if (result.modifiedCount !== expectedRows) {
      throw HotelFailure.holdExpired(String(bookingId));
    }
  }

  /**
   * Deletes the booking's rows: the held rows of an expired hold, or every row
   * of a Confirmed booking being cancelled (HTL-21). Cancellation is the only
   * path that deletes booked rows, so for any other status booked rows are left alone.
   * The caller changes the status in the same session.
   */
  async release(bookingId: Types.ObjectId, session: ClientSession): Promise<void> {
    const booking = await this.loadBooking(bookingId, session);
    const { filter } = this.rowsOf(booking);
    const cancelling = booking.status === 'confirmed' || booking.status === 'cancelled';
    await this.roomNights.deleteMany(cancelling ? filter : { ...filter, state: 'held' }, { session });
  }

  /**
   * Rooms of one hotel that are free for every night of `from`..`to` (check-out exclusive).
   * `session` is required but may be null: inside a hold it must be the hold's
   * session; a read-only page (search, HTL-15, HTL-08) passes null explicitly.
   */
  async availableRooms(
    hotelId: Types.ObjectId | string,
    from: string,
    to: string,
    session: ClientSession | null,
  ): Promise<RoomRecord[]> {
    const id = parseObjectId(hotelId, 'hotelId');
    const byHotel = await this.availableRoomsByHotel([id], from, to, session);
    return byHotel.get(String(id)) ?? [];
  }

  /** The batched form for search (HTL-11): two queries however many hotels match. */
  async availableRoomsByHotel(
    hotelIds: ReadonlyArray<Types.ObjectId | string>,
    from: string,
    to: string,
    session: ClientSession | null,
  ): Promise<Map<string, RoomRecord[]>> {
    const result = new Map<string, RoomRecord[]>();
    const nights = stayNights(from, to);
    if (hotelIds.length === 0) return result;
    const ids = hotelIds.map((id) => parseObjectId(id, 'hotelId'));

    // Sequential, not Promise.all: one transaction session cannot run operations concurrently.
    const rooms = await this.rooms
      .find({ hotelId: { $in: ids }, isActive: true })
      .session(session)
      .lean<RoomRecord[]>();
    const occupiedIds = await this.roomNights
      .distinct('roomId', { hotelId: { $in: ids }, date: { $in: nights }, ...occupiedFilter(new Date()) })
      .session(session);

    const occupied = new Set(occupiedIds.map(String));
    for (const room of rooms) {
      if (occupied.has(String(room._id)) || !isRoomOpenForStay(room, nights)) continue;
      const key = String(room.hotelId);
      const list = result.get(key);
      if (list) list.push(room);
      else result.set(key, [room]);
    }
    return result;
  }

  /**
   * HTL-05/06/08: every occupied night of the hotel's rooms in `[from, to)`, with
   * the booking reference once confirmed. A range query, not an expansion, because
   * P5 asks with an open-ended `to` when checking that a room has nothing ahead.
   */
  async occupiedNights(
    hotelId: Types.ObjectId | string,
    from: string,
    to: string,
    session: ClientSession | null,
  ): Promise<OccupiedNight[]> {
    const rows = await this.roomNights
      .find(
        { hotelId: parseObjectId(hotelId, 'hotelId'), date: { $gte: from, $lt: to }, ...occupiedFilter(new Date()) },
        { roomId: 1, date: 1, state: 1, bookingId: 1 },
      )
      .sort({ date: 1, roomId: 1 })
      .session(session)
      .lean<Array<Pick<RoomNightModel, 'roomId' | 'date' | 'state' | 'bookingId'>>>();
    if (rows.length === 0) return [];

    const bookingIds = [...new Set(rows.map((row) => String(row.bookingId)))];
    const referenced = await this.bookings
      .find({ _id: { $in: bookingIds }, reference: { $exists: true } }, { reference: 1 })
      .session(session)
      .lean<Array<{ _id: Types.ObjectId; reference: string }>>();
    const referenceOf = new Map(referenced.map((booking) => [String(booking._id), booking.reference]));

    return rows.map((row) => {
      const reference = referenceOf.get(String(row.bookingId));
      return {
        roomId: String(row.roomId),
        date: row.date,
        state: row.state,
        bookingId: String(row.bookingId),
        ...(reference !== undefined && { reference }),
      };
    });
  }

  private async loadBooking(bookingId: Types.ObjectId, session: ClientSession): Promise<BookingKeys> {
    const booking = await this.bookings
      .findById(bookingId, { status: 1, hotelId: 1, checkIn: 1, checkOut: 1, holdExpiresAt: 1, 'rooms.roomId': 1 })
      .session(session)
      .lean<BookingKeys>();
    if (!booking) {
      throw HotelFailure.notFound('Hotel booking');
    }
    return booking;
  }

  private rowsOf(booking: BookingKeys): { filter: Record<string, unknown>; expectedRows: number } {
    const nights = expandNights(booking.checkIn, booking.checkOut);
    const roomIds = booking.rooms.map((room) => room.roomId);
    return {
      filter: { roomId: { $in: roomIds }, date: { $in: nights }, bookingId: booking._id },
      expectedRows: roomIds.length * nights.length,
    };
  }
}
