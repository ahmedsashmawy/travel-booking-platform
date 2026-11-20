import { AppError } from '../errors/app-error';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Expands date-only `?to=YYYY-MM-DD` strings to `T23:59:59.999Z` so the upper bound
 * is inclusive of the entire calendar day, while leaving full ISO timestamps intact.
 */
export function parseInclusiveEndDate(raw: string): Date {
  if (DATE_ONLY_PATTERN.test(raw)) {
    return new Date(`${raw}T23:59:59.999Z`);
  }
  return new Date(raw);
}

/**
 * Parses an optional `[from, to]` filter into a MongoDB range object (`{ $gte, $lte }`).
 * Throws `VALIDATION_FAILED` when `from` falls strictly after `to`.
 */
export function buildDateRangeFilter(
  from?: string,
  to?: string,
): { $gte?: Date; $lte?: Date } | undefined {
  if (!from && !to) return undefined;
  const fromDate = from ? new Date(from) : undefined;
  const toDate = to ? parseInclusiveEndDate(to) : undefined;
  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
    throw new AppError('VALIDATION_FAILED', 'Start date must not be after end date.', [
      { field: 'from', issue: 'must be <= to' },
    ]);
  }
  return {
    ...(fromDate ? { $gte: fromDate } : {}),
    ...(toDate ? { $lte: toDate } : {}),
  };
}
