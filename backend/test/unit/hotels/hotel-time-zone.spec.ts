import { FALLBACK_TIME_ZONE, pickHotelTimeZone } from '../../../src/modules/hotels/hotel-time-zone';

describe('hotel time zone derivation (HTL-02, GEN-06)', () => {
  const cairo = { _id: 'CAI', timeZone: 'Africa/Cairo' };
  const hurghada = { _id: 'HRG', timeZone: 'Africa/Cairo' };
  const jfk = { _id: 'JFK', timeZone: 'America/New_York' };
  const lax = { _id: 'LAX', timeZone: 'America/Los_Angeles' };

  it('1: an airport in the same city wins', () => {
    expect(pickHotelTimeZone([jfk], [cairo, jfk, lax])).toBe('America/New_York');
  });

  it('2: with no airport in the city, any airport in the same country', () => {
    expect(pickHotelTimeZone([], [cairo, hurghada])).toBe('Africa/Cairo');
  });

  it('3: with no airport in the country either, UTC', () => {
    expect(pickHotelTimeZone([], [])).toBe('UTC');
    expect(FALLBACK_TIME_ZONE).toBe('UTC');
  });

  it('is stable: the lowest IATA code decides, whatever order the database returns', () => {
    expect(pickHotelTimeZone([], [lax, jfk])).toBe('America/New_York'); // JFK < LAX
    expect(pickHotelTimeZone([], [jfk, lax])).toBe('America/New_York');
    expect(pickHotelTimeZone([lax, jfk], [])).toBe('America/New_York');
  });

  it('documents its known limit: a multi-zone country takes the lowest-coded airport, not the nearest one', () => {
    // A hotel in a Pacific-coast city with no airport row would get New York's zone from JFK < LAX.
    expect(pickHotelTimeZone([], [lax, jfk])).not.toBe('America/Los_Angeles');
  });
});
