import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { AppError } from '../../../common/errors/app-error';
import {
  CreateIntentInput,
  IntentStatus,
  INTENT_STATUSES,
  PaymentIntentView,
  StripeEvent,
  StripePort,
  StripeRefundView,
} from '../ports/stripe.port';
import { verifyStripeSignature } from '../stripe/stripe-signature';

/**
 * The real Stripe integration, test mode only (PLAN.md 8.4). One
 * PaymentIntent per booking: creation is keyed on the booking, so a second call
 * returns the first intent instead of opening a second charge.
 */
@Injectable()
export class StripeAdapter implements StripePort {
  private readonly client: Stripe;

  constructor(@Inject(ConfigService) private readonly config: ConfigService) {
    const key = this.config.get<string>('STRIPE_SECRET_KEY');
    if (!key) {
      throw new AppError('INTERNAL', 'STRIPE_SECRET_KEY is not configured.');
    }
    if (!key.startsWith('sk_test_') && !key.startsWith('rk_test_')) {
      throw new AppError('INTERNAL', 'PAY-01 requires a Stripe test-mode key (sk_test_ or rk_test_).');
    }
    this.client = new Stripe(key);
  }

  async createIntent(input: CreateIntentInput): Promise<PaymentIntentView & { clientSecret: string }> {
    const intent = await this.call(
      () =>
        this.client.paymentIntents.create(
          {
            amount: input.amountMinor,
            currency: input.currency.toLowerCase(),
            payment_method_types: ['card'],
            metadata: {
              bookingType: input.bookingType,
              bookingId: input.bookingId,
              userId: input.userId,
            },
          },
          { idempotencyKey: `booking:${input.bookingType}:${input.bookingId}` },
        ),
      'intent creation',
    );

    return {
      ...toView(intent),
      clientSecret: intent.client_secret ?? '',
    };
  }

  async retrieveIntent(intentId: string): Promise<PaymentIntentView | null> {
    try {
      return toView(await this.client.paymentIntents.retrieve(intentId));
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) return null;
      throw this.wrap(error, 'intent lookup');
    }
  }

  async cancelIntent(intentId: string): Promise<PaymentIntentView | null> {
    try {
      return toView(await this.client.paymentIntents.cancel(intentId));
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) return null;
      throw this.wrap(error, 'intent cancellation');
    }
  }

  async refund(input: {
    paymentIntentId: string;
    amountMinor: number;
    reason: string;
  }): Promise<StripeRefundView> {
    const refund = await this.call(
      () =>
        this.client.refunds.create(
          {
            payment_intent: input.paymentIntentId,
            amount: input.amountMinor,
            reason: 'requested_by_customer',
            metadata: { reason: input.reason },
          },
          { idempotencyKey: `refund:${input.paymentIntentId}:${input.reason}:${input.amountMinor}` },
        ),
      'refund',
    );

    return { id: refund.id, status: refundStatus(refund.status) };
  }

  verifyWebhook(rawBody: string | Buffer, signature: string | undefined): StripeEvent {
    return verifyStripeSignature(rawBody, signature, this.config.get<string>('STRIPE_WEBHOOK_SECRET'));
  }

  private async call<T>(run: () => Promise<T>, what: string): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw this.wrap(error, what);
    }
  }

  /** Stripe failures are ours to report, but the key and the request must not leak. */
  private wrap(error: unknown, what: string): AppError {
    if (error instanceof AppError) return error;
    const detail = error instanceof Stripe.errors.StripeError ? error.message : 'unknown error';
    return new AppError('INTERNAL', `Stripe ${what} failed: ${detail}`);
  }
}

function toView(intent: Stripe.PaymentIntent): PaymentIntentView {
  return {
    id: intent.id,
    status: (INTENT_STATUSES as readonly string[]).includes(intent.status)
      ? (intent.status as IntentStatus)
      : 'processing',
    amountMinor: intent.amount,
    currency: (intent.currency ?? '').toUpperCase(),
    ...(intent.client_secret ? { clientSecret: intent.client_secret } : {}),
  };
}

function refundStatus(status: Stripe.Refund['status'] | null): StripeRefundView['status'] {
  if (status === 'succeeded' || status === 'failed' || status === 'canceled' || status === 'pending') {
    return status;
  }
  return 'pending';
}
