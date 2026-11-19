/** The only third behaviour: a country with no airport in the seeded data. Documented in api-conventions.md. */
export const FALLBACK_TIME_ZONE = 'UTC';

interface AirportZone {
  _id: string;
  timeZone: string;
}

/**
 * HTL-02 / GEN-06: a hotel's IANA zone comes from the reference data, never from the
 * client (PLAN.md 5):
 *
 *  1. an airport in the same city,
 *  2. otherwise any airport in the same country,
 *  3. otherwise UTC.
 *
 * Within each step the airport with the lowest IATA code wins, so the answer is
 * stable across re-seeds. The known limit is a country that spans several zones
 * (the United States, say): a hotel in a city with no airport takes the zone of the
 * lowest-coded airport in the country, which can be off by hours. The hotel record
 * carries the zone it was given, and the booking lane reads it from there.
 */
export function pickHotelTimeZone(
  cityAirports: readonly AirportZone[],
  countryAirports: readonly AirportZone[],
): string {
  const lowest = (airports: readonly AirportZone[]): AirportZone | undefined =>
    [...airports].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))[0];

  return lowest(cityAirports)?.timeZone ?? lowest(countryAirports)?.timeZone ?? FALLBACK_TIME_ZONE;
}
