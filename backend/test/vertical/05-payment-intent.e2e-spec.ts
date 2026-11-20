import { Types } from 'mongoose';

import { Harness, createHarness, registerUser, RegisteredUser } from '../e2e/harness';
import { FlightSeeds, seedFlightWorld } from './flight-fixtures';

/**
 * Gate B spec 5 (`PLAN.md` 4.1): hold, then complete the booking (P4), and
 * `POST /api/payments` returns the PaymentIntent (P7's PAY-01). The payment
 * half first accepts the PAY-02 policies, because the gate refuses an intent
 * before acceptance (spec 8).
 */
describe('Vertical spec 5 - complete the held booking', () => {
  let harness: Harness;
  let seeds: FlightSeeds;

  process.env.STRIPE_WEBHOOK_SECRET =
    process.env.STRIPE_WEBHOOK_SECRET ?? 'whsec_vertical_05_only';
  delete process.env.STRIPE_SECRET_KEY;

  beforeAll(async () => {
    harness = await createHarness();
    seeds = await seedFlightWorld(harness.connection);
  });

  afterAll(async () => {
    await harness?.close();
  });

  async function hold(
    user: RegisteredUser,
    segments: Array<{ flightId: string; cabinId: string }>,
    passengerCounts: { adults: number; children: number; infants: number },
  ): Promise<string> {
    const response = await user.agent
      .post('/api/flight-bookings/hold')
      .send({ segments, passengerCounts })
      .expect(201);
    return response.body.bookingId as string;
  }

  const outbound = () => ({
    flightId: String(seeds.outboundFlightId),
    cabinId: String(seeds.outboundCabinId),
  });

  it('attaches passengers and baggage, fixes the total and creates no reference', async () => {
    const user = await registerUser(harness);
    const bookingId = await hold(user, [outbound()], { adults: 1, children: 0, infants: 0 });

    const response = await user.agent
      .post('/api/flight-bookings')
      .send({
        bookingId,
        passengers: [
          {
            name: 'Ali Passenger',
            dob: '1990-01-01',
            passengerType: 'adult',
            passportNo: 'A1234567',
            extraBags: [{ weightKg: 10 }],
          },
        ],
      })
      .expect(201);

    expect(response.body).toMatchObject({
      bookingId,
      type: 'one_way',
      status: 'pending_payment',
      totalMinor: 27_000,
    });
    expect(response.body.reference).toBeUndefined();
    expect(response.body.passengers).toHaveLength(1);
    expect(response.body.passengers[0]).toMatchObject({
      name: 'Ali Passenger',
      passengerType: 'adult',
      feeMinor: 2_500,
    });

    const stored = await harness.connection
      .collection('flight_bookings')
      .findOne({ _id: new Types.ObjectId(bookingId) });
    expect(stored?.totalMinor).toBe(27_000);
    expect(stored?.reference).toBeUndefined();
  });

  it('completes a round trip across both segments and charges baggage on each', async () => {
    const user = await registerUser(harness);
    const bookingId = await hold(
      user,
      [
        outbound(),
        { flightId: String(seeds.returnFlightId), cabinId: String(seeds.returnCabinId) },
      ],
      { adults: 1, children: 0, infants: 0 },
    );

    const response = await user.agent
      .post('/api/flight-bookings')
      .send({
        bookingId,
        passengers: [
          {
            name: 'Round Tripper',
            dob: '1988-05-05',
            passengerType: 'adult',
            passportNo: 'B7654321',
            extraBags: [{ weightKg: 10 }],
          },
        ],
      })
      .expect(201);

    expect(response.body.type).toBe('round_trip');
    expect(response.body.segments).toHaveLength(2);
    // Two cabin fares plus the same extra bag on each segment.
    expect(response.body.totalMinor).toBe(54_000);
    expect(response.body.passengers[0].feeMinor).toBe(5_000);
  });

  it('returns NO_HOLD when the booking has no live hold', async () => {
    const user = await registerUser(harness);
    const bookingId = await hold(user, [outbound()], { adults: 1, children: 0, infants: 0 });

    await harness.connection
      .collection('flight_bookings')
      .updateOne(
        { _id: new Types.ObjectId(bookingId) },
        { $set: { held: false } },
      );

    const response = await user.agent
      .post('/api/flight-bookings')
      .send({
        bookingId,
        passengers: [
          {
            name: 'Late Passenger',
            dob: '1990-01-01',
            passengerType: 'adult',
            passportNo: 'C1111111',
          },
        ],
      })
      .expect(409);

    expect(response.body.error).toBe('NO_HOLD');
  });

  it('refuses to complete a hold that lapsed after ten minutes', async () => {
    const user = await registerUser(harness);
    const bookingId = await hold(
      user,
      [{ flightId: String(seeds.secondOutboundFlightId), cabinId: String(seeds.secondOutboundCabinId) }],
      { adults: 1, children: 0, infants: 0 },
    );

    await harness.connection.collection('flight_bookings').updateOne(
      { _id: new Types.ObjectId(bookingId) },
      { $set: { holdExpiresAt: new Date(Date.now() - 60_000) } },
    );

    const response = await user.agent
      .post('/api/flight-bookings')
      .send({
        bookingId,
        passengers: [
          {
            name: 'Expired Passenger',
            dob: '1990-01-01',
            passengerType: 'adult',
            passportNo: 'D2222222',
          },
        ],
      })
      .expect(409);

    expect(response.body.error).toBe('HOLD_EXPIRED');
  });

  it('refuses passengers that do not match the hold', async () => {
    const user = await registerUser(harness);
    const bookingId = await hold(user, [outbound()], { adults: 1, children: 0, infants: 0 });

    const response = await user.agent
      .post('/api/flight-bookings')
      .send({
        bookingId,
        passengers: [
          {
            name: 'One Adult',
            dob: '1990-01-01',
            passengerType: 'adult',
            passportNo: 'E3333333',
          },
          {
            name: 'Extra Adult',
            dob: '1991-01-01',
            passengerType: 'adult',
            passportNo: 'E4444444',
          },
        ],
      })
      .expect(400);

    expect(response.body.error).toBe('VALIDATION_FAILED');
  });

  it('refuses an extra bag above the cabin allowance', async () => {
    const user = await registerUser(harness);
    const bookingId = await hold(user, [outbound()], { adults: 1, children: 0, infants: 0 });

    const response = await user.agent
      .post('/api/flight-bookings')
      .send({
        bookingId,
        passengers: [
          {
            name: 'Heavy Bag',
            dob: '1990-01-01',
            passengerType: 'adult',
            passportNo: 'F5555555',
            extraBags: [{ weightKg: 40 }],
          },
        ],
      })
      .expect(400);

    expect(response.body.error).toBe('VALIDATION_FAILED');
  });

  it('returns a PaymentIntent that retry reuses (PAY-01)', async () => {
    const user = await registerUser(harness);
    // The earlier cases consumed the outbound cabin's five seats; the return
    // cabin is the same fare and still free.
    const bookingId = await hold(
      user,
      [{ flightId: String(seeds.returnFlightId), cabinId: String(seeds.returnCabinId) }],
      { adults: 1, children: 0, infants: 0 },
    );

    await user.agent
      .post('/api/flight-bookings')
      .send({
        bookingId,
        passengers: [
          {
            name: 'Paying Passenger',
            dob: '1990-01-01',
            passengerType: 'adult',
            passportNo: 'P9999999',
          },
        ],
      })
      .expect(201);

    const policies = await user.agent
      .get(`/api/bookings/flight/${bookingId}/policies`)
      .expect(200);
    await user.agent
      .post(`/api/bookings/flight/${bookingId}/accept-policies`)
      .send({ policyVersion: policies.body.policyVersion })
      .expect(201);

    const created = await user.agent
      .post('/api/payments')
      .send({ bookingType: 'flight', bookingId })
      .expect(201);
    expect(created.body).toEqual({
      paymentId: expect.any(String),
      clientSecret: expect.any(String),
      status: 'pending',
    });

    const retried = await user.agent
      .post(`/api/payments/${created.body.paymentId}/retry`)
      .expect(200);
    expect(retried.body).toMatchObject({
      paymentId: created.body.paymentId,
      clientSecret: created.body.clientSecret,
      status: 'pending',
    });
  });

  it('leaves the first segment untouched when the second hold fails', async () => {
    const user = await registerUser(harness);
    const before = await harness.connection
      .collection('flights')
      .findOne({ _id: seeds.outboundFlightId });
    const beforeEconomy = (before?.cabins as Array<Record<string, number>>).find(
      (cabin) => String(cabin._id) === String(seeds.outboundCabinId),
    );
    const bookingsBefore = await harness.connection
      .collection('flight_bookings')
      .countDocuments({ userId: { $exists: true } });

    // The second segment asks for three economy seats in a two-seat business
    // cabin, so the snapshot succeeds and the reserve fails inside the transaction.
    const secondFlight = await harness.connection
      .collection<{ cabins: Array<{ _id: Types.ObjectId; cabinClass: string }> }>('flights')
      .findOne({ _id: seeds.returnFlightId });
    const businessCabinId = secondFlight?.cabins.find(
      (cabin) => cabin.cabinClass === 'business',
    )?._id;
    expect(businessCabinId).toBeDefined();

    const response = await user.agent
      .post('/api/flight-bookings/hold')
      .send({
        segments: [
          outbound(),
          {
            flightId: String(seeds.returnFlightId),
            cabinId: String(businessCabinId),
          },
        ],
        passengerCounts: { adults: 3, children: 0, infants: 0 },
      })
      .expect(409);

    expect(response.body.error).toBe('INSUFFICIENT_SEATS');

    const after = await harness.connection
      .collection('flights')
      .findOne({ _id: seeds.outboundFlightId });
    const afterEconomy = (after?.cabins as Array<Record<string, number>>).find(
      (cabin) => String(cabin._id) === String(seeds.outboundCabinId),
    );
    expect(afterEconomy?.available).toBe(beforeEconomy?.available);
    expect(afterEconomy?.held).toBe(beforeEconomy?.held);

    const bookingsAfter = await harness.connection
      .collection('flight_bookings')
      .countDocuments({ userId: { $exists: true } });
    expect(bookingsAfter).toBe(bookingsBefore);
  });
});
