import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, Matches, Min } from 'class-validator';

/** FLT-28 (bonus): one seat for one passenger of the caller's booking. */
export class AssignSeatDto {
  @ApiProperty({ example: 0, minimum: 0, description: 'Index into the booking passengers array.' })
  @IsInt()
  @Min(0)
  passengerIndex: number;

  @ApiProperty({ example: '64b7f0a3a2b1c4d5e6f70002', description: 'Cabin of the flight segment.' })
  @IsString()
  @IsNotEmpty()
  cabinId: string;

  @ApiProperty({ example: '12A', description: 'Row and letter (A-K, no I).' })
  @IsString()
  @Matches(/^[1-9][0-9]*[A-HJKa-hjk]$/)
  seatNo: string;
}
