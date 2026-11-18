/**
 * Enum literals for the itinerary aggregate, from docs/design/data-model.md §20.
 * Enum values are snake_case on the wire (docs/api-conventions.md §4).
 */

export const VISIBILITIES = ['private', 'public'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const BUDGET_CATEGORIES = [
  'food',
  'accommodation',
  'in_city_transport',
  'activities',
] as const;
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];

export const BOOKING_TYPES = ['flight', 'hotel'] as const;
export type LinkedBookingType = (typeof BOOKING_TYPES)[number];
