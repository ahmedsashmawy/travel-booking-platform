import { ClientSession, Types } from 'mongoose';

/**
 * P7 owns refunds (PAY-03). FLT-06 refunds a cancelled flight's Confirmed
 * bookings in full, so it issues through this port and lets P7's service
 * replace the adapter later.
 */
export const REFUND = Symbol('REFUND');

export interface RefundInput {
  bookingId: Types.ObjectId;
  bookingType: 'flight' | 'hotel';
  amountMinor: number;
  currency: string;
  reason: string;
  /**
   * Present only for a caller that already has a transaction; a refund is an
   * external Stripe call and must normally run after the caller's transaction
   * has committed (PAY-03), so it is optional.
   */
  session?: ClientSession;
}

export interface RefundPort {
  issue(input: RefundInput): Promise<{ id: string; stripeRefundId: string }>;
  cancelPaymentIntent?(bookingId: Types.ObjectId): Promise<void>;
}
