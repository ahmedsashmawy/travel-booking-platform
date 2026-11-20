import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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
import { PageQueryDto } from '../../../common/pagination/pagination';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** HTL-03: an individually bookable unit. */
export class CreateRoomDto {
  @ApiProperty({ example: '101', description: 'Unique within the hotel.', maxLength: 30 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  roomNumber: string;

  @ApiProperty({ example: 'Deluxe river view', maxLength: 60 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  type: string;

  @ApiProperty({ example: 2, minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(20)
  beds: number;

  @ApiProperty({ example: 3, minimum: 1, description: 'Guests the room can hold (adults and children together).' })
  @IsInt()
  @Min(1)
  @Max(20)
  maxOccupancy: number;

  @ApiProperty({ example: 120_000, minimum: 1, description: 'Integer minor units of the platform currency per night.' })
  @IsInt()
  @Min(1)
  @Max(1_000_000_000)
  pricePerNightMinor: number;
}

/**
 * HTL-05 / HTL-06: beds, occupancy, price and the active flag. The room number is
 * fixed once created. A price change never touches an existing reservation: bookings
 * keep the price they were made at.
 */
export class UpdateRoomDto extends PartialType(OmitType(CreateRoomDto, ['roomNumber'] as const), {
  skipNullProperties: false,
}) {
  @ApiPropertyOptional({
    example: false,
    description: 'false deactivates the room (out of search); rejected while a Confirmed or unexpired held night exists.',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;
}

/** One `[from, to)` range: `from` inclusive, `to` exclusive. */
export class DateRangeDto {
  @ApiProperty({ example: '2026-12-01', description: 'Inclusive, YYYY-MM-DD.' })
  @Matches(CALENDAR_DATE, { message: 'from must be YYYY-MM-DD' })
  from: string;

  @ApiProperty({ example: '2027-01-01', description: 'Exclusive, YYYY-MM-DD; after from.' })
  @Matches(CALENDAR_DATE, { message: 'to must be YYYY-MM-DD' })
  to: string;
}

export class BlockedRangeDto extends DateRangeDto {
  @ApiPropertyOptional({ example: 'Renovation', maxLength: 200 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/** HTL-05 / HTL-06: replace the availability windows and/or the blocked ranges. */
export class UpdateAvailabilityDto {
  @ApiPropertyOptional({
    type: [DateRangeDto],
    description: 'The complete new list of windows. Must stay non-overlapping and must still cover every Confirmed or unexpired held night.',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => DateRangeDto)
  availability?: DateRangeDto[];

  @ApiPropertyOptional({
    type: [BlockedRangeDto],
    description: 'The complete new list of blocked ranges. Rejected if any overlaps a Confirmed or unexpired held night.',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => BlockedRangeDto)
  blocked?: BlockedRangeDto[];
}

/** HTL-08: the room statuses for `[from, to)`, one page of rooms at a time. */
export class RoomStatusQueryDto extends PageQueryDto {
  @ApiProperty({ example: '2026-12-10', description: 'Inclusive, YYYY-MM-DD.' })
  @Matches(CALENDAR_DATE, { message: 'from must be YYYY-MM-DD' })
  from: string;

  @ApiProperty({ example: '2026-12-17', description: 'Exclusive, YYYY-MM-DD; at most 92 nights after from.' })
  @Matches(CALENDAR_DATE, { message: 'to must be YYYY-MM-DD' })
  to: string;
}
