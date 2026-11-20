import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { CABIN_CLASSES, CabinClass } from '../../../database/schemas/flight-catalog.schema';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Wall-clock form with no suffix; the zone comes from the airport record (FLT-03). */
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const FLIGHT_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/;

export class CreateFlightDto {
  @ApiProperty({ example: 'MS801', description: 'Unique per airline per departure date.' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @Matches(FLIGHT_NUMBER_PATTERN, { message: 'flightNumber must be alphanumeric (spaces or hyphens allowed)' })
  @MaxLength(20)
  flightNumber: string;

  @ApiProperty({ example: 'CAI', description: 'IATA code from GET /api/airports.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  departureAirportId: string;

  @ApiProperty({ example: 'JFK', description: 'IATA code from GET /api/airports; differs from departure.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  arrivalAirportId: string;

  @ApiProperty({ example: '2026-12-01T10:00', description: 'Departure wall-clock time in the departure airport zone.' })
  @IsString()
  @Matches(LOCAL_DATE_TIME)
  departureLocal: string;

  @ApiProperty({ example: '2026-12-01T14:00', description: 'Arrival wall-clock time in the arrival airport zone.' })
  @IsString()
  @Matches(LOCAL_DATE_TIME)
  arrivalLocal: string;
}

export class UpdateFlightDto {
  @ApiPropertyOptional({ example: 'MS802' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @Matches(FLIGHT_NUMBER_PATTERN, { message: 'flightNumber must be alphanumeric (spaces or hyphens allowed)' })
  @MaxLength(20)
  flightNumber?: string;

  @ApiPropertyOptional({ example: 'CAI', description: 'Frozen once the flight has any booking.' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  departureAirportId?: string;

  @ApiPropertyOptional({ example: 'JFK', description: 'Frozen once the flight has any booking.' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  arrivalAirportId?: string;

  @ApiPropertyOptional({ example: '2026-12-01T11:00' })
  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_TIME)
  departureLocal?: string;

  @ApiPropertyOptional({ example: '2026-12-01T15:00' })
  @IsOptional()
  @IsString()
  @Matches(LOCAL_DATE_TIME)
  arrivalLocal?: string;
}

export class CreateCabinDto {
  @ApiProperty({ enum: CABIN_CLASSES, example: 'economy' })
  @IsIn(CABIN_CLASSES)
  cabinClass: CabinClass;

  @ApiProperty({ example: 180, minimum: 1, description: 'Whole seats in this cabin.' })
  @IsInt()
  @Min(1)
  capacity: number;

  @ApiProperty({ example: 450000, minimum: 1, description: 'Integer minor units.' })
  @IsInt()
  @Min(1)
  priceMinor: number;

  @ApiPropertyOptional({ example: 1, minimum: 0, description: 'Defaults to airline baggagePolicy.freeBags.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  freeBags?: number;

  @ApiPropertyOptional({ example: 23, minimum: 1, description: 'Defaults to airline baggagePolicy.maxBagKg.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxBagKg?: number;
}

export class UpdateCabinDto {
  @ApiPropertyOptional({ example: 200, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number;

  @ApiPropertyOptional({ example: 475000, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  priceMinor?: number;

  @ApiPropertyOptional({ example: 2, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  freeBags?: number;

  @ApiPropertyOptional({ example: 32, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxBagKg?: number;
}

/** FLT-06: false previews, true performs. */
export class CancelFlightDto {
  @ApiProperty({ example: false })
  @IsBoolean()
  confirm: boolean;
}
