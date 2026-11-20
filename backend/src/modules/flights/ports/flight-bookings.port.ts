import { ClientSession, Types } from 'mongoose';
import { BookingStatus } from '../../../common/enums/booking-status';
import { CabinClass } from '../../../database/schemas/flight-catalog.schema';

/**
 * P4 owns `flight_bookings` and P7 owns refunds. P3 reads those rows and flips
 * a few statuses for FLT-05/06/29, so it goes through this seam instead of
 * importing P4's model.
 */
export const FLIGHT_BOOKINGS = Symbol('FLIGHT_BOOKINGS');

export type PassengerType = 'adult' | 'child' | 'infant';

export interface FlightBookingPassenger {
  name: string;
  /** Infants hold no seat (PLAN.md 8.2 / FLT-19); absent on P4 rows is treated as seat-holding. */
  passengerType?: PassengerType;
  seatNo?: string;
}

/** One leg. A round trip has two, so a seat belongs to a segment, not a booking. */
export interface FlightBookingSegment {
  flightId: string;
  cabinId: string;
  cabinClass: CabinClass;
}

export interface FlightBookingHeldLine {
  flightId: string;
  cabinId: string;
  count: number;
}

export interface FlightBookingView {
  id: string;
  reference?: string;
  userId: string;
  /** Every segment of the booking; the fields below mirror the one that was asked for. */
  segments: FlightBookingSegment[];
  flightId: string;
  cabinId: string;
  cabinClass: CabinClass;
  status: BookingStatus;
  held: boolean;
  totalMinor: number;
  passengers: FlightBookingPassenger[];
  heldSeats: FlightBookingHeldLine[];
  createdAt?: Date;
}

export interface FlightBookingsPort {
  /** Every booking with a segment on this flight and one of `statuses`. */
  listForFlight(
    flightId: Types.ObjectId,
    statuses: BookingStatus[],
    session?: ClientSession,
  ): Promise<FlightBookingView[]>;
  findById(bookingId: Types.ObjectId): Promise<FlightBookingView | null>;
  /** Whether the flight has any booking at all (airports become immutable). */
  countForFlight(flightId: Types.ObjectId, session?: ClientSession): Promise<number>;
  markCancelled(bookingId: Types.ObjectId, session: ClientSession): Promise<boolean>;
  /** PAY-03: store the 100% cancellation snapshot with the refund row P7 wrote. */
  attachCancellationRefund(
    bookingId: Types.ObjectId,
    refundId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void>;
  expireHold(bookingId: Types.ObjectId, session: ClientSession): Promise<boolean>;
  setPassengerSeat(
    bookingId: Types.ObjectId,
    passengerIndex: number,
    seatNo: string,
    session?: ClientSession,
  ): Promise<void>;
  syncSchedule(
    flightId: Types.ObjectId,
    departureUtc: Date,
    arrivalUtc: Date,
    session: ClientSession,
  ): Promise<void>;
}
