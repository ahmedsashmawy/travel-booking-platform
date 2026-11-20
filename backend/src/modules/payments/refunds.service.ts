import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AppError } from '../../common/errors/app-error';
import { UserRole } from '../../database/schemas/user.schema';
import {
  BookingType,
  Payment,
  PaymentDocument,
  Refund,
  RefundDocument,
  RefundStatus,
} from '../../database/schemas/payment.schema';
import { NotificationWriter } from '../notifications/notification-writer.service';
import { assertPlatformCurrency } from './refund-math';
import { BOOKINGS } from './ports/bookings.port';
import type { BookingsPort } from './ports/bookings.port';
import { STRIPE } from './ports/stripe.port';
import type { StripePort, StripeRefundView } from './ports/stripe.port';

/** The reason string a late payment carries into `refunds.reason` and Stripe metadata. */
export const BOOKING_EXPIRED_REASON = 'booking_expired_before_payment';

export interface CancellationRefundInput {
  bookingType: BookingType;
  bookingId: string;
  paymentId: string;
  /** The tier's share of the booking total, in minor units. */
  amountMinor: number;
  reason: string;
}

export interface RefundView {
  id: string;
  paymentId: string;
  bookingId: string;
  bookingType: BookingType;
  amountMinor: number;
  currency: string;
  status: RefundStatus;
  reason: string;
  createdAt: Date;
}

export interface IssuedRefund {
  refundId: string;
  stripeRefundId: string;
  amountMinor: number;
  status: RefundStatus;
}

/**
 * PAY-03's refund path. The Stripe call cannot sit inside a Mongo transaction,
 * so every caller runs this after its own transaction commits; P4's and P6's
 * cancellation routes hold the status flip and the inventory release.
 *
 * A tier that yields 0% returns null: no Stripe call and no `refunds` row,
 * because `amountMinor` must be greater than zero (P7.md 7).
 */
@Injectable()
export class RefundsService {
  constructor(
    @InjectModel(Refund.name) private readonly refunds: Model<RefundDocument>,
    @InjectModel(Payment.name) private readonly payments: Model<PaymentDocument>,
    @Inject(BOOKINGS) private readonly bookings: BookingsPort,
    @Inject(STRIPE) private readonly stripe: StripePort,
    private readonly notifications: NotificationWriter,
    private readonly config: ConfigService,
  ) {}

  async refundLatePayment(payment: PaymentDocument): Promise<void> {
    if (payment.status !== 'succeeded') return;

    const existing = await this.refunds.findOne({
      paymentId: payment._id,
      reason: BOOKING_EXPIRED_REASON,
    });
    if (existing) return;

    await this.issue({
      payment,
      amountMinor: payment.amountMinor,
      reason: BOOKING_EXPIRED_REASON,
      notify: true,
    });
  }

  /**
   * PAY-03 for P4's and P6's cancellation routes: they know the booking and the
   * tier amount, not the payment row. A booking confirmed before P7 existed (a
   * seed or a fixture) has no successful payment, so it returns null instead of
   * failing the cancellation. One refund per booking and reason, so a retried
   * cancellation cannot refund twice.
   */
  async issueForBookingCancellation(
    input: {
      bookingType: BookingType;
      bookingId: string;
      amountMinor: number;
      reason: string;
    },
    options: { notify?: boolean } = {},
  ): Promise<IssuedRefund | null> {
    if (input.amountMinor <= 0 || !Types.ObjectId.isValid(input.bookingId)) return null;
    const bookingId = new Types.ObjectId(input.bookingId);

    const existing = await this.refunds.findOne({
      bookingType: input.bookingType,
      bookingId,
      reason: input.reason,
    });
    if (existing) return toIssued(existing);

    const payment = await this.payments
      .findOne({ bookingType: input.bookingType, bookingId, status: 'succeeded' })
      .sort({ createdAt: -1 });
    if (!payment) return null;

    return this.issue({
      payment,
      amountMinor: input.amountMinor,
      reason: input.reason,
      notify: options.notify ?? true,
    });
  }

  /** User- or provider-initiated cancellation (PAY-03). */
  async issueForCancellation(input: CancellationRefundInput): Promise<IssuedRefund | null> {
    if (input.amountMinor <= 0) return null;

    const paymentObjectId = Types.ObjectId.isValid(input.paymentId)
      ? new Types.ObjectId(input.paymentId)
      : null;
    const payment = paymentObjectId ? await this.payments.findById(paymentObjectId) : null;
    if (!payment || payment.status !== 'succeeded') {
      throw new AppError('NOT_FOUND', 'No successful payment to refund.');
    }
    if (String(payment.bookingId) !== input.bookingId || payment.bookingType !== input.bookingType) {
      throw new AppError('INTERNAL', 'That payment belongs to a different booking.');
    }

    return this.issue({ payment, amountMinor: input.amountMinor, reason: input.reason, notify: true });
  }

  async get(userId: string, role: UserRole, refundId: string): Promise<RefundView> {
    const id = Types.ObjectId.isValid(refundId) ? new Types.ObjectId(refundId) : null;
    const refund = id ? await this.refunds.findById(id) : null;
    if (!refund) throw new AppError('NOT_FOUND', 'No refund with that id.');

    // A refund has no user of its own; the booking decides who may see it.
    const booking = await this.bookings.find(refund.bookingType, String(refund.bookingId));
    const owns = booking?.userId === userId;
    if (!owns && role !== 'admin') throw new AppError('NOT_FOUND', 'No refund with that id.');

    return toView(refund);
  }

  /** PAY-03: `cancellation.refundStatus` on a booking read by P4 or P6. */
  async statusFor(bookingId: string): Promise<RefundStatus | undefined> {
    if (!Types.ObjectId.isValid(bookingId)) return undefined;
    const refund = await this.refunds
      .findOne({ bookingId: new Types.ObjectId(bookingId) })
      .sort({ createdAt: -1 });
    return refund?.status;
  }

  async statusById(refundId: Types.ObjectId): Promise<RefundStatus | undefined> {
    const refund = await this.refunds.findById(refundId).select({ status: 1 }).lean().exec();
    return refund?.status;
  }

  async statusesForIds(refundIds: Types.ObjectId[]): Promise<Map<string, RefundStatus>> {
    if (refundIds.length === 0) return new Map();
    const rows = await this.refunds
      .find({ _id: { $in: refundIds } })
      .select({ _id: 1, status: 1 })
      .lean()
      .exec();
    return new Map(rows.map((row) => [String(row._id), row.status]));
  }

  /**
   * P7's binding for P6's HTL-21 / P4's FLT-26 cancel: record the refund row inside the
   * caller's transaction, without talking to Stripe. `issueRecorded` sends it
   * once that transaction has committed. A booking paid before P7 has no row,
   * so the cancellation is refused rather than promising money it cannot send.
   */
  async createForCancellation(
    input: {
      bookingType?: 'flight' | 'hotel';
      bookingId: Types.ObjectId;
      paymentId?: Types.ObjectId;
      amountMinor: number;
      reason: string;
    },
    session: ClientSession,
  ): Promise<{ refundId: Types.ObjectId }> {
    const expectedType = input.bookingType ?? 'hotel';
    const payment = input.paymentId
      ? await this.payments.findById(input.paymentId).session(session)
      : await this.payments
          .findOne({ bookingType: expectedType, bookingId: input.bookingId, status: 'succeeded' })
          .sort({ createdAt: -1 })
          .session(session);

    if (
      !payment ||
      payment.status !== 'succeeded' ||
      payment.bookingType !== expectedType ||
      String(payment.bookingId) !== String(input.bookingId)
    ) {
      throw new AppError('NOT_FOUND', 'No successful payment to refund.');
    }
    assertPlatformCurrency(payment.currency, this.platformCurrency());

    const existing = await this.refunds
      .findOne({ bookingId: input.bookingId, reason: input.reason })
      .session(session);
    if (existing) return { refundId: existing._id };

    const _id = new Types.ObjectId();
    await this.refunds.create(
      [
        {
          _id,
          paymentId: payment._id,
          bookingId: input.bookingId,
          bookingType: payment.bookingType,
          amountMinor: input.amountMinor,
          currency: payment.currency,
          // Unique placeholder until issueRecorded replaces it after commit.
          stripeRefundId: `pending_${_id.toString()}`,
          status: 'pending',
          reason: input.reason,
          createdAt: new Date(),
        },
      ],
      { session },
    );
    return { refundId: _id };
  }

  /** The post-commit half of booking cancel: send the recorded refund to Stripe. */
  async issueRecorded(refundId: Types.ObjectId): Promise<RefundStatus> {
    const refund = await this.refunds.findById(refundId);
    if (!refund) throw new AppError('NOT_FOUND', 'No refund with that id.');
    // A retried cancel must not send the same refund twice.
    if (refund.status !== 'pending') return refund.status;

    const payment = await this.payments.findById(refund.paymentId);
    if (!payment) throw new AppError('NOT_FOUND', 'No payment for that refund.');

    try {
      const stripeRefund = await this.stripe.refund({
        paymentIntentId: payment.stripePaymentIntentId,
        amountMinor: refund.amountMinor,
        reason: refund.reason,
      });
      refund.stripeRefundId = stripeRefund.id;
      refund.status = refundStatus(stripeRefund);
      await refund.save();
    } catch (error) {
      refund.stripeRefundId = `failed_${refund._id.toString()}`;
      refund.status = 'failed';
      await refund.save();
      await this.notifications
        .notify(payment.userId, 'refund_issued', {
          bookingType: refund.bookingType,
          bookingId: String(refund.bookingId),
          amountMinor: refund.amountMinor,
          status: 'failed',
        })
        .catch(() => undefined);
      throw error;
    }

    await this.notifications
      .notify(payment.userId, 'refund_issued', {
        bookingType: refund.bookingType,
        bookingId: String(refund.bookingId),
        amountMinor: refund.amountMinor,
        status: refund.status,
      })
      .catch(() => undefined);
    return refund.status;
  }

  private async issue(input: {
    payment: PaymentDocument;
    amountMinor: number;
    reason: string;
    notify: boolean;
  }): Promise<IssuedRefund> {
    const { payment, amountMinor, reason, notify } = input;

    // PAY-04: a refund settles in the currency the payment was charged in, and
    // that currency is the platform currency by construction.
    assertPlatformCurrency(payment.currency, this.platformCurrency());

    let refund: StripeRefundView;
    let status: RefundStatus;
    try {
      refund = await this.stripe.refund({
        paymentIntentId: payment.stripePaymentIntentId,
        amountMinor,
        reason,
      });
      status = refundStatus(refund);
    } catch (error) {
      const failedId = new Types.ObjectId();
      await this.refunds.create({
        _id: failedId,
        paymentId: payment._id,
        bookingId: payment.bookingId,
        bookingType: payment.bookingType,
        amountMinor,
        currency: payment.currency,
        stripeRefundId: `failed_${failedId.toString()}`,
        status: 'failed',
        reason,
        createdAt: new Date(),
      });
      if (notify) {
        await this.notifications
          .notify(payment.userId, 'refund_issued', {
            bookingType: payment.bookingType,
            bookingId: String(payment.bookingId),
            amountMinor,
            status: 'failed',
          })
          .catch(() => undefined);
      }
      throw error;
    }

    const row = await this.refunds.create({
      paymentId: payment._id,
      bookingId: payment.bookingId,
      bookingType: payment.bookingType,
      amountMinor,
      currency: payment.currency,
      stripeRefundId: refund.id,
      status,
      reason,
      createdAt: new Date(),
    });

    if (notify) {
      await this.notifications
        .notify(payment.userId, 'refund_issued', {
          bookingType: payment.bookingType,
          bookingId: String(payment.bookingId),
          amountMinor,
          status,
        })
        .catch(() => undefined);
    }

    return { refundId: String(row._id), stripeRefundId: refund.id, amountMinor, status };
  }

  private platformCurrency(): string {
    return (this.config.get<string>('PLATFORM_CURRENCY') ?? 'USD').toUpperCase();
  }
}

function refundStatus(refund: StripeRefundView): RefundStatus {
  if (refund.status === 'succeeded') return 'refunded';
  if (refund.status === 'failed' || refund.status === 'canceled') return 'failed';
  return 'pending';
}

function toView(refund: RefundDocument): RefundView {
  return {
    id: String(refund._id),
    paymentId: String(refund.paymentId),
    bookingId: String(refund.bookingId),
    bookingType: refund.bookingType,
    amountMinor: refund.amountMinor,
    currency: refund.currency,
    status: refund.status,
    reason: refund.reason,
    createdAt: refund.createdAt,
  };
}

function toIssued(refund: RefundDocument): IssuedRefund {
  return {
    refundId: String(refund._id),
    stripeRefundId: refund.stripeRefundId,
    amountMinor: refund.amountMinor,
    status: refund.status,
  };
}
