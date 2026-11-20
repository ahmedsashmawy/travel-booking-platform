import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * payments, refunds and webhook_events — docs/design/data-model.md 15-17.
 * P7 owns all three collections; no other lane writes them.
 */
export const BOOKING_TYPES = ['flight', 'hotel'] as const;
export type BookingType = (typeof BOOKING_TYPES)[number];

export const PAYMENT_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_PURPOSES = ['booking', 'fare_difference'] as const;
export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];

export const REFUND_STATUSES = ['pending', 'refunded', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** `duplicate` is rejected by the unique index, so it is never a stored outcome. */
export const WEBHOOK_OUTCOMES = ['applied', 'moved', 'ignored'] as const;
export type WebhookOutcome = (typeof WEBHOOK_OUTCOMES)[number];

@Schema({ collection: 'payments' })
export class Payment {
  @Prop({ required: true, type: String, enum: BOOKING_TYPES })
  bookingType: BookingType;

  @Prop({ required: true, type: Types.ObjectId })
  bookingId: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId: Types.ObjectId;

  @Prop({ required: true, type: Number, min: 1 })
  amountMinor: number;

  /** The charged currency; the booking itself carries none (PAY-04). */
  @Prop({ required: true })
  currency: string;

  @Prop({ required: true })
  stripePaymentIntentId: string;

  @Prop({ required: true, type: String, enum: PAYMENT_STATUSES })
  status: PaymentStatus;

  @Prop({ required: true, type: String, enum: PAYMENT_PURPOSES })
  purpose: PaymentPurpose;

  @Prop({ required: true, type: Date })
  createdAt: Date;
}

export type PaymentDocument = HydratedDocument<Payment>;

export const PaymentSchema = SchemaFactory.createForClass(Payment);
PaymentSchema.index({ stripePaymentIntentId: 1 }, { unique: true });
/**
 * One booking-purpose intent per booking (PAY-01). Fare-difference rows are a
 * later, separate purpose and are deliberately left out of the uniqueness.
 */
PaymentSchema.index(
  { bookingType: 1, bookingId: 1 },
  { unique: true, partialFilterExpression: { purpose: 'booking' } },
);

@Schema({ collection: 'refunds' })
export class Refund {
  @Prop({ required: true, type: Types.ObjectId })
  paymentId: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId })
  bookingId: Types.ObjectId;

  @Prop({ required: true, type: String, enum: BOOKING_TYPES })
  bookingType: BookingType;

  @Prop({ required: true, type: Number, min: 1 })
  amountMinor: number;

  @Prop({ required: true })
  currency: string;

  @Prop({ required: true })
  stripeRefundId: string;

  @Prop({ required: true, type: String, enum: REFUND_STATUSES })
  status: RefundStatus;

  @Prop({ required: true })
  reason: string;

  @Prop({ required: true, type: Date })
  createdAt: Date;
}

export type RefundDocument = HydratedDocument<Refund>;

export const RefundSchema = SchemaFactory.createForClass(Refund);
RefundSchema.index({ stripeRefundId: 1 }, { unique: true });
RefundSchema.index({ bookingId: 1 });

@Schema({ collection: 'webhook_events' })
export class WebhookEvent {
  @Prop({ required: true })
  stripeEventId: string;

  @Prop({ required: true })
  type: string;

  @Prop({ required: true, type: Date })
  processedAt: Date;

  @Prop({ required: true, type: String, enum: WEBHOOK_OUTCOMES })
  outcome: WebhookOutcome;
}

export type WebhookEventDocument = HydratedDocument<WebhookEvent>;

export const WebhookEventSchema = SchemaFactory.createForClass(WebhookEvent);
/** The dedupe lock: a duplicate key here means the event was already processed (OQ-1). */
WebhookEventSchema.index({ stripeEventId: 1 }, { unique: true });
