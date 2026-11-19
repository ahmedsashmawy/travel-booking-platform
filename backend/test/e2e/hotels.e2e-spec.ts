import { Agent, Harness, createAdmin, createHarness, newAgent, resetDatabase } from './harness';
import {
  createHotelModerator,
  dates,
  day,
  hotelBody,
  insertNights,
  roomBody,
  seedHotel,
  seedHotelReference,
  seedRoom,
} from './hotel-fixtures';

/**
 * P5: the hotels catalog. HTL-01, HTL-02, HTL-03, HTL-04, HTL-05, HTL-06, HTL-08,
 * HTL-09, HTL-10. P6's `room_nights` and `hotel_bookings` are inserted raw: the catalog
 * only ever reads them, through its ROOM_OCCUPANCY port.
 */
describe('Hotels catalog (HTL-01..06, 08..10)', () => {
  let harness: Harness;
  let admin: Agent;
  let hotelId: string;
  let moderator: Agent;

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness?.close();
  });
  beforeEach(async () => {
    await resetDatabase(harness.connection);
    await seedHotelReference(harness);
    admin = await createAdmin(harness);
    ({ hotelId, moderator } = await seedHotel(harness, {}, admin));
  });

  describe('HTL-01 create and edit the profile', () => {
    it('an admin creates a hotel: no tiers, policyVersion 1, zone from the reference airports', async () => {
      const res = await admin
        .post('/api/hotels')
        .send(hotelBody({ name: 'Second', amenities: ['Wi-Fi', 'wi-fi', 'Pool'], description: 'River views' }))
        .expect(201);
      expect(res.body).toMatchObject({
        id: expect.any(String),
        name: 'Second',
        cityId: 'cairo',
        countryCode: 'EG',
        timeZone: 'Africa/Cairo',
        starClass: 4,
        amenities: ['Wi-Fi', 'Pool'],
        photos: [],
        isActive: true,
        ratingAvg: 0,
        ratingCount: 0,
        cancellationTiers: [],
        policyVersion: 1,
      });
      expect(res.body.checkInTime).toBeUndefined();
    });

    it('derives the zone: city airport, else country airport, else UTC', async () => {
      const alexandria = await admin.post('/api/hotels').send(hotelBody({ cityId: 'alexandria' })).expect(201);
      expect(alexandria.body.timeZone).toBe('Africa/Cairo'); // no airport in the city, one in EG
      const newYork = await admin
        .post('/api/hotels')
        .send(hotelBody({ cityId: 'new_york', countryCode: 'US' }))
        .expect(201);
      expect(newYork.body.timeZone).toBe('America/New_York');
      const tokyo = await admin.post('/api/hotels').send(hotelBody({ cityId: 'tokyo', countryCode: 'JP' })).expect(201);
      expect(tokyo.body.timeZone).toBe('UTC'); // no airport in JP at all
    });

    it('a client cannot supply the zone, photos, rating or active flag', async () => {
      for (const extra of [{ timeZone: 'Asia/Tokyo' }, { photos: ['https://x/y.png'] }, { ratingAvg: 5 }, { isActive: false }, { policyVersion: 9 }]) {
        const res = await admin.post('/api/hotels').send(hotelBody(extra)).expect(400);
        expect(res.body.error).toBe('VALIDATION_FAILED');
      }
    });

    it('rejects an unknown city or country and a city outside the country', async () => {
      const unknownCity = await admin.post('/api/hotels').send(hotelBody({ cityId: 'atlantis' })).expect(400);
      expect(unknownCity.body.details).toEqual(expect.arrayContaining([{ field: 'cityId', issue: 'is not a known city' }]));
      const unknownCountry = await admin.post('/api/hotels').send(hotelBody({ countryCode: 'ZZ' })).expect(400);
      expect(unknownCountry.body.details).toEqual(expect.arrayContaining([{ field: 'countryCode', issue: 'is not a known country' }]));
      const mismatch = await admin.post('/api/hotels').send(hotelBody({ cityId: 'new_york', countryCode: 'EG' })).expect(400);
      expect(mismatch.body.details).toEqual([{ field: 'cityId', issue: 'is not in EG' }]);
    });

    it.each([
      ['a missing name', { name: '' }],
      ['a star class of 0', { starClass: 0 }],
      ['a star class of 6', { starClass: 6 }],
      ['a fractional star class', { starClass: 3.5 }],
      ['a three-letter country', { countryCode: 'EGY' }],
      ['a bad check-in time', { checkInTime: '25:00' }],
    ])('rejects %s', async (_label, over) => {
      const res = await admin.post('/api/hotels').send(hotelBody(over)).expect(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    });

    it('accepts check-in and check-out times at creation (HTL-09 sets them later)', async () => {
      const res = await admin.post('/api/hotels').send(hotelBody({ checkInTime: '14:00', checkOutTime: '12:00' })).expect(201);
      expect(res.body).toMatchObject({ checkInTime: '14:00', checkOutTime: '12:00' });
    });

    it('only an admin creates: guests 401, moderators and travellers 403', async () => {
      await newAgent(harness).post('/api/hotels').send(hotelBody()).expect(401);
      const res = await moderator.post('/api/hotels').send(hotelBody()).expect(403);
      expect(res.body.error).toBe('FORBIDDEN');
    });

    it('the owning moderator edits the profile and a new city re-derives the zone', async () => {
      const res = await moderator
        .patch(`/api/hotels/${hotelId}`)
        .send({ name: 'Renamed', starClass: 5, description: 'New', amenities: ['Spa'], cityId: 'new_york', countryCode: 'US' })
        .expect(200);
      expect(res.body).toMatchObject({ name: 'Renamed', starClass: 5, amenities: ['Spa'], cityId: 'new_york', timeZone: 'America/New_York' });
    });

    it('a moderator of another hotel, an admin and a guest cannot edit', async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      const res = await other.moderator.patch(`/api/hotels/${hotelId}`).send({ name: 'Hijacked' }).expect(403);
      expect(res.body.error).toBe('FORBIDDEN');
      await admin.patch(`/api/hotels/${hotelId}`).send({ name: 'x' }).expect(403);
      await newAgent(harness).patch(`/api/hotels/${hotelId}`).send({ name: 'x' }).expect(401);
      expect((await newAgent(harness).get(`/api/hotels/${hotelId}`).expect(200)).body.name).toBe('Nile View Hotel');
    });

    it('rejects fields that belong elsewhere and an empty body', async () => {
      for (const extra of [{ photos: ['https://x/y.png'] }, { isActive: false }, { checkInTime: '14:00' }, { cancellationTiers: [] }, { timeZone: 'UTC' }]) {
        await moderator.patch(`/api/hotels/${hotelId}`).send(extra).expect(400);
      }
      await moderator.patch(`/api/hotels/${hotelId}`).send({}).expect(400);
    });

    it('404 for an unknown hotel, 400 for a malformed id', async () => {
      await moderator.patch('/api/hotels/64b7f0a3a2b1c4d5e6f70001').send({ name: 'x' }).expect(404);
      await moderator.patch('/api/hotels/not-an-id').send({ name: 'x' }).expect(400);
    });
  });

  describe('HTL-09 / HTL-10 policies', () => {
    const policies = (over: Record<string, unknown> = {}) => ({
      checkInTime: '14:00',
      checkOutTime: '12:00',
      cancellationTiers: [
        { daysBefore: 1, refundPercent: 0 },
        { daysBefore: 14, refundPercent: 100 },
        { daysBefore: 7, refundPercent: 50 },
      ],
      ...over,
    });

    it('round-trips: times and tiers (longest notice first), policyVersion incremented, shown on the details page', async () => {
      const put = await moderator.put(`/api/hotels/${hotelId}/policies`).send(policies()).expect(200);
      expect(put.body).toEqual({
        checkInTime: '14:00',
        checkOutTime: '12:00',
        cancellationTiers: [
          { daysBefore: 14, refundPercent: 100 },
          { daysBefore: 7, refundPercent: 50 },
          { daysBefore: 1, refundPercent: 0 },
        ],
        policyVersion: 2,
      });

      const detail = await newAgent(harness).get(`/api/hotels/${hotelId}`).expect(200);
      expect(detail.body).toMatchObject({ checkInTime: '14:00', checkOutTime: '12:00', policyVersion: 2 });
      expect(detail.body.cancellationTiers).toEqual(put.body.cancellationTiers);

      const again = await moderator.put(`/api/hotels/${hotelId}/policies`).send(policies({ cancellationTiers: [] })).expect(200);
      expect(again.body).toMatchObject({ cancellationTiers: [], policyVersion: 3 }); // an empty list means no refunds
    });

    it('a duplicate daysBefore is 400 and nothing is saved', async () => {
      const res = await moderator
        .put(`/api/hotels/${hotelId}/policies`)
        .send(policies({ cancellationTiers: [{ daysBefore: 7, refundPercent: 50 }, { daysBefore: 7, refundPercent: 25 }] }))
        .expect(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
      expect(res.body.details).toEqual([{ field: 'cancellationTiers[1].daysBefore', issue: '7 is used by another tier' }]);
      expect((await moderator.get(`/api/hotels/${hotelId}`)).body.policyVersion).toBe(1);
    });

    it.each([
      ['refundPercent 101', policies({ cancellationTiers: [{ daysBefore: 3, refundPercent: 101 }] })],
      ['refundPercent -1', policies({ cancellationTiers: [{ daysBefore: 3, refundPercent: -1 }] })],
      ['daysBefore -1', policies({ cancellationTiers: [{ daysBefore: -1, refundPercent: 10 }] })],
      ['a fractional daysBefore', policies({ cancellationTiers: [{ daysBefore: 1.5, refundPercent: 10 }] })],
      ['a bad check-in time', policies({ checkInTime: '2pm' })],
      ['a missing check-out time', { checkInTime: '14:00', cancellationTiers: [] }],
      ['missing tiers', { checkInTime: '14:00', checkOutTime: '12:00' }],
      ['an unknown field', policies({ isActive: false })],
    ])('rejects %s', async (_label, body) => {
      const res = await moderator.put(`/api/hotels/${hotelId}/policies`).send(body).expect(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    });

    it('only the owning moderator writes policies', async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      await other.moderator.put(`/api/hotels/${hotelId}/policies`).send(policies()).expect(403);
      await admin.put(`/api/hotels/${hotelId}/policies`).send(policies()).expect(403);
      await newAgent(harness).put(`/api/hotels/${hotelId}/policies`).send(policies()).expect(401);
    });
  });

  describe('HTL-03 rooms', () => {
    it('adds a room, with no availability window yet and never reserved', async () => {
      const res = await moderator.post(`/api/hotels/${hotelId}/rooms`).send(roomBody()).expect(201);
      expect(res.body).toMatchObject({
        id: expect.any(String),
        hotelId,
        roomNumber: '101',
        beds: 2,
        maxOccupancy: 3,
        pricePerNightMinor: 120_000,
        isActive: true,
        availability: [],
        blocked: [],
        everReserved: false,
      });
    });

    it('a room number is unique within its hotel, but another hotel may reuse it', async () => {
      await moderator.post(`/api/hotels/${hotelId}/rooms`).send(roomBody()).expect(201);
      const dup = await moderator.post(`/api/hotels/${hotelId}/rooms`).send(roomBody({ type: 'Other' })).expect(409);
      expect(dup.body).toMatchObject({ error: 'DUPLICATE', details: [{ field: 'roomNumber', issue: 'must be unique within the hotel' }] });

      const other = await seedHotel(harness, { name: 'Other' }, admin);
      await other.moderator.post(`/api/hotels/${other.hotelId}/rooms`).send(roomBody()).expect(201);
    });

    it('five parallel adds of one room number create exactly one room', async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => moderator.post(`/api/hotels/${hotelId}/rooms`).send(roomBody({ roomNumber: '700' }))),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    });

    it.each([
      ['0 beds', { beds: 0 }],
      ['0 occupancy', { maxOccupancy: 0 }],
      ['a price of 0', { pricePerNightMinor: 0 }],
      ['a negative price', { pricePerNightMinor: -5 }],
      ['a fractional price', { pricePerNightMinor: 99.5 }],
      ['an empty room number', { roomNumber: '  ' }],
      ['an empty type', { type: '' }],
    ])('rejects %s', async (_label, over) => {
      const res = await moderator.post(`/api/hotels/${hotelId}/rooms`).send(roomBody(over)).expect(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    });

    it('only the owning moderator adds rooms', async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      await other.moderator.post(`/api/hotels/${hotelId}/rooms`).send(roomBody()).expect(403);
      await admin.post(`/api/hotels/${hotelId}/rooms`).send(roomBody()).expect(403);
      await newAgent(harness).post(`/api/hotels/${hotelId}/rooms`).send(roomBody()).expect(401);
    });
  });

  describe('HTL-04 availability windows', () => {
    let roomId: string;
    const url = () => `/api/hotels/${hotelId}/rooms/${roomId}/availability`;
    beforeEach(async () => {
      roomId = await seedRoom(moderator, hotelId, {}, null);
    });

    it('adds windows; touching windows are fine, overlapping ones are 400', async () => {
      await moderator.post(url()).send({ from: '2027-01-01', to: '2027-01-10' }).expect(201);
      const touching = await moderator.post(url()).send({ from: '2027-01-10', to: '2027-01-20' }).expect(201);
      expect(touching.body.availability).toEqual([
        { from: '2027-01-01', to: '2027-01-10' },
        { from: '2027-01-10', to: '2027-01-20' },
      ]);

      const overlap = await moderator.post(url()).send({ from: '2027-01-05', to: '2027-01-12' }).expect(400);
      expect(overlap.body.error).toBe('VALIDATION_FAILED');
      expect(overlap.body.details[0].field).toBe('availability');
      await moderator.post(url()).send({ from: '2026-12-31', to: '2027-01-02' }).expect(400);
      await moderator.post(url()).send({ from: '2027-01-01', to: '2027-01-10' }).expect(400); // identical
    });

    it('rejects bad ranges: reversed, empty, not real dates', async () => {
      for (const body of [
        { from: '2027-02-01', to: '2027-01-01' },
        { from: '2027-02-01', to: '2027-02-01' },
        { from: '2027-02-30', to: '2027-03-05' },
        { from: '01/02/2027', to: '2027-03-05' },
      ]) {
        const res = await moderator.post(url()).send(body).expect(400);
        expect(res.body.error).toBe('VALIDATION_FAILED');
      }
    });

    it('five parallel overlapping adds leave exactly one window', async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => moderator.post(url()).send({ from: `2027-03-0${i + 1}`, to: '2027-03-20' })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      const room = await harness.connection.collection('rooms').findOne({ roomNumber: '101' });
      expect(room?.availability).toHaveLength(1);
    });

    it('is the owning moderator only, and 404 for a room of another hotel', async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      await other.moderator.post(url()).send({ from: '2027-01-01', to: '2027-01-10' }).expect(403);
      const foreign = await other.moderator
        .post(`/api/hotels/${other.hotelId}/rooms/${roomId}/availability`)
        .send({ from: '2027-01-01', to: '2027-01-10' })
        .expect(404);
      expect(foreign.body.error).toBe('NOT_FOUND');
    });
  });

  describe('HTL-05 / HTL-06 edit, block, deactivate, delete', () => {
    let roomId: string;
    const room = () => `/api/hotels/${hotelId}/rooms/${roomId}`;
    beforeEach(async () => {
      roomId = await seedRoom(moderator, hotelId);
    });

    it('edits beds, occupancy, price and type; the room number is fixed', async () => {
      const res = await moderator.patch(room()).send({ beds: 3, maxOccupancy: 4, pricePerNightMinor: 150_000, type: 'Suite' }).expect(200);
      expect(res.body).toMatchObject({ beds: 3, maxOccupancy: 4, pricePerNightMinor: 150_000, type: 'Suite', roomNumber: '101' });
      await moderator.patch(room()).send({ roomNumber: '999' }).expect(400);
      await moderator.patch(room()).send({}).expect(400);
      await moderator.patch(room()).send({ beds: 0 }).expect(400);
    });

    it('a price change leaves an existing reservation untouched', async () => {
      const bookingId = await insertNights(harness, { roomId, hotelId, dates: dates(5, 2), state: 'booked', reference: 'HB-AAAA1111' });
      await moderator.patch(room()).send({ pricePerNightMinor: 999_000 }).expect(200);
      const booking = await harness.connection.collection('hotel_bookings').findOne({ reference: 'HB-AAAA1111' });
      expect(String(booking?._id)).toBe(bookingId);
      expect(booking).not.toHaveProperty('pricePerNightMinor');
    });

    describe('blocking (HTL-06)', () => {
      it('blocks free dates with a reason', async () => {
        const res = await moderator
          .patch(`${room()}/availability`)
          .send({ blocked: [{ from: day(20), to: day(25), reason: 'Renovation' }] })
          .expect(200);
        expect(res.body.blocked).toEqual([{ from: day(20), to: day(25), reason: 'Renovation' }]);
      });

      it('rejects a block over a Confirmed night, naming the reservation', async () => {
        await insertNights(harness, { roomId, hotelId, dates: dates(5, 3), state: 'booked', reference: 'HB-CONF0001' });
        const res = await moderator.patch(`${room()}/availability`).send({ blocked: [{ from: day(6), to: day(8) }] }).expect(409);
        expect(res.body.error).toBe('ROOM_UNAVAILABLE');
        expect(res.body.details[0]).toMatchObject({ roomNumber: '101', conflictingNights: 2 });
        expect(res.body.details[0].nights[0]).toMatchObject({ date: day(6), held: false, reference: 'HB-CONF0001' });
      });

      it('rejects a block over an unexpired held night', async () => {
        await insertNights(harness, { roomId, hotelId, dates: dates(5, 2), state: 'held' });
        const res = await moderator.patch(`${room()}/availability`).send({ blocked: [{ from: day(5), to: day(6) }] }).expect(409);
        expect(res.body.details[0].nights[0]).toMatchObject({ date: day(5), held: true });
      });

      it('allows a block over a lapsed hold and over a past booked night', async () => {
        await insertNights(harness, { roomId, hotelId, dates: dates(5, 2), state: 'held', expiresAt: new Date(Date.now() - 1000) });
        await insertNights(harness, { roomId, hotelId, dates: dates(-10, 3), state: 'booked', reference: 'HB-PAST0001' });
        await moderator.patch(`${room()}/availability`).send({ blocked: [{ from: day(5), to: day(7) }, { from: day(-10), to: day(-7) }] }).expect(200);
      });

      it('a block that ends the day a reservation starts does not touch it (to is exclusive)', async () => {
        await insertNights(harness, { roomId, hotelId, dates: dates(10, 2), state: 'booked', reference: 'HB-EDGE0001' });
        await moderator.patch(`${room()}/availability`).send({ blocked: [{ from: day(5), to: day(10) }] }).expect(200);
      });

      it('overlapping blocked ranges are 400, and a failed update changes nothing', async () => {
        await moderator.patch(`${room()}/availability`).send({ blocked: [{ from: day(5), to: day(9) }, { from: day(8), to: day(12) }] }).expect(400);
        await moderator.patch(`${room()}/availability`).send({}).expect(400);
        const after = await moderator.patch(`${room()}/availability`).send({ blocked: [] }).expect(200);
        expect(after.body.blocked).toEqual([]);
      });
    });

    describe('availability windows (HTL-05)', () => {
      it('cannot be removed over a Confirmed night, but can shrink around it', async () => {
        await insertNights(harness, { roomId, hotelId, dates: dates(5, 3), state: 'booked', reference: 'HB-CONF0002' });
        const rejected = await moderator.patch(`${room()}/availability`).send({ availability: [{ from: day(10), to: day(100) }] }).expect(409);
        expect(rejected.body.error).toBe('ROOM_UNAVAILABLE');
        expect(rejected.body.details[0].nights[0].reference).toBe('HB-CONF0002');

        const emptied = await moderator.patch(`${room()}/availability`).send({ availability: [] }).expect(409);
        expect(emptied.body.error).toBe('ROOM_UNAVAILABLE');

        const ok = await moderator.patch(`${room()}/availability`).send({ availability: [{ from: day(5), to: day(8) }] }).expect(200);
        expect(ok.body.availability).toEqual([{ from: day(5), to: day(8) }]);
      });

      it('replaces windows when nothing is reserved and rejects overlapping ones', async () => {
        await moderator.patch(`${room()}/availability`).send({ availability: [{ from: day(1), to: day(10) }, { from: day(10), to: day(20) }] }).expect(200);
        const bad = await moderator.patch(`${room()}/availability`).send({ availability: [{ from: day(1), to: day(10) }, { from: day(9), to: day(20) }] }).expect(400);
        expect(bad.body.details[0].field).toBe('availability');
      });
    });

    describe('deactivating (HTL-06)', () => {
      it('is rejected while a Confirmed night is ahead, allowed once only past nights remain', async () => {
        await insertNights(harness, { roomId, hotelId, dates: dates(5, 2), state: 'booked', reference: 'HB-CONF0003' });
        const res = await moderator.patch(room()).send({ isActive: false }).expect(409);
        expect(res.body.error).toBe('ROOM_UNAVAILABLE');
        expect(res.body.details[0].nights[0].reference).toBe('HB-CONF0003');
        expect((await harness.connection.collection('rooms').findOne({ roomNumber: '101' }))?.isActive).toBe(true);
      });

      it('is rejected over an unexpired hold, allowed over a lapsed one', async () => {
        await insertNights(harness, { roomId, hotelId, dates: dates(3, 1), state: 'held' });
        await moderator.patch(room()).send({ isActive: false }).expect(409);
        await harness.connection.collection('room_nights').deleteMany({});
        await insertNights(harness, { roomId, hotelId, dates: dates(3, 1), state: 'held', expiresAt: new Date(Date.now() - 1000) });
        await moderator.patch(room()).send({ isActive: false }).expect(200);
      });

      it('a free room deactivates, drops out of the stay search, and can be reactivated', async () => {
        const stay = `?checkIn=${day(5)}&checkOut=${day(7)}`;
        const open = await newAgent(harness).get(`/api/hotels/${hotelId}${stay}`).expect(200);
        expect(open.body.availableRooms).toHaveLength(1);

        const off = await moderator.patch(room()).send({ isActive: false }).expect(200);
        expect(off.body.isActive).toBe(false);
        expect((await newAgent(harness).get(`/api/hotels/${hotelId}${stay}`)).body.availableRooms).toEqual([]);

        await moderator.patch(room()).send({ isActive: true }).expect(200);
        expect((await newAgent(harness).get(`/api/hotels/${hotelId}${stay}`)).body.availableRooms).toHaveLength(1);
      });
    });

    describe('deleting (HTL-06)', () => {
      it('deletes a room that was never reserved', async () => {
        const res = await moderator.delete(room()).expect(200);
        expect(res.body).toEqual({ id: roomId, deleted: true });
        expect(await harness.connection.collection('rooms').countDocuments({ hotelId: { $exists: true } })).toBe(0);
        await moderator.delete(room()).expect(404);
      });

      it('refuses a room that has been reserved, and says to deactivate it', async () => {
        await harness.connection.collection('rooms').updateOne({ roomNumber: '101' }, { $set: { everReserved: true } });
        const res = await moderator.delete(room()).expect(409);
        expect(res.body.error).toBe('ROOM_UNAVAILABLE');
        expect(res.body.message).toMatch(/Deactivate it instead/);
        expect(await harness.connection.collection('rooms').countDocuments({ roomNumber: '101' })).toBe(1);
      });

      it('cannot delete a room of another hotel, and a bad id is 400', async () => {
        const other = await seedHotel(harness, { name: 'Other' }, admin);
        await other.moderator.delete(`/api/hotels/${other.hotelId}/rooms/${roomId}`).expect(404);
        await other.moderator.delete(room()).expect(403);
        await moderator.delete(`/api/hotels/${hotelId}/rooms/nope`).expect(400);
      });
    });

    it('only the owning moderator may edit, block, deactivate or delete', async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      await other.moderator.patch(room()).send({ beds: 5 }).expect(403);
      await other.moderator.patch(`${room()}/availability`).send({ blocked: [] }).expect(403);
      await other.moderator.delete(room()).expect(403);
      await newAgent(harness).patch(room()).send({ beds: 5 }).expect(401);
    });
  });

  describe('HTL-02 hotel details', () => {
    it('is public, cookie-free and shows profile, times, tiers and rating', async () => {
      await moderator
        .put(`/api/hotels/${hotelId}/policies`)
        .send({ checkInTime: '14:00', checkOutTime: '12:00', cancellationTiers: [{ daysBefore: 7, refundPercent: 50 }] })
        .expect(200);
      const res = await newAgent(harness).get(`/api/hotels/${hotelId}`).expect(200);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(res.body).toMatchObject({
        id: hotelId,
        name: 'Nile View Hotel',
        timeZone: 'Africa/Cairo',
        checkInTime: '14:00',
        checkOutTime: '12:00',
        ratingAvg: 0,
        ratingCount: 0,
        cancellationTiers: [{ daysBefore: 7, refundPercent: 50 }],
      });
      expect(res.body.availableRooms).toBeUndefined();
      expect(res.body.stay).toBeUndefined();
    });

    it('404 for an unknown hotel and 400 for a malformed id', async () => {
      await newAgent(harness).get('/api/hotels/64b7f0a3a2b1c4d5e6f70001').expect(404);
      await newAgent(harness).get('/api/hotels/nope').expect(400);
    });

    describe('with dates it lists the rooms free for the whole stay', () => {
      let r101: string;
      let r102: string;
      let r103: string;
      const detail = (query: string) => newAgent(harness).get(`/api/hotels/${hotelId}?${query}`);
      const numbers = (body: { availableRooms: Array<{ roomNumber: string }> }) => body.availableRooms.map((r) => r.roomNumber);

      beforeEach(async () => {
        r101 = await seedRoom(moderator, hotelId, { roomNumber: '101' });
        r102 = await seedRoom(moderator, hotelId, { roomNumber: '102' });
        r103 = await seedRoom(moderator, hotelId, { roomNumber: '103' });
      });

      it('lists every open room, with the stay echoed back', async () => {
        const res = await detail(`checkIn=${day(10)}&checkOut=${day(13)}`).expect(200);
        expect(res.body.stay).toEqual({ checkIn: day(10), checkOut: day(13), nights: 3 });
        expect(numbers(res.body)).toEqual(['101', '102', '103']);
      });

      it('leaves out a room that is booked on one night of four (free on three is not free)', async () => {
        await insertNights(harness, { roomId: r101, hotelId, dates: [day(12)], state: 'booked', reference: 'HB-X0000001' });
        const res = await detail(`checkIn=${day(10)}&checkOut=${day(14)}`).expect(200);
        expect(numbers(res.body)).toEqual(['102', '103']);
        expect(numbers((await detail(`checkIn=${day(10)}&checkOut=${day(12)}`)).body)).toEqual(['101', '102', '103']);
      });

      it('leaves out a room under a live hold but offers a room whose hold has lapsed', async () => {
        await insertNights(harness, { roomId: r101, hotelId, dates: [day(10)], state: 'held' });
        await insertNights(harness, { roomId: r102, hotelId, dates: [day(10)], state: 'held', expiresAt: new Date(Date.now() - 1000) });
        expect(numbers((await detail(`checkIn=${day(10)}&checkOut=${day(11)}`)).body)).toEqual(['102', '103']);
      });

      it('leaves out blocked rooms, rooms outside their window and deactivated rooms', async () => {
        await moderator.patch(`/api/hotels/${hotelId}/rooms/${r101}/availability`).send({ blocked: [{ from: day(11), to: day(12) }] }).expect(200);
        await moderator.patch(`/api/hotels/${hotelId}/rooms/${r102}/availability`).send({ availability: [{ from: day(0), to: day(11) }] }).expect(200);
        await moderator.patch(`/api/hotels/${hotelId}/rooms/${r103}`).send({ isActive: false }).expect(200);
        expect((await detail(`checkIn=${day(10)}&checkOut=${day(12)}`)).body.availableRooms).toEqual([]);
      });

      it('a deactivated hotel still shows but offers no rooms', async () => {
        await harness.connection.collection('hotels').updateOne({}, { $set: { isActive: false } });
        const res = await detail(`checkIn=${day(10)}&checkOut=${day(12)}`).expect(200);
        expect(res.body.isActive).toBe(false);
        expect(res.body.availableRooms).toEqual([]);
      });

      it.each([
        ['one date only', (): string => `checkIn=${day(10)}`],
        ['only checkOut', (): string => `checkOut=${day(10)}`],
        ['check-out equal to check-in', (): string => `checkIn=${day(10)}&checkOut=${day(10)}`],
        ['check-out before check-in', (): string => `checkIn=${day(10)}&checkOut=${day(9)}`],
        ['an impossible date', (): string => `checkIn=2027-02-30&checkOut=2027-03-05`],
        ['a malformed date', (): string => `checkIn=tomorrow&checkOut=${day(12)}`],
        ['a stay of more than 92 nights', (): string => `checkIn=${day(10)}&checkOut=${day(110)}`],
      ])('rejects %s', async (_label, query) => {
        const res = await detail(query()).expect(400);
        expect(res.body.error).toBe('VALIDATION_FAILED');
      });
    });
  });

  describe('HTL-08 room status for a date range', () => {
    const report = (query: string, agent: Agent = moderator) => agent.get(`/api/hotels/${hotelId}/availability?${query}`);

    it('reports Available, Booked with the reservation reference, and Blocked', async () => {
      const free = await seedRoom(moderator, hotelId, { roomNumber: '101' });
      const booked = await seedRoom(moderator, hotelId, { roomNumber: '102' });
      const blocked = await seedRoom(moderator, hotelId, { roomNumber: '103' });
      await insertNights(harness, { roomId: booked, hotelId, dates: dates(10, 2), state: 'booked', reference: 'HB-BOOKED01' });
      await moderator.patch(`/api/hotels/${hotelId}/rooms/${blocked}/availability`).send({ blocked: [{ from: day(10), to: day(12), reason: 'Maintenance' }] }).expect(200);

      const res = await report(`from=${day(10)}&to=${day(12)}`).expect(200);
      const byNumber = Object.fromEntries(res.body.data.map((r: { roomNumber: string }) => [r.roomNumber, r]));
      expect(byNumber['101']).toMatchObject({ roomId: free, status: 'available', references: [] });
      expect(byNumber['102']).toMatchObject({ roomId: booked, status: 'booked', references: ['HB-BOOKED01'] });
      expect(byNumber['102'].nights).toEqual([
        { date: day(10), status: 'booked', reference: 'HB-BOOKED01' },
        { date: day(11), status: 'booked', reference: 'HB-BOOKED01' },
      ]);
      expect(byNumber['103']).toMatchObject({ roomId: blocked, status: 'blocked', reason: 'Maintenance' });
      expect(res.body.meta).toMatchObject({ page: 1, limit: 10, total: 3, totalPages: 1, from: day(10), to: day(12), nights: 2 });
    });

    it('a held night is booked with held:true and no reference yet; a lapsed hold is available', async () => {
      const held = await seedRoom(moderator, hotelId, { roomNumber: '101' });
      const lapsed = await seedRoom(moderator, hotelId, { roomNumber: '102' });
      await insertNights(harness, { roomId: held, hotelId, dates: [day(10)], state: 'held' });
      await insertNights(harness, { roomId: lapsed, hotelId, dates: [day(10)], state: 'held', expiresAt: new Date(Date.now() - 1000) });

      const res = await report(`from=${day(10)}&to=${day(11)}`).expect(200);
      expect(res.body.data[0]).toMatchObject({ roomNumber: '101', status: 'booked', references: [] });
      expect(res.body.data[0].nights).toEqual([{ date: day(10), status: 'booked', held: true }]);
      expect(res.body.data[1]).toMatchObject({ roomNumber: '102', status: 'available' });
    });

    it('blocked covers a deactivated room and nights outside every window, with the reason', async () => {
      const off = await seedRoom(moderator, hotelId, { roomNumber: '101' });
      await seedRoom(moderator, hotelId, { roomNumber: '102' }, { from: day(20), to: day(40) });
      await moderator.patch(`/api/hotels/${hotelId}/rooms/${off}`).send({ isActive: false }).expect(200);

      const res = await report(`from=${day(10)}&to=${day(12)}`).expect(200);
      expect(res.body.data[0]).toMatchObject({ roomNumber: '101', isActive: false, status: 'blocked', reason: 'deactivated' });
      expect(res.body.data[1]).toMatchObject({ roomNumber: '102', status: 'blocked', reason: 'outside_availability' });
    });

    it('a mixed range is booked if any night is booked, else blocked if any is blocked', async () => {
      const room = await seedRoom(moderator, hotelId, { roomNumber: '101' });
      await moderator.patch(`/api/hotels/${hotelId}/rooms/${room}/availability`).send({ blocked: [{ from: day(10), to: day(11) }] }).expect(200);
      let res = await report(`from=${day(10)}&to=${day(13)}`).expect(200);
      expect(res.body.data[0].status).toBe('blocked');
      expect(res.body.data[0].nights.map((n: { status: string }) => n.status)).toEqual(['blocked', 'available', 'available']);

      await insertNights(harness, { roomId: room, hotelId, dates: [day(12)], state: 'booked', reference: 'HB-MIXED001' });
      res = await report(`from=${day(10)}&to=${day(13)}`).expect(200);
      expect(res.body.data[0].status).toBe('booked');
    });

    it('rooms are paged ten at a time in natural room-number order', async () => {
      for (const n of ['1', '2', '10', '11', '3', '4', '5', '6', '7', '8', '9', '12']) {
        await seedRoom(moderator, hotelId, { roomNumber: n });
      }
      const p1 = await report(`from=${day(10)}&to=${day(11)}`).expect(200);
      expect(p1.body.data.map((r: { roomNumber: string }) => r.roomNumber)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
      expect(p1.body.meta).toMatchObject({ page: 1, limit: 10, total: 12, totalPages: 2 });
      const p2 = await report(`from=${day(10)}&to=${day(11)}&page=2&limit=99`).expect(200);
      expect(p2.body.data.map((r: { roomNumber: string }) => r.roomNumber)).toEqual(['11', '12']);
    });

    it('a hotel with no rooms is an empty list with meta', async () => {
      const res = await report(`from=${day(10)}&to=${day(11)}`).expect(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.meta.total).toBe(0);
    });

    it.each([
      ['a missing range', ''],
      ['to equal to from', `from=${day(10)}&to=${day(10)}`],
      ['to before from', `from=${day(10)}&to=${day(9)}`],
      ['an impossible date', 'from=2027-02-30&to=2027-03-05'],
      ['more than 92 nights', `from=${day(10)}&to=${day(110)}`],
    ])('rejects %s', async (_label, query) => {
      const res = await report(query).expect(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    });

    it("is the owning moderator's only", async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      const range = `from=${day(10)}&to=${day(11)}`;
      await report(range, other.moderator).expect(403);
      await report(range, admin).expect(403);
      await report(range, newAgent(harness)).expect(401);
      expect(await createHotelModerator(harness, hotelId)).toBeDefined();
    });
  });
});
