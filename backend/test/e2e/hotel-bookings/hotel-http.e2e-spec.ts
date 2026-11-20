import { Types } from 'mongoose';
import Stripe from 'stripe';
import request from 'supertest';

import { HotelBookingService } from '../../../src/hotel-bookings/booking/hotel-booking.service';
import { RoomOccupancyAdapter } from '../../../src/hotel-bookings/inventory/room-occupancy.adapter';
import { ROOM_OCCUPANCY, RoomOccupancyPort } from '../../../src/modules/hotels/ports/room-occupancy.port';
import { Agent, Harness, createHarness, newAgent, registerUser, resetDatabase } from '../harness';
import { dates, day, insertNights, seedHotel, seedHotelReference, seedRoom } from '../hotel-fixtures';

// HTL-21: a real P7 payment, confirmed by a locally signed Stripe webhook.
process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_hotel_http_e2e';
delete process.env.STRIPE_SECRET_KEY;
const stripe = new Stripe('sk_test_dummy');

/**
 * Lane P6 through HTTP: the real app, P1's session cookies and P5's catalog routes
 * for setup. Confirmation has no route (P7 calls the service), so it goes through
 * HotelBookingService, as P7 will.
 */
describe('Hotel booking lane over HTTP (HTL-11..HTL-26)', () => {
  let harness: Harness;
  let bookingService: HotelBookingService;

  beforeAll(async () => {
    harness = await createHarness();
    bookingService = harness.app.get(HotelBookingService);
  });
  afterAll(async () => {
    await harness?.close();
  });
  beforeEach(async () => {
    await resetDatabase(harness.connection);
    await seedHotelReference(harness);
  });

  const count = (collection: string) => harness.connection.collection(collection).countDocuments();

  /** An active Cairo hotel with tiers, its moderator, and `rooms` rooms open for the next year. */
  async function hotelWithRooms(
    rooms: Array<Record<string, unknown>> = [{}],
    tiers = [{ daysBefore: 0, refundPercent: 0 }],
  ): Promise<{ hotelId: string; moderator: Agent; roomIds: string[] }> {
    const { hotelId, moderator } = await seedHotel(harness, { name: `Hotel ${new Types.ObjectId()}` });
    await moderator
      .put(`/api/hotels/${hotelId}/policies`)
      .send({ checkInTime: '14:00', checkOutTime: '12:00', cancellationTiers: tiers })
      .expect(200);
    const roomIds: string[] = [];
    for (const [i, room] of rooms.entries()) {
      roomIds.push(await seedRoom(moderator, hotelId, { roomNumber: String(101 + i), ...room }));
    }
    return { hotelId, moderator, roomIds };
  }

  const holdBody = (hotelId: string, roomIds: string[], checkIn = day(10), checkOut = day(12)) => ({
    hotelId,
    checkIn,
    checkOut,
    rooms: roomIds.map((roomId) => ({ roomId, adults: 1, childAges: [] })),
  });

  async function confirmedBooking(guest: Agent, hotelId: string, roomIds: string[], checkIn = day(10), checkOut = day(12)) {
    const held = await guest.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds, checkIn, checkOut)).expect(201);
    const confirmed = await bookingService.confirmAfterPayment(held.body.id, new Types.ObjectId());
    return confirmed;
  }

  /** Accept policies, create a PaymentIntent and confirm it with a signed webhook. */
  async function payForBooking(guest: Agent, bookingId: string) {
    const policies = await guest.get(`/api/bookings/hotel/${bookingId}/policies`).expect(200);
    await guest
      .post(`/api/bookings/hotel/${bookingId}/accept-policies`)
      .send({ policyVersion: policies.body.policyVersion })
      .expect(201);

    const created = await guest
      .post('/api/payments')
      .send({ bookingType: 'hotel', bookingId })
      .expect(201);
    const payment = await harness.connection
      .collection('payments')
      .findOne({ _id: new Types.ObjectId(created.body.paymentId) });
    if (!payment) throw new Error('The intent row was not stored.');

    const payload = JSON.stringify({
      id: `evt_hotel_${bookingId}`,
      object: 'event',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: payment.stripePaymentIntentId,
          object: 'payment_intent',
          status: 'succeeded',
          amount: payment.amountMinor,
          currency: payment.currency.toLowerCase(),
        },
      },
    });
    await request(harness.server)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set(
        'stripe-signature',
        stripe.webhooks.generateTestHeaderString({
          payload,
          secret: process.env.STRIPE_WEBHOOK_SECRET as string,
        }),
      )
      .send(payload)
      .expect(200);

    return { paymentId: String(payment._id), intentId: String(payment.stripePaymentIntentId), amountMinor: payment.amountMinor };
  }

  describe('routing (api-conventions.md 12)', () => {
    it('GET /api/hotels/search reaches the search, not P5\'s GET /api/hotels/:id', async () => {
      await hotelWithRooms();
      const res = await newAgent(harness)
        .get(`/api/hotels/search?cityId=cairo&checkIn=${day(10)}&checkOut=${day(12)}&guests=1`)
        .expect(200);
      expect(res.body.meta).toMatchObject({ page: 1, limit: 10, total: 1 });
      expect(res.body.data[0]).toMatchObject({ cityId: 'cairo', priceMinor: 120_000, freeRoomCount: 1 });
    });
  });

  describe('HTL-11, HTL-12 search', () => {
    const search = (query: string) =>
      newAgent(harness).get(`/api/hotels/search?cityId=cairo&checkIn=${day(10)}&checkOut=${day(12)}&guests=2&${query}`);

    async function threeHotels() {
      const cheap = await hotelWithRooms([{ pricePerNightMinor: 5_000 }, { pricePerNightMinor: 90_000 }]);
      const mid = await hotelWithRooms([{ pricePerNightMinor: 20_000 }]);
      const dear = await hotelWithRooms([{ pricePerNightMinor: 50_000 }]);
      const rate = (hotelId: string, ratingAvg: number) =>
        harness.connection
          .collection('hotels')
          .updateOne({ _id: new Types.ObjectId(hotelId) }, { $set: { ratingAvg, ratingCount: ratingAvg ? 3 : 0 } });
      await rate(cheap.hotelId, 3.5);
      await rate(mid.hotelId, 4.5);
      // `dear` stays unrated.
      return { cheap: cheap.hotelId, mid: mid.hotelId, dear: dear.hotelId };
    }

    it('filters on the cheapest qualifying room\'s nightly price, inclusive', async () => {
      const ids = await threeHotels();
      const res = await search('minPriceMinor=5000&maxPriceMinor=20000').expect(200);
      expect(res.body.data.map((h: { id: string }) => h.id)).toEqual([ids.cheap, ids.mid]);
      expect(res.body.data[0].priceMinor).toBe(5_000);
    });

    it('excludes unrated hotels when a minimum rating is set', async () => {
      const ids = await threeHotels();
      const res = await search('minRating=3').expect(200);
      expect(res.body.data.map((h: { id: string }) => h.id).sort()).toEqual([ids.cheap, ids.mid].sort());
    });

    it('sorts by price and by rating, both ways', async () => {
      const ids = await threeHotels();
      const order = async (query: string) => (await search(query).expect(200)).body.data.map((h: { id: string }) => h.id);
      expect(await order('sort=price&order=asc')).toEqual([ids.cheap, ids.mid, ids.dear]);
      expect(await order('sort=price&order=desc')).toEqual([ids.dear, ids.mid, ids.cheap]);
      expect((await order('sort=rating&order=desc')).slice(0, 2)).toEqual([ids.mid, ids.cheap]);
      expect((await order('sort=rating&order=asc')).slice(-2)).toEqual([ids.cheap, ids.mid]);
    });

    it('rejects a search with neither city nor country', async () => {
      const res = await newAgent(harness)
        .get(`/api/hotels/search?checkIn=${day(10)}&checkOut=${day(12)}&guests=1`)
        .expect(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    });
  });

  describe('HTL-15 available rooms', () => {
    it('a room free for only part of the stay is not offered; a lapsed hold does not hide a room', async () => {
      const { hotelId, moderator, roomIds } = await hotelWithRooms([{}, {}]);
      const partial = await seedRoom(moderator, hotelId, { roomNumber: '201' }, { from: day(0), to: day(11) });
      await insertNights(harness, {
        roomId: roomIds[1],
        hotelId,
        dates: [day(10)],
        state: 'held',
        expiresAt: new Date(Date.now() - 1000),
      });

      const res = await newAgent(harness)
        .get(`/api/hotels/${hotelId}/rooms/available?checkIn=${day(10)}&checkOut=${day(12)}`)
        .expect(200);
      const offered = res.body.data.map((r: { id: string }) => r.id);
      expect(offered.sort()).toEqual([...roomIds].sort());
      expect(offered).not.toContain(partial);
      expect(res.body.data[0]).toMatchObject({ pricePerNightMinor: 120_000, totalStayPriceMinor: 240_000 });

      const guest = await registerUser(harness);
      await guest.agent.post('/api/hotel-bookings').send(holdBody(hotelId, [roomIds[1]])).expect(201);
      const refused = await guest.agent.post('/api/hotel-bookings').send(holdBody(hotelId, [partial])).expect(409);
      expect(refused.body.error).toBe('ROOM_UNAVAILABLE');
    });
  });

  describe('HTL-16, HTL-18 hold', () => {
    it('2 parallel holds on the same room-night: exactly 1 succeeds, the other is ROOM_UNAVAILABLE', async () => {
      const { hotelId, roomIds } = await hotelWithRooms();
      const [a, b] = await Promise.all([registerUser(harness), registerUser(harness)]);
      const results = await Promise.all([
        a.agent.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds)),
        b.agent.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds, day(11), day(13))),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409)?.body.error).toBe('ROOM_UNAVAILABLE');
      expect(await count('hotel_bookings')).toBe(1);
    });

    it('holds every room for 10 minutes with a server-computed total and no reference', async () => {
      const { hotelId, roomIds } = await hotelWithRooms([{ pricePerNightMinor: 10_000 }, { pricePerNightMinor: 15_000 }]);
      const guest = await registerUser(harness);
      const res = await guest.agent.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds)).expect(201);
      expect(res.body).toMatchObject({ status: 'pending_payment', nights: 2, totalMinor: 50_000 });
      expect(res.body.reference).toBeUndefined();
      const ttl = new Date(res.body.holdExpiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(9 * 60_000);
      expect(ttl).toBeLessThanOrEqual(10 * 60_000);
      expect(await count('room_nights')).toBe(4);
    });

    it('multi-room is all-or-nothing, and a failed hold writes no booking and no room-nights', async () => {
      const { hotelId, roomIds } = await hotelWithRooms([{}, {}]);
      const first = await registerUser(harness);
      await first.agent.post('/api/hotel-bookings').send(holdBody(hotelId, [roomIds[1]], day(11), day(12))).expect(201);

      const guest = await registerUser(harness);
      const res = await guest.agent.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds)).expect(409);
      expect(res.body.error).toBe('ROOM_UNAVAILABLE');
      expect(await count('hotel_bookings')).toBe(1);
      expect(await count('room_nights')).toBe(1);
    });

    it('a confirmed stay keeps its room-nights past the hold expiry; the sweep leaves them', async () => {
      const { hotelId, roomIds } = await hotelWithRooms();
      const guest = await registerUser(harness);
      const confirmed = await confirmedBooking(guest.agent, hotelId, roomIds);
      expect(confirmed.reference).toMatch(/^HB-/);

      expect(await bookingService.expireLapsedHolds(new Date(Date.now() + 60 * 60_000))).toBe(0);
      const nights = await harness.connection.collection('room_nights').find().toArray();
      expect(nights.map((n) => n.state)).toEqual(['booked', 'booked']);
      const other = await registerUser(harness);
      await other.agent.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds)).expect(409);
    });

    it('requires a session (AUTH_REQUIRED), a verified email (EMAIL_NOT_VERIFIED) and the user role', async () => {
      const { hotelId, moderator, roomIds } = await hotelWithRooms();
      const anonymous = await newAgent(harness).post('/api/hotel-bookings').send(holdBody(hotelId, roomIds)).expect(401);
      expect(anonymous.body.error).toBe('AUTH_REQUIRED');

      const guest = await registerUser(harness);
      await harness.connection
        .collection('users')
        .updateOne({ _id: new Types.ObjectId(guest.id) }, { $unset: { emailVerifiedAt: 1 } });
      const unverified = await guest.agent.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds)).expect(403);
      expect(unverified.body.error).toBe('EMAIL_NOT_VERIFIED');

      await moderator.post('/api/hotel-bookings').send(holdBody(hotelId, roomIds)).expect(403);
      expect(await count('hotel_bookings')).toBe(0);
    });
  });

  describe('HTL-20, HTL-21 my bookings and cancellation', () => {
    it('lists my bookings with their group, and another user\'s booking is NOT_FOUND', async () => {
      const { hotelId, roomIds } = await hotelWithRooms();
      const owner = await registerUser(harness);
      const booking = await confirmedBooking(owner.agent, hotelId, roomIds);

      const list = await owner.agent.get('/api/hotel-bookings').expect(200);
      expect(list.body.meta).toMatchObject({ page: 1, limit: 10, total: 1 });
      expect(list.body.data[0]).toMatchObject({ id: booking.id, group: 'upcoming', status: 'confirmed' });
      expect((await owner.agent.get('/api/hotel-bookings?group=past').expect(200)).body.data).toEqual([]);

      const details = await owner.agent.get(`/api/hotel-bookings/${booking.id}`).expect(200);
      expect(details.body.cancellationPreview).toMatchObject({ allowed: true, refundPercent: 0 });

      const stranger = await registerUser(harness);
      const hidden = await stranger.agent.get(`/api/hotel-bookings/${booking.id}`).expect(404);
      expect(hidden.body.error).toBe('NOT_FOUND');
      await stranger.agent.post(`/api/hotel-bookings/${booking.id}/cancel`).send({ confirm: true }).expect(404);
      await newAgent(harness).get('/api/hotel-bookings').expect(401);
    });

    it('confirm:false previews; confirm:true at a 0% tier cancels and frees every night', async () => {
      const { hotelId, roomIds } = await hotelWithRooms();
      const owner = await registerUser(harness);
      const booking = await confirmedBooking(owner.agent, hotelId, roomIds);

      const preview = await owner.agent.post(`/api/hotel-bookings/${booking.id}/cancel`).send({ confirm: false }).expect(200);
      expect(preview.body).toMatchObject({ allowed: true, refundPercent: 0, refundMinor: 0 });
      expect(await count('room_nights')).toBe(2);

      const done = await owner.agent.post(`/api/hotel-bookings/${booking.id}/cancel`).send({ confirm: true }).expect(200);
      expect(done.body.booking.status).toBe('cancelled');
      expect(await count('room_nights')).toBe(0);
    });

    it('a refundable cancellation without a successful payment is a typed 404 and changes nothing', async () => {
      const { hotelId, roomIds } = await hotelWithRooms([{}], [{ daysBefore: 0, refundPercent: 50 }]);
      const owner = await registerUser(harness);
      const booking = await confirmedBooking(owner.agent, hotelId, roomIds);

      const res = await owner.agent.post(`/api/hotel-bookings/${booking.id}/cancel`).send({ confirm: true }).expect(404);
      expect(res.body.error).toBe('NOT_FOUND');
      const after = await owner.agent.get(`/api/hotel-bookings/${booking.id}`).expect(200);
      expect(after.body.status).toBe('confirmed');
      expect(await count('room_nights')).toBe(2);
      expect(await count('refunds')).toBe(0);
    });

    it('HTL-21: cancelling a paid booking records and sends the tiered Stripe refund', async () => {
      const { hotelId, roomIds } = await hotelWithRooms([{}], [{ daysBefore: 0, refundPercent: 50 }]);
      const owner = await registerUser(harness);
      const held = await owner.agent
        .post('/api/hotel-bookings')
        .send(holdBody(hotelId, roomIds))
        .expect(201);
      const bookingId: string = held.body.id;
      const { paymentId } = await payForBooking(owner.agent, bookingId);

      const confirmed = await owner.agent.get(`/api/hotel-bookings/${bookingId}`).expect(200);
      expect(confirmed.body.status).toBe('confirmed');
      const totalMinor: number = confirmed.body.totalMinor;

      const cancelled = await owner.agent
        .post(`/api/hotel-bookings/${bookingId}/cancel`)
        .send({ confirm: true })
        .expect(200);
      expect(cancelled.body.booking.status).toBe('cancelled');
      expect(cancelled.body.refund).toMatchObject({ allowed: true, refundPercent: 50, refundMinor: Math.floor(totalMinor / 2) });
      expect(await count('room_nights')).toBe(0);

      const refunds = await harness.connection
        .collection('refunds')
        .find({ bookingId: new Types.ObjectId(bookingId) })
        .toArray();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({
        paymentId: new Types.ObjectId(paymentId),
        bookingType: 'hotel',
        amountMinor: Math.floor(totalMinor / 2),
        currency: 'USD',
        status: 'refunded',
        reason: 'hotel_booking_cancelled',
      });
      expect(refunds[0].stripeRefundId).toMatch(/^re_local_/);

      const notifications = await harness.connection
        .collection('notifications')
        .find({ userId: new Types.ObjectId(owner.id), type: 'refund_issued' })
        .toArray();
      expect(notifications).toHaveLength(1);
      expect(notifications[0].payload).toMatchObject({
        bookingType: 'hotel',
        bookingId,
        amountMinor: Math.floor(totalMinor / 2),
        status: 'refunded',
      });
    });
  });

  describe('HTL-22 reservations and HTL-23, HTL-24, HTL-26 reviews', () => {
    /** A Confirmed two-room stay, completed by the job as if check-out had passed. */
    async function completedStay() {
      const hotel = await hotelWithRooms([{}, {}]);
      const guest = await registerUser(harness);
      const booking = await confirmedBooking(guest.agent, hotel.hotelId, hotel.roomIds);
      return { ...hotel, guest, bookingId: booking.id };
    }
    const completeAll = () => bookingService.completeFinishedStays(new Date(Date.now() + 30 * 86_400_000));

    it('a review is refused before completion, then one review per reservation whatever its room count', async () => {
      const { hotelId, guest, bookingId } = await completedStay();
      const early = await guest.agent.post(`/api/hotel-bookings/${bookingId}/review`).send({ rating: 5 }).expect(403);
      expect(early.body.error).toBe('REVIEW_NOT_ELIGIBLE');

      expect(await completeAll()).toBe(1);
      const created = await guest.agent
        .post(`/api/hotel-bookings/${bookingId}/review`)
        .send({ rating: 4, comment: 'Lovely river view.' })
        .expect(201);
      const again = await guest.agent.post(`/api/hotel-bookings/${bookingId}/review`).send({ rating: 5 }).expect(409);
      expect(again.body.error).toBe('DUPLICATE');

      const list = await newAgent(harness).get(`/api/hotels/${hotelId}/reviews`).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.meta).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1, ratingAvg: 4, ratingCount: 1 });
      expect(list.body).not.toHaveProperty('rating');

      await guest.agent.patch(`/api/reviews/${created.body.id}`).send({ rating: 2 }).expect(200);
      expect((await newAgent(harness).get(`/api/hotels/${hotelId}/reviews`)).body.meta).toMatchObject({ ratingAvg: 2, ratingCount: 1 });

      const stranger = await registerUser(harness);
      await stranger.agent.patch(`/api/reviews/${created.body.id}`).send({ rating: 5 }).expect(403);
      await guest.agent.delete(`/api/reviews/${created.body.id}`).expect(200, { id: created.body.id, deleted: true });
      expect((await newAgent(harness).get(`/api/hotels/${hotelId}/reviews`)).body.meta).toMatchObject({ ratingAvg: 0, ratingCount: 0 });
    });

    it('only the hotel\'s own moderator sees its reservations and replies to its reviews', async () => {
      const { hotelId, moderator, guest, bookingId } = await completedStay();
      const other = await hotelWithRooms();

      const reservations = await moderator.get(`/api/hotels/${hotelId}/reservations`).expect(200);
      expect(reservations.body.data).toMatchObject([{ id: bookingId, guest: { name: 'Test User' } }]);
      const refused = await other.moderator.get(`/api/hotels/${hotelId}/reservations`).expect(403);
      expect(refused.body.error).toBe('FORBIDDEN');
      await guest.agent.get(`/api/hotels/${hotelId}/reservations`).expect(403);
      await moderator.get(`/api/hotels/${new Types.ObjectId()}/reservations`).expect(404);

      await completeAll();
      const review = await guest.agent.post(`/api/hotel-bookings/${bookingId}/review`).send({ rating: 5 }).expect(201);
      await other.moderator.post(`/api/reviews/${review.body.id}/reply`).send({ body: 'Hi' }).expect(403);
      const replied = await moderator.post(`/api/reviews/${review.body.id}/reply`).send({ body: 'Thank you!' }).expect(201);
      expect(replied.body.reply.body).toBe('Thank you!');
      await moderator.post(`/api/reviews/${review.body.id}/reply`).send({ body: 'Again' }).expect(409);
    });
  });

  describe('ROOM_OCCUPANCY: the lane adapter agrees with P5 (HTL-08)', () => {
    it('Available, Booked with the reference, and Blocked; both adapters give the same answer', async () => {
      const { hotelId, moderator, roomIds } = await hotelWithRooms([{}, {}, {}]);
      const [free, booked, blocked] = roomIds;
      const guest = await registerUser(harness);
      const confirmed = await confirmedBooking(guest.agent, hotelId, [booked]);
      await guest.agent.post('/api/hotel-bookings').send(holdBody(hotelId, [free], day(20), day(21))).expect(201);
      await moderator
        .patch(`/api/hotels/${hotelId}/rooms/${blocked}/availability`)
        .send({ blocked: [{ from: day(10), to: day(12), reason: 'Maintenance' }] })
        .expect(200);

      const report = await moderator.get(`/api/hotels/${hotelId}/availability?from=${day(10)}&to=${day(12)}`).expect(200);
      const byRoom = Object.fromEntries(report.body.data.map((r: { roomId: string }) => [r.roomId, r]));
      expect(byRoom[free]).toMatchObject({ status: 'available' });
      expect(byRoom[booked]).toMatchObject({ status: 'booked', references: [confirmed.reference] });
      expect(byRoom[blocked]).toMatchObject({ status: 'blocked', reason: 'Maintenance' });

      const lane = harness.app.get(RoomOccupancyAdapter);
      const p5 = harness.app.get<RoomOccupancyPort>(ROOM_OCCUPANCY);
      const id = new Types.ObjectId(hotelId);
      for (const [from, to] of [
        [day(10), day(12)],
        [day(0), day(30)],
        [day(20), day(21)],
      ]) {
        expect(await lane.occupiedNights(id, from, to)).toEqual(await p5.occupiedNights(id, from, to));
        expect((await lane.availableRoomIds(id, from, to)).sort()).toEqual((await p5.availableRoomIds(id, from, to)).sort());
      }
      expect(await lane.occupiedNights(id, day(0), day(30))).toEqual([
        ...dates(10, 2).map((date) => ({
          roomId: booked,
          date,
          state: 'booked',
          bookingId: confirmed.id,
          reference: confirmed.reference,
        })),
        { roomId: free, date: day(20), state: 'held', bookingId: expect.any(String) },
      ]);
    });
  });
});
