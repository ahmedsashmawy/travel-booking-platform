import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { BOOKING_STATUSES, type BookingStatus } from '../../common/enums/booking-status';

/**
 * `hotel_bookings` — `docs/design/data-model.md` 13, schema owner P6.
 * Writers: P6 (hold, cancel, completion), P7 (acceptance, payment, confirm transition).
 *
 * Registered as the string 'HotelBooking' so a caller can inject it without
 * importing this file (`@InjectModel('HotelBooking')`).
 */
export const HOTEL_BOOKING_MODEL = 'HotelBooking';

const BookedRoomSchema = new MongooseSchema(
  {
    roomId: { type: MongooseSchema.Types.ObjectId, required: true, ref: 'Room' },
    roomNumber: { type: String, required: true },
    pricePerNightMinor: { type: Number, required: true, min: 0 },
    nights: { type: Number, required: true, min: 1 },
    guests: {
      type: new MongooseSchema(
        {
          adults: { type: Number, required: true, min: 0 },
          children: { type: Number, required: true, min: 0 },
        },
        { _id: false },
      ),
      required: true,
    },
    subtotalMinor: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const TierSchema = new MongooseSchema(
  {
    daysBefore: { type: Number, required: true, min: 0 },
    refundPercent: { type: Number, required: true, min: 0, max: 100 },
  },
  { _id: false },
);

const PolicySnapshotSchema = new MongooseSchema(
  {
    policyVersion: { type: Number, required: true, min: 1 },
    cancellationTiers: { type: [TierSchema], required: true },
    checkInTime: { type: String, required: true },
    checkOutTime: { type: String, required: true },
  },
  { _id: false },
);

const CancellationSchema = new MongooseSchema(
  {
    feeMinor: { type: Number, required: true, min: 0 },
    refundPercent: { type: Number, required: true, min: 0, max: 100 },
    refundId: { type: MongooseSchema.Types.ObjectId, ref: 'Refund' },
    at: { type: Date, required: true },
  },
  { _id: false },
);

export interface BookedRoom {
  roomId: Types.ObjectId;
  roomNumber: string;
  pricePerNightMinor: number;
  nights: number;
  guests: { adults: number; children: number };
  subtotalMinor: number;
}

@Schema({ collection: 'hotel_bookings', timestamps: true, versionKey: false })
export class HotelBookingModel {
  /** OQ-3: absent on a hold, issued at confirmation, never null. */
  @Prop({ type: String })
  reference?: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  userId!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'Hotel' })
  hotelId!: Types.ObjectId;

  @Prop({ type: [BookedRoomSchema], required: true })
  rooms!: BookedRoom[];

  /** 'YYYY-MM-DD' in the hotel's zone. */
  @Prop({ type: String, required: true })
  checkIn!: string;

  /** 'YYYY-MM-DD' in the hotel's zone, exclusive. */
  @Prop({ type: String, required: true })
  checkOut!: string;

  @Prop({ type: Number, required: true, min: 0 })
  totalMinor!: number;

  @Prop({
    type: String,
    required: true,
    enum: BOOKING_STATUSES as unknown as string[],
    default: 'pending_payment',
  })
  status!: BookingStatus;

  /** Also the `expiresAt` of every held room_night this booking owns. */
  @Prop({ type: Date, required: true })
  holdExpiresAt!: Date;

  @Prop({ type: PolicySnapshotSchema })
  policySnapshot?: {
    policyVersion: number;
    cancellationTiers: Array<{ daysBefore: number; refundPercent: number }>;
    checkInTime: string;
    checkOutTime: string;
  };

  @Prop({ type: Date })
  policyAcceptedAt?: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Payment' })
  paymentId?: Types.ObjectId;

  @Prop({ type: CancellationSchema })
  cancellation?: { feeMinor: number; refundPercent: number; refundId?: Types.ObjectId; at: Date };

  @Prop({ type: Date })
  completedAt?: Date;

  createdAt!: Date;
  updatedAt!: Date;
}

export type HotelBookingDocument = HydratedDocument<HotelBookingModel>;

export const HotelBookingSchema = SchemaFactory.createForClass(HotelBookingModel);

HotelBookingSchema.path('checkOut').validate(function (this: HotelBookingModel, checkOut: string) {
  return checkOut > this.checkIn;
}, 'checkOut must be after checkIn');

/**
 * OQ-3: `{reference} unique` over string values only, so every hold can omit the
 * field instead of writing null and colliding with the next hold.
 */
HotelBookingSchema.index(
  { reference: 1 },
  { unique: true, partialFilterExpression: { reference: { $type: 'string' } } },
);
/** HTL-20: own bookings by status and date. */
HotelBookingSchema.index({ userId: 1, status: 1, checkIn: 1 });
/** The hold sweep (`PLAN.md` 8.7). */
HotelBookingSchema.index({ status: 1, holdExpiresAt: 1 });
/** HTL-22: a hotel's reservations. */
HotelBookingSchema.index({ hotelId: 1, checkIn: 1 });
/** Stays sweep and admin date-ordered lists. */
HotelBookingSchema.index({ status: 1, checkOut: 1 });
HotelBookingSchema.index({ createdAt: -1 });
