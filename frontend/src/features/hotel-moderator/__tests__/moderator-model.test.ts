import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/lib/api/types';
import type { HotelView } from '@/features/hotels/hotel-types';
import {
  addDaysIso,
  describeNight,
  describeRange,
  describeRoomError,
  duplicateTierIndexes,
  minorToInput,
  parseGridRange,
  parsePageParam,
  policiesDefaults,
  rangesOverlap,
  toCreateRoomBody,
  toPoliciesBody,
  toUpdateHotelBody,
  toUpdateRoomBody,
  profileDefaults,
} from '../moderator-model';

const HOTEL: HotelView = {
  id: 'h1',
  name: 'Nile View Hotel',
  address: '12 Corniche El Nil',
  cityId: 'cairo',
  countryCode: 'EG',
  timeZone: 'Africa/Cairo',
  description: 'River rooms.',
  photos: [],
  starClass: 4,
  amenities: ['Wi-Fi', 'Pool'],
  checkInTime: '14:00',
  checkOutTime: '12:00',
  isActive: true,
  ratingAvg: 0,
  ratingCount: 0,
  cancellationTiers: [
    { daysBefore: 7, refundPercent: 50 },
    { daysBefore: 14, refundPercent: 100 },
  ],
  policyVersion: 3,
};

describe('parseGridRange', () => {
  const today = '2026-12-10';

  it('defaults to today plus 14 nights', () => {
    expect(parseGridRange({}, today)).toEqual({ from: '2026-12-10', to: '2026-12-24' });
  });

  it('keeps a valid range', () => {
    expect(parseGridRange({ from: '2026-12-20', to: '2027-01-05' }, today)).toEqual({
      from: '2026-12-20',
      to: '2027-01-05',
    });
  });

  it.each([
    [{ from: '2026-12-20' }, 'both'],
    [{ from: '2027-02-30', to: '2027-03-02' }, 'not valid calendar dates'],
    [{ from: '2026-12-20', to: '2026-12-20' }, 'after the start'],
    [{ from: '2026-12-01', to: '2027-03-10' }, 'at most 92'],
  ])('falls back with a notice for %o', (params, issue) => {
    const range = parseGridRange(params, today);
    expect(range.from).toBe(today);
    expect(range.to).toBe('2026-12-24');
    expect(range.issue).toContain(issue);
  });
});

describe('date helpers', () => {
  it('adds days across a month end', () => {
    expect(addDaysIso('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('treats [from, to) ranges as half open', () => {
    expect(rangesOverlap({ from: '2026-12-01', to: '2026-12-05' }, { from: '2026-12-05', to: '2026-12-09' })).toBe(
      false,
    );
    expect(rangesOverlap({ from: '2026-12-01', to: '2026-12-06' }, { from: '2026-12-05', to: '2026-12-09' })).toBe(
      true,
    );
  });

  it('describes the last night as the day before `to`', () => {
    expect(describeRange({ from: '2026-12-01', to: '2026-12-05' })).toBe(
      'Dec 1, 2026 – night of Dec 4, 2026 (4 nights)',
    );
    expect(describeRange({ from: '2026-12-01', to: '2026-12-02' })).toBe('night of Dec 1, 2026 (1 night)');
  });

  it('reads page numbers defensively', () => {
    expect(parsePageParam('3')).toBe(3);
    expect(parsePageParam(['2', '5'])).toBe(2);
    expect(parsePageParam('0')).toBe(1);
    expect(parsePageParam('abc')).toBe(1);
    expect(parsePageParam(undefined)).toBe(1);
  });
});

describe('describeNight', () => {
  it('labels each HTL-08 status with text, not just colour', () => {
    expect(describeNight({ date: '2026-12-10', status: 'available' }).label).toBe('Available');
    expect(describeNight({ date: '2026-12-10', status: 'booked', reference: 'HTL-7Q2K9M' }).label).toBe(
      'Booked · HTL-7Q2K9M',
    );
    expect(describeNight({ date: '2026-12-10', status: 'booked', held: true }).tone).toBe('held');
    const blocked = describeNight({ date: '2026-12-10', status: 'blocked', reason: 'outside_availability' });
    expect(blocked.label).toBe('Blocked');
    expect(blocked.description).toContain('outside availability');
  });
});

describe('toUpdateHotelBody', () => {
  it('sends nothing when nothing changed', () => {
    expect(toUpdateHotelBody(HOTEL, profileDefaults(HOTEL))).toEqual({});
  });

  it('sends only changed fields and keeps city and country together', () => {
    const values = {
      ...profileDefaults(HOTEL),
      name: ' Nile View ',
      cityId: 'alexandria',
      amenities: 'Wi-Fi, Pool, Spa',
    };
    expect(toUpdateHotelBody(HOTEL, values)).toEqual({
      name: 'Nile View',
      cityId: 'alexandria',
      countryCode: 'EG',
      amenities: ['Wi-Fi', 'Pool', 'Spa'],
    });
  });

  it('can clear the description', () => {
    expect(toUpdateHotelBody(HOTEL, { ...profileDefaults(HOTEL), description: '   ' })).toEqual({ description: '' });
  });
});

describe('policies', () => {
  it('loads tiers largest threshold first and sends them as numbers', () => {
    const defaults = policiesDefaults(HOTEL);
    expect(defaults.cancellationTiers.map((tier) => tier.daysBefore)).toEqual(['14', '7']);
    expect(
      toPoliciesBody({
        ...defaults,
        cancellationTiers: [{ daysBefore: '0', refundPercent: '0' }, ...defaults.cancellationTiers],
      }),
    ).toEqual({
      checkInTime: '14:00',
      checkOutTime: '12:00',
      cancellationTiers: [
        { daysBefore: 14, refundPercent: 100 },
        { daysBefore: 7, refundPercent: 50 },
        { daysBefore: 0, refundPercent: 0 },
      ],
    });
  });

  it('finds repeated thresholds', () => {
    expect(
      duplicateTierIndexes([
        { daysBefore: '7', refundPercent: '50' },
        { daysBefore: '14', refundPercent: '100' },
        { daysBefore: '7', refundPercent: '20' },
      ]),
    ).toEqual([2]);
  });
});

describe('room bodies', () => {
  const room = { type: 'Deluxe', beds: 2, maxOccupancy: 3, pricePerNightMinor: 120_000 };

  it('converts the price with the currency exponent', () => {
    expect(minorToInput(120_000)).toBe('1200.00');
    expect(
      toCreateRoomBody({ roomNumber: ' 101 ', type: ' Deluxe ', beds: '2', maxOccupancy: '3', price: '1200.50' }),
    ).toEqual({ roomNumber: '101', type: 'Deluxe', beds: 2, maxOccupancy: 3, pricePerNightMinor: 120_050 });
  });

  it('patches only what changed', () => {
    const values = { roomNumber: '101', type: 'Deluxe', beds: '2', maxOccupancy: '4', price: '1200.00' };
    expect(toUpdateRoomBody(room, values)).toEqual({ maxOccupancy: 4 });
    expect(toUpdateRoomBody(room, { ...values, maxOccupancy: '3' })).toEqual({});
  });
});

describe('describeRoomError', () => {
  it('lists the reserved nights of a 409 ROOM_UNAVAILABLE', () => {
    const error = new ApiRequestError({
      statusCode: 409,
      error: 'ROOM_UNAVAILABLE',
      message: 'Room 101 cannot block nights that are reserved.',
      details: [
        {
          roomId: 'r1',
          nights: [
            { date: '2026-12-20', held: false, reference: 'HTL-AAA111' },
            { date: '2026-12-21', held: true },
          ],
        },
      ],
    });
    expect(describeRoomError(error, 'fallback')).toBe(
      'Room 101 cannot block nights that are reserved. Reserved: 2026-12-20 (HTL-AAA111), 2026-12-21 (held).',
    );
  });

  it('keeps the delete refusal message as the backend wrote it', () => {
    const error = new ApiRequestError({
      statusCode: 409,
      error: 'ROOM_UNAVAILABLE',
      message: 'Room 101 has been reserved before and cannot be deleted. Deactivate it instead.',
      details: [{ roomId: 'r1', roomNumber: '101', issue: 'has been reserved' }],
    });
    expect(describeRoomError(error, 'fallback')).toBe(
      'Room 101 has been reserved before and cannot be deleted. Deactivate it instead.',
    );
  });
});
