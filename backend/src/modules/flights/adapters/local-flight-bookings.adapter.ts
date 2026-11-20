import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { BookingStatus } from '../../../common/enums/booking-status';
import { CabinClass } from '../../../database/schemas/flight-catalog.schema';
import { FlightBookingView, FlightBookingsPort, PassengerType } from '../ports/flight-bookings.port';

interface SegmentRow {
  flightId: Types.ObjectId;
  cabinId: Types.ObjectId;
  cabinClass: CabinClass;
}

interface PassengerRow {
  name: string;
  passengerType?: PassengerType;
  seatNo?: string;
}

interface HeldLineRow {
  flightId: Types.ObjectId;
  cabinId: Types.ObjectId;
  count: number;
}

interface BookingRow {
  _id: Types.ObjectId;
  reference?: string;
  userId: Types.ObjectId;
  status: BookingStatus;
  held?: boolean;
  totalMinor: number;
  passengers?: PassengerRow[];
  heldSeats?: HeldLineRow[];
  segments?: SegmentRow[];
  createdAt?: Date;
}

/**
 * Local stand-in for P4's booking reads and P7's status flips. It works on the
 * real `flight_bookings` collection so the swap to P4's service is a binding
 * change in FlightsModule, not a rewrite of this lane.
 */
@Injectable()
export class LocalFlightBookingsAdapter implements FlightBookingsPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private bookings() {
    return this.connection.collection<BookingRow>('flight_bookings');
  }

  async listForFlight(
    flightId: Types.ObjectId,
    statuses: BookingStatus[],
    session?: ClientSession,
  ): Promise<FlightBookingView[]> {
    const rows = await this.bookings()
      .find({ 'segments.flightId': flightId, status: { $in: statuses } }, session ? { session } : {})
      .sort({ createdAt: 1 })
      .toArray();

    return rows
      .map((row) => toView(row, flightId))
      .filter((view): view is FlightBookingView => view !== null);
  }

  async findById(bookingId: Types.ObjectId): Promise<FlightBookingView | null> {
    const row = await this.bookings().findOne({ _id: bookingId });
    if (!row) return null;
    return toView(row, row.segments?.[0]?.flightId);
  }

  async countForFlight(flightId: Types.ObjectId, session?: ClientSession): Promise<number> {
    return this.bookings().countDocuments({ 'segments.flightId': flightId }, session ? { session } : {});
  }

  async markCancelled(bookingId: Types.ObjectId, session: ClientSession): Promise<boolean> {
    const result = await this.bookings().updateOne(
      { _id: bookingId, status: 'confirmed' },
      {
        $set: {
          status: 'cancelled',
          'cancellation.feeMinor': 0,
          'cancellation.refundPercent': 100,
          'cancellation.at': new Date(),
        },
      },
      { session },
    );
    return result.modifiedCount === 1;
  }

  async attachCancellationRefund(
    bookingId: Types.ObjectId,
    refundId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    await this.bookings().updateOne(
      { _id: bookingId },
      {
        $set: {
          'cancellation.feeMinor': 0,
          'cancellation.refundPercent': 100,
          'cancellation.at': new Date(),
          'cancellation.refundId': refundId,
        },
      },
      session ? { session } : {},
    );
  }

  async expireHold(bookingId: Types.ObjectId, session: ClientSession): Promise<boolean> {
    const result = await this.bookings().updateOne(
      { _id: bookingId, status: 'pending_payment' },
      { $set: { status: 'expired' } },
      { session },
    );
    return result.modifiedCount === 1;
  }

  async setPassengerSeat(
    bookingId: Types.ObjectId,
    passengerIndex: number,
    seatNo: string,
    session?: ClientSession,
  ): Promise<void> {
    await this.bookings().updateOne(
      { _id: bookingId },
      { $set: { [`passengers.${passengerIndex}.seatNo`]: seatNo } },
      session ? { session } : {},
    );
  }

  async syncSchedule(
    flightId: Types.ObjectId,
    departureUtc: Date,
    arrivalUtc: Date,
    session: ClientSession,
  ): Promise<void> {
    await this.bookings().updateMany(
      { 'segments.flightId': flightId, status: { $in: ['pending_payment', 'confirmed'] } },
      {
        $set: {
          'segments.$[seg].departureUtc': departureUtc,
          'segments.$[seg].arrivalUtc': arrivalUtc,
        },
      },
      {
        arrayFilters: [{ 'seg.flightId': flightId }],
        session,
      },
    );
  }
}

function toView(row: BookingRow, flightId?: Types.ObjectId): FlightBookingView | null {
  const segment = flightId
    ? row.segments?.find((entry) => entry.flightId.equals(flightId))
    : row.segments?.[0];
  if (!segment) return null;

  return {
    id: String(row._id),
    reference: row.reference,
    userId: String(row.userId),
    segments: (row.segments ?? []).map((entry) => ({
      flightId: String(entry.flightId),
      cabinId: String(entry.cabinId),
      cabinClass: entry.cabinClass,
    })),
    flightId: String(segment.flightId),
    cabinId: String(segment.cabinId),
    cabinClass: segment.cabinClass,
    status: row.status,
    held: Boolean(row.held),
    totalMinor: row.totalMinor,
    passengers: (row.passengers ?? []).map((passenger) => ({
      name: passenger.name,
      ...(passenger.passengerType ? { passengerType: passenger.passengerType } : {}),
      ...(passenger.seatNo ? { seatNo: passenger.seatNo } : {}),
    })),
    heldSeats: (row.heldSeats ?? []).map((line) => ({
      flightId: String(line.flightId),
      cabinId: String(line.cabinId),
      count: line.count,
    })),
    createdAt: row.createdAt,
  };
}
