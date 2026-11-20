import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import type { AuthContext } from '../../common/auth/auth.decorators';
import { extractDuplicateFields, isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { buildPage, pageQuery, Paginated } from '../../common/pagination/pagination';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { parseObjectId } from '../../common/validation/object-id';
import { User } from '../../database/schemas/user.schema';
import { HotelAccessService } from '../../modules/hotels/hotel-access.service';
import { displayUserName } from '../../modules/users/user-profile';
import { HotelBookingService } from '../booking/hotel-booking.service';
import { StoredBooking } from '../booking/booking-view';
import { RATING_MAX, RATING_MIN, REVIEW_COMMENT_MAX, REVIEW_REPLY_MAX } from '../hotel-booking.constants';
import { HOTEL_MODEL, HotelRecord, hotelRatingUpdate } from '../hotel-fields';
import { HotelFailure } from '../hotel-failure';
import { REVIEW_MODEL, ReviewModel } from '../schemas/review.schema';

interface StoredReview {
  _id: Types.ObjectId;
  hotelId: Types.ObjectId;
  bookingId: Types.ObjectId;
  userId: Types.ObjectId;
  rating: number;
  comment?: string;
  reply?: { body: string; moderatorId: Types.ObjectId; at: Date } | null;
  isHidden: boolean;
  createdAt: Date;
}

export interface ReviewView {
  id: string;
  hotelId: string;
  bookingId: string;
  userId: string;
  /** "Deleted user" when the author is deactivated (ACC-12). */
  author: string;
  rating: number;
  comment?: string;
  reply?: { body: string; at: Date };
  createdAt: Date;
}

/** HTL-24 (`api-conventions.md` 5): the list envelope, with the hotel's rating summary in `meta`. */
export type HotelReviewsPage = Paginated<ReviewView> & { meta: { ratingAvg: number; ratingCount: number } };

function toReviewView(review: StoredReview, authors: Map<string, string>): ReviewView {
  return {
    id: String(review._id),
    hotelId: String(review.hotelId),
    bookingId: String(review.bookingId),
    userId: String(review.userId),
    // Accounts are deactivated, never deleted (ACC-12), so a missing author is a broken reference.
    author: authors.get(String(review.userId)) ?? 'Deleted user',
    rating: review.rating,
    ...(review.comment !== undefined && { comment: review.comment }),
    ...(review.reply && { reply: { body: review.reply.body, at: review.reply.at } }),
    createdAt: review.createdAt,
  };
}

function assertRating(rating: unknown): void {
  if (!Number.isInteger(rating) || (rating as number) < RATING_MIN || (rating as number) > RATING_MAX) {
    throw HotelFailure.validation('rating', `must be a whole number from ${RATING_MIN} to ${RATING_MAX}`);
  }
}

function cleanComment(comment: string): string {
  const trimmed = comment.trim();
  if (trimmed.length > REVIEW_COMMENT_MAX) {
    throw HotelFailure.validation('comment', `must be at most ${REVIEW_COMMENT_MAX} characters`);
  }
  return trimmed;
}

/** Rounded for display and for the rating filter; the count is exact. */
function roundAverage(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * HTL-23: the hotel's average and count over its visible reviews. A plain function
 * so the lane's demo seed, which runs without the app's DI, stores the same figures.
 */
export async function recalculateHotelRating(
  reviews: Model<ReviewModel>,
  hotels: Model<HotelRecord>,
  hotelId: Types.ObjectId,
  session: ClientSession | null,
): Promise<void> {
  const [summary] = await reviews
    .aggregate<{ average: number; count: number }>([
      { $match: { hotelId, isHidden: false } },
      { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } },
    ])
    .session(session);
  await hotels.updateOne(
    { _id: hotelId },
    hotelRatingUpdate(summary ? roundAverage(summary.average) : 0, summary?.count ?? 0),
    { session: session ?? undefined },
  );
}

/**
 * HTL-23, HTL-24, HTL-26. Each write recalculates the hotel's rating in the
 * same transaction, so the stored average never disagrees with the reviews.
 */
@Injectable()
export class HotelReviewsService {
  constructor(
    @InjectModel(REVIEW_MODEL) private readonly reviews: Model<ReviewModel>,
    @InjectModel(HOTEL_MODEL) private readonly hotels: Model<HotelRecord>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly bookingService: HotelBookingService,
    private readonly transactions: TransactionRunner,
    private readonly access: HotelAccessService,
  ) {}

  /**
   * HTL-23: one review per Completed reservation, however many rooms it has.
   * A Confirmed stay whose check-out has already passed is completed first, so
   * the completion job's lag never refuses an eligible guest.
   */
  async createReview(
    bookingId: Types.ObjectId | string,
    userId: Types.ObjectId | string,
    input: { rating: number; comment?: string },
    now: Date = new Date(),
  ): Promise<ReviewView> {
    assertRating(input.rating);
    const comment = input.comment === undefined ? undefined : cleanComment(input.comment);

    return this.transactions.run(async (session) => {
      const booking = await this.bookingService.ownBooking(bookingId, userId, session);
      const status = await this.statusAfterLazyCompletion(booking, now, session);
      if (status !== 'completed') {
        throw HotelFailure.reviewNotEligible(String(booking._id), status);
      }

      let created: StoredReview;
      try {
        const [doc] = await this.reviews.create(
          [
            {
              hotelId: booking.hotelId,
              bookingId: booking._id,
              userId: booking.userId,
              rating: input.rating,
              ...(comment !== undefined && comment !== '' && { comment }),
            },
          ],
          { session },
        );
        created = doc.toObject() as StoredReview;
      } catch (err) {
        // The unique bookingId index is the guarantee, not a prior read.
        if (isDuplicateKeyError(err) && extractDuplicateFields(err).includes('bookingId')) throw HotelFailure.reviewExists(String(booking._id));
        throw err;
      }

      await this.recalculateHotelRating(booking.hotelId, session);
      return (await this.withAuthors([created], session))[0];
    });
  }

  /** HTL-23: the author changes the rating, the comment, or both; `comment: null` removes it. */
  async updateReview(
    reviewId: Types.ObjectId | string,
    userId: Types.ObjectId | string,
    input: { rating?: number; comment?: string | null },
  ): Promise<ReviewView> {
    if (input.rating === undefined && input.comment === undefined) {
      throw HotelFailure.validation('rating', 'or comment must be given');
    }
    if (input.rating !== undefined) assertRating(input.rating);
    const comment = typeof input.comment === 'string' ? cleanComment(input.comment) : input.comment;
    const removeComment = comment === null || comment === '';

    return this.transactions.run(async (session) => {
      const review = await this.authoredReview(reviewId, userId, session);
      const updated = await this.reviews
        .findOneAndUpdate(
          { _id: review._id },
          {
            ...((input.rating !== undefined || (comment !== undefined && !removeComment)) && {
              $set: {
                ...(input.rating !== undefined && { rating: input.rating }),
                ...(comment !== undefined && !removeComment && { comment }),
              },
            }),
            ...(removeComment && { $unset: { comment: 1 } }),
          },
          { session, new: true, runValidators: true },
        )
        .lean<StoredReview>();
      await this.recalculateHotelRating(review.hotelId, session);
      return (await this.withAuthors([updated!], session))[0];
    });
  }

  /** HTL-23: the author deletes the review; the hotel's rating drops it. */
  async deleteReview(reviewId: Types.ObjectId | string, userId: Types.ObjectId | string): Promise<void> {
    await this.transactions.run(async (session) => {
      const review = await this.authoredReview(reviewId, userId, session);
      await this.reviews.deleteOne({ _id: review._id }, { session });
      await this.recalculateHotelRating(review.hotelId, session);
    });
  }

  /** HTL-24 / GEN-10: public; newest first, hidden reviews visible only to author or admin. */
  async listHotelReviews(
    hotelId: Types.ObjectId | string,
    page?: number,
    auth?: AuthContext,
  ): Promise<HotelReviewsPage> {
    const id = parseObjectId(hotelId, 'hotelId');
    const hotel = await this.hotels.findById(id).lean<HotelRecord>();
    if (!hotel) throw HotelFailure.notFound('Hotel');

    const window = pageQuery({ page });
    const visible =
      auth?.role === 'admin'
        ? { hotelId: id }
        : auth?.userId && Types.ObjectId.isValid(auth.userId)
          ? { hotelId: id, $or: [{ isHidden: false }, { userId: new Types.ObjectId(auth.userId) }] }
          : { hotelId: id, isHidden: false };
    const [total, rows] = await Promise.all([
      this.reviews.countDocuments(visible),
      this.reviews
        .find(visible)
        .sort({ createdAt: -1, _id: -1 })
        .skip(window.skip)
        .limit(window.limit)
        .lean<StoredReview[]>(),
    ]);

    const list = buildPage(await this.withAuthors(rows, null), total, window.page);
    return { ...list, meta: { ...list.meta, ratingAvg: hotel.ratingAvg, ratingCount: hotel.ratingCount } };
  }

  /**
   * HTL-26 (bonus): one reply, by the moderator bound to the review's hotel
   * (P5's HotelAccessService reads the binding from the user, ADR-0003).
   * A hidden review cannot be seen by the moderator, so it is NOT_FOUND; its reply hides with it.
   */
  async replyToReview(
    reviewId: Types.ObjectId | string,
    auth: AuthContext,
    body: string,
    now: Date = new Date(),
  ): Promise<ReviewView> {
    const text = body.trim();
    if (text.length === 0 || text.length > REVIEW_REPLY_MAX) {
      throw HotelFailure.validation('body', `must be 1 to ${REVIEW_REPLY_MAX} characters`);
    }
    const id = parseObjectId(reviewId, 'reviewId');
    const review = await this.reviews.findOne({ _id: id, isHidden: false }).lean<StoredReview>();
    if (!review) throw HotelFailure.notFound('Review');
    await this.access.requireOwnedHotel(String(review.hotelId), auth);

    // Conditional on visible and no reply yet, so two concurrent replies cannot both land.
    const updated = await this.reviews
      .findOneAndUpdate(
        { _id: id, isHidden: false, reply: null },
        { $set: { reply: { body: text, moderatorId: parseObjectId(auth.userId, 'moderatorId'), at: now } } },
        { new: true, runValidators: true },
      )
      .lean<StoredReview>();
    if (!updated) {
      const current = await this.reviews.findOne({ _id: id, isHidden: false }).lean<StoredReview>();
      if (!current) throw HotelFailure.notFound('Review');
      throw new HotelFailure('DUPLICATE', 'That review already has a reply.', [{ reviewId: String(id) }]);
    }
    return (await this.withAuthors([updated], null))[0];
  }

  /**
   * The hotel's average and count over its visible reviews (hidden ones are
   * excluded: CLAUDE.md open question 6, default). Exported for P2: GEN-10
   * hiding or deleting a review must call this in the same transaction.
   */
  async recalculateHotelRating(hotelId: Types.ObjectId, session: ClientSession | null): Promise<void> {
    await recalculateHotelRating(this.reviews, this.hotels, hotelId, session);
  }

  private async statusAfterLazyCompletion(booking: StoredBooking, now: Date, session: ClientSession): Promise<string> {
    if (booking.status !== 'confirmed') return booking.status;
    const hotel = await this.hotels.findById(booking.hotelId).session(session).lean<HotelRecord>();
    if (!hotel) return booking.status;
    return (await this.bookingService.completeIfFinished(booking, hotel, now, session)) ? 'completed' : booking.status;
  }

  /** NOT_FOUND when absent; FORBIDDEN when it is someone else's, since reviews are public. */
  private async authoredReview(
    reviewId: Types.ObjectId | string,
    userId: Types.ObjectId | string,
    session: ClientSession,
  ): Promise<StoredReview> {
    const review = await this.reviews.findById(parseObjectId(reviewId, 'reviewId')).session(session).lean<StoredReview>();
    if (!review) throw HotelFailure.notFound('Review');
    if (String(review.userId) !== String(parseObjectId(userId, 'userId'))) {
      throw HotelFailure.forbidden('Only the author can change this review.');
    }
    return review;
  }

  /** Maps reviews to their views with each author's display name, in one users query. */
  private async withAuthors(reviews: StoredReview[], session: ClientSession | null): Promise<ReviewView[]> {
    const users = await this.users
      .find({ _id: { $in: reviews.map((review) => review.userId) } }, { name: 1, status: 1 })
      .session(session)
      .lean<Array<Pick<User, 'name' | 'status'> & { _id: Types.ObjectId }>>();
    const authors = new Map(users.map((user) => [String(user._id), displayUserName(user)]));
    return reviews.map((review) => toReviewView(review, authors));
  }
}
