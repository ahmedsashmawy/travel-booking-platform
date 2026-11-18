/**
 * The single recalculation function for the itinerary aggregate.
 * docs/design/itineraries.md §3 and §5, docs/plan/P8.md §3.
 *
 * Pure: no database writes, no clock, no I/O. Called by add/delete/reorder and
 * by every read that builds the computed view. One implementation only —
 * delete and reorder must not invent their own renumbering.
 *
 * FX is consumed, never duplicated: the rate table comes from P1's
 * `FxRatesService.getSnapshot()`, the cross rate from `crossRate` and the
 * minor-unit maths from `convertMinorUnits` (`modules/reference/currency.math.ts`,
 * which owns the per-currency exponent table — a literal ×100 is the JPY bug).
 */

import { convertMinorUnits } from '../../modules/reference/currency.math';
import { crossRate } from '../../modules/fx/fx.service';
import { BUDGET_CATEGORIES } from '../itinerary.enums';
import type {
  BudgetCategory,
  ComputedDay,
  ComputedItinerary,
  ItineraryDoc,
} from '../itinerary.types';

/** `docs/plan/P8.md` §7: an itinerary has at most 60 days. */
export const MAX_DAYS = 60;

/**
 * What a read needs from the FX cache. `rates` are the snapshot's units per one
 * unit of its base (USD), exactly as `FxRatesService.getSnapshot()` returns them.
 */
export interface RateQuote {
  displayCurrency: string;
  rates: Record<string, number>;
  rateDate?: string;
  /** False when no cache row exists at all; per-pair misses also clear it. */
  available: boolean;
}

interface ConversionState {
  available: boolean;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Add whole calendar days to a YYYY-MM-DD string, no time zone (PLAN.md §7). */
export function addCalendarDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** True only for a real calendar date in YYYY-MM-DD (2026-02-31 is rejected). */
export function isCalendarDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_RE.test(value) && addCalendarDays(value, 0) === value;
}

/** A maximal run of consecutive days sharing a cityId (ITN-09). */
export function groupByCity(days: ComputedDay[]) {
  const groups: Array<{
    cityId: string;
    days: ComputedDay[];
  }> = [];
  for (const day of days) {
    const last = groups[groups.length - 1];
    if (last && last.cityId === day.cityId) {
      last.days.push(day);
    } else {
      groups.push({ cityId: day.cityId, days: [day] });
    }
  }
  return groups;
}

/**
 * Recompute the whole view. `doc` is the persisted aggregate; `quote` supplies
 * the cached daily rates and the display currency (ACC-09).
 */
export function recalculate(doc: ItineraryDoc, quote: RateQuote): ComputedItinerary {
  if (doc.days.length > MAX_DAYS) {
    throw new Error('ITINERARY_TOO_MANY_DAYS');
  }

  const ordered = [...doc.days].sort((a, b) => a.order - b.order);
  // Invariant: order is contiguous 1..N after any mutation.
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].order !== i + 1) {
      throw new Error('DAY_ORDER_NOT_CONTIGUOUS');
    }
  }

  const state: ConversionState = { available: quote.available };

  const days: ComputedDay[] = ordered.map((day) => ({
    ...day,
    dayDate: addCalendarDays(doc.startDate, day.order - 1),
  }));

  // ITN-09: consecutive same-city days, each with its own per-currency subtotal.
  const cityGroups = groupByCity(days).map((group, index) => {
    const first = group.days[0];
    const last = group.days[group.days.length - 1];
    return {
      groupIndex: index,
      cityId: group.cityId,
      fromDate: first.dayDate,
      toDate: last.dayDate,
      dayCount: group.days.length,
      dayIds: group.days.map((day) => day._id),
      subtotalByCurrency: sumByCurrency(group.days, quote.displayCurrency),
    };
  });

  const totals = computeTotals(days, doc.transportCosts, quote, state);

  return { ...doc, days, cityGroups, totals };
}

/**
 * One amount into the display currency, in minor units. A pair with no usable
 * rate is passed through unchanged and clears `available` — never invented.
 */
function convert(
  amountMinor: number,
  from: string,
  quote: RateQuote,
  state: ConversionState,
): number {
  const source = from.toUpperCase();
  if (source === quote.displayCurrency) return amountMinor;
  if (!quote.available) {
    state.available = false;
    return amountMinor;
  }
  const rate = crossRate(quote.rates, source, quote.displayCurrency);
  if (rate === null) {
    state.available = false;
    return amountMinor;
  }
  return convertMinorUnits(amountMinor, source, quote.displayCurrency, rate);
}

/**
 * ITN-09: a city group's planned subtotal, one key per currency, in that
 * currency's minor units and **not converted** — the group is what a hotel or
 * flight search over those dates would cost against, so mixing it into the
 * display currency first would hide which currency the traveller budgets in.
 *
 * Same entries as `totals.byCategory` (budgets + activity costs, transport
 * excluded), so a group subtotal always reconciles with the grand total.
 */
function sumByCurrency(days: ComputedDay[], fallbackCurrency: string): Record<string, number> {
  const subtotal: Record<string, number> = {};
  const add = (amountMinor: number, currency: string) => {
    const code = currency.toUpperCase();
    subtotal[code] = (subtotal[code] ?? 0) + amountMinor;
  };
  for (const day of days) {
    for (const b of day.budgets) {
      add(b.amountMinor, b.currency);
    }
    for (const a of day.activities) {
      if (a.costMinor != null) {
        add(a.costMinor, a.currency ?? fallbackCurrency);
      }
    }
  }
  return subtotal;
}

function computeTotals(
  days: ComputedDay[],
  transportCosts: ItineraryDoc['transportCosts'],
  quote: RateQuote,
  state: ConversionState,
) {
  const byCategory = BUDGET_CATEGORIES.map((category) => ({
    category,
    plannedMinor: 0,
    actualMinor: 0,
  }));
  const catMap = new Map<BudgetCategory, (typeof byCategory)[number]>(
    byCategory.map((row) => [row.category, row]),
  );
  const byDay: Array<{ dayId: string; plannedMinor: number; actualMinor: number }> = [];

  for (const day of days) {
    let dayPlanned = 0;
    let dayActual = 0;
    for (const b of day.budgets) {
      const v = convert(b.amountMinor, b.currency, quote, state);
      catMap.get(b.category)!.plannedMinor += v;
      dayPlanned += v;
    }
    for (const a of day.activities) {
      if (a.costMinor != null) {
        const v = convert(a.costMinor, a.currency ?? quote.displayCurrency, quote, state);
        catMap.get('activities')!.plannedMinor += v;
        dayPlanned += v;
      }
    }
    for (const link of day.linkedBookings) {
      const v = convert(link.amountMinor, link.currency, quote, state);
      catMap.get('activities')!.actualMinor += v;
      dayActual += v;
    }
    byDay.push({ dayId: day._id, plannedMinor: dayPlanned, actualMinor: dayActual });
  }

  // Intercity transport: grand total only, never a category or day subtotal.
  const transportMinor = transportCosts.reduce(
    (sum, t) => sum + convert(t.amountMinor, t.currency, quote, state),
    0,
  );
  const plannedTotal = byCategory.reduce((s, c) => s + c.plannedMinor, 0);
  const actualTotal = byCategory.reduce((s, c) => s + c.actualMinor, 0);

  return {
    byCategory,
    byDay,
    transportMinor,
    grandTotalMinor: plannedTotal + actualTotal + transportMinor,
    displayCurrency: quote.displayCurrency,
    rateDate: quote.rateDate,
    conversionAvailable: state.available,
  };
}
