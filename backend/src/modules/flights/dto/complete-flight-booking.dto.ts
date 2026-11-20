import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';

import { MAX_PASSENGERS, PASSENGER_TYPES, type PassengerType } from '../flight-vocabulary';

/**
 * FLT-19, FLT-21 — `POST /api/flight-bookings`.
 *
 * `PLAN.md` 6: this is the second call of the two. It attaches the passengers
 * and their extra baggage to the booking the hold created, fixes the total and
 * returns the summary FLT-21 shows before payment. It creates no intent and
 * stores no acceptance: those are PAY-01 and PAY-02 on P7's endpoints.
 *
 * Infants are validated against the hold's passengerCounts, and no infant may
 * outnumber the adults (FLT-12).
 */

const ISO_CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ExtraBagDto {
  /** FLT-08: capped by the cabin's allowance, checked against the snapshot. */
  @ApiProperty({ example: 23, minimum: 1, description: 'Bag weight in kilograms.' })
  @IsInt()
  @Min(1)
  weightKg!: number;
}

export class PassengerDto {
  @ApiProperty({ example: 'Mona Hassan', minLength: 2, maxLength: 80 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiProperty({ example: '1990-04-12', description: 'Date of birth, YYYY-MM-DD.' })
  @IsString()
  @Matches(ISO_CALENDAR_DATE, { message: 'must be a YYYY-MM-DD calendar date' })
  dob!: string;

  @ApiProperty({ enum: PASSENGER_TYPES, example: 'adult' })
  @IsEnum(PASSENGER_TYPES as unknown as object)
  passengerType!: PassengerType;

  @ApiProperty({ example: 'A12345678', minLength: 3, maxLength: 20 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 20)
  passportNo!: string;

  @ApiPropertyOptional({ type: [ExtraBagDto], description: 'Charged on every segment.' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExtraBagDto)
  @ArrayMaxSize(10)
  extraBags?: ExtraBagDto[];
}

export class CompleteFlightBookingDto {
  /** The booking the hold created; it must still be `pending_payment` and held. */
  @ApiProperty({ example: '6708f1a1c2b3d4e5f6071830', description: 'Booking id from the hold.' })
  @IsMongoId()
  bookingId!: string;

  @ApiProperty({
    type: [PassengerDto],
    description: `Must match the hold's passengerCounts; ${MAX_PASSENGERS} at most.`,
  })
  @ValidateNested({ each: true })
  @Type(() => PassengerDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PASSENGERS)
  passengers!: PassengerDto[];
}
