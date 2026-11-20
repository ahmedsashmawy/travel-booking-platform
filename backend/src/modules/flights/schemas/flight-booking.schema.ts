import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { BOOKING_STATUSES, type BookingStatus } from '../../../common/enums/booking-status';
import {
  BOOKING_TYPES,
  CABIN_CLASSES,
  PASSENGER_TYPES,
  type BookingType,
} from '../flight-vocabulary';
import type {
  BaggageSnapshot,
  ChangeHistoryEntry,
  ChangePending,
  ExtraBag,
  FlightBookingCancellation,
  FlightBookingPassenger,
  FlightBookingSegment,
  FlightPolicySnapshot,
  HeldSeat,
  PassengerCounts,
} from '../booking.types';

/**
 * `flight_bookings` — `docs/design/data-model.md` section 9, schema owner P4.
 * Writers: P4 (hold, completion, cancel, change), P3 (capacity through the
 * inventory adapter), P7 (payment and status transitions).
 *
 * The collection is registered as the string 'FlightBooking' so a caller can
 * inject it without importing this file (`@InjectModel('FlightBooking')`).
 */

const BaggageSnapshotSchema = new MongooseSchema<BaggageSnapshot>(
  {
    freeBags: { type: Number, required: true, min: 0 },
    maxBagKg: { type: Number, required: true, min: 1 },
    extraBagPriceMinor: { type: Number, required: true, min: 0 },
    maxExtraBags: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const SegmentSchema = new MongooseSchema<FlightBookingSegment>(
  {
    flightId: { type: MongooseSchema.Types.ObjectId, required: true, ref: 'Flight' },
    cabinId: { type: MongooseSchema.Types.ObjectId, required: true },
    cabinClass: { type: String, required: true, enum: CABIN_CLASSES as unknown as string[] },
    departureUtc: { type: Date, required: true },
    arrivalUtc: { type: Date, required: true },
    priceMinor: { type: Number, required: true, min: 1 },
    baggage: { type: BaggageSnapshotSchema, required: true },
  },
  { _id: false },
);

const ExtraBagSchema = new MongooseSchema<ExtraBag>(
  {
    weightKg: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const PassengerSchema = new MongooseSchema<FlightBookingPassenger>(
  {
    name: { type: String, required: true, trim: true },
    dob: { type: String, required: true },
    passengerType: { type: String, required: true, enum: PASSENGER_TYPES as unknown as string[] },
    passportNo: { type: String, required: true, trim: true },
    extraBags: { type: [ExtraBagSchema], default: [] },
    feeMinor: { type: Number, required: true, min: 0, default: 0 },
    seatNo: { type: String },
  },
  { _id: false },
);

const PassengerCountsSchema = new MongooseSchema<PassengerCounts>(
  {
    adults: { type: Number, required: true, min: 0 },
    children: { type: Number, required: true, min: 0 },
    infants: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const HeldSeatSchema = new MongooseSchema<HeldSeat>(
  {
    flightId: { type: MongooseSchema.Types.ObjectId, required: true, ref: 'Flight' },
    cabinId: { type: MongooseSchema.Types.ObjectId, required: true },
    count: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const PolicySnapshotSchema = new MongooseSchema<FlightPolicySnapshot>(
  {
    policyVersion: { type: Number, required: true, min: 1 },
    cancellationTiers: {
      type: [
        new MongooseSchema(
          {
            daysBefore: { type: Number, required: true, min: 0 },
            refundPercent: { type: Number, required: true, min: 0, max: 100 },
          },
          { _id: false },
        ),
      ],
      required: true,
    },
  },
  { _id: false },
);

const CancellationSchema = new MongooseSchema<FlightBookingCancellation>(
  {
    feeMinor: { type: Number, required: true, min: 0 },
    refundPercent: { type: Number, required: true, min: 0, max: 100 },
    refundId: { type: MongooseSchema.Types.ObjectId, ref: 'Refund' },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const ChangeHistorySchema = new MongooseSchema<ChangeHistoryEntry>(
  {
    at: { type: Date, required: true },
    segments: {
      type: [
        new MongooseSchema(
          {
            segmentIndex: { type: Number, required: true, min: 0 },
            from: { type: SegmentSchema, required: true },
            to: { type: SegmentSchema, required: true },
          },
          { _id: false },
        ),
      ],
      required: true,
    },
    deltaMinor: { type: Number, required: true },
    paymentId: { type: MongooseSchema.Types.ObjectId, ref: 'Payment' },
    refundId: { type: MongooseSchema.Types.ObjectId, ref: 'Refund' },
  },
  { _id: false },
);

const ChangePendingSchema = new MongooseSchema<ChangePending>(
  {
    targets: {
      type: [
        new MongooseSchema(
          {
            segmentIndex: { type: Number, required: true, min: 0 },
            targetFlightId: { type: MongooseSchema.Types.ObjectId, required: true, ref: 'Flight' },
            targetCabinId: { type: MongooseSchema.Types.ObjectId, required: true },
            count: { type: Number, required: true, min: 1 },
          },
          { _id: false },
        ),
      ],
      required: true,
    },
    paymentId: { type: MongooseSchema.Types.ObjectId, ref: 'Payment' },
    refundId: { type: MongooseSchema.Types.ObjectId, ref: 'Refund' },
    expiresAt: { type: Date, required: true },
  },
  { _id: false },
);

/** The registration name every injector uses, so no lane spells it twice. */
export const FLIGHT_BOOKING_MODEL = 'FlightBooking';

@Schema({ collection: 'flight_bookings', timestamps: true, versionKey: false })
export class FlightBookingModel {
  /** OQ-3: absent on a hold, issued at confirmation, never null. */
  @Prop({ type: String })
  reference?: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  userId!: Types.ObjectId;

  @Prop({ type: String, required: true, enum: BOOKING_TYPES as unknown as string[] })
  type!: BookingType;

  @Prop({ type: [SegmentSchema], required: true })
  segments!: FlightBookingSegment[];

  @Prop({ type: [PassengerSchema], default: [] })
  passengers!: FlightBookingPassenger[];

  /** Written from the hold request; completion validates the passengers against it. */
  @Prop({ type: PassengerCountsSchema, required: true })
  passengerCounts!: PassengerCounts;

  @Prop({ type: Number, required: true, min: 0 })
  totalMinor!: number;

  @Prop({
    type: String,
    required: true,
    enum: BOOKING_STATUSES as unknown as string[],
    default: 'pending_payment',
  })
  status!: BookingStatus;

  @Prop({ type: Date, required: true })
  holdExpiresAt!: Date;

  @Prop({ type: Boolean, required: true, default: true })
  held!: boolean;

  /** Written by `reserve`, read by `release`; nobody recomputes what was taken. */
  @Prop({ type: [HeldSeatSchema], default: [] })
  heldSeats!: HeldSeat[];

  @Prop({ type: PolicySnapshotSchema })
  policySnapshot?: FlightPolicySnapshot;

  @Prop({ type: Date })
  policyAcceptedAt?: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Payment' })
  paymentId?: Types.ObjectId;

  @Prop({ type: CancellationSchema })
  cancellation?: FlightBookingCancellation;

  @Prop({ type: [ChangeHistorySchema], default: [] })
  changeHistory!: ChangeHistoryEntry[];

  @Prop({ type: ChangePendingSchema, default: null })
  changePending?: ChangePending | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export type FlightBookingDocument = HydratedDocument<FlightBookingModel>;

export const FlightBookingSchema = SchemaFactory.createForClass(FlightBookingModel);

/**
 * OQ-3: `{reference} unique` over string values only, so every hold can omit the
 * field instead of writing null and colliding with the next hold.
 */
FlightBookingSchema.index(
  { reference: 1 },
  { unique: true, partialFilterExpression: { reference: { $type: 'string' } } },
);

/** FLT-25: own bookings, newest first, grouped by status. */
FlightBookingSchema.index({ userId: 1, status: 1, createdAt: -1 });

/** The hold sweep and the changePending sweep (`PLAN.md` 8.7). */
FlightBookingSchema.index({ status: 1, holdExpiresAt: 1 });

/** Flight manifests, upcoming checks, and admin date-ordered lists. */
FlightBookingSchema.index({ 'segments.flightId': 1, status: 1 });
FlightBookingSchema.index({ createdAt: -1 });
