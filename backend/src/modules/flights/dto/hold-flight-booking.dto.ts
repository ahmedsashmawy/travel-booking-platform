import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDefined,
  IsInt,
  IsMongoId,
  IsObject,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * FLT-22 — `POST /api/flight-bookings/hold`.
 *
 * `PLAN.md` 6 and 8.1b: this call creates the Pending Payment booking and takes
 * the inventory in one transaction. It carries no passengers and no price: the
 * hold needs the seat count and the cabin, and the total is computed from the
 * stored fares. Passengers arrive at `POST /api/flight-bookings`.
 *
 * One segment is a one-way booking, two are a round trip (FLT-12).
 */

export class HoldSegmentDto {
  @ApiProperty({ example: '6708f1a1c2b3d4e5f6071829', description: 'Flight id.' })
  @IsMongoId()
  flightId!: string;

  @ApiProperty({ example: '6708f1a1c2b3d4e5f607182a', description: 'Cabin id on that flight.' })
  @IsMongoId()
  cabinId!: string;
}

export class PassengerCountsDto {
  @ApiProperty({ example: 2, minimum: 0 })
  @IsInt()
  @Min(0)
  adults!: number;

  @ApiProperty({ example: 0, minimum: 0 })
  @IsInt()
  @Min(0)
  children!: number;

  @ApiProperty({ example: 0, minimum: 0, description: 'Infants take no seat.' })
  @IsInt()
  @Min(0)
  infants!: number;
}

export class HoldFlightBookingDto {
  @ApiProperty({
    type: [HoldSegmentDto],
    example: [{ flightId: '6708f1a1c2b3d4e5f6071829', cabinId: '6708f1a1c2b3d4e5f607182a' }],
    description: 'One segment is one-way, two are a round trip.',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HoldSegmentDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  segments!: HoldSegmentDto[];

  @ApiProperty({ type: PassengerCountsDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => PassengerCountsDto)
  passengerCounts!: PassengerCountsDto;
}
