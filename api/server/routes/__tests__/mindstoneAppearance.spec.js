/**
 * The appearance route (routes/mindstoneAppearance.js, console #154): a signed-in person's Theme and
 * Mode, on their own user record. What it must hold: only known values are saved (else a 400 and
 * nothing changes); theme and mode save independently without touching the rest of personalization;
 * a person reads and writes only their own; unsigned requests are refused.
 *
 * Real MongoDB (in memory) and the real user schema, so the schema's enums and $set semantics are
 * what's tested. getUserById and updateUserAppearance mirror data-schemas' own (methods/user.ts),
 * which has its own test there.
 */
const mongoose = require('mongoose');
const express = require('express');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));

let mockUser;
jest.mock('~/models', () => ({
  getUserById: (id, select) => mockUser.findById(id).select(select).lean(),
  updateUserAppearance: (id, appearance) => {
    const $set = {};
    if (appearance.theme !== undefined) $set['personalization.theme'] = appearance.theme;
    if (appearance.themeMode !== undefined) {
      $set['personalization.themeMode'] = appearance.themeMode;
    }
    return mockUser.findByIdAndUpdate(id, { $set }, { new: true, runValidators: true }).lean();
  },
}));

const { userSchema } = require('@librechat/data-schemas');
const router = require('../mindstoneAppearance');

let mongoServer;
let signedIn;

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  if (signedIn) req.user = { id: signedIn };
  next();
});
app.use('/api/mindstone-appearance', router);

const makeUser = (extra = {}) =>
  mockUser.create({
    name: 'Test',
    email: `${new mongoose.Types.ObjectId()}@example.com`,
    username: `u${Date.now()}${Math.random()}`.replace('.', ''),
    provider: 'local',
    ...extra,
  });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  mockUser = mongoose.models.User || mongoose.model('User', userSchema);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await mockUser.deleteMany({});
  signedIn = undefined;
});

describe('/api/mindstone-appearance', () => {
  it('refuses a request with no signed-in user', async () => {
    const read = await request(app).get('/api/mindstone-appearance');
    const write = await request(app).put('/api/mindstone-appearance').send({ theme: 'classic' });
    expect(read.status).toBe(401);
    expect(write.status).toBe(401);
  });

  it('reads null for each value before the person has chosen', async () => {
    const user = await makeUser();
    signedIn = String(user._id);
    const res = await request(app).get('/api/mindstone-appearance').expect(200);
    expect(res.body).toEqual({ theme: null, mode: null });
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('saves Theme and Mode, and reads them back', async () => {
    const user = await makeUser();
    signedIn = String(user._id);
    const put = await request(app)
      .put('/api/mindstone-appearance')
      .send({ theme: 'classic', mode: 'dark' })
      .expect(200);
    expect(put.body).toEqual({ theme: 'classic', mode: 'dark' });
    const get = await request(app).get('/api/mindstone-appearance').expect(200);
    expect(get.body).toEqual({ theme: 'classic', mode: 'dark' });
  });

  it('saves one without touching the other, or the rest of personalization', async () => {
    const user = await makeUser({ personalization: { memories: false, themeMode: 'light' } });
    signedIn = String(user._id);
    await request(app)
      .put('/api/mindstone-appearance')
      .send({ theme: 'high-contrast' })
      .expect(200);
    const saved = await mockUser.findById(user._id).lean();
    expect(saved.personalization.theme).toBe('high-contrast');
    expect(saved.personalization.themeMode).toBe('light');
    expect(saved.personalization.memories).toBe(false);
  });

  it('an unknown theme or mode is a 400, and nothing is saved', async () => {
    const user = await makeUser({ personalization: { theme: 'aviator', themeMode: 'system' } });
    signedIn = String(user._id);
    const bad = [
      { theme: 'neon' },
      { mode: 'dusk' },
      { theme: 'classic', mode: 'dusk' },
      { theme: ['classic'] },
      { theme: { $ne: 'x' } },
      {},
    ];
    for (const body of bad) {
      await request(app).put('/api/mindstone-appearance').send(body).expect(400);
    }
    const saved = await mockUser.findById(user._id).lean();
    expect(saved.personalization.theme).toBe('aviator');
    expect(saved.personalization.themeMode).toBe('system');
  });

  it("a person reads and writes only their own record; another person's is untouched", async () => {
    const alice = await makeUser({ personalization: { theme: 'classic' } });
    const bob = await makeUser();
    signedIn = String(bob._id);
    expect((await request(app).get('/api/mindstone-appearance')).body.theme).toBeNull();
    await request(app).put('/api/mindstone-appearance').send({ theme: 'aviator' }).expect(200);
    expect((await mockUser.findById(alice._id).lean()).personalization.theme).toBe('classic');
  });

  it('reads an unknown stored value as null, so the client falls back to its default', async () => {
    // Written past the schema, as another version of the Console could have left it.
    const user = await makeUser();
    await mockUser.collection.updateOne(
      { _id: user._id },
      { $set: { 'personalization.theme': 'neon', 'personalization.themeMode': 'dusk' } },
    );
    signedIn = String(user._id);
    const res = await request(app).get('/api/mindstone-appearance').expect(200);
    expect(res.body).toEqual({ theme: null, mode: null });
  });

  it('the schema itself refuses a value the route would not send', async () => {
    const user = await makeUser();
    await expect(
      mockUser.findByIdAndUpdate(
        user._id,
        { $set: { 'personalization.theme': 'neon' } },
        { runValidators: true },
      ),
    ).rejects.toThrow();
  });
});
