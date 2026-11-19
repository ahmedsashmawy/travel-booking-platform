/**
 * Calendar-date ranges for room availability windows and blocked ranges
 * (HTL-04, HTL-05, HTL-06; data-model.md 11 and OQ-9).
 *
 * Every range is `[from, to)`: `from` inclusive, `to` exclusive, `YYYY-MM-DD`,
 * which is the same convention as a stay's `[checkIn, checkOut)` night expansion.
 * So a window `[2026-12-01, 2026-12-05)` sells the nights of the 1st to the 4th,
 * and the next window may start on the 5th without overlapping it.
 *
 * Dates are compared as strings (ISO dates sort correctly) and the night
 * arithmetic is done in UTC on purpose: these are calendar dates with no zone,
 * and UTC has no DST jumps.
 */
export interface DateRange {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real `YYYY-MM-DD` date. `2026-02-30` is rejected, not rolled into March. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** A range is well formed when both ends are real dates and `from` is before `to`. */
export function isValidRange(range: DateRange): boolean {
  return isCalendarDate(range.from) && isCalendarDate(range.to) && range.from < range.to;
}

/** Half-open overlap: ranges that merely touch (`to` of one equals `from` of the other) do not overlap. */
export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  return a.from < b.to && b.from < a.to;
}

/** The first range in `others` that overlaps `range`, if any. */
export function findOverlap<T extends DateRange>(range: DateRange, others: readonly T[]): T | undefined {
  return others.find((other) => rangesOverlap(range, other));
}

/** The first pair in a list that overlap each other (list order), if any. */
export function findSelfOverlap<T extends DateRange>(ranges: readonly T[]): [T, T] | undefined {
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      if (rangesOverlap(ranges[i], ranges[j])) return [ranges[i], ranges[j]];
    }
  }
  return undefined;
}

/** Whether the night starting on `night` lies inside the range. */
export function rangeContainsNight(range: DateRange, night: string): boolean {
  return range.from <= night && night < range.to;
}

export function anyRangeContainsNight(ranges: readonly DateRange[], night: string): boolean {
  return ranges.some((range) => rangeContainsNight(range, night));
}

/** The nights of `[from, to)`, oldest first. Both ends must be valid dates. */
export function expandNights(from: string, to: string): string[] {
  const nights: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t < Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    nights.push(new Date(t).toISOString().slice(0, 10));
  }
  return nights;
}

export function nightCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** Ranges sorted by `from`, as a copy. */
export function sortRanges<T extends DateRange>(ranges: readonly T[]): T[] {
  return [...ranges].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1));
}

/**
 * HTL-04 / HTL-08: a room can be sold on `night` only when the night is inside an
 * availability window and outside every blocked range. Whether the room is also
 * occupied is the inventory's question, never answered here.
 */
export function isOpenOn(
  room: { availability: readonly DateRange[]; blocked: readonly DateRange[] },
  night: string,
): boolean {
  return anyRangeContainsNight(room.availability, night) && !anyRangeContainsNight(room.blocked, night);
}
