import { Types } from 'mongoose';

import { Agent, Harness, createAdmin, createHarness, registerUser, resetDatabase } from './harness';

describe('Admin bookings and analytics (P2: ACC-17, BON-01)', () => {
  let harness: Harness;
  let admin: Agent;

  beforeAll(async () => {
    harness = await createHarness();
  });

  afterAll(async () => {
    await harness?.close();
  });

  beforeEach(async () => {
    await resetDatabase(harness.connection);
    admin = await createAdmin(harness);
    const user = await registerUser(harness);
    const userId = new Types.ObjectId(user.id);
    const airlineId = new Types.ObjectId();
    const hotelId = new Types.ObjectId();
    const flightId = new Types.ObjectId();

    await harness.connection.collection('airlines').insertOne({ _id: airlineId, name: 'Nile Air', isActive: true });
    await harness.connection.collection('hotels').insertOne({ _id: hotelId, name: 'Cairo Hotel', isActive: true });
    await harness.connection.collection('flights').insertOne({ _id: flightId, airlineId, flightNumber: 'NILE1' });

    await harness.connection.collection('flight_bookings').insertOne({
      _id: new Types.ObjectId(),
      userId,
      reference: 'FLY1',
      status: 'confirmed',
      totalMinor: 25000,
      segments: [{ flightId, cabinId: new Types.ObjectId(), departureUtc: new Date(Date.now() + 86_400_000) }],
      createdAt: new Date(),
    });
    await harness.connection.collection('hotel_bookings').insertOne({
      _id: new Types.ObjectId(),
      userId,
      reference: 'HTL1',
      hotelId,
      status: 'completed',
      totalMinor: 40000,
      checkIn: '2026-11-01',
      checkOut: '2026-11-04',
      createdAt: new Date(),
    });
    await harness.connection.collection('hotel_bookings').insertOne({
      _id: new Types.ObjectId(),
      userId,
      status: 'pending_payment',
      totalMinor: 99999,
      hotelId,
      createdAt: new Date(),
    });
  });

  it('ACC-17 unions both booking kinds and filters by type and status', async () => {
    const all = await admin.get('/api/admin/bookings').expect(200);
    expect(all.body.data).toHaveLength(3);
    expect(all.body.meta).toMatchObject({ page: 1, limit: 10, total: 3 });
    expect(all.body.data.map((row: { type: string }) => row.type).sort()).toEqual(['flight', 'hotel', 'hotel']);

    const flights = await admin.get('/api/admin/bookings?type=flight').expect(200);
    expect(flights.body.data).toHaveLength(1);
    expect(flights.body.data[0]).toMatchObject({ reference: 'FLY1', totalMinor: 25000 });

    const confirmed = await admin.get('/api/admin/bookings?status=confirmed').expect(200);
    expect(confirmed.body.data).toHaveLength(1);
    expect(confirmed.body.data[0].status).toBe('confirmed');
  });

  it('BON-01 groups bookings and revenue per provider over a period', async () => {
    const res = await admin.get('/api/admin/analytics').expect(200);
    expect(res.body.totals).toMatchObject({
      bookings: 2,
      flightBookings: 1,
      hotelBookings: 1,
      revenueMinor: 65000,
    });
    expect(res.body.providers).toHaveLength(2);
    expect(res.body.providers.find((p: { providerType: string }) => p.providerType === 'hotel')).toMatchObject({
      bookings: 1,
      revenueMinor: 40000,
    });

    const future = await admin.get('/api/admin/analytics?from=2099-01-01T00:00:00.000Z').expect(200);
    expect(future.body.totals.bookings).toBe(0);
  });
});
