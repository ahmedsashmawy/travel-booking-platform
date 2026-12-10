import { ApiRequestError, type PageMeta } from '@/lib/api/types';
import { currencyExponent, toMinorUnits } from '@/lib/format/money';
import { MAX_STAY_NIGHTS, PLATFORM_CURRENCY, isCalendarDate, nightsBetween } from '@/features/hotels/hotel-format';
import type { BlockedRange, CancellationTier, DateRange, HotelView } from '@/features/hotels/hotel-types';

/**
 * Verified shapes for the hotel moderator workspace (docs/plan-m2/P5.md §4). These
 * responses are example-only in `openapi.json`, so they mirror
 * `backend/src/modules/hotels/rooms.service.ts` and `hotels.service.ts` exactly.
 * `RoomStatusView` uses `roomId`; `RoomView` (POST/PATCH rooms) uses `id`.
 */

export type RoomNightStatus = 'available' | 'booked' | 'blocked';

export interface RoomNightView {
  date: string;
  status: RoomNightStatus;
  /** `booked`: the reservation reference; absent while the booking is only a hold. */
  reference?: string;
  /** `booked`: true while the night is held for an unpaid booking (Pending Payment). */
  held?: boolean;
  /** `blocked`: `deactivated`, `outside_availability`, or the moderator's own reason. */
  reason?: string;
}

export interface RoomStatusView {
  roomId: string;
  roomNumber: string;
  type: string;
  beds: number;
  maxOccupancy: number;
  pricePerNightMinor: number;
  isActive: boolean;
  everReserved: boolean;
  availability: DateRange[];
  blocked: BlockedRange[];
  status: RoomNightStatus;
  reason?: string;
  references: string[];
  nights: RoomNightView[];
}

export interface RoomStatusPage {
  data: RoomStatusView[];
  meta: PageMeta & { from: string; to: string; nights: number };
}

/** `POST /api/hotels/:id/images` returns the stored media row and the hotel's photo list. */
export interface HotelImageUploadResult {
  image: {
    _id: string;
    url: string;
    mime?: string;
    sizeBytes?: number;
    createdAt?: string;
  };
  photos: string[];
}

export interface HotelPoliciesView {
  checkInTime: string;
  checkOutTime: string;
  cancellationTiers: CancellationTier[];
  policyVersion: number;
}

export function isHotelImageUploadResult(value: unknown): value is HotelImageUploadResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<HotelImageUploadResult>;
  return (
    Boolean(candidate.image) &&
    typeof candidate.image?._id === 'string' &&
    typeof candidate.image?.url === 'string' &&
    Array.isArray(candidate.photos)
  );
}

/* ------------------------------------------------------------------ dates */

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_GRID_NIGHTS = 14;

export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function addDaysIso(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Grid column header: `12-24` plus a short weekday for screen readers and tooltips. */
export function shortDateLabel(isoDate: string): string {
  return isoDate.slice(5);
}

export function weekdayLabel(isoDate: string): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T00:00:00Z`));
}

/** `2026-12-24` -> `Dec 24, 2026`, read as a calendar date (no time-zone shift). */
export function formatCalendarDate(isoDate: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T00:00:00Z`));
}

/** `[from, to)` in words: the last night is the day before `to`. */
export function describeRange(range: DateRange): string {
  const nights = nightsBetween(range.from, range.to);
  const lastNight = addDaysIso(range.to, -1);
  const span =
    nights <= 1
      ? `night of ${formatCalendarDate(range.from)}`
      : `${formatCalendarDate(range.from)} – night of ${formatCalendarDate(lastNight)}`;
  return `${span} (${nights} ${nights === 1 ? 'night' : 'nights'})`;
}

export interface GridRange {
  from: string;
  to: string;
  /** Why the requested range was replaced by the default one. */
  issue?: string;
}

function firstValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * HTL-08 `?from=&to=` for the occupancy grid. Both dates must be real calendar days,
 * `to` after `from` and at most 92 nights apart (the backend's cap); anything else
 * falls back to today + 14 nights with a notice.
 */
export function parseGridRange(
  params: Record<string, string | string[] | undefined>,
  today: string = todayIso(),
): GridRange {
  const fallback = { from: today, to: addDaysIso(today, DEFAULT_GRID_NIGHTS) };
  const from = firstValue(params.from);
  const to = firstValue(params.to);
  if (!from && !to) return fallback;
  if (!from || !to) return { ...fallback, issue: 'Choose both a start date and an end date.' };
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    return {
      ...fallback,
      issue: 'The dates in the address bar are not valid calendar dates.',
    };
  }
  const nights = nightsBetween(from, to);
  if (nights < 1) return { ...fallback, issue: 'The end date must be after the start date.' };
  if (nights > MAX_STAY_NIGHTS) {
    return {
      ...fallback,
      issue: `The grid can show at most ${MAX_STAY_NIGHTS} nights at a time.`,
    };
  }
  return { from, to };
}

export function parsePageParam(value: string | string[] | undefined): number {
  const raw = firstValue(value);
  if (!raw || !/^\d+$/.test(raw)) return 1;
  const page = Number(raw);
  return page >= 1 && page <= 10_000 ? page : 1;
}

/** Overlap of two `[from, to)` ranges (touching ends do not overlap). */
export function rangesOverlap(a: DateRange, b: DateRange): boolean {
  return a.from < b.to && b.from < a.to;
}

/* --------------------------------------------------------------- grid cells */

export type NightTone = 'available' | 'booked' | 'held' | 'blocked';

export interface NightCell {
  tone: NightTone;
  /** Visible text in the cell. */
  label: string;
  /** Full sentence for screen readers and the tooltip. */
  description: string;
}

const BLOCK_REASONS: Record<string, string> = {
  deactivated: 'room deactivated',
  outside_availability: 'outside availability',
  blocked: 'blocked',
};

export function describeBlockReason(reason: string | undefined): string {
  if (!reason) return 'blocked';
  return BLOCK_REASONS[reason] ?? reason;
}

/** HTL-08: Available, Booked · REF, Held, or Blocked, with the reason for a block. */
export function describeNight(night: RoomNightView): NightCell {
  if (night.status === 'booked') {
    if (night.held || !night.reference) {
      return {
        tone: 'held',
        label: 'Held',
        description: `${night.date}: held for a booking awaiting payment`,
      };
    }
    return {
      tone: 'booked',
      label: `Booked · ${night.reference}`,
      description: `${night.date}: booked, reservation ${night.reference}`,
    };
  }
  if (night.status === 'blocked') {
    const reason = describeBlockReason(night.reason);
    return {
      tone: 'blocked',
      label: 'Blocked',
      description: `${night.date}: blocked (${reason})`,
    };
  }
  return {
    tone: 'available',
    label: 'Available',
    description: `${night.date}: available`,
  };
}

/* ------------------------------------------------------------ profile body */

export const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_AMENITIES = 30;
export const MAX_AMENITY_LENGTH = 50;

/** Comma or new-line separated, trimmed, de-duplicated case-insensitively. */
export function parseAmenityList(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const item = part.trim();
    if (!item || seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    result.push(item);
  }
  return result;
}

export interface HotelProfileValues {
  name: string;
  address: string;
  countryCode: string;
  cityId: string;
  description: string;
  starClass: string;
  amenities: string;
}

export function profileDefaults(hotel: HotelView): HotelProfileValues {
  return {
    name: hotel.name,
    address: hotel.address,
    countryCode: hotel.countryCode,
    cityId: hotel.cityId,
    description: hotel.description ?? '',
    starClass: String(hotel.starClass),
    amenities: hotel.amenities.join(', '),
  };
}

export type UpdateHotelBody = Partial<{
  name: string;
  address: string;
  cityId: string;
  countryCode: string;
  description: string;
  starClass: number;
  amenities: string[];
}>;

/**
 * `PATCH /api/hotels/:id` with only the fields that changed (the DTO rejects `{}`).
 * City and country always travel together, so the backend re-checks the pair.
 */
export function toUpdateHotelBody(hotel: HotelView, values: HotelProfileValues): UpdateHotelBody {
  const body: UpdateHotelBody = {};
  const name = values.name.trim();
  const address = values.address.trim();
  const description = values.description.trim();
  const amenities = parseAmenityList(values.amenities);
  const starClass = Number(values.starClass);

  if (name !== hotel.name) body.name = name;
  if (address !== hotel.address) body.address = address;
  if (values.cityId !== hotel.cityId || values.countryCode !== hotel.countryCode) {
    body.cityId = values.cityId;
    body.countryCode = values.countryCode;
  }
  if (description !== (hotel.description ?? '')) body.description = description;
  if (starClass !== hotel.starClass) body.starClass = starClass;
  if (amenities.join('\u0000') !== hotel.amenities.join('\u0000')) body.amenities = amenities;
  return body;
}

/* ----------------------------------------------------------- policies body */

export interface TierValues {
  daysBefore: string;
  refundPercent: string;
}

export interface PoliciesValues {
  checkInTime: string;
  checkOutTime: string;
  cancellationTiers: TierValues[];
}

export function policiesDefaults(
  hotel: Pick<HotelView, 'checkInTime' | 'checkOutTime' | 'cancellationTiers'>,
): PoliciesValues {
  return {
    checkInTime: hotel.checkInTime ?? '',
    checkOutTime: hotel.checkOutTime ?? '',
    cancellationTiers: [...hotel.cancellationTiers]
      .sort((a, b) => b.daysBefore - a.daysBefore)
      .map((tier) => ({
        daysBefore: String(tier.daysBefore),
        refundPercent: String(tier.refundPercent),
      })),
  };
}

/** `PUT /api/hotels/:id/policies`: the full replacement, tiers sorted by threshold. */
export function toPoliciesBody(values: PoliciesValues): {
  checkInTime: string;
  checkOutTime: string;
  cancellationTiers: CancellationTier[];
} {
  return {
    checkInTime: values.checkInTime,
    checkOutTime: values.checkOutTime,
    cancellationTiers: values.cancellationTiers
      .map((tier) => ({
        daysBefore: Number(tier.daysBefore),
        refundPercent: Number(tier.refundPercent),
      }))
      .sort((a, b) => b.daysBefore - a.daysBefore),
  };
}

/** Indexes of tiers whose `daysBefore` repeats an earlier tier's (HTL-10 uniqueness). */
export function duplicateTierIndexes(tiers: readonly TierValues[]): number[] {
  const seen = new Set<string>();
  const duplicates: number[] = [];
  tiers.forEach((tier, index) => {
    const key = tier.daysBefore.trim();
    if (!key) return;
    if (seen.has(key)) duplicates.push(index);
    seen.add(key);
  });
  return duplicates;
}

/* -------------------------------------------------------------- room body */

export interface RoomFormValues {
  roomNumber: string;
  type: string;
  beds: string;
  maxOccupancy: string;
  price: string;
}

export function priceInputStep(currency: string = PLATFORM_CURRENCY): string {
  const exponent = currencyExponent(currency);
  return exponent === 0 ? '1' : `0.${'0'.repeat(exponent - 1)}1`;
}

/** Minor units back to the decimal text a price input shows (no `/ 100` literals). */
export function minorToInput(amountMinor: number, currency: string = PLATFORM_CURRENCY): string {
  const exponent = currencyExponent(currency);
  return (amountMinor / 10 ** exponent).toFixed(exponent);
}

export function priceToMinor(price: string, currency: string = PLATFORM_CURRENCY): number {
  return toMinorUnits(Number(price), currency);
}

export interface CreateRoomBody {
  roomNumber: string;
  type: string;
  beds: number;
  maxOccupancy: number;
  pricePerNightMinor: number;
}

export function toCreateRoomBody(values: RoomFormValues): CreateRoomBody {
  return {
    roomNumber: values.roomNumber.trim(),
    type: values.type.trim(),
    beds: Number(values.beds),
    maxOccupancy: Number(values.maxOccupancy),
    pricePerNightMinor: priceToMinor(values.price),
  };
}

export type UpdateRoomBody = Partial<Omit<CreateRoomBody, 'roomNumber'>> & {
  isActive?: boolean;
};

/** `PATCH /api/hotels/:id/rooms/:roomId` with only the changed fields (never `{}`). */
export function toUpdateRoomBody(
  room: Pick<RoomStatusView, 'type' | 'beds' | 'maxOccupancy' | 'pricePerNightMinor'>,
  values: RoomFormValues,
): UpdateRoomBody {
  const next = toCreateRoomBody(values);
  const body: UpdateRoomBody = {};
  if (next.type !== room.type) body.type = next.type;
  if (next.beds !== room.beds) body.beds = next.beds;
  if (next.maxOccupancy !== room.maxOccupancy) body.maxOccupancy = next.maxOccupancy;
  if (next.pricePerNightMinor !== room.pricePerNightMinor) body.pricePerNightMinor = next.pricePerNightMinor;
  return body;
}

/* ----------------------------------------------------------------- errors */

export interface ConflictNight {
  date: string;
  held?: boolean;
  reference?: string;
}

/** The nights named by a 409 `ROOM_UNAVAILABLE` (block, deactivate, shrink a window). */
export function conflictNights(error: unknown): ConflictNight[] {
  if (!(error instanceof ApiRequestError)) return [];
  return error.details.flatMap((detail) => {
    const nights = (detail as { nights?: unknown }).nights;
    if (!Array.isArray(nights)) return [];
    return nights.filter(
      (night): night is ConflictNight => Boolean(night) && typeof (night as ConflictNight).date === 'string',
    );
  });
}

/** One sentence a moderator can act on, for a toast or an inline alert. */
export function describeRoomError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiRequestError)) {
    return error instanceof Error && error.message ? error.message : fallback;
  }
  if (error.code === 'ROOM_UNAVAILABLE') {
    const nights = conflictNights(error);
    if (nights.length === 0) return error.message;
    const listed = nights
      .slice(0, 5)
      .map((night) => `${night.date}${night.reference ? ` (${night.reference})` : night.held ? ' (held)' : ''}`)
      .join(', ');
    const more = nights.length > 5 ? ` and ${nights.length - 5} more` : '';
    return `${error.message} Reserved: ${listed}${more}.`;
  }
  if (error.code === 'FORBIDDEN') {
    return 'Your account is not assigned to this hotel any more. Ask an admin to check your hotel assignment.';
  }
  if (error.code === 'NOT_FOUND') {
    return 'That room no longer exists. The list has been refreshed.';
  }
  return error.message || fallback;
}
