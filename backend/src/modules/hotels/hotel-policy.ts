import { AppError } from '../../common/errors/app-error';

/** HTL-09: check-in and check-out are `HH:mm`, 24-hour, in the hotel's own zone. */
export const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface CancellationTierInput {
  daysBefore: number;
  refundPercent: number;
}

/**
 * HTL-10: each cancellation tier has a unique `daysBefore` threshold (integer
 * >= 0) and a refund percentage of 0-100. The same rule as FLT-09, applied at
 * cancellation by the booking lane; this is only the write-side validation.
 * Throws VALIDATION_FAILED naming every problem found.
 */
export function assertValidTiers(tiers: readonly CancellationTierInput[]): void {
  const problems: Array<{ field: string; issue: string }> = [];
  const seen = new Set<number>();

  tiers.forEach((tier, index) => {
    const at = `cancellationTiers[${index}]`;
    if (!Number.isInteger(tier.daysBefore) || tier.daysBefore < 0) {
      problems.push({ field: `${at}.daysBefore`, issue: 'must be an integer of 0 or more' });
    }
    if (!Number.isInteger(tier.refundPercent) || tier.refundPercent < 0 || tier.refundPercent > 100) {
      problems.push({ field: `${at}.refundPercent`, issue: 'must be an integer from 0 to 100' });
    }
    if (seen.has(tier.daysBefore)) {
      problems.push({ field: `${at}.daysBefore`, issue: `${tier.daysBefore} is used by another tier` });
    }
    seen.add(tier.daysBefore);
  });

  if (problems.length > 0) {
    throw new AppError('VALIDATION_FAILED', 'The cancellation policy is invalid.', problems);
  }
}

/** Stored longest-notice first, so the tiers read the way the refund rule walks them. */
export function sortTiers<T extends CancellationTierInput>(tiers: readonly T[]): T[] {
  return [...tiers].sort((a, b) => b.daysBefore - a.daysBefore);
}
