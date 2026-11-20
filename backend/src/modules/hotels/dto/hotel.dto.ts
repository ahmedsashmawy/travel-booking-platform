import { ApiProperty, ApiPropertyOptional, PartialType, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CLOCK_TIME } from '../hotel-policy';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const trimEach = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item.trim() : item)) : value;

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** HTL-01: the fields an admin sets at creation and the owning moderator edits. */
export class CreateHotelDto {
  @ApiProperty({ example: 'Nile View Hotel', maxLength: 120 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: '12 Corniche El Nil, Garden City' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(250)
  address: string;

  @ApiProperty({ example: 'cairo', description: 'A city key from GET /api/reference/cities.' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  cityId: string;

  @ApiProperty({ example: 'EG', description: 'A country code from GET /api/reference/countries; must contain the city.' })
  @Transform(upper)
  @Matches(/^[A-Z]{2}$/, { message: 'countryCode must be a two-letter country code' })
  countryCode: string;

  @ApiPropertyOptional({ example: 'Rooms facing the river, five minutes from Tahrir Square.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: 4, minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  starClass: number;

  @ApiPropertyOptional({ type: [String], example: ['Wi-Fi', 'Pool', 'Breakfast'], maxItems: 30 })
  @ValidateIf((_object, value) => value !== undefined)
  @Transform(trimEach)
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(50, { each: true })
  amenities?: string[];

  @ApiPropertyOptional({
    example: '14:00',
    description: 'HH:mm in the hotel zone. Optional here; HTL-09 (PUT /policies) sets it and it is required before search and booking.',
  })
  @IsOptional()
  @Matches(CLOCK_TIME, { message: 'checkInTime must be HH:mm (24-hour)' })
  checkInTime?: string;

  @ApiPropertyOptional({ example: '12:00' })
  @IsOptional()
  @Matches(CLOCK_TIME, { message: 'checkOutTime must be HH:mm (24-hour)' })
  checkOutTime?: string;
}

/**
 * HTL-01: the owning moderator edits the profile. Photos go through the image routes
 * (GEN-08) and the times and tiers through PUT /policies (HTL-09, HTL-10); `isActive`
 * is the admin's (ACC-15). None of them can be smuggled in here: unknown fields are 400.
 */
export class UpdateHotelDto extends PartialType(
  PickType(CreateHotelDto, ['name', 'address', 'cityId', 'countryCode', 'description', 'starClass', 'amenities'] as const),
  { skipNullProperties: false },
) {}

export class HotelCancellationTierDto {
  @ApiProperty({ example: 7, minimum: 0, description: 'Days before check-in. Unique within the hotel.' })
  @IsInt()
  @Min(0)
  daysBefore: number;

  @ApiProperty({ example: 50, minimum: 0, maximum: 100 })
  @IsInt()
  @Min(0)
  @Max(100)
  refundPercent: number;
}

/** HTL-09 + HTL-10: one write for the standard times and the cancellation tiers. */
export class SetHotelPoliciesDto {
  @ApiProperty({ example: '14:00', description: 'HH:mm in the hotel zone (HTL-09).' })
  @Matches(CLOCK_TIME, { message: 'checkInTime must be HH:mm (24-hour)' })
  checkInTime: string;

  @ApiProperty({ example: '12:00' })
  @Matches(CLOCK_TIME, { message: 'checkOutTime must be HH:mm (24-hour)' })
  checkOutTime: string;

  @ApiProperty({
    type: [HotelCancellationTierDto],
    description: 'HTL-10. Each daysBefore is unique; the tier with the largest daysBefore that still fits applies. An empty list means no refunds.',
    example: [
      { daysBefore: 14, refundPercent: 100 },
      { daysBefore: 7, refundPercent: 50 },
      { daysBefore: 1, refundPercent: 0 },
    ],
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => HotelCancellationTierDto)
  cancellationTiers: HotelCancellationTierDto[];
}

/** HTL-02: both dates or neither. */
export class HotelDetailQueryDto {
  @ApiPropertyOptional({ example: '2026-12-10', description: 'Calendar date in the hotel zone. With checkOut, lists the rooms free for the whole stay.' })
  @IsOptional()
  @Matches(CALENDAR_DATE, { message: 'checkIn must be YYYY-MM-DD' })
  checkIn?: string;

  @ApiPropertyOptional({ example: '2026-12-13', description: 'Exclusive: the night of this date is not part of the stay.' })
  @IsOptional()
  @Matches(CALENDAR_DATE, { message: 'checkOut must be YYYY-MM-DD' })
  checkOut?: string;
}
