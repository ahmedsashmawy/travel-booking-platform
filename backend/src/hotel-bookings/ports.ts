import type { ClientSession, Types } from 'mongoose';
import type { RefundStatus } from '../database/schemas/payment.schema';

/**
 * What the hotel booking lane needs from P7's payments module, as an interface
 * only. The production binding is P7's HotelPaymentsAdapter; tests bind a fake.
 */
export const PAYMENTS_PORT = Symbol('HotelPaymentsPort');

export interface PaymentsPort {
  /**
   * PAY-03: records the refund for a cancelled hotel booking inside the
   * cancel transaction and returns its id. It must only write in `session` and
   * never call Stripe: `issueRefund` does that after commit, so a rolled-back
   * cancellation leaves no refund behind.
   */
  createRefund(
    input: { bookingId: Types.ObjectId; paymentId?: Types.ObjectId; amountMinor: number; reason: string },
    session: ClientSession,
  ): Promise<{ refundId: Types.ObjectId }>;

  /**
   * PAY-03: sends the refund recorded by `createRefund` to Stripe. Called only
   * after the cancel transaction has committed, never inside it: the transaction
   * callback can be re-run whole (`modules.md` 2). A failure here leaves the
   * refund row `pending` for P7's reconcile; the cancellation stands.
   */
  issueRefund(refundId: Types.ObjectId): Promise<void>;

  /**
   * PAY-01: cancels the booking's PaymentIntent before the sweep releases the
   * hold (`PLAN.md` 8.4). An external call, never inside a transaction; a
   * booking with no intent yet is a no-op.
   */
  cancelPaymentIntent(bookingId: Types.ObjectId): Promise<void>;

  /** PAY-03: reads refund status (`pending` | `refunded` | `failed`) for booking details. */
  getRefundStatus?(refundId: Types.ObjectId): Promise<RefundStatus | undefined>;
  getRefundStatuses?(refundIds: Types.ObjectId[]): Promise<Map<string, RefundStatus>>;
}
