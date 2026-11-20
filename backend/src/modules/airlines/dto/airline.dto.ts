import { ApiProperty, ApiPropertyOptional, PartialType, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** `baggagePolicy` may be omitted at creation (FLT-01) but not when a flight is made. */
export class BaggagePolicyDto {
  @ApiProperty({ example: 1, minimum: 0, description: 'Free bags per passenger.' })
  @IsInt()
  @Min(0)
  freeBags: number;

  @ApiProperty({ example: 23, minimum: 1, description: 'Kilograms per bag.' })
  @IsInt()
  @Min(1)
  maxBagKg: number;

  @ApiProperty({ example: 2500, minimum: 1, description: 'Integer minor units per extra bag.' })
  @IsInt()
  @Min(1)
  extraBagPriceMinor: number;

  @ApiProperty({ example: 2, minimum: 0 })
  @IsInt()
  @Min(0)
  maxExtraBags: number;
}

/** FLT-08: on this route the extra-bag price is strictly positive. */
export class ExtraBaggagePolicyDto {
  @ApiProperty({ example: 1, minimum: 0 })
  @IsInt()
  @Min(0)
  freeBags: number;

  @ApiProperty({ example: 23, minimum: 1 })
  @IsInt()
  @Min(1)
  maxBagKg: number;

  @ApiProperty({ example: 2500, minimum: 1, description: 'Integer minor units; strictly positive.' })
  @IsInt()
  @Min(1)
  extraBagPriceMinor: number;

  @ApiProperty({ example: 2, minimum: 0 })
  @IsInt()
  @Min(0)
  maxExtraBags: number;
}

export class CancellationTierDto {
  @ApiProperty({ example: 7, minimum: 0, description: 'Days before departure.' })
  @IsInt()
  @Min(0)
  daysBefore: number;

  @ApiProperty({ example: 75, minimum: 0, maximum: 100 })
  @IsInt()
  @Min(0)
  @Max(100)
  refundPercent: number;
}

/** FLT-09: thresholds are unique; the service enforces that rule. */
export class SetCancellationPolicyDto {
  @ApiProperty({ type: [CancellationTierDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CancellationTierDto)
  cancellationTiers: CancellationTierDto[];
}

export class CreateAirlineDto {
  @ApiProperty({ example: 'EgyptAir' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: 'MS', description: 'Two to four letters; stored uppercase.' })
  @IsString()
  @Matches(/^[A-Za-z]{2,4}$/, { message: 'code must be 2-4 letters' })
  code: string;

  @ApiPropertyOptional({ example: 'https://cdn.example.com/airlines/ms.png' })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  logoUrl?: string;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: BaggagePolicyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => BaggagePolicyDto)
  baggagePolicy?: BaggagePolicyDto;
}

/** FLT-01: the owning moderator edits name, code and logo. */
export class UpdateAirlineDto extends PartialType(
  PickType(CreateAirlineDto, ['name', 'code', 'logoUrl'] as const),
  { skipNullProperties: false },
) {}
