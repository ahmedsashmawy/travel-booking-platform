import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Collection, Connection, Model, Types } from 'mongoose';

import { AppError } from '../../../common/errors/app-error';
import { DEPARTURE_GUARD_MS } from '../flight-validation';
import { FLIGHT_BOOKING_MODEL, FlightBookingModel } from '../schemas/flight-booking.schema';

/**
 * Flight inventory — `docs/design/modules.md` 3, owner P4. The seat arithmetic
 * lives here and nowhere else: P3's capacity edit calls `changeCapacity`, and
 * P7's transitions call `confirm` and `release` from inside their transaction.
 *
 * Rules this file is responsible for (`PLAN.md` 8.0, 8.1, 8.1b):
 *
 * - Every method takes the caller's session as a **required** argument, so no
 *   write can quietly run outside the transaction.
 * - The guard is in the query. `arrayFilters` only selects cabin elements and
 *   would return the document unchanged on a failed condition, which reads as
 *   success; `cabins: { $elemMatch: ... }` is what actually refuses the write.
 * - The booking is inserted by the caller first and the counters move second,
 *   both in one transaction. `heldSeats` is written by `reserve` here and is the
 *   only record `release` reads — nobody recomputes what was taken.
 * - `booked` is never stored. The invariant is `available + held <= capacity`
 *   with neither value negative, and `booked := capacity - available - held`.
 * - Failures are typed: AppError with a code from `api-conventions.md` 6, and
 *   the disambiguating read happens only after a null result, in the session.
 */

/** The part of `flights` this module touches. P3 owns the collection and its schema. */
export interface FlightCabinCounters {
  _id: Types.ObjectId;
  cabinClass: string;
  capacity: number;
  available: number;
  held: number;
}

export interface FlightCounterDocument {
  _id: Types.ObjectId;
  status: 'scheduled' | 'departed' | 'cancelled';
  departureUtc: Date;
  cabins: FlightCabinCounters[];
}

export interface HeldSeatLine {
  flightId: Types.ObjectId | string;
  cabinId: Types.ObjectId | string;
  count: number;
}

/** The part of `flight_bookings` this module touches. */
interface BookingHoldState {
  _id: Types.ObjectId;
  status: string;
  held: boolean;
  heldSeats: Array<{ flightId: Types.ObjectId; cabinId: Types.ObjectId; count: number }>;
}

function toObjectId(value: Types.ObjectId | string, field: string): Types.ObjectId {
  if (value instanceof Types.ObjectId) {
    return value;
  }
  if (!Types.ObjectId.isValid(value)) {
    throw new AppError('VALIDATION_FAILED', `${field} must be a booking id.`, [
      { field, issue: 'must be a 24-character hex id' },
    ]);
  }
  return new Types.ObjectId(value);
}

@Injectable()
export class FlightInventoryService {
  private readonly flights: Collection<FlightCounterDocument>;
  private readonly seats: Collection<{ bookingId: Types.ObjectId }>;

  constructor(
    @InjectConnection() connection: Connection,
    @InjectModel(FLIGHT_BOOKING_MODEL) private readonly bookings: Model<FlightBookingModel>,
  ) {
    // P3 owns the flights schema in its own lane. Reading the collection through
    // the connection keeps one owner of the type and avoids a second model
    // registration that would collide the moment their module lands.
    this.flights = connection.collection<FlightCounterDocument>('flights');
    this.seats = connection.collection<{ bookingId: Types.ObjectId }>('seats');
  }

  /**
   * Takes every seat line, or none. The caller has already inserted the
   * Pending Payment booking in the same transaction; this call records what it
   * took on that booking and then moves each cabin's counters.
   *
   * A round trip's second line failing throws, so the transaction aborts and the
   * first line's seats and the booking insert roll back with it (FLT-12).
   */
  async reserve(
    bookingId: Types.ObjectId,
    lines: readonly HeldSeatLine[],
    session: ClientSession,
  ): Promise<void> {
    if (lines.length === 0) {
      throw new AppError('VALIDATION_FAILED', 'A hold needs at least one segment.', [
        { field: 'segments', issue: 'must contain at least one segment' },
      ]);
    }

    const heldSeats = lines.map((line) => ({
      flightId: toObjectId(line.flightId, 'flightId'),
      cabinId: toObjectId(line.cabinId, 'cabinId'),
      count: line.count,
    }));

    const written = await this.bookings.updateOne(
      { _id: bookingId, status: 'pending_payment', held: true },
      { $set: { heldSeats } },
      { session },
    );
    if (written.matchedCount !== 1) {
      throw new AppError('NO_HOLD', 'Complete the passengers against a live hold first.', [
        { bookingId: String(bookingId) },
      ]);
    }

    for (const line of heldSeats) {
      await this.takeHold(line.flightId, line.cabinId, line.count, session);
    }
  }

  /**
   * Converted seats become booked seats: `held` drops by the line count and
   * nothing touches `available`, so `available = capacity - booked - held`
   * still holds (FLT-23). A zero or partial match aborts the transaction; a
   * silent zero would commit and drive `held` negative on the next attempt.
   */
  async confirm(bookingId: Types.ObjectId, session: ClientSession): Promise<void> {
    const booking = (await this.bookings
      .findOne({ _id: bookingId })
      .select({ held: 1, heldSeats: 1 })
      .session(session)
      .lean()) as BookingHoldState | null;

    if (!booking) {
      throw new AppError('NO_HOLD', 'That booking has no live hold.', [
        { bookingId: String(bookingId) },
      ]);
    }
    if (!booking.held) {
      throw new AppError('HOLD_EXPIRED', 'That hold has expired.', [
        { bookingId: String(bookingId) },
      ]);
    }

    for (const seat of booking.heldSeats) {
      const updated = await this.flights.updateOne(
        {
          _id: seat.flightId,
          cabins: { $elemMatch: { _id: seat.cabinId, held: { $gte: seat.count } } },
        },
        { $inc: { 'cabins.$.held': -seat.count } },
        { session },
      );
      if (updated.modifiedCount !== 1) {
        throw new AppError('HOLD_EXPIRED', 'That hold no longer matches the seat counters.', [
          { bookingId: String(bookingId), flightId: String(seat.flightId) },
        ]);
      }
    }

    const cleared = await this.bookings.updateOne(
      { _id: bookingId, held: true },
      { $set: { held: false } },
      { session },
    );
    if (cleared.modifiedCount !== 1) {
      throw new AppError('HOLD_EXPIRED', 'That hold was already confirmed.', [
        { bookingId: String(bookingId) },
      ]);
    }
  }

  /**
   * Follows the booking's state, so one function covers both directions
   * (`modules.md` 3): a held booking returns held seats (`available += n`,
   * `held -= n`); a Confirmed booking being cancelled returns sold seats
   * (`available += n`). Both clear `held`, which makes the sweep's second pass a
   * no-op.
   *
   * Idempotent by claim: the release is won by clearing `heldSeats` in the same
   * write that clears `held`, and the counters move only for the caller that won.
   * A second call finds no lines left and returns, so `available` can never be
   * incremented twice above `capacity` (the cancel handler and the sweep both
   * call this).
   */
  async release(bookingId: Types.ObjectId, session: ClientSession): Promise<void> {
    const booking = (await this.bookings
      .findOne({ _id: bookingId })
      .select({ status: 1, held: 1, heldSeats: 1 })
      .session(session)
      .lean()) as BookingHoldState | null;

    if (!booking) {
      throw new AppError('NOT_FOUND', 'Booking not found.', [{ bookingId: String(bookingId) }]);
    }

    // `held` is the discriminator, not the status: confirm clears it, so a
    // Confirmed booking being cancelled returns sold seats and an expiring hold
    // returns held seats. A status test would miss the expiry path and drive
    // `available + held` above capacity.
    const returningHeldSeats = booking.held === true;
    const seats = booking.heldSeats ?? [];

    if (seats.length === 0) {
      return;
    }

    const claimed = await this.bookings.updateOne(
      { _id: bookingId, held: booking.held, 'heldSeats.0': { $exists: true } },
      { $set: { held: false, heldSeats: [] } },
      { session },
    );
    if (claimed.modifiedCount !== 1) {
      return;
    }

    for (const seat of seats) {
      const updated = await this.flights.updateOne(
        {
          _id: seat.flightId,
          cabins: {
            $elemMatch: returningHeldSeats
              ? { _id: seat.cabinId, held: { $gte: seat.count } }
              : { _id: seat.cabinId },
          },
        },
        {
          $inc: returningHeldSeats
            ? { 'cabins.$.available': seat.count, 'cabins.$.held': -seat.count }
            : { 'cabins.$.available': seat.count },
        },
        { session },
      );
      if (updated.modifiedCount !== 1) {
        throw new AppError('INTERNAL', 'The seat counters no longer match the booking.', [
          { bookingId: String(bookingId), flightId: String(seat.flightId) },
        ]);
      }
    }

    await this.seats.deleteMany({ bookingId }, { session });
  }

  /**
   * FLT-05 capacity edit, called by P3. The one read-then-write in the module, so
   * it is optimistic inside the transaction: the update matches the capacity that
   * was read, and a concurrent edit aborts. A reduction that would drive
   * `available` below zero is `CAPACITY_BELOW_BOOKED`, never a negative count.
   */
  async changeCapacity(
    flightId: Types.ObjectId,
    cabinId: Types.ObjectId,
    newCapacity: number,
    session: ClientSession,
  ): Promise<void> {
    const flight = (await this.flights.findOne(
      { _id: flightId },
      { projection: { cabins: 1 }, session },
    )) as FlightCounterDocument | null;

    const cabin = flight?.cabins.find((candidate) => candidate._id.equals(cabinId));
    if (!cabin) {
      throw new AppError('NOT_FOUND', 'Cabin not found.', [
        { flightId: String(flightId), cabinId: String(cabinId) },
      ]);
    }

    const delta = newCapacity - cabin.capacity;
    if (delta === 0) {
      return;
    }
    if (cabin.available + delta < 0) {
      throw new AppError('CAPACITY_BELOW_BOOKED', 'That capacity is below the seats already booked.', [
        { flightId: String(flightId), cabinId: String(cabinId) },
      ]);
    }

    const updated = await this.flights.updateOne(
      {
        _id: flightId,
        status: 'scheduled',
        cabins: {
          $elemMatch: {
            _id: cabinId,
            capacity: cabin.capacity,
            ...(delta < 0 ? { available: { $gte: -delta } } : {}),
          },
        },
      },
      { $inc: { 'cabins.$.capacity': delta, 'cabins.$.available': delta } },
      { session },
    );
    if (updated.modifiedCount !== 1) {
      throw new AppError('CAPACITY_BELOW_BOOKED', 'That cabin changed while the edit was applied.', [
        { flightId: String(flightId), cabinId: String(cabinId) },
      ]);
    }
  }

  /** `PLAN.md` 8.1: the guarded increment, or a typed failure from one follow-up read. */
  private async takeHold(
    flightId: Types.ObjectId,
    cabinId: Types.ObjectId,
    count: number,
    session: ClientSession,
  ): Promise<void> {
    const now = new Date();
    // The guard and the disambiguation below must agree on the window, or a
    // flight departing inside the Departed cron's lag is sold here and rejected
    // a few lines later (`PLAN.md` 8.7).
    const bookableUntil = new Date(now.getTime() + DEPARTURE_GUARD_MS);
    const taken = await this.flights.findOneAndUpdate(
      {
        _id: flightId,
        status: 'scheduled',
        departureUtc: { $gt: bookableUntil },
        cabins: { $elemMatch: { _id: cabinId, available: { $gte: count } } },
      },
      { $inc: { 'cabins.$.available': -count, 'cabins.$.held': count } },
      { returnDocument: 'after', session },
    );

    if (taken) {
      return;
    }

    const flight = (await this.flights.findOne(
      { _id: flightId },
      { projection: { status: 1, departureUtc: 1, cabins: 1 }, session },
    )) as FlightCounterDocument | null;

    if (!flight || flight.status !== 'scheduled') {
      throw new AppError('FLIGHT_NOT_BOOKABLE', 'That flight is not scheduled.', [
        { flightId: String(flightId) },
      ]);
    }
    if (flight.departureUtc.getTime() <= bookableUntil.getTime()) {
      throw new AppError('FLIGHT_DEPARTING', 'That flight is departing.', [
        { flightId: String(flightId) },
      ]);
    }
    throw new AppError('INSUFFICIENT_SEATS', 'Not enough seats remain in that cabin.', [
      { flightId: String(flightId), cabinId: String(cabinId), requested: count },
    ]);
  }
}
