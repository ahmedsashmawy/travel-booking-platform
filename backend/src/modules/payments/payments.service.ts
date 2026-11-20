import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppError } from '../../common/errors/app-error';
import { extractDuplicateFields, isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import {
  BookingType,
  Payment,
  PaymentDocument,
  PaymentPurpose,
  PaymentStatus,
} from '../../database/schemas/payment.schema';
import { UserRole } from '../../database/schemas/user.schema';
import { loadOwnedBooking } from './booking-access';
import { CreatePaymentDto } from './dto/payment.dto';
import { PaymentTransitionsService } from './payment-transitions.service';
import { BOOKINGS } from './ports/bookings.port';
import type { BookingsPort, BookingView } from './ports/bookings.port';
import { STRIPE, intentStatusToPaymentStatus } from './ports/stripe.port';
import type { PaymentIntentView, StripeEvent, StripePort } from './ports/stripe.port';
import { RefundsService } from './refunds.service';

/** The intent response PAY-01 names: `{ paymentId, clientSecret, status }` for Stripe Elements. */
export interface PaymentIntentResponse {
  paymentId: string;
  clientSecret: string;
  status: PaymentStatus;
}

export interface PaymentView {
  id: string;
  bookingType: BookingType;
  bookingId: string;
  amountMinor: number;
  currency: string;
  status: PaymentStatus;
  purpose: PaymentPurpose;
  createdAt: Date;
}

const BOOKING_PURPOSE: PaymentPurpose = 'booking';

/**
 * PAY-01. One PaymentIntent per booking, confirmed only by the webhook, with
 * retry reusing the intent and expiry cancelling it before inventory returns.
 * Nothing here writes a booking status: that is `PaymentTransitionsService`.
 */
@Injectable()
export class PaymentsService {
  constructor(
    @InjectModel(Payment.name) private readonly payments: Model<PaymentDocument>,
    @Inject(STRIPE) private readonly stripe: StripePort,
    @Inject(BOOKINGS) private readonly bookings: BookingsPort,
    private readonly transactions: PaymentTransitionsService,
    private readonly refunds: RefundsService,
    private readonly runner: TransactionRunner,
    private readonly config: ConfigService,
  ) {}

  async create(userId: string, dto: CreatePaymentDto): Promise<PaymentIntentResponse> {
    const booking = await this.loadOwnBooking(userId, dto.bookingType, dto.bookingId);
    this.assertPayable(booking);

    // A flight hold without passengers is not a booking yet: completing it is
    // what writes the fare, and a zero-passenger intent could never be refunded
    // to anybody. The hold stays alive so the client can finish the form.
    if (booking.type === 'flight' && (booking.passengers?.length ?? 0) === 0) {
      throw new AppError('VALIDATION_FAILED', 'Complete at least one passenger before paying.', [
        { field: 'bookingId', issue: 'the hold has no passengers' },
      ]);
    }

    if (booking.totalMinor <= 0) {
      throw new AppError('VALIDATION_FAILED', 'The booking has nothing to pay.', [
        { field: 'bookingId', issue: 'totalMinor must be greater than zero' },
      ]);
    }

    const existing = await this.payments.findOne({
      bookingType: booking.type,
      bookingId: new Types.ObjectId(booking.id),
      purpose: BOOKING_PURPOSE,
    });
    if (existing) return this.reuse(existing, booking);

    const intent = await this.stripe.createIntent({
      amountMinor: booking.totalMinor,
      currency: this.platformCurrency(),
      bookingType: booking.type,
      bookingId: booking.id,
      userId,
    });

    let payment: PaymentDocument;
    try {
      payment = await this.payments.create({
        bookingType: booking.type,
        bookingId: new Types.ObjectId(booking.id),
        userId: new Types.ObjectId(userId),
        amountMinor: booking.totalMinor,
        currency: intent.currency || this.platformCurrency(),
        stripePaymentIntentId: intent.id,
        status: intentStatusToPaymentStatus(intent.status),
        purpose: BOOKING_PURPOSE,
        createdAt: new Date(),
      });
    } catch (error) {
      // Two taps can both miss the read above. The partial unique index on
      // (bookingType, bookingId) for `booking` is the tiebreaker: the loser
      // cancels the intent it just created and answers with the winner.
      if (!isDuplicateKeyError(error) || !isBookingIntentCollision(error)) throw error;

      const winner = await this.payments.findOne({
        bookingType: booking.type,
        bookingId: new Types.ObjectId(booking.id),
        purpose: BOOKING_PURPOSE,
      });
      if (!winner) throw error;

      await this.stripe.cancelIntent(intent.id).catch(() => undefined);
      await this.runner.run((session) =>
        this.bookings.attachPayment(booking.type, booking.id, winner._id, session),
      );
      return this.reuse(winner, booking);
    }

    await this.runner.run((session) =>
      this.bookings.attachPayment(booking.type, booking.id, payment._id, session),
    );

    return { paymentId: String(payment._id), clientSecret: intent.clientSecret, status: payment.status };
  }

  /** Reuses the booking's single intent; never creates a second one (api-conventions 10). */
  private async reuse(existing: PaymentDocument, booking: BookingView): Promise<PaymentIntentResponse> {
    if (existing.amountMinor !== booking.totalMinor) {
      throw new AppError('VERSION_CONFLICT', 'The booking total changed after its payment intent was created.', [
        { paymentAmountMinor: existing.amountMinor, bookingTotalMinor: booking.totalMinor },
      ]);
    }
    if (!booking.paymentId) {
      await this.runner.run((session) =>
        this.bookings.attachPayment(booking.type, booking.id, existing._id, session),
      );
    }

    if (existing.status === 'succeeded') {
      return { paymentId: String(existing._id), clientSecret: '', status: 'succeeded' };
    }

    const intent = await this.stripe.retrieveIntent(existing.stripePaymentIntentId);
    if (!intent) {
      throw new AppError('INTERNAL', 'Stripe no longer knows this booking’s payment intent.');
    }

    if (intent.status === 'canceled') {
      throw new AppError('HOLD_EXPIRED', 'The payment intent was cancelled when the hold expired.', [
        { currentStatus: booking.status },
      ]);
    }

    await this.syncStatus(existing, intent);

    return {
      paymentId: String(existing._id),
      clientSecret: intent.clientSecret ?? '',
      status: intentStatusToPaymentStatus(intent.status),
    };
  }

  async retry(userId: string, paymentId: string): Promise<PaymentIntentResponse> {
    const payment = await this.findForUser(userId, paymentId);
    const booking = await this.loadOwnBooking(userId, payment.bookingType, String(payment.bookingId));
    this.assertPayable(booking);

    const intent = await this.stripe.retrieveIntent(payment.stripePaymentIntentId);
    if (!intent) {
      throw new AppError('INTERNAL', 'Stripe no longer knows this booking’s payment intent.');
    }
    if (intent.status === 'canceled') {
      throw new AppError('HOLD_EXPIRED', 'The payment intent was cancelled when the hold expired.');
    }

    await this.syncStatus(payment, intent);

    return {
      paymentId: String(payment._id),
      clientSecret: intent.clientSecret ?? '',
      status: intentStatusToPaymentStatus(intent.status),
    };
  }

  async get(userId: string, role: UserRole, paymentId: string): Promise<PaymentView> {
    const payment = await this.findOwned(userId, role, paymentId);
    return toView(payment);
  }

  /**
   * The dev-only reconcile path: ask Stripe what actually happened and drive the
   * same transition the webhook would have. Closed unless
   * ENABLE_PAYMENT_RECONCILE is true, and never for a stranger's payment.
   */
  async reconcile(userId: string, role: UserRole, paymentId: string): Promise<PaymentView> {
    if (!this.config.get<boolean>('ENABLE_PAYMENT_RECONCILE')) {
      throw new AppError('NOT_FOUND', 'Payment reconcile is disabled.');
    }

    const payment = await this.findOwned(userId, role, paymentId);
    const intent = await this.stripe.retrieveIntent(payment.stripePaymentIntentId);
    if (!intent) {
      throw new AppError('NOT_FOUND', 'Stripe has no such payment intent.');
    }

    const outcome = await this.transactions.applyEvent(reconcileEvent(intent));
    if (outcome === 'moved') await this.refundExpiredPayment(intent.id);

    const refreshed = await this.payments.findById(payment._id);
    return toView(refreshed ?? payment);
  }

  /** Public and signature-only (api-conventions 7); a replayed event is answered 200 and does nothing. */
  async handleWebhook(rawBody: string | Buffer, signature: string | undefined): Promise<{ received: true }> {
    const event = this.stripe.verifyWebhook(rawBody, signature);
    const outcome = await this.transactions.applyEvent(event);

    // `moved` is not an error here: a payment that landed after its hold expired
    // is refunded, recorded and notified, and Stripe still gets 200 (P7.md 7).
    // On `duplicate` of a late succeeded event, still call the idempotent auto-refund
    // so a transient failure on the first delivery is retried cleanly.
    if (outcome === 'moved' || (outcome === 'duplicate' && event.type === 'payment_intent.succeeded')) {
      await this.refundExpiredPayment(event.data.object.id);
    }

    return { received: true };
  }

  /**
   * Called by the booking lanes' expiry sweep before they release inventory:
   * without this, Stripe keeps an intent alive against a booking that is gone.
   */
  async cancelIntentForBooking(bookingType: BookingType, bookingId: string): Promise<boolean> {
    const payment = await this.payments.findOne({
      bookingType,
      bookingId: new Types.ObjectId(bookingId),
      purpose: BOOKING_PURPOSE,
      status: { $in: ['pending', 'failed'] },
    });
    if (!payment) return false;

    await this.stripe.cancelIntent(payment.stripePaymentIntentId);
    await this.payments.updateOne(
      { _id: payment._id, status: { $in: ['pending', 'failed'] } },
      { $set: { status: 'failed' } },
    );
    return true;
  }

  private async refundExpiredPayment(intentId: string): Promise<void> {
    const payment = await this.payments.findOne({ stripePaymentIntentId: intentId });
    if (!payment || payment.status !== 'succeeded') return;

    const booking = await this.bookings.find(payment.bookingType, String(payment.bookingId));
    if (booking?.status !== 'expired') return;

    await this.refunds.refundLatePayment(payment);
  }

  private async syncStatus(payment: PaymentDocument, intent: PaymentIntentView): Promise<void> {
    const status = intentStatusToPaymentStatus(intent.status);
    // Succeeded is terminal: a stale retrieve must never reopen a paid booking.
    if (payment.status === 'succeeded' || status === payment.status) return;
    await this.payments.updateOne({ _id: payment._id }, { $set: { status } });
    payment.status = status;
  }

  private async loadOwnBooking(
    userId: string,
    type: BookingType,
    bookingId: string,
  ): Promise<BookingView> {
    return loadOwnedBooking(this.bookings, userId, type, bookingId);
  }

  private assertPayable(booking: BookingView): void {
    if (booking.status === 'expired' || isPast(booking.holdExpiresAt)) {
      throw new AppError('HOLD_EXPIRED', 'The hold expired before payment; the inventory was released.', [
        { field: 'bookingId', issue: 'the hold has expired' },
      ]);
    }

    if (booking.status !== 'pending_payment') {
      // 409 with the current status in `details`, the same shape a failed transition uses.
      throw new AppError('VERSION_CONFLICT', `The booking is already ${booking.status}.`, [
        { currentStatus: booking.status },
      ]);
    }

    // PAY-02: acceptance exists before any intent does.
    if (!booking.policyAcceptedAt) {
      throw new AppError('POLICY_NOT_ACCEPTED', 'Accept the provider policies before paying.', [
        { field: 'policyVersion', issue: 'no policy acceptance is recorded on this booking' },
      ]);
    }
  }

  private async findForUser(userId: string, paymentId: string): Promise<PaymentDocument> {
    const payment = await this.loadPayment(paymentId);
    if (String(payment.userId) !== userId) {
      throw new AppError('NOT_FOUND', 'No payment with that id.');
    }
    return payment;
  }

  private async findOwned(userId: string, role: UserRole, paymentId: string): Promise<PaymentDocument> {
    const payment = await this.loadPayment(paymentId);
    if (String(payment.userId) !== userId && role !== 'admin') {
      throw new AppError('NOT_FOUND', 'No payment with that id.');
    }
    return payment;
  }

  private async loadPayment(paymentId: string): Promise<PaymentDocument> {
    const id = Types.ObjectId.isValid(paymentId) ? new Types.ObjectId(paymentId) : null;
    const payment = id ? await this.payments.findById(id) : null;
    if (!payment) throw new AppError('NOT_FOUND', 'No payment with that id.');
    return payment;
  }

  private platformCurrency(): string {
    return (this.config.get<string>('PLATFORM_CURRENCY') ?? 'USD').toUpperCase();
  }
}

function toView(payment: PaymentDocument): PaymentView {
  return {
    id: String(payment._id),
    bookingType: payment.bookingType,
    bookingId: String(payment.bookingId),
    amountMinor: payment.amountMinor,
    currency: payment.currency,
    status: payment.status,
    purpose: payment.purpose,
    createdAt: payment.createdAt,
  };
}

function isPast(date: Date | undefined): boolean {
  return date !== undefined && date.getTime() <= Date.now();
}

/** The one-intent-per-booking index, not the intent id or any other unique key. */
function isBookingIntentCollision(error: unknown): boolean {
  const fields = extractDuplicateFields(error);
  return fields.includes('bookingType') && fields.includes('bookingId');
}

/**
 * A reconcile is not a Stripe event, so it borrows the ledger: the synthetic id
 * is stable per intent and status, which keeps the path idempotent.
 */
function reconcileEvent(intent: PaymentIntentView): StripeEvent {
  const type =
    intent.status === 'succeeded'
      ? 'payment_intent.succeeded'
      : intent.status === 'canceled'
        ? 'payment_intent.canceled'
        : 'payment_intent.processing';

  return {
    id: `reconcile:${intent.id}:${intent.status}`,
    type,
    data: {
      object: {
        id: intent.id,
        status: intent.status,
        amount: intent.amountMinor,
        currency: intent.currency,
      },
    },
  };
}
