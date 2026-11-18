import type { BudgetCategory, LinkedBookingType, Visibility } from './itinerary.enums';

export type { BudgetCategory, LinkedBookingType, Visibility };

/**
 * Types for the itinerary aggregate and its computed (never-stored) view.
 * docs/design/itineraries.md §1-3.
 */

export interface Activity {
  _id: string;
  name: string;
  description: string;
  time?: string; // HH:mm
  costMinor?: number;
  currency?: string; // supported code
  images: string[];
}

export interface BudgetEntry {
  _id: string;
  category: BudgetCategory;
  amountMinor: number; // >= 0
  currency: string; // supported code
}

export interface LinkedBooking {
  _id: string;
  bookingType: LinkedBookingType;
  bookingId: string;
  amountMinor: number;
  currency: string;
}

export interface ItineraryDay {
  _id: string;
  order: number; // 1-based, contiguous
  cityId: string; // from Cities.csv
  notes?: string;
  activities: Activity[];
  budgets: BudgetEntry[];
  linkedBookings: LinkedBooking[];
}

export interface TransportCost {
  _id: string;
  mode: string; // 1-50 chars, trimmed
  fromCityId: string;
  toCityId: string;
  amountMinor: number; // >= 0
  currency: string;
  dayId: string;
}

/** The persisted document shape (fields only; Mongoose adds timestamps). */
export interface ItineraryDoc {
  _id?: string;
  userId: string;
  title: string;
  countries: string[];
  startDate: string; // YYYY-MM-DD
  visibility: Visibility;
  version: number;
  days: ItineraryDay[];
  transportCosts: TransportCost[];
  sourceItineraryId?: string;
  sourceAuthorId?: string;
  isHidden: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

/* ---- Computed view: derived on read, never stored ---- */

export interface ComputedDay extends ItineraryDay {
  dayDate: string; // startDate + (order - 1)
}

/**
 * ITN-09 — a maximal run of consecutive days sharing a city.
 * Shape fixed by PLAN.md §7 (as of 18/11): `cityGroups` on every itinerary read,
 * indexed by `?groupIndex=` in ITN-25. `subtotalByCurrency` is not converted:
 * one key per currency present in the run, in that currency's minor units.
 */
export interface CityGroup {
  groupIndex: number;
  cityId: string;
  fromDate: string; // first day's dayDate
  toDate: string; // last day's dayDate; check-out is toDate + 1
  dayCount: number;
  dayIds: string[];
  subtotalByCurrency: Record<string, number>;
}

export interface CategoryTotal {
  category: BudgetCategory;
  plannedMinor: number;
  actualMinor: number;
}

export interface BudgetTotals {
  byCategory: CategoryTotal[];
  byDay: Array<{ dayId: string; plannedMinor: number; actualMinor: number }>;
  /** Intercity transport (ITN-16): counted in the grand total only, never a category. */
  transportMinor: number;
  grandTotalMinor: number;
  displayCurrency: string;
  rateDate?: string;
  conversionAvailable: boolean;
}

export interface ComputedItinerary extends ItineraryDoc {
  days: ComputedDay[];
  cityGroups: CityGroup[];
  totals: BudgetTotals;
}
