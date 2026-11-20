import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsMongoId,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import { CHILD_MAX_AGE } from '../hotel-booking.constants';

const ISO_CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * HTL-16, HTL-18 — `POST /api/hotel-bookings`.
 *
 * The client sends ids and guests only, never a price (`api-conventions.md` 11);
 * the total comes from the room snapshots. Rules that need stored data are
 * checked in the service, in the hold's transaction: dates against the hotel's
 * zone (`assertStayDates`), occupancy and the one-adult rule (`assertGuestsFit`),
 * and availability (`RoomInventoryService.reserve`).
 */
export class BookingRoomDto {
  @ApiProperty({ description: 'A room of this hotel.', example: '6740a1f2c3d4e5f6a7b8c9d1' })
  @IsMongoId()
  roomId!: string;

  @ApiProperty({ description: 'Adults in this room. At least one adult per reservation.', example: 2, minimum: 0 })
  @IsInt()
  @Min(0)
  adults!: number;

  /** HTL-16: each child's age, 0-17. Stored as a count (`data-model.md` 13). */
  @ApiProperty({
    description: `Age of each child in this room, 0-${CHILD_MAX_AGE}. Empty when there are none.`,
    example: [7],
    type: [Number],
  })
  @IsArray()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(CHILD_MAX_AGE, { each: true })
  childAges!: number[];
}

export class CreateHotelBookingDto {
  @ApiProperty({ example: '6740a1f2c3d4e5f6a7b8c9d0' })
  @IsMongoId()
  hotelId!: string;

  @ApiProperty({ description: "Calendar date in the hotel's zone; not in the past.", example: '2026-12-10' })
  @Matches(ISO_CALENDAR_DATE, { message: 'checkIn must be a YYYY-MM-DD calendar date' })
  checkIn!: string;

  @ApiProperty({ description: 'Calendar date, after checkIn (exclusive: the last night is the day before).', example: '2026-12-13' })
  @Matches(ISO_CALENDAR_DATE, { message: 'checkOut must be a YYYY-MM-DD calendar date' })
  checkOut!: string;

  /** HTL-16: one or more rooms of the same hotel, same dates, each room once. */
  @ApiProperty({
    description: 'One or more rooms of this hotel, each once. All are held together or none is.',
    type: [BookingRoomDto],
    example: [
      { roomId: '6740a1f2c3d4e5f6a7b8c9d1', adults: 2, childAges: [7] },
      { roomId: '6740a1f2c3d4e5f6a7b8c9d2', adults: 1, childAges: [] },
    ],
  })
  @ValidateNested({ each: true })
  @Type(() => BookingRoomDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique((room: BookingRoomDto) => room.roomId, { message: 'rooms must not repeat a room' })
  rooms!: BookingRoomDto[];
}
