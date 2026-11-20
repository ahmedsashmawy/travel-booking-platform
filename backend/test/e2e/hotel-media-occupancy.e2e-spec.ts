import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

import { RoomOccupancyAdapter } from '../../src/hotel-bookings/inventory/room-occupancy.adapter';
import { ROOM_OCCUPANCY } from '../../src/modules/hotels/ports/room-occupancy.port';
import { Agent, Harness, createAdmin, createHarness, newAgent, resetDatabase } from './harness';
import { dates, day, insertNights, seedHotel, seedHotelReference, seedRoom } from './hotel-fixtures';

/**
 * P5 with P2 and P6: HTL-01 hotel photos through P2's MediaService (GEN-08), and the
 * catalog's ROOM_OCCUPANCY port bound to P6's RoomOccupancyAdapter (HTL-08 and HTL-02
 * answered by the inventory that owns `room_nights`).
 */
describe('Hotel photos and room occupancy (HTL-01, HTL-08, GEN-08)', () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
  const uploadRoot = resolve(process.cwd(), process.env.UPLOAD_DIR?.trim() || './uploads');

  let harness: Harness;
  let admin: Agent;
  let hotelId: string;
  let moderator: Agent;

  const fileOf = (url: string) =>
    resolve(uploadRoot, 'hotel', hotelId, url.split('/').pop() as string);
  const upload = (agent: Agent, buffer: Buffer = PNG, id = hotelId) =>
    agent
      .post(`/api/hotels/${id}/images`)
      .attach('file', buffer, { filename: 'photo.png', contentType: 'image/png' });

  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(async () => {
    await harness?.close();
    rmSync(resolve(uploadRoot, 'hotel'), { recursive: true, force: true });
  });
  beforeEach(async () => {
    await resetDatabase(harness.connection);
    await seedHotelReference(harness);
    admin = await createAdmin(harness);
    ({ hotelId, moderator } = await seedHotel(harness, {}, admin));
  });

  describe('GEN-08 hotel photos', () => {
    it('attaches a JPEG and a PNG, mirrors them onto photos and shows them publicly', async () => {
      const first = await upload(moderator, JPEG).expect(201);
      expect(first.body.image).toMatchObject({
        _id: expect.any(String),
        ownerType: 'hotel',
        ownerId: hotelId,
        mime: 'image/jpeg',
        sizeBytes: JPEG.length,
      });
      expect(first.body.image.url).toContain(`/uploads/hotel/${hotelId}/`);
      expect(first.body.photos).toEqual([first.body.image.url]);
      expect(existsSync(fileOf(first.body.image.url))).toBe(true);

      const second = await upload(moderator, PNG).expect(201);
      expect(second.body.image.mime).toBe('image/png');
      expect(second.body.photos).toEqual([first.body.image.url, second.body.image.url]);

      const details = await newAgent(harness).get(`/api/hotels/${hotelId}`).expect(200);
      expect(details.body.photos).toEqual([first.body.image.url, second.body.image.url]);
    });

    it('removes a photo with its file; a second delete is 404', async () => {
      const first = await upload(moderator).expect(201);
      const second = await upload(moderator).expect(201);

      const deleted = await moderator
        .delete(`/api/hotels/${hotelId}/images/${first.body.image._id}`)
        .expect(200);
      expect(deleted.body).toEqual({ deleted: true, photos: [second.body.image.url] });
      expect(existsSync(fileOf(first.body.image.url))).toBe(false);
      expect((await newAgent(harness).get(`/api/hotels/${hotelId}`).expect(200)).body.photos).toEqual([
        second.body.image.url,
      ]);

      const again = await moderator
        .delete(`/api/hotels/${hotelId}/images/${first.body.image._id}`)
        .expect(404);
      expect(again.body.error).toBe('NOT_FOUND');
    });

    it('caps a hotel at five photos', async () => {
      for (let i = 0; i < 5; i += 1) await upload(moderator).expect(201);
      const sixth = await upload(moderator).expect(400);
      expect(sixth.body.error).toBe('UPLOAD_REJECTED');
      const details = await newAgent(harness).get(`/api/hotels/${hotelId}`).expect(200);
      expect(details.body.photos).toHaveLength(5);
    });

    it('rejects a missing file and a file that is not JPEG or PNG', async () => {
      const missing = await moderator.post(`/api/hotels/${hotelId}/images`).expect(400);
      expect(missing.body.error).toBe('UPLOAD_REJECTED');
      const text = await upload(moderator, Buffer.from('GIF89a not an image')).expect(400);
      expect(text.body.error).toBe('UPLOAD_REJECTED');
      expect((await newAgent(harness).get(`/api/hotels/${hotelId}`).expect(200)).body.photos).toEqual([]);
    });

    it('is the owning moderator only; nothing is stored for a refused upload', async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      expect((await upload(other.moderator).expect(403)).body.error).toBe('FORBIDDEN');
      await upload(admin).expect(403);
      await upload(newAgent(harness)).expect(401);
      await upload(moderator, PNG, '64b7f0a3a2b1c4d5e6f70001').expect(404);
      await upload(moderator, PNG, 'not-an-id').expect(400);
      expect(await harness.connection.collection('media').countDocuments({})).toBe(0);

      const own = await upload(moderator).expect(201);
      const imageUrl = `/api/hotels/${hotelId}/images/${own.body.image._id}`;
      await other.moderator.delete(imageUrl).expect(403);
      await admin.delete(imageUrl).expect(403);
      await newAgent(harness).delete(imageUrl).expect(401);
      await moderator.delete(`/api/hotels/${hotelId}/images/bad-id`).expect(400);
      expect(await harness.connection.collection('media').countDocuments({})).toBe(1);
    });

    it("another hotel's image id is 404 under this hotel", async () => {
      const other = await seedHotel(harness, { name: 'Other' }, admin);
      const theirs = await upload(other.moderator, PNG, other.hotelId).expect(201);
      const res = await moderator
        .delete(`/api/hotels/${hotelId}/images/${theirs.body.image._id}`)
        .expect(404);
      expect(res.body.error).toBe('NOT_FOUND');
      const otherDetails = await newAgent(harness).get(`/api/hotels/${other.hotelId}`).expect(200);
      expect(otherDetails.body.photos).toEqual([theirs.body.image.url]);
    });
  });

  describe("ROOM_OCCUPANCY is P6's inventory", () => {
    it("binds the port to the booking lane's RoomOccupancyAdapter instance", () => {
      const port = harness.app.get(ROOM_OCCUPANCY, { strict: false });
      expect(port).toBeInstanceOf(RoomOccupancyAdapter);
      expect(port).toBe(harness.app.get(RoomOccupancyAdapter, { strict: false }));
    });

    it('HTL-08 and HTL-02 read held, booked and lapsed nights through the inventory', async () => {
      const booked = await seedRoom(moderator, hotelId, { roomNumber: '101' });
      const held = await seedRoom(moderator, hotelId, { roomNumber: '102' });
      const lapsed = await seedRoom(moderator, hotelId, { roomNumber: '103' });
      const stay = dates(10, 2);
      await insertNights(harness, { hotelId, roomId: booked, dates: stay, state: 'booked', reference: 'HB-OCC001' });
      await insertNights(harness, { hotelId, roomId: held, dates: stay, state: 'held' });
      await insertNights(harness, {
        hotelId,
        roomId: lapsed,
        dates: stay,
        state: 'held',
        expiresAt: new Date(Date.now() - 60_000),
      });

      const report = await moderator
        .get(`/api/hotels/${hotelId}/availability?from=${day(10)}&to=${day(12)}`)
        .expect(200);
      const byNumber = new Map<string, Array<Record<string, unknown>>>(
        report.body.data.map((row: { roomNumber: string; nights: Array<Record<string, unknown>> }) => [
          row.roomNumber,
          row.nights,
        ]),
      );
      expect(byNumber.get('101')?.[0]).toMatchObject({ status: 'booked', reference: 'HB-OCC001' });
      expect(byNumber.get('102')?.[0]).toMatchObject({ status: 'booked', held: true });
      expect(byNumber.get('103')?.[0]).toMatchObject({ status: 'available' });

      const details = await newAgent(harness)
        .get(`/api/hotels/${hotelId}?checkIn=${day(10)}&checkOut=${day(12)}`)
        .expect(200);
      expect(details.body.availableRooms.map((room: { roomNumber: string }) => room.roomNumber)).toEqual(['103']);
    });

    it("the booking lane's literal hotels/search still wins over hotels/:id", async () => {
      const res = await newAgent(harness).get('/api/hotels/search');
      expect(res.status).not.toBe(404);
      expect(res.body.details ?? []).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'id' })]),
      );
    });
  });
});
