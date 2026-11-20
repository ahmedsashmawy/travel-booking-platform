import { MAX_STAY_NIGHTS } from './hotel-booking.constants';
import { HotelFailure } from './hotel-failure';
import { isCalendarDate } from '../modules/hotels/date-ranges';
import { expandNights } from './inventory/nights';

/**
 * HTL-11, HTL-15, HTL-18: check-out after check-in, and check-in not in the past
 * in the hotel's zone. `today` is `TimezoneService.dateInZone(now, hotel.timeZone)`, so search across
 * several hotels applies it per hotel. Returns the stay's nights so callers do
 * not expand them twice.
 */
export function assertStayDates(checkIn: string, checkOut: string, today: string): string[] {
  if (!isCalendarDate(checkIn)) throw HotelFailure.validation('checkIn', 'must be a YYYY-MM-DD calendar date');
  if (!isCalendarDate(checkOut)) throw HotelFailure.validation('checkOut', 'must be a YYYY-MM-DD calendar date');
  if (checkOut <= checkIn) throw HotelFailure.validation('checkOut', 'must be after checkIn');
  if (checkIn < today) throw HotelFailure.validation('checkIn', 'cannot be in the past');
  const nights = expandNights(checkIn, checkOut);
  if (nights.length > MAX_STAY_NIGHTS) {
    throw HotelFailure.validation('checkOut', `stay cannot exceed ${MAX_STAY_NIGHTS} nights`);
  }
  return nights;
}
