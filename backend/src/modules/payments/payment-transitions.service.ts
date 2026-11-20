import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model } from 'mongoose';
import { BookingStatus } from '../../common/enums/booking-status';
import { extractDuplicateFields, isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import {
  Payment,
  PaymentDocument,
  Refund,
  RefundDocument,
  RefundStatus,
  WebhookEvent,
  WebhookEventDocument,
  WebhookOutcome,
} from '../../database/schemas/payment.schema';
import { NotificationWriter } from '../notifications/notification-writer.service';
import { BOOKINGS } from './ports/bookings.port';
import type { BookingsPort, BookingRef } from './ports/bookings.port';
import { StripeEvent, intentIdOf } from './ports/stripe.port';

/** `duplicate` is safe to answer 200 to: the event already did its work. */
export type ApplyOutcome = 'applied' | 'duplicate' | 'moved';
export type TransitionOutcome = 'applied' | 'moved';

const PAYMENT_EVENT_STATUS: Readonly<Record<string, 'succeeded' | 'failed'>> = Object.freeze({
  'payment_intent.succeeded': 'succeeded',
  'payment_intent.payment_failed': 'failed',
  'payment_intent.canceled': 'failed',
});

const REFUND_EVENT_STATUS: Readonly<Record<string, RefundStatus>> = Object.freeze({
  succeeded: 'refunded',
  failed: 'failed',
  canceled: 'failed',
});

@Injectable()
export class PaymentTransitionsService {
  constructor(
    private readonly runner: TransactionRunner,
    @Inject(BOOKINGS) private readonly bookings: BookingsPort,
    @InjectModel(Payment.name) private readonly payments: Model<PaymentDocument>,
    @InjectModel(Refund.name) private readonly refunds: Model<RefundDocument>,
    @InjectModel(WebhookEvent.name) private readonly events: Model<WebhookEventDocument>,
    private readonly notifications: NotificationWriter,
  ) {}

  async applyEvent(event: StripeEvent): Promise<ApplyOutcome> {
    try {
      const outcome = await this.runner.run((session) => this.apply(event, session));
      return outcome;
    } catch (error) {
      if (isDuplicateKeyError(error) && extractDuplicateFields(error).includes('stripeEventId')) {
        return 'duplicate';
      }
      throw error;
    }
  }

  /**
   * The ledger row is written last and inside the same transaction: a duplicate
   * key rolls back the status change with it, so a genuine retry still applies.
   */
  async apply(event: StripeEvent, session: ClientSession): Promise<TransitionOutcome> {
    const intentId = intentIdOf(event);
    const payment = intentId
      ? await this.payments.findOne({ stripePaymentIntentId: intentId }, null, { session })
      : null;

    let outcome: WebhookOutcome = 'ignored';

    if (event.type === 'refund.updated' || event.type === 'refund.failed') {
      const nextRefundStatus = event.type === 'refund.failed'
        ? 'failed'
        : event.data.object.status
          ? REFUND_EVENT_STATUS[event.data.object.status]
          : undefined;
      if (nextRefundStatus && event.data.object.id) {
        const res = await this.refunds.updateOne(
          { stripeRefundId: event.data.object.id },
          { $set: { status: nextRefundStatus } },
          { session },
        );
        if (res.modifiedCount === 1) outcome = 'applied';
      }
    } else if (payment) {
      const status = PAYMENT_EVENT_STATUS[event.type];
      const amountMatches =
        event.data.object.amount === undefined || event.data.object.amount === payment.amountMinor;
      const currencyMatches =
        event.data.object.currency === undefined ||
        event.data.object.currency.toUpperCase() === payment.currency.toUpperCase();

      if (status === 'succeeded' && (!amountMatches || !currencyMatches)) {
        await this.payments.updateOne(
          { _id: payment._id, status: { $ne: 'succeeded' } },
          { $set: { status: 'failed' } },
          { session },
        );
        outcome = 'moved';
      } else if (status) {
        // Succeeded is terminal: an out-of-order `payment_failed` must not undo
        // a confirmation that already committed.
        await this.payments.updateOne(
          { _id: payment._id, status: { $ne: 'succeeded' } },
          { $set: { status } },
          { session },
        );
        if (status === 'succeeded' && payment.purpose === 'booking') {
          const moved = await this.transition(
            { type: payment.bookingType, id: String(payment.bookingId) },
            'confirmed',
            session,
          );
          outcome = moved === 'applied' ? 'applied' : 'moved';
        } else if (status === 'succeeded') {
          outcome = 'applied';
        }
      }
    }

    await this.events.create(
      [
        {
          stripeEventId: event.id,
          type: event.type,
          processedAt: new Date(),
          outcome,
        },
      ],
      { session },
    );

    return outcome === 'moved' ? 'moved' : 'applied';
  }

  async transition(ref: BookingRef, to: BookingStatus, session: ClientSession): Promise<TransitionOutcome> {
    const result = await this.bookings.transition(ref.type, ref.id, to, session);
    if (!result.applied) return 'moved';

    if (to === 'confirmed') {
      const booking = await this.bookings.find(ref.type, ref.id, session);
      if (booking) {
        await this.notifications.notify(
          booking.userId,
          'booking_confirmed',
          {
            reference: booking.reference,
            bookingType: ref.type,
            bookingId: ref.id,
            status: 'confirmed',
          },
          { session },
        );
      }
    }

    return 'applied';
  }
}
