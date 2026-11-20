import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import { extractDuplicateFields, isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { TimezoneService } from '../../common/timezone/timezone.service';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { parseObjectId } from '../../common/validation/object-id';
import { NotificationType } from '../../database/schemas/notification.schema';
import { User } from '../../database/schemas/user.schema';
import { NotificationWriter } from '../../modules/notifications/notification-writer.service';
import { CancellationQuote, quoteCancellation } from '../cancellation/refund';
import { assertGuestsFit } from '../guests';
import { HOLD_MS } from '../hotel-booking.constants';
import { cancellationTiers, HOTEL_MODEL, hotelClock, HotelRecord, isHotelActive } from '../hotel-fields';
import { HotelFailure } from '../hotel-failure';
import { ROOM_MODEL, RoomInventoryService, RoomRecord } from '../inventory/room-inventory.service';
import { isCompletable } from '../lifecycle';
import { PAYMENTS_PORT, PaymentsPort } from '../ports';
import { generateHotelReference } from '../reference';
import { HOTEL_BOOKING_MODEL, HotelBookingModel } from '../schemas/hotel-booking.schema';
import { assertStayDates } from '../stay-dates';
import { HotelBookingView, StoredBooking, toBookingView } from './booking-view';
import { transitionBooking } from './status-transition';

export interface HoldInput {
  hotelId: string;
  checkIn: string;
  checkOut: string;
  rooms: Array<{ roomId: string; adults: number; childAges: number[] }>;
}

const REFERENCE_ATTEMPTS = 3;
const DAY_MS = 86_400_000;

/**
 * The hotel booking lifecycle (`modules.md` 5): hold, confirm, expire, cancel,
 * complete. Every transition goes through `transitionBooking`, and every
 * inventory change through `RoomInventoryService`, in the same transaction.
 */
@Injectable()
export class HotelBookingService {
  private readonly logger = new Logger(HotelBookingService.name);

  constructor(
    @InjectModel(HOTEL_BOOKING_MODEL) private readonly bookings: Model<HotelBookingModel>,
    @InjectModel(HOTEL_MODEL) private readonly hotels: Model<HotelRecord>,
    @InjectModel(ROOM_MODEL) private readonly rooms: Model<RoomRecord>,
    private readonly inventory: RoomInventoryService,
    private readonly transactions: TransactionRunner,
    private readonly timezone: TimezoneService,
    private readonly notifications: NotificationWriter,
    @Inject(PAYMENTS_PORT) private readonly payments: PaymentsPort,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  /**
   * ACC-02 (`PLAN.md` 6): booking endpoints return 403 EMAIL_NOT_VERIFIED until the
   * email is verified. Seeded accounts, and every account when
   * EMAIL_VERIFICATION_REQUIRED is false, are created verified.
   */
  async assertCanBook(userId: Types.ObjectId | string): Promise<void> {
    const user = await this.users.findById(parseObjectId(userId, 'userId'), { emailVerifiedAt: 1 }).lean();
    if (!user?.emailVerifiedAt) throw HotelFailure.emailNotVerified();
  }

  /**
   * HTL-16, HTL-18: one Pending Payment reservation holding every room for
   * every night for 10 minutes, or nothing. Everything checkable without a
   * write is checked first; the booking insert and the room-night inserts then
   * share one transaction, so a refused room-night leaves no booking behind.
   */
  async createHold(userId: Types.ObjectId | string, input: HoldInput, now: Date = new Date()): Promise<HotelBookingView> {
    const user = parseObjectId(userId, 'userId');
    const hotelId = parseObjectId(input.hotelId, 'hotelId');
    if (input.rooms.length === 0) throw HotelFailure.validation('rooms', 'must contain at least one room');
    const roomIds = input.rooms.map((room, i) => parseObjectId(room.roomId, `rooms[${i}].roomId`));

    const { booking, hotel } = await this.transactions.run(async (session) => {
      const hotelDoc = await this.hotels.findById(hotelId).session(session).lean<HotelRecord>();
      if (!hotelDoc) throw HotelFailure.notFound('Hotel');
      if (!isHotelActive(hotelDoc)) throw HotelFailure.providerDeactivated(String(hotelId));

      const nights = assertStayDates(
        input.checkIn,
        input.checkOut,
        this.timezone.dateInZone(now, hotelDoc.timeZone),
      );

      const found = await this.rooms.find({ _id: { $in: roomIds }, hotelId }).session(session).lean<RoomRecord[]>();
      const byId = new Map(found.map((room) => [String(room._id), room]));
      const missing = roomIds.filter((id) => !byId.has(String(id)));
      if (missing.length > 0) throw HotelFailure.roomUnavailable(missing.map(String));

      assertGuestsFit(
        input.rooms.map((room, i) => ({
          roomId: String(roomIds[i]),
          adults: room.adults,
          childAges: room.childAges,
          maxOccupancy: byId.get(String(roomIds[i]))!.maxOccupancy,
        })),
      );

      // HTL-16: price snapshot per room at booking time; the total is never sent by the client.
      const bookedRooms = input.rooms.map((room, i) => {
        const stored = byId.get(String(roomIds[i]))!;
        return {
          roomId: stored._id,
          roomNumber: stored.roomNumber,
          pricePerNightMinor: stored.pricePerNightMinor,
          nights: nights.length,
          guests: { adults: room.adults, children: room.childAges.length },
          subtotalMinor: nights.length * stored.pricePerNightMinor,
        };
      });

      const [created] = await this.bookings.create(
        [
          {
            userId: user,
            hotelId,
            rooms: bookedRooms,
            checkIn: input.checkIn,
            checkOut: input.checkOut,
            totalMinor: bookedRooms.reduce((sum, room) => sum + room.subtotalMinor, 0),
            status: 'pending_payment',
            holdExpiresAt: new Date(now.getTime() + HOLD_MS),
          },
        ],
        { session },
      );
      await this.inventory.reserve(
        created._id,
        bookedRooms.map((room) => ({ roomId: room.roomId, from: input.checkIn, to: input.checkOut })),
        session,
      );
      return { booking: created.toObject() as StoredBooking, hotel: hotelDoc };
    });
    return toBookingView(booking, hotel);
  }

  /**
   * HTL-18 sweep: every Pending Payment hold whose 10 minutes have passed
   * becomes Expired and its room-nights are released. Returns how many moved.
   * HotelBookingsScheduler runs it every 30 s under the job lease (`PLAN.md` 8.7).
   */
  async expireLapsedHolds(now: Date = new Date()): Promise<number> {
    const due = await this.bookings
      .find({ status: 'pending_payment', holdExpiresAt: { $lte: now } }, { _id: 1 })
      .lean<Array<{ _id: Types.ObjectId }>>();
    let expired = 0;
    for (const { _id } of due) {
      if (await this.expireHold(_id, now)) expired++;
    }
    return expired;
  }

  /**
   * One booking of the sweep. The PaymentIntent is cancelled first and outside
   * the transaction (`PLAN.md` 8.4). If that fails the booking is left for the
   * next sweep; its lapsed hold already counts as free, so nothing is blocked meanwhile.
   */
  async expireHold(bookingId: Types.ObjectId, now: Date = new Date()): Promise<boolean> {
    const lapsed = { holdExpiresAt: { $lte: now } };
    const due = await this.bookings.exists({ _id: bookingId, status: 'pending_payment', ...lapsed });
    if (!due) return false;

    try {
      await this.payments.cancelPaymentIntent(bookingId);
    } catch (err) {
      this.logger.warn(`Could not cancel the PaymentIntent of hotel booking ${bookingId}; retrying next sweep: ${err}`);
      return false;
    }

    return this.transactions.run(async (session) => {
      const moved = await transitionBooking(this.bookings, bookingId, 'pending_payment', 'expired', session, {
        extraFilter: lapsed,
      });
      if (moved) await this.inventory.release(bookingId, session);
      return moved;
    });
  }

  /**
   * HTL-17: what P7 calls once Stripe confirms the payment. Confirms the
   * booking, turns its held nights into booked ones and issues the reference,
   * then notifies after commit. A booking that is no longer Pending Payment is
   * refused with its current status, which P7 reads as "moved" (`modules.md` 6).
   */
  async confirmAfterPayment(
    bookingId: Types.ObjectId | string,
    paymentId: Types.ObjectId | string,
  ): Promise<HotelBookingView> {
    const id = parseObjectId(bookingId, 'bookingId');
    const payment = parseObjectId(paymentId, 'paymentId');

    let booking: StoredBooking | undefined;
    for (let attempt = 1; booking === undefined; attempt++) {
      try {
        booking = await this.transactions.run((session) =>
          this.confirmInSession(id, payment, generateHotelReference(), session),
        );
      } catch (err) {
        // The reference index rejected a collision; the transaction rolled back, so draw again.
        const duplicateReference = isDuplicateKeyError(err) && extractDuplicateFields(err).includes('reference');
        if (!duplicateReference || attempt >= REFERENCE_ATTEMPTS) throw err;
      }
    }

    const hotel = await this.hotels.findById(booking.hotelId).lean<HotelRecord>();
    await this.notifySafely(booking.userId, 'booking_confirmed', booking);
    return toBookingView(booking, hotel ?? undefined);
  }

  /**
   * The confirm transaction's body, exposed so P7 can run it inside its own
   * webhook transaction (`modules.md` 6: the webhook_events row and the
   * transition commit together). It sends nothing.
   *
   * A payment arriving after the hold lapsed still confirms if every room-night
   * is still this booking's: `PLAN.md` 8.3 asserts only the row count. If the
   * sweep already expired the booking, this throws HOLD_EXPIRED and P7 refunds (8.4).
   */
  async confirmInSession(
    bookingId: Types.ObjectId,
    paymentId: Types.ObjectId,
    reference: string,
    session: ClientSession,
  ): Promise<StoredBooking> {
    const moved = await transitionBooking(this.bookings, bookingId, 'pending_payment', 'confirmed', session, {
      set: { reference, paymentId },
    });
    if (!moved) throw await this.refusedTransition(bookingId, session);
    await this.inventory.confirm(bookingId, session);
    return (await this.bookings.findById(bookingId).session(session).lean<StoredBooking>())!;
  }

  /** HTL-21: the refund the owner would get, without changing anything (`{confirm:false}`). */
  async previewCancellation(
    bookingId: Types.ObjectId | string,
    userId: Types.ObjectId | string,
    now: Date = new Date(),
  ): Promise<CancellationQuote> {
    const booking = await this.ownBooking(bookingId, userId, null);
    const hotel = await this.hotelOf(booking, null);
    return this.quote(booking, hotel, now);
  }

  /**
   * HTL-21: cancels the whole reservation (`{confirm:true}`). Status change,
   * release of every room-night and the refund record commit together or not
   * at all; there is no way to cancel some rooms.
   */
  async cancel(
    bookingId: Types.ObjectId | string,
    userId: Types.ObjectId | string,
    now: Date = new Date(),
  ): Promise<{ booking: HotelBookingView; refund: CancellationQuote }> {
    const { booking, quote, hotel } = await this.transactions.run(async (session) => {
      const owned = await this.ownBooking(bookingId, userId, session);
      const hotelDoc = await this.hotelOf(owned, session);
      const refund = this.quote(owned, hotelDoc, now);
      if (!refund.allowed) {
        const issue = owned.status === 'confirmed' ? 'cancellation closes on the check-in date' : 'it is not confirmed';
        throw HotelFailure.notCancellable(String(owned._id), owned.status, issue);
      }

      // A 0% tier creates no refund: there is nothing to return.
      const refundId =
        refund.refundMinor > 0
          ? (
              await this.payments.createRefund(
                {
                  bookingId: owned._id,
                  paymentId: owned.paymentId,
                  amountMinor: refund.refundMinor,
                  reason: 'hotel_booking_cancelled',
                },
                session,
              )
            ).refundId
          : undefined;

      const moved = await transitionBooking(this.bookings, owned._id, 'confirmed', 'cancelled', session, {
        set: {
          cancellation: {
            feeMinor: refund.feeMinor,
            refundPercent: refund.refundPercent,
            ...(refundId && { refundId }),
            at: now,
          },
        },
      });
      if (!moved) throw HotelFailure.notCancellable(String(owned._id), owned.status, 'its status changed meanwhile');
      await this.inventory.release(owned._id, session);

      const updated = (await this.bookings.findById(owned._id).session(session).lean<StoredBooking>())!;
      return { booking: updated, quote: refund, hotel: hotelDoc };
    });

    // Only now, after commit, does the refund reach Stripe: the transaction above can be re-run whole.
    if (booking.cancellation?.refundId) await this.issueRefundSafely(booking.cancellation.refundId);
    const refundStatus =
      booking.cancellation?.refundId && this.payments.getRefundStatus
        ? await this.payments.getRefundStatus(booking.cancellation.refundId)
        : undefined;
    await this.notifySafely(booking.userId, 'booking_cancelled', booking, quote.refundMinor);
    return { booking: toBookingView(booking, hotel, refundStatus), refund: quote };
  }

  /** The cancellation is committed; a Stripe failure leaves the refund row pending for P7's reconcile. */
  private async issueRefundSafely(refundId: Types.ObjectId): Promise<void> {
    try {
      await this.payments.issueRefund(refundId);
    } catch (err) {
      this.logger.error(`Refund ${refundId} was recorded but not sent to Stripe; left for reconcile: ${err}`);
    }
  }

  /**
   * HTL-23: Confirmed stays whose check-out has passed in the hotel's zone
   * become Completed. Returns how many moved.
   * HotelBookingsScheduler runs it every minute under the job lease (`PLAN.md` 8.7).
   */
  async completeFinishedStays(now: Date = new Date()): Promise<number> {
    // No zone is more than 14 h ahead of UTC, so a check-out after tomorrow's UTC date cannot have passed anywhere.
    const latestPossible = this.timezone.dateInZone(new Date(now.getTime() + DAY_MS), 'UTC');
    const candidates = await this.bookings
      .find({ status: 'confirmed', checkOut: { $lte: latestPossible } })
      .lean<StoredBooking[]>();
    if (candidates.length === 0) return 0;

    const hotels = await this.hotels
      .find({ _id: { $in: [...new Set(candidates.map((b) => String(b.hotelId)))] } })
      .lean<HotelRecord[]>();
    const hotelById = new Map(hotels.map((hotel) => [String(hotel._id), hotel]));

    const dueIds = candidates
      .filter((booking) => {
        const hotel = hotelById.get(String(booking.hotelId));
        return hotel !== undefined && isCompletable(booking, hotelClock(hotel, booking), now, this.timezone);
      })
      .map((booking) => booking._id);
    if (dueIds.length === 0) return 0;

    const result = await this.bookings.updateMany(
      { _id: { $in: dueIds }, status: 'confirmed' },
      { $set: { status: 'completed', completedAt: now } },
    );
    return result.modifiedCount;
  }

  /**
   * One booking's completion; also the lazy check a review runs (HTL-23), so
   * the one-minute job lag never refuses a guest who has already checked out.
   */
  async completeIfFinished(
    booking: StoredBooking,
    hotel: HotelRecord,
    now: Date,
    session: ClientSession | null,
  ): Promise<boolean> {
    if (!isCompletable(booking, hotelClock(hotel, booking), now, this.timezone)) return false;
    // No inventory changes on completion, so the single conditional update needs no transaction of its own.
    return transitionBooking(this.bookings, booking._id, 'confirmed', 'completed', session, {
      set: { completedAt: now },
    });
  }

  /** NOT_FOUND for an absent booking and for another user's (`api-conventions.md` 6). */
  async ownBooking(
    bookingId: Types.ObjectId | string,
    userId: Types.ObjectId | string,
    session: ClientSession | null,
  ): Promise<StoredBooking> {
    const booking = await this.bookings
      .findOne({ _id: parseObjectId(bookingId, 'bookingId'), userId: parseObjectId(userId, 'userId') })
      .session(session)
      .lean<StoredBooking>();
    if (!booking) throw HotelFailure.notFound('Hotel booking');
    return booking;
  }

  quote(booking: StoredBooking, hotel: HotelRecord, now: Date): CancellationQuote {
    return quoteCancellation(booking, cancellationTiers(hotel, booking), this.timezone.dateInZone(now, hotel.timeZone));
  }

  private async hotelOf(booking: StoredBooking, session: ClientSession | null): Promise<HotelRecord> {
    const hotel = await this.hotels.findById(booking.hotelId).session(session).lean<HotelRecord>();
    if (!hotel) throw HotelFailure.notFound('Hotel');
    return hotel;
  }

  /** Disambiguates a transition that matched nothing, inside the same session. */
  private async refusedTransition(bookingId: Types.ObjectId, session: ClientSession): Promise<HotelFailure> {
    const current = await this.bookings.findById(bookingId, { status: 1 }).session(session).lean<StoredBooking>();
    if (!current) return HotelFailure.notFound('Hotel booking');
    if (current.status === 'expired') return HotelFailure.holdExpired(String(bookingId), current.status);
    return new HotelFailure('NO_HOLD', 'That booking is not awaiting payment.', [
      { bookingId: String(bookingId), currentStatus: current.status },
    ]);
  }

  /** A notification failure must never undo a committed booking change; it is logged instead. */
  private async notifySafely(
    userId: Types.ObjectId,
    type: Extract<NotificationType, 'booking_confirmed' | 'booking_cancelled'>,
    booking: StoredBooking,
    amountMinor: number = booking.totalMinor,
  ): Promise<void> {
    try {
      await this.notifications.notify(userId, type, {
        reference: booking.reference,
        bookingType: 'hotel',
        bookingId: String(booking._id),
        status: booking.status,
        amountMinor,
        effectiveDate: booking.checkIn,
      });
    } catch (err) {
      this.logger.error(`Notification ${type} for hotel booking ${booking._id} failed: ${err}`);
    }
  }
}
