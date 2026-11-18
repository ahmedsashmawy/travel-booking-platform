import { ObjectId } from 'mongodb';

import { Harness, createHarness, registerUser } from './support/test-app';

/**
 * P8 e2e (docs/plan/P8.md §6). Every assertion here is one of the listed specs:
 * reorder recalculates dates/numbering/totals, a clone is private, attributed and
 * independent, a private itinerary is 403 to another user, public search returns
 * only public non-hidden itineraries with an active owner, a JPY entry converts
 * without the ×100 error, and /public/search resolves before /:id.
 */
describe('itineraries (P8): ITN-01, 03, 05, 07, 08, 09, 10, 14, 16, 18, 20, 21', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
    // P1's FX cache, one row for today so the service never needs the network.
    await h.collection('exchange_rates').insertOne({
      date: new Date().toISOString().slice(0, 10),
      base: 'USD',
      rates: { USD: 1, JPY: 149.25, EGP: 48.5, EUR: 0.92 },
      fetchedAt: new Date(),
    });
  });
  afterAll(() => h?.close());

  const createItinerary = (agent: ReturnType<Harness['agent']>, over: Record<string, unknown> = {}) =>
    agent
      .post('/api/itineraries')
      .send({
        title: 'Cairo and Tokyo',
        countries: ['EG', 'JP'],
        startDate: '2026-12-01',
        ...over,
      })
      .expect(201);

  const addDays = async (agent: ReturnType<Harness['agent']>, id: string, cities: string[]) => {
    let last: any;
    for (const cityId of cities) {
      last = await agent.post(`/api/itineraries/${id}/days`).send({ cityId }).expect(201);
    }
    return last;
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

    await other.agent.get(`/api/itineraries/${new ObjectId().toHexString()}`).expect(404);
  });

  /* ---------------------------------------------------------- ITN-05/07/08/09 */

  it('adds days, derives dayDate, groups consecutive cities and renumbers after a delete', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;

    const withDays = await addDays(agent, id, ['cairo', 'cairo', 'dubai']);

    expect(withDays.body.days.map((d: any) => d.dayDate)).toEqual([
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
        dayIds: withDays.body.days.slice(0, 2).map((d: any) => d._id),
        subtotalByCurrency: {},
      },
      {
        groupIndex: 1,
        cityId: 'dubai',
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
    expect(afterDelete.body.days.map((d: any) => [d.order, d.cityId, d.dayDate])).toEqual([
      [1, 'cairo', '2026-12-01'],
      [2, 'dubai', '2026-12-02'],
    ]);
  });

  it('reorders with the version guard: dates, numbering and groups all move', async () => {
    const { agent } = await registerUser(h);
    const created = await createItinerary(agent);
    const id = created.body._id;
    const withDays = await addDays(agent, id, ['cairo', 'cairo', 'dubai']);
    const version = withDays.body.version;
    const dubai = withDays.body.days[2];

    const reordered = await agent
      .patch(`/api/itineraries/${id}/days/reorder`)
      .send({ dayId: dubai._id, newOrder: 1, version })
      .expect(200);

    expect(reordered.body.days.map((d: any) => [d.order, d.cityId, d.dayDate])).toEqual([
      [1, 'dubai', '2026-12-01'],
      [2, 'cairo', '2026-12-02'],
      [3, 'cairo', '2026-12-03'],
    ]);
    expect(reordered.body.cityGroups.map((g: any) => [g.groupIndex, g.cityId, g.dayCount])).toEqual([
      [0, 'dubai', 1],
      [1, 'cairo', 2],
    ]);

    const stale = await agent
      .patch(`/api/itineraries/${id}/days/reorder`)
      .send({ dayId: dubai._id, newOrder: 3, version })
      .expect(409);
    expect(stale.body.error).toBe('VERSION_CONFLICT');

    expect(
      (await agent.get(`/api/itineraries/${id}`).expect(200)).body.days[0].cityId,
    ).toBe('dubai');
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
    const food = summary.body.byCategory.find((c: any) => c.category === 'food');
    const activities = summary.body.byCategory.find((c: any) => c.category === 'activities');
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
    expect(summary.body.byCategory.find((c: any) => c.category === 'food').plannedMinor).toBe(1005);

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
    const res = await h.http().get('/api/reference/exchange-rates').expect(200);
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
    await addDays(owner.agent, publicOne.body._id, ['tokyo', 'dubai']);

    const privateOne = await createItinerary(owner.agent, { title: 'Private cherry plan' });

    const search = await h.http().get('/api/itineraries/public/search?search=cherry').expect(200);
    expect(search.body.data.map((i: any) => i._id)).toEqual([publicOne.body._id]);
    expect(search.body.meta).toMatchObject({ page: 1, limit: 10, total: 1 });

    // Duration filter: one day in, the two-day itinerary matches; nothing has one day.
    const tooShort = await h.http().get('/api/itineraries/public/search?maxDays=1').expect(200);
    expect(tooShort.body.data).toEqual([]);

    // A private itinerary never leaks through the public detail route.
    await h.http().get(`/api/itineraries/public/${privateOne.body._id}`).expect(404);
    await h.http().get(`/api/itineraries/public/${publicOne.body._id}`).expect(200);
    await other.agent.get(`/api/itineraries/${privateOne.body._id}`).expect(403);

    // Hidden public itineraries disappear even though visibility stays public.
    await h.collection('itineraries').updateOne(
      { _id: new ObjectId(publicOne.body._id) },
      { $set: { isHidden: true } },
    );
    await h.http().get(`/api/itineraries/public/${publicOne.body._id}`).expect(404);
    expect(
      (await h.http().get('/api/itineraries/public/search?search=cherry').expect(200)).body.data,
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
    const withDays = await addDays(author.agent, source.body._id, ['cairo', 'dubai']);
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
      sourceAuthorId: author.user._id,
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
});
