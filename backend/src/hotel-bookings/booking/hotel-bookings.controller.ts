import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentAuth, Roles } from '../../common/auth/auth.decorators';
import type { AuthContext } from '../../common/auth/auth.decorators';
import { ParseObjectIdPipe } from '../../common/validation/parse-object-id.pipe';
import { CancelHotelBookingDto } from '../dto/cancel-hotel-booking.dto';
import { CreateHotelBookingDto } from '../dto/create-hotel-booking.dto';
import { HotelReservationsQueryDto } from '../dto/hotel-reservations-query.dto';
import { MyHotelBookingsQueryDto } from '../dto/my-hotel-bookings-query.dto';
import { HotelBookingService } from './hotel-booking.service';
import { HotelReservationsService } from './reservations.service';

const AUTH_REQUIRED = 'AUTH_REQUIRED: no session; `details` carries the requested path (ACC-10)';
const NOT_YOURS = 'NOT_FOUND: no such booking, or it is another user\'s (api-conventions.md 6)';

/**
 * Hotel bookings (P6): the guest's hold, list, details and cancellation, and the
 * moderator's reservation list. Confirmation (HTL-17) has no route here: P7 calls
 * HotelBookingService.confirmAfterPayment once Stripe confirms the payment.
 */
@ApiTags('Hotels')
@ApiCookieAuth('access')
@ApiUnauthorizedResponse({ description: AUTH_REQUIRED })
@Controller()
export class HotelBookingsController {
  constructor(
    private readonly bookings: HotelBookingService,
    private readonly reservations: HotelReservationsService,
  ) {}

  @Post('hotel-bookings')
  @Roles('user')
  @ApiOperation({
    summary: 'HTL-16, HTL-18: hold one or more rooms for 10 minutes (Pending Payment)',
    description:
      'Every room is held for every night, or nothing is. The total is computed from each room\'s nightly price at booking time; ' +
      'the client never sends a price. Payment (PAY-01/02) is P7\'s; an unpaid hold expires after 10 minutes and frees its rooms.',
  })
  @ApiCreatedResponse({ description: 'The Pending Payment booking with `holdExpiresAt`, rooms, guests and `totalMinor`. No reference until confirmation.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: bad or past dates, no adult, too many guests for a room, a room repeated, unknown fields' })
  @ApiForbiddenResponse({ description: 'EMAIL_NOT_VERIFIED (ACC-02), or FORBIDDEN for a moderator or admin' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such hotel' })
  @ApiConflictResponse({ description: 'ROOM_UNAVAILABLE: a room is not of this hotel, closed, or taken on a night; PROVIDER_DEACTIVATED: the hotel is inactive' })
  async create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateHotelBookingDto) {
    await this.bookings.assertCanBook(auth.userId);
    return this.bookings.createHold(auth.userId, dto);
  }

  @Get('hotel-bookings')
  @Roles('user')
  @ApiOperation({
    summary: 'HTL-20: my hotel bookings, each tagged upcoming, past or cancelled',
    description: 'Upcoming first (soonest check-in first), then Past and Cancelled (most recent first). `?group=` narrows to one group. 10 per page.',
  })
  @ApiOkResponse({ description: '`{ data, meta }`: reference, hotel, rooms, dates, guests, total, status and `group` per booking.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: unknown group or bad page' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: not a registered user' })
  listMine(@CurrentAuth() auth: AuthContext, @Query() query: MyHotelBookingsQueryDto) {
    return this.reservations.listMine(auth.userId, { group: query.group, page: query.page });
  }

  @Get('hotel-bookings/:id')
  @Roles('user')
  @ApiOperation({
    summary: 'HTL-20, HTL-21: one of my hotel bookings, with the cancellation preview when it is Confirmed',
    description: '`cancellationPreview` shows whether it can still be cancelled and the refund the hotel\'s tiers give today.',
  })
  @ApiOkResponse({ description: 'The booking; `cancellationPreview` { allowed, daysRemaining, refundPercent, refundMinor, feeMinor } when Confirmed.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: the id is not an ObjectId' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: not a registered user' })
  @ApiNotFoundResponse({ description: NOT_YOURS })
  getMine(@CurrentAuth() auth: AuthContext, @Param('id', ParseObjectIdPipe) id: string) {
    return this.reservations.getMine(id, auth.userId);
  }

  @Post('hotel-bookings/:id/cancel')
  @Roles('user')
  @HttpCode(200)
  @ApiOperation({
    summary: 'HTL-21: cancel a whole Confirmed reservation (`confirm:false` previews, `confirm:true` cancels)',
    description:
      'Allowed before the check-in date in the hotel\'s zone. The refund follows the cancellation tier for the days remaining and is ' +
      'computed on the full total; every room-night is released and eligible refunds are issued via the payments module.',
  })
  @ApiOkResponse({
    description: '`confirm:false`: the preview { allowed, daysRemaining, refundPercent, refundMinor, feeMinor }. `confirm:true`: { booking, refund }.',
  })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: `confirm` missing or not a boolean, or a bad id' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: not a registered user' })
  @ApiNotFoundResponse({ description: NOT_YOURS })
  @ApiConflictResponse({ description: 'VERSION_CONFLICT: not Confirmed, or on or after the check-in date' })
  cancel(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: CancelHotelBookingDto,
  ) {
    return dto.confirm ? this.bookings.cancel(id, auth.userId) : this.bookings.previewCancellation(id, auth.userId);
  }

  @Get('hotels/:id/reservations')
  @Roles('moderator')
  @ApiOperation({
    summary: 'HTL-22: the reservations of my hotel (its moderator only)',
    description: 'Guest, dates, rooms and status, filterable by status and by stays overlapping `from`..`to`. A deactivated guest shows as "Deleted user". 10 per page.',
  })
  @ApiOkResponse({ description: '`{ data, meta }`: id, reference, status, guest { userId, name, email }, checkIn, checkOut, rooms, totalMinor.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: bad status or dates, `from` after `to`' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: not a moderator, or the moderator of another hotel' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such hotel' })
  listForHotel(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: HotelReservationsQueryDto,
  ) {
    return this.reservations.listForHotel(id, auth, { status: query.status, from: query.from, to: query.to, page: query.page });
  }
}
