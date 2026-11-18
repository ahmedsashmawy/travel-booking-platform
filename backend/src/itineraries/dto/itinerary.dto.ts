import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { PageQueryDto } from '../../common/pagination/pagination';
import { BUDGET_CATEGORIES, VISIBILITIES } from '../itinerary.enums';
import type { BudgetCategory, Visibility } from '../itinerary.enums';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const COUNTRY_RE = /^[A-Za-z]{2}$/;
const CURRENCY_RE = /^[A-Za-z]{3}$/;

/* ---------------------------------------------------------------- itineraries */

/** ITN-01 — create an itinerary. Private by default. */
export class CreateItineraryDto {
  @ApiProperty({ example: 'Cairo and Tokyo in December', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  title!: string;

  @ApiProperty({ example: ['EG', 'JP'], description: 'Codes from Countries.csv, at least one.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(COUNTRY_RE, { each: true, message: 'countries must be two-letter country codes' })
  countries!: string[];

  @ApiProperty({ example: '2026-12-01', description: 'Calendar date, no time zone.' })
  @Matches(DATE_RE, { message: 'startDate must be YYYY-MM-DD' })
  startDate!: string;

  @ApiPropertyOptional({ enum: VISIBILITIES, default: 'private' })
  @IsOptional()
  @IsEnum(VISIBILITIES)
  visibility?: Visibility;
}

/** ITN-01 + ITN-20 — edit title, countries, start date, visibility. */
export class UpdateItineraryDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  title?: string;

  @ApiPropertyOptional({ example: ['EG', 'JP'] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @Matches(COUNTRY_RE, { each: true, message: 'countries must be two-letter country codes' })
  countries?: string[];

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(DATE_RE, { message: 'startDate must be YYYY-MM-DD' })
  startDate?: string;

  @ApiPropertyOptional({ enum: VISIBILITIES })
  @IsOptional()
  @IsEnum(VISIBILITIES)
  visibility?: Visibility;
}

/** ITN-03 — list query. Page size is fixed at 10 server-side. */
export class ListItinerariesDto extends PageQueryDto {}

/* ------------------------------------------------------------------ days */

/** ITN-05 — add a day; city required, notes optional. */
export class AddDayDto {
  @ApiProperty({ example: 'cairo', description: 'A city id from Cities.csv.' })
  @Transform(trim)
  @IsString()
  @Length(1, 40)
  cityId!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/** ITN-05 — edit a day's city and notes. */
export class UpdateDayDto {
  @ApiPropertyOptional({ example: 'luxor' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 40)
  cityId?: string;

  @ApiPropertyOptional({ maxLength: 2000, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/** ITN-08 — move a day; version guards against a stale reorder. */
export class ReorderDaysDto {
  @ApiProperty({ description: 'The embedded day id to move.' })
  @IsString()
  @Matches(/^[0-9a-fA-F]{24}$/, { message: 'dayId must be a valid id' })
  dayId!: string;

  @ApiProperty({ example: 2, minimum: 1 })
  @IsInt()
  @Min(1)
  newOrder!: number;

  @ApiProperty({ example: 3, description: 'The version the client last read; mismatch is 409.' })
  @IsInt()
  @Min(1)
  version!: number;
}

/* -------------------------------------------------------------- activities */

/** ITN-10 — add/edit an activity. */
export class ActivityDto {
  @ApiProperty({ example: 'Egyptian Museum', maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ example: 'Two hours in the morning.', maxLength: 2000 })
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description!: string;

  @ApiPropertyOptional({ example: '09:30', description: 'Local time, HH:mm.' })
  @IsOptional()
  @Matches(TIME_RE, { message: 'time must be HH:mm' })
  time?: string;

  @ApiPropertyOptional({ example: 25000, description: 'Integer minor units, >= 0.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  costMinor?: number;

  @ApiPropertyOptional({ example: 'EGP', description: 'A code from Countries.csv.' })
  @IsOptional()
  @Matches(CURRENCY_RE, { message: 'currency must be a three-letter code' })
  currency?: string;
}

/** ITN-10 — edit only the supplied fields. */
export class UpdateActivityDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ example: '09:30', nullable: true })
  @IsOptional()
  @Matches(TIME_RE, { message: 'time must be HH:mm' })
  time?: string;

  @ApiPropertyOptional({ example: 25000, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  costMinor?: number;

  @ApiPropertyOptional({ example: 'EGP', nullable: true })
  @IsOptional()
  @Matches(CURRENCY_RE, { message: 'currency must be a three-letter code' })
  currency?: string;
}

/* ----------------------------------------------------------------- budgets */

/** ITN-14 — one planned budget entry on a day. */
export class CreateBudgetDto {
  @ApiProperty({ enum: BUDGET_CATEGORIES, example: 'food' })
  @IsEnum(BUDGET_CATEGORIES)
  category!: BudgetCategory;

  @ApiProperty({ example: 50000, description: 'Integer minor units, >= 0.' })
  @IsInt()
  @Min(0)
  amountMinor!: number;

  @ApiProperty({ example: 'EGP', description: 'A code from Countries.csv.' })
  @Matches(CURRENCY_RE, { message: 'currency must be a three-letter code' })
  currency!: string;
}

/** ITN-14 — edit only the supplied fields. */
export class UpdateBudgetDto {
  @ApiPropertyOptional({ enum: BUDGET_CATEGORIES })
  @IsOptional()
  @IsEnum(BUDGET_CATEGORIES)
  category?: BudgetCategory;

  @ApiPropertyOptional({ example: 50000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  amountMinor?: number;

  @ApiPropertyOptional({ example: 'EGP' })
  @IsOptional()
  @Matches(CURRENCY_RE, { message: 'currency must be a three-letter code' })
  currency?: string;
}

/* --------------------------------------------------------------- transport */

/** ITN-16 — one intercity transport cost, attached to a day. */
export class CreateTransportCostDto {
  @ApiProperty({ example: 'train', maxLength: 50 })
  @Transform(trim)
  @IsString()
  @Length(1, 50)
  mode!: string;

  @ApiProperty({ example: 'cairo' })
  @Transform(trim)
  @IsString()
  @Length(1, 40)
  fromCityId!: string;

  @ApiProperty({ example: 'luxor' })
  @Transform(trim)
  @IsString()
  @Length(1, 40)
  toCityId!: string;

  @ApiProperty({ example: 30000, description: 'Integer minor units, >= 0.' })
  @IsInt()
  @Min(0)
  amountMinor!: number;

  @ApiProperty({ example: 'EGP' })
  @Matches(CURRENCY_RE, { message: 'currency must be a three-letter code' })
  currency!: string;

  @ApiProperty({ description: 'The embedded day id this cost belongs to.' })
  @Matches(/^[0-9a-fA-F]{24}$/, { message: 'dayId must be a valid id' })
  dayId!: string;
}

/** ITN-16 — edit only the supplied fields. */
export class UpdateTransportCostDto {
  @ApiPropertyOptional({ example: 'train', maxLength: 50 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 50)
  mode?: string;

  @ApiPropertyOptional({ example: 'cairo' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 40)
  fromCityId?: string;

  @ApiPropertyOptional({ example: 'luxor' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 40)
  toCityId?: string;

  @ApiPropertyOptional({ example: 30000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  amountMinor?: number;

  @ApiPropertyOptional({ example: 'EGP' })
  @IsOptional()
  @Matches(CURRENCY_RE, { message: 'currency must be a three-letter code' })
  currency?: string;

  @ApiPropertyOptional({ description: 'Move the cost to another embedded day id.' })
  @IsOptional()
  @Matches(/^[0-9a-fA-F]{24}$/, { message: 'dayId must be a valid id' })
  dayId?: string;
}

/* ------------------------------------------------------- public and summary */

/** ITN-20 / ITN-21 — public search. Only public, non-hidden, active owners match. */
export class PublicSearchDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Case-insensitive match on title, country or city.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ example: 2, minimum: 1, description: 'Minimum number of days.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  minDays?: number;

  @ApiPropertyOptional({ example: 14, minimum: 1, description: 'Maximum number of days.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  maxDays?: number;

  @ApiPropertyOptional({ example: 'JP', description: 'Countries.csv code.' })
  @IsOptional()
  @Transform(trim)
  @Matches(COUNTRY_RE, { message: 'country must be a two-letter country code' })
  country?: string;

  @ApiPropertyOptional({ example: 'tokyo', description: 'Cities.csv id.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  city?: string;
}

/** ITN-18 — choose the display currency of a budget summary. */
export class BudgetSummaryQueryDto {
  @ApiPropertyOptional({
    example: 'EUR',
    description: "Defaults to the caller's preferredCurrency (ACC-09).",
  })
  @IsOptional()
  @Transform(trim)
  @Matches(CURRENCY_RE, { message: 'display must be a three-letter currency code' })
  display?: string;
}

/** Optional display currency on any read. */
export class DisplayQueryDto {
  @ApiPropertyOptional({ example: 'EUR', description: "Defaults to the caller's preferredCurrency." })
  @IsOptional()
  @Transform(trim)
  @Matches(CURRENCY_RE, { message: 'display must be a three-letter currency code' })
  display?: string;
}

/* ----------------------------------------------------- ITN-26 flight options */

export const TRIP_DIRECTIONS = ['one_way', 'round_trip'] as const;
export type TripDirection = (typeof TRIP_DIRECTIONS)[number];

/**
 * ITN-26 — `GET /api/itineraries/:id/flights`.
 *
 * The origin airport is the traveller's choice; the destinations are every
 * airport in the city of day 1 (PLAN.md §7). The outbound date defaults to
 * `startDate` and the return date to the last day, so the round trip matches the
 * itinerary without the client repeating its dates.
 *
 * `passengers` defaults to 1 because an itinerary has no traveller count; the
 * seat filter is P4's, applied per destination.
 */
export class ItineraryFlightsQueryDto extends PageQueryDto {
  @ApiProperty({ example: 'CAI', description: 'IATA code of the airport the traveller leaves from.' })
  @Transform(trim)
  @Matches(/^[A-Z]{3}$/, { message: 'originAirportId must be a three-letter IATA code' })
  originAirportId!: string;

  @ApiPropertyOptional({
    enum: TRIP_DIRECTIONS,
    default: 'round_trip',
    description: '`round_trip` returns return legs beside the outbound ones.',
  })
  @IsOptional()
  @IsIn(TRIP_DIRECTIONS)
  direction: TripDirection = 'round_trip';

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Calendar date at the origin airport. Defaults to the itinerary startDate.',
  })
  @IsOptional()
  @Transform(trim)
  @Matches(DATE_RE, { message: 'outboundDate must be a YYYY-MM-DD calendar date' })
  outboundDate?: string;

  @ApiPropertyOptional({
    example: '2026-12-03',
    description: 'Defaults to the last day of the itinerary. Rejected with direction=one_way.',
  })
  @IsOptional()
  @Transform(trim)
  @Matches(DATE_RE, { message: 'returnDate must be a YYYY-MM-DD calendar date' })
  returnDate?: string;

  @ApiPropertyOptional({ example: 1, minimum: 1, maximum: 9, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(9)
  passengers: number = 1;
}
