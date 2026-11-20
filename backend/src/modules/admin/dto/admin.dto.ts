import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsISO8601,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { BOOKING_STATUSES, BookingStatus } from '../../../common/enums/booking-status';
import { PageQueryDto } from '../../../common/pagination/pagination';
import { PASSWORD_MAX_LENGTH, PASSWORD_MESSAGE, PASSWORD_PATTERN } from '../../../common/security/password.rules';
import {
  USER_ROLES,
  USER_STATUSES,
  ProviderType,
  UserRole,
  UserStatus,
} from '../../../database/schemas/user.schema';

/** P2's provider vocabulary; develop's user schema exports the type but not this list. */
export const PROVIDER_TYPES = ['airline', 'hotel'] as const;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

/** ACC-14: search by name or email, filter by role and status; page size fixed at 10. */
export class AccountsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ example: 'ghamry', description: 'Matches name or email, case-insensitive.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: USER_ROLES })
  @IsOptional()
  @IsIn(USER_ROLES as unknown as string[])
  role?: UserRole;

  @ApiPropertyOptional({ enum: USER_STATUSES })
  @IsOptional()
  @IsIn(USER_STATUSES as unknown as string[])
  status?: UserStatus;
}

/** ACC-13: the admin sets the temporary password; only 'moderator' can be created. */
export class CreateModeratorDto {
  @ApiProperty({ example: 'Nile Air Moderator', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 'moderator.nileair@example.com' })
  @Transform(lower)
  @IsEmail()
  email: string;

  @ApiProperty({
    example: 'NileAir2026',
    description: 'Set by the admin; >=8 characters with at least one letter and one digit.',
  })
  @IsString()
  @MaxLength(PASSWORD_MAX_LENGTH)
  @Matches(PASSWORD_PATTERN, { message: PASSWORD_MESSAGE })
  password: string;

  @ApiPropertyOptional({ enum: ['moderator'], default: 'moderator' })
  @IsOptional()
  @IsIn(['moderator'])
  role?: 'moderator';

  @ApiProperty({ enum: PROVIDER_TYPES, example: 'airline' })
  @IsIn(PROVIDER_TYPES as unknown as string[])
  providerType: ProviderType;

  @ApiProperty({
    example: '674a1f0e8b3c2a0012ab34cd',
    description: 'The airline or hotel created by POST /api/airlines or POST /api/hotels.',
  })
  @IsMongoId()
  providerId: string;
}

/** ACC-14's row: name, email, role, status and registration date, plus provider binding. */
export class AccountView {
  @ApiProperty({ example: '674a1f0e8b3c2a0012ab34cd' }) _id: string;
  @ApiProperty({ example: 'Ghamry' }) name: string;
  @ApiProperty({ example: 'ghamry@example.com' }) email: string;
  @ApiProperty({ enum: USER_ROLES }) role: UserRole;
  @ApiProperty({ enum: USER_STATUSES }) status: UserStatus;
  @ApiPropertyOptional({ enum: PROVIDER_TYPES, description: 'Moderators only.' })
  providerType?: ProviderType;
  @ApiPropertyOptional({ description: 'Moderators only.' }) providerId?: string;
  @ApiProperty({ description: 'Registration date (ACC-14).' }) createdAt: string;
}

/** ACC-15's provider half: the airline or hotel after a deactivate/reactivate call. */
export class ProviderStatusView {
  @ApiProperty({ example: '674a1f0e8b3c2a0012ab34cd' }) _id: string;
  @ApiProperty({ enum: PROVIDER_TYPES }) type: ProviderType;
  @ApiProperty({ example: 'Nile Air' }) name: string;
  @ApiProperty({ example: false }) isActive: boolean;
}

export const BOOKING_KINDS = ['flight', 'hotel'] as const;
export type BookingKind = (typeof BOOKING_KINDS)[number];

export class AdminBookingsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: BOOKING_KINDS, example: 'flight' })
  @IsOptional()
  @IsIn(BOOKING_KINDS as unknown as string[])
  type?: BookingKind;

  @ApiPropertyOptional({ enum: BOOKING_STATUSES, example: 'confirmed' })
  @IsOptional()
  @IsIn(BOOKING_STATUSES as unknown as string[])
  status?: BookingStatus;

  @ApiPropertyOptional({ example: '2026-11-01T00:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ example: '2026-11-30T23:59:59.999Z' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class BookingUserView {
  @ApiProperty({ example: '674a1f0e8b3c2a0012ab34ce' }) _id: string;
  @ApiProperty({ example: 'Test Traveller', nullable: true }) name: string | null;
  @ApiProperty({ example: 'traveller@example.com', nullable: true }) email: string | null;
}

export class BookingProviderView {
  @ApiProperty({ example: '674a1f0e8b3c2a0012ab34cf', nullable: true })
  _id: string | null;
  @ApiProperty({ enum: ['airline', 'hotel'] }) type: 'airline' | 'hotel';
  @ApiProperty({ example: 'Nile Air', nullable: true }) name: string | null;
}

export class BookingDatesView {
  @ApiPropertyOptional({ example: '2026-12-01T08:00:00.000Z' }) departureUtc?: string;
  @ApiPropertyOptional({ example: '2026-12-01T10:30:00.000Z' }) arrivalUtc?: string;
  @ApiPropertyOptional({ example: '2026-12-01' }) checkIn?: string;
  @ApiPropertyOptional({ example: '2026-12-04' }) checkOut?: string;
}

export class AdminBookingView {
  @ApiProperty({ example: '674a1f0e8b3c2a0012ab34d0' }) _id: string;
  @ApiProperty({ enum: BOOKING_KINDS }) type: BookingKind;
  @ApiProperty({ example: 'TB7QK2', nullable: true }) reference: string | null;
  @ApiProperty({ type: BookingUserView }) user: BookingUserView;
  @ApiProperty({ type: BookingProviderView }) provider: BookingProviderView;
  @ApiProperty({ type: BookingDatesView }) dates: BookingDatesView;
  @ApiProperty({ example: 24500 }) totalMinor: number;
  @ApiProperty({ enum: BOOKING_STATUSES }) status: BookingStatus;
  @ApiProperty({ example: '2026-11-18T09:30:00.000Z' }) createdAt: string;
}

export class AnalyticsQueryDto {
  @ApiPropertyOptional({ example: '2026-11-01T00:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ example: '2026-11-30T23:59:59.999Z' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class AnalyticsTotalsView {
  @ApiProperty({ example: 42 }) bookings: number;
  @ApiProperty({ example: 512000, description: 'Confirmed and Completed bookings only.' })
  revenueMinor: number;
  @ApiProperty({ example: 27 }) flightBookings: number;
  @ApiProperty({ example: 15 }) hotelBookings: number;
}

export class ProviderAnalyticsView {
  @ApiProperty({ enum: ['airline', 'hotel'] }) providerType: 'airline' | 'hotel';
  @ApiProperty({ example: '674a1f0e8b3c2a0012ab34cf' }) providerId: string;
  @ApiProperty({ example: 'Nile Air' }) providerName: string;
  @ApiProperty({ example: 12 }) bookings: number;
  @ApiProperty({ example: 184000 }) revenueMinor: number;
}

export class AnalyticsView {
  @ApiProperty({ example: '2026-11-01T00:00:00.000Z', nullable: true }) from: string | null;
  @ApiProperty({ example: '2026-11-30T23:59:59.999Z', nullable: true }) to: string | null;
  @ApiProperty({ type: AnalyticsTotalsView }) totals: AnalyticsTotalsView;
  @ApiProperty({ type: [ProviderAnalyticsView] }) providers: ProviderAnalyticsView[];
}
