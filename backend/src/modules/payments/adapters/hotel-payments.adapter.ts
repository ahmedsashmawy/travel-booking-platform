import { Injectable } from '@nestjs/common';
import type { ClientSession, Types } from 'mongoose';

import type { RefundStatus } from '../../../database/schemas/payment.schema';
import type { PaymentsPort } from '../../../hotel-bookings/ports';
import { PaymentsService } from '../payments.service';
import { RefundsService } from '../refunds.service';

/**
 * P7's binding for P6's PAYMENTS_PORT (HTL-21, PAY-01/PAY-03).
 *
 * `createRefund` only writes a pending refund row inside the cancellation
 * transaction; `issueRefund` reaches Stripe after that transaction commits, so
 * a rollback never leaves a half-sent refund. `cancelPaymentIntent` is the
 * same external call P7 uses for flight expiry, keyed by booking type.
 */
@Injectable()
export class HotelPaymentsAdapter implements PaymentsPort {
  constructor(
    private readonly refunds: RefundsService,
    private readonly payments: PaymentsService,
  ) {}

  async createRefund(
    input: {
      bookingId: Types.ObjectId;
      paymentId?: Types.ObjectId;
      amountMinor: number;
      reason: string;
    },
    session: ClientSession,
  ): Promise<{ refundId: Types.ObjectId }> {
    return this.refunds.createForCancellation(input, session);
  }

  async issueRefund(refundId: Types.ObjectId): Promise<void> {
    await this.refunds.issueRecorded(refundId);
  }

  async cancelPaymentIntent(bookingId: Types.ObjectId): Promise<void> {
    await this.payments.cancelIntentForBooking('hotel', String(bookingId));
  }

  async getRefundStatus(refundId: Types.ObjectId): Promise<RefundStatus | undefined> {
    return this.refunds.statusById(refundId);
  }

  async getRefundStatuses(refundIds: Types.ObjectId[]): Promise<Map<string, RefundStatus>> {
    return this.refunds.statusesForIds(refundIds);
  }
}
