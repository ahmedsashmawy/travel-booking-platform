/**
 * Unit tests from docs/plan/P8.md §6:
 * city grouping, dayDate derivation, reorder renumbering, budget total
 * composition, and conversion at the per-currency exponent (the JPY x100 bug).
 */

import { convertMinorUnits, exponentOf } from '../../modules/reference/currency.math';
import { addCalendarDays, groupByCity, recalculate, type RateQuote } from './recalculate';
import type { ComputedDay, ItineraryDoc } from '../itinerary.types';

const USD: RateQuote = {
  displayCurrency: 'USD',
  rates: { USD: 1 },
  available: true,
  rateDate: '2026-11-17',
};

function day(order: number, cityId: string, overrides: Partial<ItineraryDoc['days'][number]> = {}) {
  return {
    _id: `day${order}`,
    order,
    cityId,
    activities: [],
    budgets: [],
    linkedBookings: [],
    ...overrides,
  } as ItineraryDoc['days'][number];
}

function itinerary(
  days: ItineraryDoc['days'],
  transportCosts: ItineraryDoc['transportCosts'] = [],
): ItineraryDoc {
  return {
    userId: '507f1f77bcf86cd799439011',
    title: 'Trip',
    countries: ['JP', 'EG'],
    startDate: '2026-12-01',
    visibility: 'private',
    version: 1,
    days,
    transportCosts,
    isHidden: false,
  };
}

describe('addCalendarDays', () => {
  it('derives a date with no time zone across a month boundary', () => {
    expect(addCalendarDays('2026-12-30', 2)).toBe('2027-01-01');
    expect(addCalendarDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('groupByCity', () => {
  it('groups only consecutive same-city days', () => {
    const days = [
      { ...day(1, 'cairo'), dayDate: '2026-12-01' },
      { ...day(2, 'cairo'), dayDate: '2026-12-02' },
      { ...day(3, 'dubai'), dayDate: '2026-12-03' },
      { ...day(4, 'cairo'), dayDate: '2026-12-04' },
    ] as ComputedDay[];
    const groups = groupByCity(days);
    expect(groups.map((g) => [g.cityId, g.days.length])).toEqual([
      ['cairo', 2],
      ['dubai', 1],
      ['cairo', 1],
    ]);
  });
});

describe('recalculate', () => {
  it('derives dayDate = startDate + (order - 1) and renumbers after a delete', () => {
    const result = recalculate(
      itinerary([day(1, 'cairo'), day(2, 'cairo'), day(3, 'dubai')]),
      USD,
    );
    expect(result.days.map((d) => d.dayDate)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ]);
    expect(result.days.map((d) => d.order)).toEqual([1, 2, 3]);
  });

  it('groups consecutive same-city days by groupIndex with a date span and day ids', () => {
    const result = recalculate(
      itinerary([day(1, 'cairo'), day(2, 'cairo'), day(3, 'dubai')]),
      USD,
    );
    expect(result.cityGroups).toHaveLength(2);
    expect(result.cityGroups[0]).toMatchObject({
      groupIndex: 0,
      cityId: 'cairo',
      dayCount: 2,
      fromDate: '2026-12-01',
      toDate: '2026-12-02',
      dayIds: ['day1', 'day2'],
    });
    expect(result.cityGroups[1]).toMatchObject({
      groupIndex: 1,
      cityId: 'dubai',
      dayCount: 1,
      fromDate: '2026-12-03',
      toDate: '2026-12-03',
    });
  });

  it('keeps a city group subtotal per currency, unconverted', () => {
    const quote: RateQuote = {
      displayCurrency: 'USD',
      rates: { USD: 1, JPY: 149.25 },
      available: true,
      rateDate: '2026-11-17',
    };
    const result = recalculate(
      itinerary([
        day(1, 'tokyo', {
          budgets: [
            { _id: 'b1', category: 'food', amountMinor: 1500, currency: 'JPY' },
            { _id: 'b2', category: 'accommodation', amountMinor: 1200, currency: 'USD' },
          ],
          activities: [
            {
              _id: 'a1',
              name: 'Museum',
              description: '',
              costMinor: 800,
              currency: 'JPY',
              images: [],
            },
          ],
        }),
        day(2, 'tokyo', {
          budgets: [{ _id: 'b3', category: 'food', amountMinor: 300, currency: 'JPY' }],
        }),
      ]),
      quote,
    );
    // 1500 + 800 + 300 JPY and 1200 USD, each in its own minor units:
    // the display currency never appears here, so nothing is converted.
    expect(result.cityGroups[0].subtotalByCurrency).toEqual({ JPY: 2600, USD: 1200 });
    expect(result.cityGroups[0].subtotalByCurrency).not.toHaveProperty('EUR');
  });

  it('rejects a non-contiguous order instead of silently resorting', () => {
    expect(() => recalculate(itinerary([day(2, 'cairo')]), USD)).toThrow(
      'DAY_ORDER_NOT_CONTIGUOUS',
    );
  });

  it('folds activity costs into Activities and counts transport only in the grand total', () => {
    const result = recalculate(
      itinerary(
        [
          day(1, 'cairo', {
            budgets: [{ _id: 'b1', category: 'food', amountMinor: 1000, currency: 'USD' }],
            activities: [
              {
                _id: 'a1',
                name: 'Museum',
                description: '',
                costMinor: 500,
                currency: 'USD',
                images: [],
              },
            ],
          }),
        ],
        [
          {
            _id: 't1',
            mode: 'train',
            fromCityId: 'cairo',
            toCityId: 'dubai',
            amountMinor: 2000,
            currency: 'USD',
            dayId: 'day1',
          },
        ],
      ),
      USD,
    );
    const food = result.totals.byCategory.find((c) => c.category === 'food')!;
    const activities = result.totals.byCategory.find((c) => c.category === 'activities')!;
    expect(food.plannedMinor).toBe(1000);
    expect(activities.plannedMinor).toBe(500);
    // No category carries the 2000 transport amount.
    expect(result.totals.byCategory.reduce((s, c) => s + c.plannedMinor + c.actualMinor, 0)).toBe(
      1500,
    );
    expect(result.totals.transportMinor).toBe(2000);
    expect(result.totals.grandTotalMinor).toBe(3500);
  });

  it('rejects a day count above 60', () => {
    const days = Array.from({ length: 61 }, (_, i) => day(i + 1, 'cairo'));
    expect(() => recalculate(itinerary(days), USD)).toThrow('ITINERARY_TOO_MANY_DAYS');
  });
});

describe('per-currency exponent (ITN-18, the JPY x100 bug)', () => {
  it('uses 0 decimals for JPY and 2 for USD', () => {
    expect(exponentOf('JPY')).toBe(0);
    expect(exponentOf('USD')).toBe(2);
  });

  it('converts a JPY amount without the x100 error', () => {
    // 1500 JPY (0 decimals) at 0.0067 USD per JPY => 10.05 USD => 1005 minor.
    expect(convertMinorUnits(1500, 'JPY', 'USD', 0.0067)).toBe(1005);
  });

  it('converts a JPY budget entry in the aggregate view', () => {
    const quote: RateQuote = {
      displayCurrency: 'USD',
      rates: { USD: 1, JPY: 149.25 }, // units per 1 USD
      available: true,
      rateDate: '2026-11-17',
    };
    const result = recalculate(
      itinerary([
        day(1, 'tokyo', {
          budgets: [{ _id: 'b1', category: 'food', amountMinor: 1500, currency: 'JPY' }],
        }),
      ]),
      quote,
    );
    expect(result.totals.byCategory.find((c) => c.category === 'food')!.plannedMinor).toBe(1005);
    expect(result.totals.rateDate).toBe('2026-11-17');
    expect(result.totals.conversionAvailable).toBe(true);
  });

  it('passes the amount through and flags unavailable when there is no rate', () => {
    const quote: RateQuote = {
      displayCurrency: 'EUR',
      rates: {},
      available: false,
    };
    const result = recalculate(
      itinerary([
        day(1, 'cairo', {
          budgets: [{ _id: 'b1', category: 'food', amountMinor: 1000, currency: 'USD' }],
        }),
      ]),
      quote,
    );
    expect(result.totals.byCategory.find((c) => c.category === 'food')!.plannedMinor).toBe(1000);
    expect(result.totals.conversionAvailable).toBe(false);
    expect(result.totals.rateDate).toBeUndefined();
  });
});
