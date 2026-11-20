import {
  Harness,
  createHarness,
  login,
  newAgent,
  registerUser,
  resetDatabase,
  sessionCookie,
  TEST_PASSWORD,
} from './harness';

describe('Auth endpoints (ACC-01, ACC-04, ACC-05, ACC-06, ACC-08, ACC-19)', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness();
  });

  afterAll(async () => {
    await harness?.close();
  });

  beforeEach(async () => {
    await resetDatabase(harness.connection);
  });

  it('registers a guest and sets two httpOnly cookies', async () => {
    const agent = newAgent(harness);
    const response = await agent
      .post('/api/auth/register')
      .send({ name: 'Nour', email: 'Nour@Example.com', password: TEST_PASSWORD, consentAccepted: true })
      .expect(201);

    expect(response.body).toMatchObject({ email: 'nour@example.com', role: 'user', status: 'active' });
    expect(response.body).not.toHaveProperty('passwordHash');

    const cookies = response.headers['set-cookie'] as unknown as string[];
    const access = cookies.find((cookie) => cookie.startsWith('access='));
    const refresh = cookies.find((cookie) => cookie.startsWith('refresh='));
    expect(access).toContain('HttpOnly');
    expect(refresh).toContain('HttpOnly');
    expect(refresh).toContain('Path=/api/auth');

    await agent.get('/api/auth/me').expect(200);
  });

  it('returns VALIDATION_FAILED with field details for a weak password', async () => {
    const response = await newAgent(harness)
      .post('/api/auth/register')
      .send({ name: 'Nour', email: 'nour@example.com', password: 'short', consentAccepted: true })
      .expect(400);

    expect(response.body.error).toBe('VALIDATION_FAILED');
    expect(response.body.details[0].field).toBe('password');
  });

  it('rejects registration without consent and unknown fields', async () => {
    const noConsent = await newAgent(harness)
      .post('/api/auth/register')
      .send({ name: 'Nour', email: 'nour@example.com', password: TEST_PASSWORD })
      .expect(400);
    expect(noConsent.body.details.some((detail: { field: string }) => detail.field === 'consentAccepted')).toBe(true);

    const unknown = await newAgent(harness)
      .post('/api/auth/register')
      .send({ name: 'Nour', email: 'nour@example.com', password: TEST_PASSWORD, consentAccepted: true, role: 'admin' })
      .expect(400);
    expect(unknown.body.error).toBe('VALIDATION_FAILED');
  });

  it('rejects a duplicate email with DUPLICATE', async () => {
    const user = await registerUser(harness);
    const response = await newAgent(harness)
      .post('/api/auth/register')
      .send({ name: 'Other', email: user.email, password: TEST_PASSWORD, consentAccepted: true })
      .expect(409);

    expect(response.body.error).toBe('DUPLICATE');
    expect(response.body.details[0].field).toBe('email');
  });

  it('returns AUTH_REQUIRED with the requested path when the cookie is absent (ACC-10)', async () => {
    const response = await newAgent(harness).get('/api/users/me').expect(401);

    expect(response.body).toMatchObject({
      statusCode: 401,
      error: 'AUTH_REQUIRED',
      path: '/api/users/me',
    });
    expect(response.body.details).toEqual([{ path: '/api/users/me' }]);
  });

  it('logs in with email and password and lands on the role profile', async () => {
    const user = await registerUser(harness);
    const response = await newAgent(harness)
      .post('/api/auth/login')
      .send({ email: user.email.toUpperCase(), password: user.password })
      .expect(200);

    expect(response.body).toMatchObject({ id: user.id, role: 'user', mustChangePassword: false });
    expect(sessionCookie(response, 'access')).toBeTruthy();
  });

  it('answers INVALID_CREDENTIALS for a wrong password', async () => {
    const user = await registerUser(harness);
    const response = await newAgent(harness)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'WrongPass1' })
      .expect(401);

    expect(response.body.error).toBe('INVALID_CREDENTIALS');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('locks the account for 15 minutes after five failures and skips the password check (ACC-05)', async () => {
    const user = await registerUser(harness);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await newAgent(harness)
        .post('/api/auth/login')
        .send({ email: user.email, password: 'WrongPass1' })
        .expect(401);
    }

    const fifth = await newAgent(harness)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'WrongPass1' })
      .expect(403);
    expect(fifth.body.error).toBe('ACCOUNT_LOCKED');

    const locked = await newAgent(harness)
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(403);

    expect(locked.body.error).toBe('ACCOUNT_LOCKED');

    const stored = await harness.connection.collection('users').findOne({ email: user.email });
    expect(stored?.failedLoginAttempts).toBe(0);
    expect(new Date(stored?.lockedUntil as Date).getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);
  });

  it('rejects a suspended account before the password (ACC-16)', async () => {
    const user = await registerUser(harness);
    await harness.connection.collection('users').updateOne({ email: user.email }, { $set: { status: 'suspended' } });

    const response = await newAgent(harness)
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(403);

    expect(response.body.error).toBe('ACCOUNT_SUSPENDED');
  });

  it('returns the generic error for a deactivated account (ACC-12)', async () => {
    const user = await registerUser(harness);
    await harness.connection.collection('users').updateOne({ email: user.email }, { $set: { status: 'deactivated' } });

    const response = await newAgent(harness)
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(401);

    expect(response.body.error).toBe('INVALID_CREDENTIALS');
  });

  it('kills a session immediately when it is revoked on the server (ACC-16)', async () => {
    const user = await registerUser(harness);
    await user.agent.get('/api/auth/me').expect(200);

    await harness.connection.collection('sessions').updateMany({}, { $set: { revokedAt: new Date() } });

    const response = await user.agent.get('/api/auth/me').expect(401);
    expect(response.body.error).toBe('AUTH_REQUIRED');
  });

  it('changes the password only with the current one and revokes the other sessions (ACC-08)', async () => {
    const user = await registerUser(harness);
    const second = await login(harness, user.email, user.password);
    const otherAgent = second.agent;

    await user.agent
      .patch('/api/auth/change-password')
      .send({ currentPassword: 'WrongPass1', newPassword: 'BetterPass2' })
      .expect(401);

    await user.agent
      .patch('/api/auth/change-password')
      .send({ currentPassword: user.password, newPassword: 'BetterPass2' })
      .expect(200);

    await otherAgent.get('/api/auth/me').expect(401);
    await user.agent.get('/api/auth/me').expect(200);

    await newAgent(harness)
      .post('/api/auth/login')
      .send({ email: user.email, password: 'BetterPass2' })
      .expect(200);
  });

  it('rotates the refresh token and refuses a session idle for 30 minutes (ACC-06, ACC-19)', async () => {
    const user = await registerUser(harness);
    const loginAgent = newAgent(harness);
    const firstLogin = await loginAgent
      .post('/api/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(200);

    const rotated = await loginAgent.post('/api/auth/refresh').send({}).expect(200);
    expect(rotated.body.rotated).toBe(true);
    expect(sessionCookie(rotated, 'refresh')).toBeTruthy();
    expect(sessionCookie(rotated, 'refresh')).not.toBe(sessionCookie(firstLogin, 'refresh'));

    await loginAgent.get('/api/auth/me').expect(200);

    const stale = new Date(Date.now() - 31 * 60 * 1000);
    await harness.connection.collection('sessions').updateMany({}, { $set: { lastActivityAt: stale } });

    const expired = await loginAgent.post('/api/auth/refresh').send({}).expect(401);
    expect(expired.body.error).toBe('AUTH_REQUIRED');
  });

  it('revokes the session and clears the cookies on logout (ACC-06)', async () => {
    const user = await registerUser(harness);

    const response = await user.agent.post('/api/auth/logout').send({}).expect(200);
    expect(response.body.revoked).toBe(true);

    await user.agent.get('/api/auth/me').expect(401);

    const sessions = await harness.connection.collection('sessions').find({}).toArray();
    expect(sessions.every((session) => session.revokedAt !== undefined)).toBe(true);
  });

  it('still revokes through the refresh cookie when the access token is gone (ACC-06)', async () => {
    const user = await registerUser(harness);
    user.agent.jar.setCookie('access=not-a-jwt; Path=/api');

    await user.agent.post('/api/auth/logout').send({}).expect(200);
    await user.agent.post('/api/auth/refresh').send({}).expect(401);

    const sessions = await harness.connection.collection('sessions').find({}).toArray();
    expect(sessions.every((session) => session.revokedAt !== undefined)).toBe(true);
  });
});
