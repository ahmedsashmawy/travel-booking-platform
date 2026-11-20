import { AppError } from '../../../common/errors/app-error';
import type { CancellationTier } from '../booking.types';

/**
 * FLT-26 with FLT-09: the refund a cancellation earns, computed from the
 * airline's tiers. One function, because the flight cancel route and the booking
 * detail both show the number (`PLAN.md` 7: `{confirm:false}` returns the
 * computed refund and changes nothing).
 *
 * Selection rule in `GLOSSARY.md`: the tier with the largest `daysBefore` that is
 * still at or below the days left before departure; below every tier there is no
 * refund. Tiers are unique on `daysBefore` by the provider write rules, so there
 * are no ties to break.
 */

export interface RefundCalculation {
  /** Days left before departure, floored, as the airline tiers are expressed. */
  daysBefore: number;
  refundPercent: number;
  refundMinor: number;
  feeMinor: number;
  totalMinor: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysBeforeDeparture(departureUtc: Date, now: Date): number {
  return Math.floor((departureUtc.getTime() - now.getTime()) / DAY_MS);
}

/** The applicable tier, or the zero-percent floor when every tier is in the past. */
export function selectTier(
  tiers: readonly CancellationTier[],
  daysBefore: number,
): { refundPercent: number; daysBefore: number } {
  const applicable = tiers
    .filter((tier) => tier.daysBefore <= daysBefore)
    .sort((left, right) => right.daysBefore - left.daysBefore)[0];

  return applicable
    ? { refundPercent: applicable.refundPercent, daysBefore: applicable.daysBefore }
    : { refundPercent: 0, daysBefore };
}

/**
 * The refund and the fee, in integer minor units. The fee is the remainder, so
 * `refundMinor + feeMinor === totalMinor` exactly; a percentage that does not
 * divide evenly must not lose or invent a minor unit.
 */
export function computeRefund(
  totalMinor: number,
  tiers: readonly CancellationTier[],
  departureUtc: Date,
  now: Date,
): RefundCalculation {
  if (!Number.isInteger(totalMinor) || totalMinor < 0) {
    throw new AppError('VALIDATION_FAILED', 'The booking total is not a minor-unit integer.', [
      { field: 'totalMinor', issue: 'must be a non-negative integer' },
    ]);
  }

  if (departureUtc.getTime() <= now.getTime()) {
    throw new AppError('FLIGHT_DEPARTING', 'That flight has already departed.', [
      { field: 'departureUtc', issue: 'cancellation is closed after departure' },
    ]);
  }
  const daysBefore = daysBeforeDeparture(departureUtc, now);
  if (daysBefore < 0) {
    throw new AppError('FLIGHT_DEPARTING', 'That flight has already departed.', [
      { field: 'departureUtc', issue: 'cancellation is closed after departure' },
    ]);
  }

  const tier = selectTier(tiers, daysBefore);
  const refundMinor = Math.round((totalMinor * tier.refundPercent) / 100);

  return {
    daysBefore,
    refundPercent: tier.refundPercent,
    refundMinor,
    feeMinor: totalMinor - refundMinor,
    totalMinor,
  };
}

