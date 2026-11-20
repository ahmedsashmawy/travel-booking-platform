import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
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

import { CurrentAuth, OptionalAuth, Roles } from '../../common/auth/auth.decorators';
import type { AuthContext } from '../../common/auth/auth.decorators';
import { PageQueryDto } from '../../common/pagination/pagination';
import { ParseObjectIdPipe } from '../../common/validation/parse-object-id.pipe';
import { CreateReviewDto, ReplyToReviewDto, UpdateReviewDto } from '../dto/review.dto';
import { HotelReviewsService } from './reviews.service';

const AUTH_REQUIRED = 'AUTH_REQUIRED: no session; `details` carries the requested path (ACC-10)';
const REVIEW_VIEW = 'id, hotelId, bookingId, userId, author ("Deleted user" when deactivated), rating, comment, reply, createdAt';

/** Hotel reviews (P6): one per Completed reservation, its author's edits, the public list and the moderator's reply. */
@ApiTags('Hotels')
@Controller()
export class HotelReviewsController {
  constructor(private readonly reviews: HotelReviewsService) {}

  @Post('hotel-bookings/:id/review')
  @Roles('user')
  @ApiCookieAuth('access')
  @ApiOperation({
    summary: 'HTL-23: review my Completed reservation (one review per reservation, whatever its room count)',
    description: 'A Confirmed stay whose check-out has passed in the hotel\'s zone is completed first, so the completion job\'s lag never refuses it. The hotel\'s average is recalculated.',
  })
  @ApiCreatedResponse({ description: `The review: ${REVIEW_VIEW}.` })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: rating not a whole number 1-5, comment over 1000 characters' })
  @ApiUnauthorizedResponse({ description: AUTH_REQUIRED })
  @ApiForbiddenResponse({ description: 'REVIEW_NOT_ELIGIBLE: the reservation is not Completed (`details` carries its status); FORBIDDEN: not a registered user' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such booking, or it is another user\'s' })
  @ApiConflictResponse({ description: 'DUPLICATE: this reservation already has a review' })
  create(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseObjectIdPipe) bookingId: string,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviews.createReview(bookingId, auth.userId, dto);
  }

  @OptionalAuth()
  @Get('hotels/:id/reviews')
  @ApiOperation({ summary: 'HTL-24: the reviews of a hotel, newest first', description: 'Public (shows hidden reviews only to their author or an admin). 10 per page.' })
  @ApiOkResponse({
    description: `\`{ data, meta }\`; \`meta\` also carries the hotel's \`ratingAvg\` and \`ratingCount\` (api-conventions.md 5). Each review: ${REVIEW_VIEW}.`,
    schema: {
      example: {
        data: [
          {
            id: '6740a1f2c3d4e5f6a7b8c9e1',
            hotelId: '6740a1f2c3d4e5f6a7b8c9d0',
            bookingId: '6740a1f2c3d4e5f6a7b8c9e0',
            userId: '6740a1f2c3d4e5f6a7b8c9a1',
            author: 'Nour Hassan',
            rating: 5,
            comment: 'Quiet room, friendly staff and a lovely view of the Nile.',
            reply: { body: 'Thank you for staying with us.', at: '2026-11-20T10:00:00.000Z' },
            createdAt: '2026-11-19T18:30:00.000Z',
          },
        ],
        meta: { page: 1, limit: 10, total: 1, totalPages: 1, ratingAvg: 5, ratingCount: 1 },
      },
    },
  })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: bad id or page' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such hotel' })
  listForHotel(
    @Param('id', ParseObjectIdPipe) hotelId: string,
    @Query() query: PageQueryDto,
    @CurrentAuth() auth?: AuthContext,
  ) {
    return this.reviews.listHotelReviews(hotelId, query.page, auth);
  }

  @Patch('reviews/:id')
  @Roles('user')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-23: edit my review (rating and/or comment)', description: '`comment: null` removes the comment. The hotel\'s average is recalculated.' })
  @ApiOkResponse({ description: `The updated review: ${REVIEW_VIEW}.` })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: neither field given, rating not 1-5, comment over 1000 characters' })
  @ApiUnauthorizedResponse({ description: AUTH_REQUIRED })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: not the author' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such review' })
  update(@CurrentAuth() auth: AuthContext, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: UpdateReviewDto) {
    return this.reviews.updateReview(id, auth.userId, dto);
  }

  @Delete('reviews/:id')
  @Roles('user')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-23: delete my review', description: 'The hotel\'s average is recalculated without it.' })
  @ApiOkResponse({ description: '`{ id, deleted: true }`.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: the id is not an ObjectId' })
  @ApiUnauthorizedResponse({ description: AUTH_REQUIRED })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: not the author' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such review' })
  async remove(@CurrentAuth() auth: AuthContext, @Param('id', ParseObjectIdPipe) id: string) {
    await this.reviews.deleteReview(id, auth.userId);
    return { id, deleted: true };
  }

  @Post('reviews/:id/reply')
  @Roles('moderator')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'HTL-26 (bonus): reply once to a review of my hotel (its moderator only)', description: 'The reply is hidden with the review.' })
  @ApiCreatedResponse({ description: `The review with its reply: ${REVIEW_VIEW}.` })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED: empty reply or over 500 characters' })
  @ApiUnauthorizedResponse({ description: AUTH_REQUIRED })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: not a moderator, or the moderator of another hotel' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no such review, or it is hidden' })
  @ApiConflictResponse({ description: 'DUPLICATE: the review already has a reply' })
  reply(@CurrentAuth() auth: AuthContext, @Param('id', ParseObjectIdPipe) id: string, @Body() dto: ReplyToReviewDto) {
    return this.reviews.replyToReview(id, auth, dto.body);
  }
}
