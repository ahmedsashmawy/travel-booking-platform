import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { BookingStatus, transitionSource } from '../../../common/enums/booking-status';
import { BookingType } from '../../../database/schemas/payment.schema';
import { generateHotelReference } from '../../../hotel-bookings/reference';
import { FlightInventoryService } from '../../flights/inventory/flight-inventory.service';
import { RoomInventoryService } from '../../../hotel-bookings/inventory/room-inventory.service';
import { bookingReference } from '../booking-reference';
import {
  BookingsPort,
  BookingTransitionResult,
  BookingView,
} from '../ports/bookings.port';

const COLLECTIONS: Readonly<Record<BookingType, string>> = Object.freeze({
  flight: 'flight_bookings',
  hotel: 'hotel_bookings',
});

interface BookingRow {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  status: BookingStatus;
  totalMinor: number;
  reference?: string;
  policyAcceptedAt?: Date;
  policySnapshot?: Record<string, unknown>;
  holdExpiresAt?: Date;
  paymentId?: Types.ObjectId;
  segments?: { flightId: Types.ObjectId }[];
  hotelId?: Types.ObjectId;
  passengers?: { name: string; passengerType?: string }[];
}

/**
 * Bindings to P4's and P6's booking collections. They are table names, not
 * imports: when those lanes export a service this adapter is replaced in
 * PaymentsModule and nothing else moves.
 */
@Injectable()
export class LocalBookingsAdapter implements BookingsPort {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly flightInventory: FlightInventoryService,
    private readonly roomInventory: RoomInventoryService,
  ) {}

  async find(type: BookingType, id: string, session?: ClientSession): Promise<BookingView | null> {
    const bookingId = asObjectId(id);
    if (!bookingId) return null;

    const row = await this.collection(type).findOne({ _id: bookingId }, { session });
    if (!row) return null;

    return {
      id: String(row._id),
      type,
      userId: String(row.userId),
      status: row.status,
      totalMinor: row.totalMinor,
      ...(row.reference ? { reference: row.reference } : {}),
      ...(row.policyAcceptedAt ? { policyAcceptedAt: row.policyAcceptedAt } : {}),
      ...(row.holdExpiresAt ? { holdExpiresAt: row.holdExpiresAt } : {}),
      ...(row.paymentId ? { paymentId: String(row.paymentId) } : {}),
      ...(row.segments ? { segments: row.segments.map((leg) => ({ flightId: String(leg.flightId) })) } : {}),
      ...(row.hotelId ? { hotelId: String(row.hotelId) } : {}),
      ...(row.passengers ? { passengers: row.passengers.map(toPassenger) } : {}),
      ...(row.policySnapshot ? { policySnapshot: row.policySnapshot } : {}),
    };
  }

  async transition(
    type: BookingType,
    id: string,
    to: BookingStatus,
    session: ClientSession,
  ): Promise<BookingTransitionResult> {
    const bookingId = asObjectId(id);
    const from = transitionSource(to);
    if (!bookingId || !from) return { applied: false, currentStatus: null };

    const update: Record<string, unknown> = { status: to, updatedAt: new Date() };
    // The reference is issued by the confirmation itself (OQ-3). P6 gives hotel
    // references the `HB-` shape its read side documents; flights keep FL-.
    if (to === 'confirmed') {
      update.reference = type === 'hotel' ? generateHotelReference() : bookingReference(type, id);
    }

    const result = await this.collection(type).updateOne(
      { _id: bookingId, status: from },
      { $set: update },
      { session },
    );
    if (result.modifiedCount === 1) {
      // P4/P6 own the counters: if the hold already lapsed and another booking
      // reclaimed its inventory during sweep lag, mark this booking expired and
      // return `{ applied: false, currentStatus: 'expired' }` so the webhook answers
      // 200 and auto-refunds instead of throwing 409.
      if (to === 'confirmed') {
        try {
          if (type === 'flight') {
            await this.flightInventory.confirm(bookingId, session);
          } else {
            await this.roomInventory.confirm(bookingId, session);
          }
        } catch (error) {
          const code =
            typeof error === 'object' && error !== null && 'code' in error
              ? (error as { code?: unknown }).code
              : undefined;
          if (code === 'HOLD_EXPIRED') {
            await this.collection(type).updateOne(
              { _id: bookingId, status: 'confirmed' },
              { $set: { status: 'expired', updatedAt: new Date() }, $unset: { reference: '' } },
              { session },
            );
            return { applied: false, currentStatus: 'expired' };
          }
          throw error;
        }
      }
      return { applied: true, currentStatus: to };
    }

    const current = await this.collection(type).findOne({ _id: bookingId }, { session, projection: { status: 1 } });
    return { applied: false, currentStatus: current?.status ?? null };
  }

  async attachPayment(
    type: BookingType,
    id: string,
    paymentId: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    const bookingId = asObjectId(id);
    if (!bookingId) return;
    await this.collection(type).updateOne(
      { _id: bookingId },
      { $set: { paymentId, updatedAt: new Date() } },
      { session },
    );
  }

  async acceptPolicies(
    type: BookingType,
    id: string,
    snapshot: Record<string, unknown>,
    acceptedAt: Date,
    session: ClientSession,
  ): Promise<BookingTransitionResult> {
    const bookingId = asObjectId(id);
    if (!bookingId) return { applied: false, currentStatus: null };

    const result = await this.collection(type).updateOne(
      { _id: bookingId, status: 'pending_payment' },
      { $set: { policySnapshot: snapshot, policyAcceptedAt: acceptedAt, updatedAt: acceptedAt } },
      { session },
    );
    if (result.modifiedCount === 1) return { applied: true, currentStatus: 'pending_payment' };

    const current = await this.collection(type).findOne(
      { _id: bookingId },
      { session, projection: { status: 1 } },
    );
    return { applied: false, currentStatus: current?.status ?? null };
  }

  private collection(type: BookingType) {
    return this.connection.collection<BookingRow>(COLLECTIONS[type]);
  }
}

function asObjectId(id: string): Types.ObjectId | null {
  return Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null;
}

function toPassenger(row: { name: string; passengerType?: string }): {
  name: string;
  passengerType?: string;
} {
  return {
    name: row.name,
    ...(row.passengerType ? { passengerType: row.passengerType } : {}),
  };
}
