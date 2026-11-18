import { Types } from 'mongoose';

import { Agent, Harness, createHarness, newAgent, registerUser, resetDatabase } from './harness';

/** The read view this suite asserts; only the fields it touches. */
interface DayView {
  _id: string;
  order: number;
  cityId: string;
  dayDate: string;
}

interface CityGroupView {
  groupIndex: number;
  cityId: string;
  dayCount: number;
}

interface CategoryView {
  category: string;
  plannedMinor: number;
}

interface ItineraryView {
  _id: string;
  version: number;
  days: DayView[];
  cityGroups: CityGroupView[];
}

/** ITN-26's rows; only the fields these specs assert. */
interface FlightView {
  flightNumber: string;
  departureAirportId: string;
  arrivalAirportId: string;
  departureUtc: string;
}

interface FlightPageView {
  data: FlightView[];
  meta: { page: number; limit: number; total: number; totalPages: number };
  returnData?: FlightView[];
  returnMeta?: { page: number; limit: number; total: number; totalPages: number };
}

/**
 * P8 e2e (docs/plan/P8.md §6). Every assertion here is one of the listed specs:
 * reorder recalculates dates/numbering/totals, a clone is private, attributed and
 * independent, a private itinerary is 403 to another user, public search returns
 * only public non-hidden itineraries with an active owner, a JPY entry converts
 * without the ×100 error, and /public/search resolves before /:id.
 */
describe('itineraries (P8): ITN-01, 03, 05, 07, 08, 09, 10, 14, 16, 18, 20, 21, 26', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  beforeEach(async () => {
    // P1's reference seed plus two cities this suite needs; the harness owns the
    // base rows, so anything else is added here and cleared with them.
    await resetDatabase(h.connection);
    await h.connection
      .collection<{ _id: string; name: string; countryCode: string }>('cities')
      .insertMany([
        { _id: 'tokyo', name: 'Tokyo', countryCode: 'JP' },
        { _id: 'luxor', name: 'Luxor', countryCode: 'EG' },
      ]);
    // P1's FX cache: one row for today, so the service never needs the network.
    await h.connection.collection('exchange_rates').insertOne({
      date: new Date().toISOString().slice(0, 10),
      base: 'USD',
      rates: { USD: 1, JPY: 149.25, EGP: 48.5, EUR: 0.92 },
      fetchedAt: new Date(),
    });
  });

  const createItinerary = (agent: Agent, over: Record<string, unknown> = {}) =>
    agent
      .post('/api/itineraries')
      .send({
        title: 'Cairo and Tokyo',
        countries: ['EG', 'JP'],
        startDate: '2026-12-01',
        ...over,
      })
      .expect(201);

  const addDays = async (agent: Agent, id: string, cities: string[]) => {
    let last: { body: ItineraryView } | undefined;
    for (const cityId of cities) {
      last = await agent.post(`/api/itineraries/${id}/days`).send({ cityId }).expect(201);
    }
    return last!;
  };

  /* ------------------------------------------------------------ ITN-01/03 */

  it('creates a private itinerary and rejects an unknown country or an impossible date', async () => {
    const { agent } = await registerUser(h);

    const created = await createItinerary(agent);
    expect(created.body).toMatchObject({
      title: 'Cairo and Tokyo',
      countries: ['EG', 'JP'],
      visibility: 'private',
      version: 1,
      isHidden: false,
      days: [],
      totals: { displayCurrency: 'USD', conversionAvailable: true },
    });
    expect(created.body._id).toMatch(/^[0-9a-f]{24}$/);

    const badCountry = await agent
      .post('/api/itineraries')
      .send({ title: 'Nowhere', countries: ['ZZ'], startDate: '2026-12-01' })
      .expect(400);
    expect(badCountry.body).toMatchObject({
      error: 'VALIDATION_FAILED',
      details: [{ field: 'countries' }],
    });

    const badDate = await agent
      .post('/api/itineraries')
      .send({ title: 'Bad date', countries: ['EG'], startDate: '2026-02-31' })
      .expect(400);
    expect(badDate.body).toMatchObject({
      error: 'VALIDATION_FAILED',
      details: [{ field: 'startDate' }],
    });
  });

  it('lists only my itineraries, most recently updated first, page size 10', async () => {
    const { agent } = await registerUser(h);
    const first = await createItinerary(agent, { title: 'First' });
    const second = await createItinerary(agent, { title: 'Second' });

    const list = await agent.get('/api/itineraries').expect(200);
    expect(list.body.meta).toMatchObject({ page: 1, limit: 10, total: 2, totalPages: 1 });
    expect(list.body.data.map((i: { _id: string }) => i._id)).toEqual([
      second.body._id,
      first.body._id,
    ]);
  });

  it('answers 403 to another user and 404 to an absent id', async () => {
    const owner = await registerUser(h);
    const other = await registerUser(h);
    const created = await createItinerary(owner.agent);

    const forbidden = await other.agent.get(`/api/itineraries/${created.body._id}`).expect(403);
    expect(forbidden.body.error).toBe('FORBIDDEN');

    await other.agent.get(`/api/itineraries/${new Types.ObjectId().toHexString()}`).expect(404);
  });

  /* ---------------------------------------------------------- ITN-05/07/08/09 */

  it('adds days, derives dayDate, groups consecutive cities and renumbers after a delete', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;

    const withDays = await addDays(agent, id, ['cairo', 'cairo', 'new_york']);

    expect(withDays.body.days.map((d: DayView) => d.dayDate)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ]);
    expect(withDays.body.cityGroups).toMatchObject([
      {
        groupIndex: 0,
        cityId: 'cairo',
        dayCount: 2,
        fromDate: '2026-12-01',
        toDate: '2026-12-02',
        dayIds: withDays.body.days.slice(0, 2).map((d: DayView) => d._id),
        subtotalByCurrency: {},
      },
      {
        groupIndex: 1,
        cityId: 'new_york',
        dayCount: 1,
        fromDate: '2026-12-03',
        toDate: '2026-12-03',
        dayIds: [withDays.body.days[2]._id],
      },
    ]);
    expect(withDays.body).not.toHaveProperty('groups');

    const dayToDelete = withDays.body.days[0]._id;
    const afterDelete = await agent
      .delete(`/api/itineraries/${id}/days/${dayToDelete}`)
      .expect(200);
    expect(afterDelete.body.days.map((d: DayView) => [d.order, d.cityId, d.dayDate])).toEqual([
      [1, 'cairo', '2026-12-01'],
      [2, 'new_york', '2026-12-02'],
    ]);
  });

  it('reorders with the version guard: dates, numbering and groups all move', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;
    const withDays = await addDays(agent, id, ['cairo', 'cairo', 'new_york']);
    const version = withDays.body.version;
    const dubai = withDays.body.days[2];

    const reordered = await agent
      .patch(`/api/itineraries/${id}/days/reorder`)
      .send({ dayId: dubai._id, newOrder: 1, version })
      .expect(200);

    expect(reordered.body.days.map((d: DayView) => [d.order, d.cityId, d.dayDate])).toEqual([
      [1, 'new_york', '2026-12-01'],
      [2, 'cairo', '2026-12-02'],
      [3, 'cairo', '2026-12-03'],
    ]);
    expect(reordered.body.cityGroups.map((g: CityGroupView) => [g.groupIndex, g.cityId, g.dayCount])).toEqual([
      [0, 'new_york', 1],
      [1, 'cairo', 2],
    ]);

    const stale = await agent
      .patch(`/api/itineraries/${id}/days/reorder`)
      .send({ dayId: dubai._id, newOrder: 3, version })
      .expect(409);
    expect(stale.body.error).toBe('VERSION_CONFLICT');

    expect(
      (await agent.get(`/api/itineraries/${id}`).expect(200)).body.days[0].cityId,
    ).toBe('new_york');
  });

  it('refuses a day whose city is not in Cities.csv', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const res = await agent
      .post(`/api/itineraries/${created.body._id}/days`)
      .send({ cityId: 'atlantis' })
      .expect(400);
    expect(res.body).toMatchObject({
      error: 'VALIDATION_FAILED',
      details: [{ field: 'cityId' }],
    });
  });

  /* -------------------------------------------------------------- ITN-10 */

  it('adds, edits and deletes an activity through the child routes', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;
    const withDay = await addDays(agent, id, ['cairo']);
    const dayId = withDay.body.days[0]._id;

    const added = await agent
      .post(`/api/itineraries/${id}/days/${dayId}/activities`)
      .send({
        name: 'Egyptian Museum',
        description: 'Two hours in the morning.',
        time: '09:30',
        costMinor: 25000,
        currency: 'EGP',
      })
      .expect(201);
    const activityId = added.body.days[0].activities[0]._id;
    expect(added.body.days[0].activities[0]).toMatchObject({
      name: 'Egyptian Museum',
      time: '09:30',
      costMinor: 25000,
      currency: 'EGP',
      images: [],
    });

    const edited = await agent
      .patch(`/api/activities/${activityId}`)
      .send({ name: 'Grand Egyptian Museum' })
      .expect(200);
    expect(edited.body.days[0].activities[0].name).toBe('Grand Egyptian Museum');

    const removed = await agent.delete(`/api/activities/${activityId}`).expect(200);
    expect(removed.body.days[0].activities).toEqual([]);
  });

  it('rejects an unsupported activity currency with 400 INVALID_CURRENCY', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;
    const withDay = await addDays(agent, id, ['cairo']);
    const res = await agent
      .post(`/api/itineraries/${id}/days/${withDay.body.days[0]._id}/activities`)
      .send({ name: 'Tour', description: 'x', costMinor: 100, currency: 'ZZZ' })
      .expect(400);
    expect(res.body.error).toBe('INVALID_CURRENCY');
  });

  /* ---------------------------------------------------------- ITN-14/16/18 */

  it('composes the budget: categories, activities, transport only in the grand total', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;
    const withDay = await addDays(agent, id, ['cairo']);
    const dayId = withDay.body.days[0]._id;

    await agent
      .post(`/api/itineraries/${id}/days/${dayId}/budgets`)
      .send({ category: 'food', amountMinor: 1000, currency: 'USD' })
      .expect(201);
    await agent
      .post(`/api/itineraries/${id}/days/${dayId}/activities`)
      .send({ name: 'Museum', description: 'x', costMinor: 500, currency: 'USD' })
      .expect(201);
    await agent
      .post(`/api/itineraries/${id}/transport-costs`)
      .send({
        mode: 'train',
        fromCityId: 'cairo',
        toCityId: 'luxor',
        amountMinor: 2000,
        currency: 'USD',
        dayId,
      })
      .expect(201);

    const summary = await agent.get(`/api/itineraries/${id}/budget-summary`).expect(200);
    const food = summary.body.byCategory.find((c: CategoryView) => c.category === 'food');
    const activities = summary.body.byCategory.find((c: CategoryView) => c.category === 'activities');
    expect(food.plannedMinor).toBe(1000);
    expect(activities.plannedMinor).toBe(500);
    expect(summary.body.transportMinor).toBe(2000);
    expect(summary.body.grandTotalMinor).toBe(3500);
    expect(summary.body).toMatchObject({ displayCurrency: 'USD', conversionAvailable: true });
    expect(summary.body.rateDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('converts a JPY budget without the ×100 bug, and rejects an unknown currency', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;
    const withDay = await addDays(agent, id, ['tokyo']);
    const dayId = withDay.body.days[0]._id;

    await agent
      .post(`/api/itineraries/${id}/days/${dayId}/budgets`)
      .send({ category: 'food', amountMinor: 1500, currency: 'JPY' })
      .expect(201);

    const summary = await agent.get(`/api/itineraries/${id}/budget-summary`).expect(200);
    expect(summary.body.byCategory.find((c: CategoryView) => c.category === 'food').plannedMinor).toBe(1005);

    const unknown = await agent
      .post(`/api/itineraries/${id}/days/${dayId}/budgets`)
      .send({ category: 'food', amountMinor: 1, currency: 'ZZZ' })
      .expect(400);
    expect(unknown.body.error).toBe('INVALID_CURRENCY');
  });

  it('edits and deletes a budget entry and a transport cost', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;
    const withDay = await addDays(agent, id, ['cairo']);
    const dayId = withDay.body.days[0]._id;

    const budget = await agent
      .post(`/api/itineraries/${id}/days/${dayId}/budgets`)
      .send({ category: 'food', amountMinor: 1000, currency: 'USD' })
      .expect(201);
    const budgetId = budget.body.days[0].budgets[0]._id;
    const edited = await agent
      .patch(`/api/budgets/${budgetId}`)
      .send({ amountMinor: 2500 })
      .expect(200);
    expect(edited.body.days[0].budgets[0].amountMinor).toBe(2500);

    const transport = await agent
      .post(`/api/itineraries/${id}/transport-costs`)
      .send({
        mode: 'train',
        fromCityId: 'cairo',
        toCityId: 'luxor',
        amountMinor: 2000,
        currency: 'USD',
        dayId,
      })
      .expect(201);
    const transportId = transport.body.transportCosts[0]._id;
    const transportEdited = await agent
      .patch(`/api/transport-costs/${transportId}`)
      .send({ mode: 'bus' })
      .expect(200);
    expect(transportEdited.body.transportCosts[0].mode).toBe('bus');

    await agent.delete(`/api/budgets/${budgetId}`).expect(200);
    const afterBoth = await agent.delete(`/api/transport-costs/${transportId}`).expect(200);
    expect(afterBoth.body.days[0].budgets).toEqual([]);
    expect(afterBoth.body.transportCosts).toEqual([]);
  });

  it('serves the cached rates at GET /api/reference/exchange-rates', async () => {
    const res = await newAgent(h).get('/api/reference/exchange-rates').expect(200);
    expect(res.body).toMatchObject({ base: 'USD' });
    expect(res.body.rates.JPY).toBe(149.25);
    expect(res.body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  /* ------------------------------------------------------------- ITN-20/21 */

  it('serves /public/search before /:id and returns only public, non-hidden, active-owner rows', async () => {
    const owner = await registerUser(h);
    const other = await registerUser(h);

    const publicOne = await createItinerary(owner.agent, { title: 'Cherry blossom route' });
    await owner.agent
      .patch(`/api/itineraries/${publicOne.body._id}`)
      .send({ visibility: 'public' })
      .expect(200);
    await addDays(owner.agent, publicOne.body._id, ['new_york', 'cairo']);

    const privateOne = await createItinerary(owner.agent, { title: 'Private cherry plan' });

    const search = await newAgent(h).get('/api/itineraries/public/search?search=cherry').expect(200);
    expect(search.body.data.map((i: ItineraryView) => i._id)).toEqual([publicOne.body._id]);
    expect(search.body.meta).toMatchObject({ page: 1, limit: 10, total: 1 });

    // Duration filter: one day in, the two-day itinerary matches; nothing has one day.
    const tooShort = await newAgent(h).get('/api/itineraries/public/search?maxDays=1').expect(200);
    expect(tooShort.body.data).toEqual([]);

    // A private itinerary never leaks through the public detail route.
    await newAgent(h).get(`/api/itineraries/public/${privateOne.body._id}`).expect(404);
    await newAgent(h).get(`/api/itineraries/public/${publicOne.body._id}`).expect(200);
    await other.agent.get(`/api/itineraries/${privateOne.body._id}`).expect(403);

    // Hidden public itineraries disappear even though visibility stays public.
    await h.connection.db!.collection('itineraries').updateOne(
      { _id: new Types.ObjectId(publicOne.body._id) },
      { $set: { isHidden: true } },
    );
    await newAgent(h).get(`/api/itineraries/public/${publicOne.body._id}`).expect(404);
    expect(
      (await newAgent(h).get('/api/itineraries/public/search?search=cherry').expect(200)).body.data,
    ).toEqual([]);
  });

  it('clones a public itinerary into a private, attributed, independent copy', async () => {
    const author = await registerUser(h);
    const cloner = await registerUser(h);

    const source = await createItinerary(author.agent, { title: 'Shared route' });
    await author.agent
      .patch(`/api/itineraries/${source.body._id}`)
      .send({ visibility: 'public' })
      .expect(200);
    const withDays = await addDays(author.agent, source.body._id, ['cairo', 'new_york']);
    const dayId = withDays.body.days[0]._id;
    await author.agent
      .post(`/api/itineraries/${source.body._id}/days/${dayId}/budgets`)
      .send({ category: 'food', amountMinor: 800, currency: 'USD' })
      .expect(201);
    await author.agent
      .post(`/api/itineraries/${source.body._id}/days/${dayId}/activities`)
      .send({ name: 'Nile walk', description: 'Evening.' })
      .expect(201);

    const clone = await cloner.agent
      .post(`/api/itineraries/${source.body._id}/clone`)
      .expect(201);

    expect(clone.body).toMatchObject({
      title: 'Shared route',
      visibility: 'private',
      version: 1,
      sourceItineraryId: source.body._id,
      sourceAuthorId: author.id,
    });
    expect(clone.body.days).toHaveLength(2);
    expect(clone.body.days[0].budgets[0]).toMatchObject({ category: 'food', amountMinor: 800 });
    expect(clone.body.days[0].activities[0]).toMatchObject({ name: 'Nile walk' });

    // Independent: deleting the source leaves the clone untouched.
    await author.agent.delete(`/api/itineraries/${source.body._id}`).expect(200);
    const stillThere = await cloner.agent.get(`/api/itineraries/${clone.body._id}`).expect(200);
    expect(stillThere.body.days).toHaveLength(2);

    // A private itinerary cannot be cloned.
    const privateOne = await createItinerary(author.agent);
    await cloner.agent.post(`/api/itineraries/${privateOne.body._id}/clone`).expect(404);
  });
  /* -------------------------------------------------------------- ITN-26 */

  /**
   * Two airports in Tokyo, one in Cairo and one in Luxor. Cairo is the chosen
   * origin in every case, so "any airport in the city of day 1" means both NRT
   * and HND, and the Cairo/Luxor rows must never appear.
   */
  const seedFlights = async () => {
    const airlineId = new Types.ObjectId();
    await h.connection.db!.collection('airlines').insertOne({
      _id: airlineId,
      name: 'EgyptAir',
      code: 'MS',
      isActive: true,
    });
    await h.connection
      .collection<{
        _id: string;
        name: string;
        cityId: string;
        countryCode: string;
        timeZone: string;
      }>('airports')
      .insertMany([
        {
          _id: 'CAI',
          name: 'Cairo International',
          cityId: 'cairo',
          countryCode: 'EG',
          timeZone: 'Africa/Cairo',
        },
        { _id: 'NRT', name: 'Narita', cityId: 'tokyo', countryCode: 'JP', timeZone: 'Asia/Tokyo' },
        { _id: 'HND', name: 'Haneda', cityId: 'tokyo', countryCode: 'JP', timeZone: 'Asia/Tokyo' },
        { _id: 'LXR', name: 'Luxor', cityId: 'luxor', countryCode: 'EG', timeZone: 'Africa/Cairo' },
      ]);

    const cabin = (priceMinor: number) => ({
      _id: new Types.ObjectId(),
      cabinClass: 'economy',
      capacity: 180,
      available: 40,
      held: 0,
      priceMinor,
      freeBags: 1,
      maxBagKg: 23,
    });
    const flight = (
      flightNumber: string,
      departureAirportId: string,
      arrivalAirportId: string,
      departureUtc: string,
      arrivalUtc: string,
      priceMinor: number,
    ) => ({
      _id: new Types.ObjectId(),
      airlineId,
      flightNumber,
      departureAirportId,
      arrivalAirportId,
      departureUtc: new Date(departureUtc),
      arrivalUtc: new Date(arrivalUtc),
      durationMin: 660,
      status: 'scheduled',
      cabins: [cabin(priceMinor)],
    });

    await h.connection.db!.collection('flights').insertMany([
      // Outbound on the itinerary's first day, in Cairo's zone (UTC+2).
      flight('MS-964', 'CAI', 'NRT', '2026-12-01T06:00:00.000Z', '2026-12-01T17:00:00.000Z', 42000),
      flight('MS-970', 'CAI', 'HND', '2026-12-01T09:00:00.000Z', '2026-12-01T20:00:00.000Z', 51000),
      // Return on the last day, in Tokyo's zone (UTC+9).
      flight('MS-965', 'NRT', 'CAI', '2026-12-03T01:00:00.000Z', '2026-12-03T12:00:00.000Z', 43000),
      flight('MS-971', 'HND', 'CAI', '2026-12-03T03:00:00.000Z', '2026-12-03T14:00:00.000Z', 52000),
      // Another city, and a tokyo-to-tokyo hop: neither is part of the answer.
      flight('MS-200', 'CAI', 'LXR', '2026-12-01T06:00:00.000Z', '2026-12-01T07:00:00.000Z', 5000),
      flight('MS-201', 'NRT', 'HND', '2026-12-01T06:00:00.000Z', '2026-12-01T07:00:00.000Z', 5000),
    ]);
  };

  it('answers flights from a chosen origin to every airport of day 1, outbound and back (ITN-26)', async () => {
    const { agent } = await registerUser(h);
    await seedFlights();
    const created = await createItinerary(agent, { countries: ['JP'] });
    const id = created.body._id;
    await addDays(agent, id, ['tokyo', 'tokyo', 'cairo']);

    const roundTrip = await agent
      .get(`/api/itineraries/${id}/flights?originAirportId=CAI`)
      .expect(200);
    const view = roundTrip.body as FlightPageView;

    // Both Tokyo airports, in departure order, on the itinerary's first day.
    expect(view.meta).toEqual({ page: 1, limit: 10, total: 2, totalPages: 1 });
    expect(view.data.map((flight) => [flight.flightNumber, flight.arrivalAirportId])).toEqual([
      ['MS-964', 'NRT'],
      ['MS-970', 'HND'],
    ]);
    expect(view.data[0].departureUtc).toBe('2026-12-01T06:00:00.000Z');

    // The return leg defaults to the last day (startDate + 2) and comes back from
    // each destination airport to the chosen origin.
    expect(view.returnMeta).toEqual({ page: 1, limit: 10, total: 2, totalPages: 1 });
    expect(view.returnData?.map((flight) => [flight.flightNumber, flight.departureAirportId])).toEqual(
      [
        ['MS-965', 'NRT'],
        ['MS-971', 'HND'],
      ],
    );

    // One-way drops the return legs entirely.
    const oneWay = await agent
      .get(`/api/itineraries/${id}/flights?originAirportId=CAI&direction=one_way`)
      .expect(200);
    expect((oneWay.body as FlightPageView).data).toHaveLength(2);
    expect(oneWay.body).not.toHaveProperty('returnData');

    // Explicit dates override the defaults; a return before the outbound is 400.
    const overridden = await agent
      .get(
        `/api/itineraries/${id}/flights?originAirportId=CAI&outboundDate=2026-12-01&returnDate=2026-12-03`,
      )
      .expect(200);
    expect((overridden.body as FlightPageView).returnData).toHaveLength(2);
    await agent
      .get(`/api/itineraries/${id}/flights?originAirportId=CAI&returnDate=2026-11-30`)
      .expect(400);
    await agent
      .get(`/api/itineraries/${id}/flights?originAirportId=CAI&direction=one_way&returnDate=2026-12-03`)
      .expect(400);

    // Page 2 of a two-row union is empty, and the meta still reports the union.
    const pageTwo = await agent
      .get(`/api/itineraries/${id}/flights?originAirportId=CAI&page=2`)
      .expect(200);
    expect((pageTwo.body as FlightPageView).data).toEqual([]);
    expect((pageTwo.body as FlightPageView).meta).toMatchObject({ page: 2, total: 2 });
  });

  it('rejects an unknown origin, an empty day-1 city and another user’s private itinerary (ITN-26)', async () => {
    const owner = await registerUser(h);
    const other = await registerUser(h);
    await seedFlights();

    const created = await createItinerary(owner.agent, { countries: ['US'] });
    const id = created.body._id;
    await addDays(owner.agent, id, ['new_york']);

    // New York has no seeded airport: an empty page, not an error.
    const empty = await owner.agent
      .get(`/api/itineraries/${id}/flights?originAirportId=CAI`)
      .expect(200);
    expect((empty.body as FlightPageView).data).toEqual([]);
    expect((empty.body as FlightPageView).meta).toEqual({
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
    });

    const unknown = await owner.agent
      .get(`/api/itineraries/${id}/flights?originAirportId=ZZZ`)
      .expect(404);
    expect(unknown.body).toMatchObject({ error: 'NOT_FOUND' });

    // Another user sees a private itinerary as 403 and a public one as normal.
    await other.agent.get(`/api/itineraries/${id}/flights?originAirportId=CAI`).expect(403);
    await owner.agent
      .patch(`/api/itineraries/${id}`)
      .send({ visibility: 'public' })
      .expect(200);
    await other.agent.get(`/api/itineraries/${id}/flights?originAirportId=CAI`).expect(200);
  });
});

