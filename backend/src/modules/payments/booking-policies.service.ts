import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { BookingType } from '../../database/schemas/payment.schema';
import { loadOwnedBooking } from './booking-access';
import { AcceptPoliciesDto } from './dto/policy.dto';
import { BOOKINGS } from './ports/bookings.port';
import type { BookingsPort, BookingView } from './ports/bookings.port';
import { PROVIDER_POLICIES, policySnapshotOf } from './ports/provider-policies.port';
import type { ProviderPoliciesPort, ProviderPolicyView } from './ports/provider-policies.port';

export interface BookingPolicyView extends ProviderPolicyView {
  bookingType: BookingType;
  bookingId: string;
  policyAccepted: boolean;
  policyAcceptedAt?: Date;
}

export interface PolicyAcceptanceView {
  bookingId: string;
  policyVersion: number;
  policyAcceptedAt: Date;
}

/**
 * PAY-02: show the provider's policies, then require an acceptance checkbox
 * before any PaymentIntent exists. The version is checked so a customer cannot
 * accept a policy the moderator changed while the page was open.
 */
@Injectable()
export class BookingPoliciesService {
  constructor(
    @Inject(BOOKINGS) private readonly bookings: BookingsPort,
    @Inject(PROVIDER_POLICIES) private readonly policies: ProviderPoliciesPort,
    private readonly runner: TransactionRunner,
  ) {}

  async getPolicies(
    userId: string,
    type: BookingType,
    bookingId: string,
  ): Promise<BookingPolicyView> {
    const booking = await loadOwnedBooking(this.bookings, userId, type, bookingId);
    const policies = await this.requirePolicies(booking);
    const acceptedSnapshot =
      booking.policySnapshot && booking.policyAcceptedAt ? booking.policySnapshot : undefined;

    return {
      bookingType: type,
      bookingId: booking.id,
      ...policies,
      ...acceptedSnapshot,
      policyAccepted: booking.policyAcceptedAt !== undefined,
      ...(booking.policyAcceptedAt ? { policyAcceptedAt: booking.policyAcceptedAt } : {}),
    };
  }

  async accept(
    userId: string,
    type: BookingType,
    bookingId: string,
    dto: AcceptPoliciesDto,
  ): Promise<PolicyAcceptanceView> {
    const booking = await loadOwnedBooking(this.bookings, userId, type, bookingId);

    if (booking.status !== 'pending_payment') {
      throw new AppError('VERSION_CONFLICT', `The booking is already ${booking.status}.`, [
        { currentStatus: booking.status },
      ]);
    }
    if (booking.holdExpiresAt && booking.holdExpiresAt.getTime() <= Date.now()) {
      throw new AppError('HOLD_EXPIRED', 'The hold for this booking has expired.', [
        { holdExpiresAt: booking.holdExpiresAt },
      ]);
    }

    const policies = await this.requirePolicies(booking);
    if (type === 'hotel' && (!policies.checkInTime || !policies.checkOutTime)) {
      throw new AppError('VALIDATION_FAILED', 'Hotel check-in and check-out times must be set before booking.', [
        { field: 'checkInTime', issue: 'check-in and check-out times are required' },
      ]);
    }
    if (dto.policyVersion !== policies.policyVersion) {
      throw new AppError('VERSION_CONFLICT', 'The provider policy changed; reload and accept it again.', [
        { currentVersion: policies.policyVersion },
      ]);
    }

    const acceptedAt = new Date();
    const result = await this.runner.run((session) =>
      this.bookings.acceptPolicies(
        type,
        booking.id,
        policySnapshotOf(policies, acceptedAt),
        acceptedAt,
        session,
      ),
    );

    if (!result.applied) {
      throw new AppError('VERSION_CONFLICT', 'The booking moved while the policies were being accepted.', [
        { currentStatus: result.currentStatus },
      ]);
    }

    return { bookingId: booking.id, policyVersion: policies.policyVersion, policyAcceptedAt: acceptedAt };
  }

  private async requirePolicies(booking: BookingView) {
    const policies = await this.policies.forBooking(booking);
    if (!policies) {
      throw new AppError('NOT_FOUND', 'The provider’s policies are not available for this booking.');
    }
    return policies;
  }
}
