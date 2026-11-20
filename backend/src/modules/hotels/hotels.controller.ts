import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentAuth, Public, Roles } from '../../common/auth/auth.decorators';
import type { AuthContext } from '../../common/auth/auth.decorators';
import { ParseObjectIdPipe } from '../../common/validation/parse-object-id.pipe';
import { MediaUpload } from '../media/media.module';
import type { UploadedMediaFile } from '../media/media.types';
import {
  CreateHotelDto,
  HotelDetailQueryDto,
  SetHotelPoliciesDto,
  UpdateHotelDto,
} from './dto/hotel.dto';
import {
  CreateRoomDto,
  DateRangeDto,
  RoomStatusQueryDto,
  UpdateAvailabilityDto,
  UpdateRoomDto,
} from './dto/room.dto';
import { HotelsService } from './hotels.service';
import { RoomsService } from './rooms.service';

/**
 * The hotel catalog (P5): profile, policies, rooms, availability windows and the room
 * status view. Admins create hotels; everything else is the one moderator bound to the
 * hotel (ADR-0003), and the details page is public.
 *
 * Route order (api-conventions.md 12): P6's literal `hotels/search` must be registered
 * before this controller's `hotels/:id`, so `HotelsModule` is imported after the
 * hotel-bookings module in `AppModule`. `hotels/:id/rooms/available` (P6, GET) never
 * clashes with the `rooms/:roomId` routes here, which are PATCH and DELETE.
 *
 * `POST` and `DELETE /api/hotels/:id/images` (GEN-08) live here because the hotel is this
 * lane's subresource, but the rules are P2's: they call `MediaService` and add no
 * validation of their own; `photos` mirrors the media rows.
 */
@ApiTags('Hotels')
@Controller('hotels')
export class HotelsController {
  constructor(
    private readonly hotels: HotelsService,
    private readonly rooms: RoomsService,
  ) {}

  @Post()
  @Roles('admin')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-01: create a hotel profile (admin)' })
  @ApiCreatedResponse({ description: 'The profile: tiers empty, policyVersion 1, timeZone derived from the reference airports.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (unknown city or country, city not in the country, bad star class)' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not an admin)' })
  create(@Body() dto: CreateHotelDto) {
    return this.hotels.create(dto);
  }

  @Public()
  @Get(':id')
  @ApiOperation({
    summary: 'HTL-02: hotel details, with the available rooms when checkIn and checkOut are given',
    description:
      'Public and cookie-free. Shows the profile, photos, amenities, check-in and check-out times, cancellation policy and rating. With `checkIn` and `checkOut` (calendar dates in the hotel zone, check-out exclusive) it also lists the rooms free for every night of the stay.',
  })
  @ApiOkResponse({ description: 'The hotel; `stay` and `availableRooms` only when dates were given.' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (one date only, bad dates, stay over 92 nights)' })
  get(@Param('id', ParseObjectIdPipe) id: string, @Query() query: HotelDetailQueryDto) {
    return this.hotels.getById(id, query);
  }

  @Patch(':id')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-01: edit your own hotel profile (owning moderator)' })
  @ApiOkResponse({ description: 'The updated profile. A new city or country re-derives the time zone.' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (unknown field such as photos, isActive or the policy fields)' })
  update(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateHotelDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.hotels.update(id, dto, auth);
  }

  @Put(':id/policies')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-09, HTL-10: set check-in and check-out times and cancellation tiers (owning moderator)' })
  @ApiOkResponse({ description: 'The times, the tiers (longest notice first) and the incremented policyVersion.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (duplicate daysBefore, refundPercent outside 0-100, time not HH:mm)' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  setPolicies(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: SetHotelPoliciesDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.hotels.setPolicies(id, dto, auth);
  }

  @Post(':id/images')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @UseInterceptors(MediaUpload())
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    description: 'One JPEG or PNG, at most 5 MB; at most 5 images per hotel (GEN-08).',
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary: 'HTL-01 / GEN-08: attach a photo to your own hotel (owning moderator)',
    description:
      "Validation, the 5 MB cap, the five-per-hotel cap and the file belong to P2's MediaService. Returns the stored image (its `_id` is what DELETE takes) and the hotel's `photos`.",
  })
  @ApiCreatedResponse({ description: '`{ image, photos }`.' })
  @ApiBadRequestResponse({ description: 'UPLOAD_REJECTED (no file, not JPEG or PNG, over 5 MB, already 5 photos)' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (unknown hotel)' })
  uploadImage(
    @Param('id', ParseObjectIdPipe) id: string,
    @UploadedFile() file: UploadedMediaFile | undefined,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.hotels.addImage(id, file, auth);
  }

  @Delete(':id/images/:imageId')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-01 / GEN-08: remove a photo from your own hotel (owning moderator)' })
  @ApiOkResponse({ description: '`{ deleted: true, photos }`. The media row and its file go together.' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  @ApiNotFoundResponse({ description: "NOT_FOUND (unknown hotel, or an image that is not this hotel's)" })
  removeImage(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('imageId', ParseObjectIdPipe) imageId: string,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.hotels.removeImage(id, imageId, auth);
  }

  @Get(':id/availability')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({
    summary: 'HTL-08: each room\'s status for a date range - Available, Booked (with the reservation reference) or Blocked (owning moderator)',
    description:
      'Rooms are paged ten at a time. `from` is inclusive and `to` exclusive. A held, unpaid night is `booked` with `held: true` and no reference yet. A blocked night carries a `reason`: `deactivated`, `outside_availability` or the moderator\'s own.',
  })
  @ApiOkResponse({ description: 'Paged room statuses; `meta` also carries from, to and nights.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (bad dates, to not after from, range over 92 nights)' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  availability(
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: RoomStatusQueryDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.rooms.statusReport(id, query, auth);
  }

  @Post(':id/rooms')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-03: add a room (owning moderator)' })
  @ApiCreatedResponse({ description: 'The room, with no availability windows yet.' })
  @ApiConflictResponse({ description: 'DUPLICATE room number within the hotel' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (beds or occupancy under 1, price not above 0)' })
  addRoom(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: CreateRoomDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.rooms.create(id, dto, auth);
  }

  @Patch(':id/rooms/:roomId')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-05, HTL-06: edit a room or deactivate it (owning moderator)' })
  @ApiOkResponse({ description: 'The updated room. A price change never touches existing reservations.' })
  @ApiConflictResponse({ description: 'ROOM_UNAVAILABLE - deactivation overlaps a Confirmed or unexpired held night' })
  updateRoom(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('roomId', ParseObjectIdPipe) roomId: string,
    @Body() dto: UpdateRoomDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.rooms.update(id, roomId, dto, auth);
  }

  @Delete(':id/rooms/:roomId')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-06: delete a room that has never been reserved (owning moderator)' })
  @ApiOkResponse({ description: '`{ id, deleted: true }`.' })
  @ApiConflictResponse({ description: 'ROOM_UNAVAILABLE - the room has been reserved; deactivate it instead' })
  removeRoom(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('roomId', ParseObjectIdPipe) roomId: string,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.rooms.remove(id, roomId, auth);
  }

  @Post(':id/rooms/:roomId/availability')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-04: add a non-overlapping availability window to a room (owning moderator)' })
  @ApiCreatedResponse({ description: 'The room with its windows. Ranges are [from, to): `to` is exclusive.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (bad dates, from not before to, overlaps an existing window)' })
  addWindow(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('roomId', ParseObjectIdPipe) roomId: string,
    @Body() dto: DateRangeDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.rooms.addWindow(id, roomId, dto, auth);
  }

  @Patch(':id/rooms/:roomId/availability')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-05, HTL-06: replace a room\'s availability windows and/or blocked ranges (owning moderator)' })
  @ApiOkResponse({ description: 'The room with its windows and blocked ranges.' })
  @ApiConflictResponse({
    description:
      'ROOM_UNAVAILABLE - a blocked range covers, or a removed window uncovers, a Confirmed or unexpired held night; `details` lists the nights and reservation references',
  })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (bad or overlapping ranges)' })
  updateAvailability(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('roomId', ParseObjectIdPipe) roomId: string,
    @Body() dto: UpdateAvailabilityDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.rooms.updateAvailability(id, roomId, dto, auth);
  }
}
