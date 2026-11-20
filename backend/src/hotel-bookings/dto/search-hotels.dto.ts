import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, Min, ValidateIf } from 'class-validator';

import { PageQueryDto } from '../../common/pagination/pagination';
import { RATING_MAX, RATING_MIN } from '../hotel-booking.constants';
import { HOTEL_SORTS, SORT_ORDERS, type HotelSort, type SortOrder } from '../search/hotel-search';

const ISO_CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Query for the stay dates alone. Used directly by HTL-15
 * (`GET /api/hotels/:id/rooms/available`) and extended by search. Check-out
 * after check-in and check-in not in the past need the hotel's zone, so the
 * service applies them with `assertStayDates`.
 */
export class StayDatesQueryDto extends PageQueryDto {
  @ApiProperty({ description: "Calendar date in the hotel's zone; not in the past.", example: '2026-12-10' })
  @Matches(ISO_CALENDAR_DATE, { message: 'checkIn must be a YYYY-MM-DD calendar date' })
  checkIn!: string;

  @ApiProperty({ description: 'Calendar date, after checkIn (exclusive).', example: '2026-12-13' })
  @Matches(ISO_CALENDAR_DATE, { message: 'checkOut must be a YYYY-MM-DD calendar date' })
  checkOut!: string;
}

/**
 * HTL-11, HTL-12 — `GET /api/hotels/search`. Public and cookie-free.
 * City or country is required; the ids are the reference-data keys
 * (`api-conventions.md` 3: `cairo`, `EG`).
 *
 * `page` comes from the shared PageQueryDto, through StayDatesQueryDto (GEN-05).
 */
export class SearchHotelsQueryDto extends StayDatesQueryDto {
  @ApiPropertyOptional({ description: 'City id from the reference data. Required unless countryCode is given.', example: 'cairo' })
  @ValidateIf((query: SearchHotelsQueryDto) => !query.countryCode)
  @IsString()
  cityId?: string;

  @ApiPropertyOptional({ description: 'Country code from the reference data. Required unless cityId is given.', example: 'EG' })
  @ValidateIf((query: SearchHotelsQueryDto) => !query.cityId)
  @Matches(/^[A-Z]{2}$/, { message: 'countryCode must be a two-letter country code' })
  countryCode?: string;

  @ApiProperty({ description: 'Total guests the rooms must hold together.', example: 3, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  guests!: number;

  /** HTL-11: default 1. */
  @ApiPropertyOptional({ description: 'Rooms wanted.', example: 1, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rooms: number = 1;

  /** HTL-12: inclusive, minor units. min > max is rejected by `assertSearchCriteria`. */
  @ApiPropertyOptional({
    description: "Inclusive minimum nightly price of the hotel's cheapest qualifying room, in minor units.",
    example: 5000,
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minPriceMinor?: number;

  @ApiPropertyOptional({ description: 'Inclusive maximum nightly price, in minor units.', example: 20000, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxPriceMinor?: number;

  /** HTL-12: minimum average rating; unrated hotels are excluded when set. */
  @ApiPropertyOptional({
    description: 'Minimum average rating. Unrated hotels are excluded when this is set.',
    example: 4,
    minimum: RATING_MIN,
    maximum: RATING_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(RATING_MIN)
  @Max(RATING_MAX)
  minRating?: number;

  @ApiPropertyOptional({ enum: HOTEL_SORTS, description: 'Sort by nightly price or by rating.', example: 'price', default: 'price' })
  @IsOptional()
  @IsIn(HOTEL_SORTS)
  sort?: HotelSort;

  @ApiPropertyOptional({
    enum: SORT_ORDERS,
    description: 'Defaults to asc for price (cheapest first) and desc for rating (best first).',
    example: 'asc',
  })
  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}
