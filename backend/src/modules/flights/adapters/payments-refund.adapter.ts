import { forwardRef, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Types } from 'mongoose';

import { Env } from '../../../config/env';
import { PaymentsService } from '../../payments/payments.service';
import { RefundsService } from '../../payments/refunds.service';
import type { RefundInput, RefundPort } from '../ports/refund.port';
import { LocalRefundAdapter } from './local-refund.adapter';

/**
 * P7's binding for P4's provider-cancellation path (FLT-06): a booking with a
 * successful payment refunds through Stripe and records its `paymentId`. In test
 * environments only, a row seeded without a payment falls back to LocalRefundAdapter
 * so isolated catalog tests stay runnable without seeding Stripe payments.
 */
@Injectable()
export class PaymentsRefundAdapter implements RefundPort {
  constructor(
    private readonly refunds: RefundsService,
    private readonly local: LocalRefundAdapter,
    private readonly config: ConfigService<Env>,
    @Inject(forwardRef(() => PaymentsService)) private readonly payments: PaymentsService,
  ) {}

  async issue(input: RefundInput): Promise<{ id: string; stripeRefundId: string }> {
    const issued = await this.refunds.issueForBookingCancellation(
      {
        bookingType: input.bookingType,
        bookingId: String(input.bookingId),
        amountMinor: input.amountMinor,
        reason: input.reason,
      },
      { notify: false },
    );
    if (issued) {
      return { id: issued.refundId, stripeRefundId: issued.stripeRefundId };
    }
    if (this.config.get<string>('NODE_ENV') === 'test') {
      return this.local.issue(input);
    }
    throw new Error(`No successful payment found to refund ${input.bookingType} booking ${String(input.bookingId)}.`);
  }

  async cancelPaymentIntent(bookingId: Types.ObjectId): Promise<void> {
    await this.payments.cancelIntentForBooking('flight', String(bookingId));
  }
}
