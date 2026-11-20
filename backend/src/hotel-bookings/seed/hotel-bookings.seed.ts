import { Logger } from '@nestjs/common';
import { hash as hashPassword } from '@node-rs/argon2';
import { randomBytes } from 'crypto';
import { Connection, Model, Schema, Types } from 'mongoose';

import { TimezoneService } from '../../common/timezone/timezone.service';
import { HotelSchema, RoomSchema } from '../../database/schemas/hotel-catalog.schema';
import { User, UserDocument, UserSchema } from '../../database/schemas/user.schema';
import { HOTEL_MODEL, HotelRecord } from '../hotel-fields';
import { expandNights } from '../inventory/nights';
import { ROOM_MODEL, RoomRecord } from '../inventory/room-inventory.service';
import { recalculateHotelRating } from '../reviews/reviews.service';
import { HOTEL_BOOKING_MODEL, HotelBookingModel, HotelBookingSchema } from '../schemas/hotel-booking.schema';
import { Payment, PaymentDocument, PaymentSchema } from '../../database/schemas/payment.schema';
import { REVIEW_MODEL, ReviewModel, ReviewSchema } from '../schemas/review.schema';
import { ROOM_NIGHT_MODEL, RoomNightModel, RoomNightSchema } from '../schemas/room-night.schema';

/** P5's demo hotel (seed.service.ts); this step only adds bookings to it. */
const DEMO_HOTEL = { name: 'Nile View Hotel', cityId: 'cairo' };
const DEMO_GUEST_EMAIL = 'hotel.guest@travel.local';
const DAY_MS = 86_400_000;

/**
 * The two demo reservations, keyed by their fixed references so a second run
 * inserts nothing. Day offsets are from today in the hotel's zone.
 */
const DEMO_BOOKINGS = [
  { reference: 'HB-DEM00001', status: 'confirmed', roomNumber: '201', fromDay: 20, nights: 2 },
  { reference: 'HB-DEM00002', status: 'completed', roomNumber: '101', fromDay: -10, nights: 2 },
] as const;
const DEMO_REVIEW = { rating: 5, comment: 'Quiet room, friendly staff and a lovely view of the Nile.' };

function model<T>(connection: Connection, name: string, schema: Schema): Model<T> {
  return (connection.models[name] ?? connection.model(name, schema)) as unknown as Model<T>;
}

/**
 * Lane P6's demo rows for the Swagger walkthrough (HTL-20, HTL-22, HTL-23, HTL-24):
 * on P5's demo hotel, a verified guest with one Confirmed booking (reference, booked
 * room-nights, a refund preview to show) and one Completed booking with a review,
 * the hotel's rating recalculated by the same function the reviews service uses.
 *
 * Idempotent (PLAN.md 3): the guest is keyed by email and each booking by its
 * reference. Runs after P5's catalog seed, which creates the hotel and rooms.
 */
export async function seedHotelBookingsDemo(connection: Connection, logger = new Logger('HotelBookingsSeed')): Promise<void> {
  const hotels = model<HotelRecord>(connection, HOTEL_MODEL, HotelSchema);
  const rooms = model<RoomRecord>(connection, ROOM_MODEL, RoomSchema);
  const users = model<UserDocument>(connection, User.name, UserSchema);
  const bookings = model<HotelBookingModel>(connection, HOTEL_BOOKING_MODEL, HotelBookingSchema);
  const payments = model<PaymentDocument>(connection, Payment.name, PaymentSchema);
  const roomNights = model<RoomNightModel>(connection, ROOM_NIGHT_MODEL, RoomNightSchema);
  const reviews = model<ReviewModel>(connection, REVIEW_MODEL, ReviewSchema);

  const hotel = await hotels.findOne(DEMO_HOTEL).lean<HotelRecord>();
  if (!hotel) {
    logger.warn(`Demo hotel "${DEMO_HOTEL.name}" is missing; run P5's catalog seed first. Skipped hotel bookings.`);
    return;
  }

  const guestId = await ensureGuest(users, logger);
  const timezone = new TimezoneService();
  const today = (offset: number) => timezone.dateInZone(new Date(Date.now() + offset * DAY_MS), hotel.timeZone);

  for (const demo of DEMO_BOOKINGS) {
    const existingBooking = await bookings
      .findOne({ reference: demo.reference }, { _id: 1, totalMinor: 1, createdAt: 1 })
      .lean();
    if (existingBooking) {
      await ensureSeededPayment(payments, existingBooking._id as Types.ObjectId, guestId, demo.reference, existingBooking.totalMinor);
      logger.log(`Hotel booking ${demo.reference} already exists; left unchanged.`);
      continue;
    }
    const room = await rooms.findOne({ hotelId: hotel._id, roomNumber: demo.roomNumber }).lean<RoomRecord>();
    if (!room) {
      logger.warn(`Demo room ${demo.roomNumber} is missing; skipped ${demo.reference}.`);
      continue;
    }

    const checkIn = today(demo.fromDay);
    const checkOut = today(demo.fromDay + demo.nights);
    const nights = expandNights(checkIn, checkOut);
    if (await roomNights.exists({ roomId: room._id, date: { $in: nights } })) {
      logger.warn(`Room ${demo.roomNumber} is already taken on ${checkIn}..${checkOut}; skipped ${demo.reference}.`);
      continue;
    }

    const bookedAt = new Date(Date.now() + (demo.fromDay - 30) * DAY_MS);
    const subtotalMinor = nights.length * room.pricePerNightMinor;
    const [booking] = await bookings.create([
      {
        reference: demo.reference,
        userId: guestId,
        hotelId: hotel._id,
        rooms: [
          {
            roomId: room._id,
            roomNumber: room.roomNumber,
            pricePerNightMinor: room.pricePerNightMinor,
            nights: nights.length,
            guests: { adults: 2, children: 0 },
            subtotalMinor,
          },
        ],
        checkIn,
        checkOut,
        totalMinor: subtotalMinor,
        status: demo.status,
        holdExpiresAt: new Date(bookedAt.getTime() + 10 * 60_000),
        policySnapshot: {
          policyVersion: hotel.policyVersion,
          cancellationTiers: hotel.cancellationTiers,
          checkInTime: hotel.checkInTime ?? '14:00',
          checkOutTime: hotel.checkOutTime ?? '12:00',
        },
        policyAcceptedAt: bookedAt,
        ...(demo.status === 'completed' && { completedAt: new Date(Date.now() + (demo.fromDay + demo.nights) * DAY_MS) }),
      },
    ]);
    // A Confirmed or Completed stay keeps its booked nights; only cancellation releases them.
    await roomNights.insertMany(
      nights.map((date) => ({ roomId: room._id, hotelId: hotel._id, date, bookingId: booking._id, state: 'booked' })),
    );
    await rooms.updateOne({ _id: room._id }, { $set: { everReserved: true } });

    await ensureSeededPayment(payments, booking._id, guestId, demo.reference, subtotalMinor, bookedAt);
    if (demo.status === 'completed') {
      await reviews.create({ hotelId: hotel._id, bookingId: booking._id, userId: guestId, ...DEMO_REVIEW });
      await recalculateHotelRating(reviews, hotels, hotel._id, null);
    }
    logger.log(`Hotel booking ${demo.reference}: ${demo.status}, room ${demo.roomNumber}, ${checkIn}..${checkOut}.`);
  }
}

async function ensureSeededPayment(
  payments: Model<PaymentDocument>,
  bookingId: Types.ObjectId,
  userId: Types.ObjectId,
  reference: string,
  amountMinor: number,
  createdAt = new Date(),
): Promise<void> {
  await payments.updateOne(
    { bookingType: 'hotel', bookingId, purpose: 'booking' },
    {
      $setOnInsert: {
        bookingType: 'hotel',
        bookingId,
        userId,
        amountMinor,
        currency: (process.env.PLATFORM_CURRENCY ?? 'USD').toUpperCase(),
        stripePaymentIntentId: `pi_seed_${reference.toLowerCase()}`,
        status: 'succeeded',
        purpose: 'booking',
        createdAt,
      },
    },
    { upsert: true },
  );
}

/** A verified registered user, as `POST /api/auth/register` makes one. The password is shown once. */
async function ensureGuest(users: Model<UserDocument>, logger: Logger): Promise<Types.ObjectId> {
  const existing = await users.findOne({ email: DEMO_GUEST_EMAIL }, { _id: 1 }).lean();
  if (existing) return existing._id as Types.ObjectId;

  const password = `Guest-${randomBytes(6).toString('hex')}9`;
  const now = new Date();
  const guest = await users.create({
    name: 'Nour Hassan',
    email: DEMO_GUEST_EMAIL,
    passwordHash: await hashPassword(password),
    preferredCurrency: (process.env.PLATFORM_CURRENCY ?? 'USD').toUpperCase(),
    role: 'user',
    status: 'active',
    mustChangePassword: false,
    consentAcceptedAt: now,
    emailVerifiedAt: now,
    failedLoginAttempts: 0,
  });
  logger.log(`Created demo guest ${DEMO_GUEST_EMAIL} with password ${password} (shown once).`);
  return guest._id;
}
