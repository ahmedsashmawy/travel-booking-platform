/**
 * Constants of the hotel booking lane. Booking statuses and their transitions
 * are not here: they are GEN-11's, in `common/enums/booking-status`.
 */
import type { BookingStatus } from '../common/enums/booking-status';

export const ROOM_NIGHT_STATES = ['held', 'booked'] as const;
export type RoomNightState = (typeof ROOM_NIGHT_STATES)[number];

/** HTL-18: a hold lasts ten minutes. */
export const HOLD_MINUTES = 10;
export const HOLD_MS = HOLD_MINUTES * 60 * 1000;

/** Upper bound on stay length so availability expansion stays bounded. */
export const MAX_STAY_NIGHTS = 92;

/** HTL-20 groups, as `PLAN.md` 6 defines them for every booking list. */
export const BOOKING_GROUPS = ['upcoming', 'past', 'cancelled'] as const;
export type BookingGroup = (typeof BOOKING_GROUPS)[number];

export const STATUSES_BY_GROUP: Record<BookingGroup, BookingStatus[]> = {
  upcoming: ['confirmed', 'pending_payment'],
  past: ['completed', 'expired'],
  cancelled: ['cancelled'],
};

/** HTL-16: children are 0-17; 18 and over is an adult. */
export const CHILD_MAX_AGE = 17;

/** HTL-23 and HTL-26 limits (`data-model.md` 14). */
export const REVIEW_COMMENT_MAX = 1000;
export const REVIEW_REPLY_MAX = 500;
export const RATING_MIN = 1;
export const RATING_MAX = 5;
