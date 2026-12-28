/**
 * An e-mail verification link is accepted only before it expires (console #347). A link redeemed at
 * or after its expiry, or with no readable expiry, gets the answer a wrong token gets, byte for byte,
 * and changes nothing: the account stays as it was and the link stays stored. This holds for a typed
 * link and for a legacy (untyped) one. Only the latest link is considered, so an expired one is not
 * passed over for an older live one, and an expired link is refused on an account that is already
 * verified too.
 *
 * Runs the real user router, controller, service and models on an in-memory MongoDB whose TTL
 * monitor is off, so an expired link is still stored when it is redeemed. Only the limiters, the JWT
 * check and the settings router are pass-throughs.
 */
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { SystemRoles } = require('librechat-data-provider');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('~/server/middleware', () => {
  const pass = (_req, _res, next) => next();
  return {
    requireJwtAuth: pass,
    canDeleteAccount: pass,
    configMiddleware: pass,
    verifyEmailLimiter: pass,
    verifyEmailSubmissionLimiter: pass,
  };
});

jest.mock('./settings', () => {
  const express = require('express');
  return express.Router();
});

const { createModels } = require('@librechat/data-schemas');
const db = require('~/models');
const userRouter = require('./user');

const MINUTE = 60 * 1000;
const SUCCESS = '{"message":"Email verification was successful","status":"success"}';
const INVALID = '{"message":"Invalid or expired email verification token"}';

describe('an e-mail verification link is accepted only before it expires', () => {
  let mongoServer;
  let app;
  let User;
  let Token;
  let accounts = 0;
  /** The answer a live link with a wrong token gets (R1): every refused row must match it. */
  let invalidLinkAnswer;

  const makeAccount = async ({ emailVerified = false } = {}) => {
    accounts += 1;
    return User.create({
      email: `person${accounts}@example.com`,
      username: `person${accounts}`,
      name: `Person ${accounts}`,
      role: SystemRoles.USER,
      provider: 'local',
      emailVerified,
      password: bcrypt.hashSync('a-password-1', 4),
    });
  };

  /**
   * Stores a verification link straight in the collection, so any expiry shape fits: typed, or
   * legacy (no type).
   */
  const storeLink = async (
    user,
    plain,
    expiry,
    { createdAt = new Date(), legacy = false } = {},
  ) => {
    const doc = {
      userId: user._id,
      email: user.email,
      token: bcrypt.hashSync(plain, 4),
      createdAt,
    };
    if (!legacy) {
      doc.type = 'email_verification';
    }
    if (expiry !== 'omit') {
      doc.expiresAt = expiry;
    }
    await Token.collection.insertOne(doc);
  };

  const linksOf = (user) => Token.collection.countDocuments({ userId: user._id });
  const verifiedOf = async (user) => (await User.findById(user._id).lean()).emailVerified;
  const redeem = (user, plain) =>
    request(app)
      .post('/api/user/verify')
      .send({ email: encodeURIComponent(user.email), token: plain });
  const answerOf = (res) => ({
    status: res.status,
    contentType: res.headers['content-type'],
    text: res.text,
  });

  /** Redeems a link: the answer, with the account's verified flag and stored links before and after. */
  const outcomeOf = async (user, plain) => {
    const before = { verified: await verifiedOf(user), links: await linksOf(user) };
    const answer = answerOf(await redeem(user, plain));
    const after = { verified: await verifiedOf(user), links: await linksOf(user) };
    return { answer, before, after };
  };
  /** A refusal: R1's answer byte for byte, the link stored before the call, and nothing changed. */
  const refused = ({ verified = false, links = 1 } = {}) => ({
    answer: invalidLinkAnswer,
    before: { verified, links },
    after: { verified, links },
  });

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create({
      instance: { args: ['--nounixsocket', '--setParameter', 'ttlMonitorEnabled=false'] },
    });
    await mongoose.connect(mongoServer.getUri());
    Object.assign(mongoose.models, createModels(mongoose));
    await db.seedDatabase();
    User = mongoose.models.User;
    Token = mongoose.models.Token;
    const ttl = await mongoose.connection.db
      .admin()
      .command({ getParameter: 1, ttlMonitorEnabled: 1 });
    if (ttl.ttlMonitorEnabled !== false) {
      throw new Error('the in-memory MongoDB must run with its TTL monitor off');
    }
    app = express();
    app.use(express.json());
    app.use('/api/user', userRouter);

    const reference = await makeAccount();
    await storeLink(reference, 'right', new Date(Date.now() + 15 * MINUTE));
    invalidLinkAnswer = answerOf(await redeem(reference, 'wrong'));
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer?.stop();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('R0: a live link with its token verifies the account and is used up', async () => {
    const user = await makeAccount();
    await storeLink(user, 'right', new Date(Date.now() + 15 * MINUTE));
    const res = await redeem(user, 'right');
    expect(res.status).toBe(200);
    expect(res.text).toBe(SUCCESS);
    expect(await verifiedOf(user)).toBe(true);
    expect(await linksOf(user)).toBe(0);
  });

  it('R0b: a live legacy link with its token verifies the account and is used up', async () => {
    const user = await makeAccount();
    await storeLink(user, 'right', new Date(Date.now() + 15 * MINUTE), { legacy: true });
    const res = await redeem(user, 'right');
    expect(res.status).toBe(200);
    expect(res.text).toBe(SUCCESS);
    expect(await verifiedOf(user)).toBe(true);
    expect(await linksOf(user)).toBe(0);
  });

  it('R1: a live link with a wrong token gets the invalid-link answer', async () => {
    expect(invalidLinkAnswer.status).toBe(400);
    expect(invalidLinkAnswer.contentType).toMatch(/^application\/json/);
    expect(invalidLinkAnswer.text).toBe(INVALID);
    const user = await makeAccount();
    await storeLink(user, 'right', new Date(Date.now() + 15 * MINUTE));
    expect(await outcomeOf(user, 'wrong')).toEqual(refused());
  });

  it('R3: a link redeemed a second after it expires gets the invalid-link answer', async () => {
    const user = await makeAccount();
    await storeLink(user, 'right', new Date(Date.now() - 1000));
    expect(await outcomeOf(user, 'right')).toEqual(refused());
  });

  it('R3b: a link redeemed a day after it expires gets the invalid-link answer', async () => {
    const user = await makeAccount();
    await storeLink(user, 'right', new Date(Date.now() - 24 * 60 * MINUTE));
    expect(await outcomeOf(user, 'right')).toEqual(refused());
  });

  it('R4: a link redeemed at the instant it expires gets the invalid-link answer', async () => {
    const user = await makeAccount();
    const at = Date.now() + MINUTE;
    await storeLink(user, 'right', new Date(at));
    jest.spyOn(Date, 'now').mockReturnValue(at);
    expect(await outcomeOf(user, 'right')).toEqual(refused());
  });

  it.each([
    ['R5', 'no expiry', 'omit'],
    ['R6', 'an expiry that is not a date', 'not-a-date'],
    ['R6b', 'a null expiry', null],
  ])('%s: a link with %s gets the invalid-link answer', async (_row, _label, expiry) => {
    const user = await makeAccount();
    await storeLink(user, 'right', expiry);
    expect(await outcomeOf(user, 'right')).toEqual(refused());
  });

  it('R8: an expired latest link is not passed over for an older live one', async () => {
    const user = await makeAccount();
    await storeLink(user, 'older', new Date(Date.now() + 15 * MINUTE), {
      createdAt: new Date(Date.now() - MINUTE),
    });
    await storeLink(user, 'newer', new Date(Date.now() - 1000));
    expect(await outcomeOf(user, 'older')).toEqual(refused({ links: 2 }));
    expect(await outcomeOf(user, 'newer')).toEqual(refused({ links: 2 }));
  });

  it('R9: an expired link gets the invalid-link answer on an already verified account', async () => {
    const user = await makeAccount({ emailVerified: true });
    await storeLink(user, 'right', new Date(Date.now() - 1000));
    expect(await outcomeOf(user, 'right')).toEqual(refused({ verified: true }));
  });

  it('R10: a legacy link redeemed a second after it expires gets the invalid-link answer', async () => {
    const user = await makeAccount();
    await storeLink(user, 'right', new Date(Date.now() - 1000), { legacy: true });
    expect(await outcomeOf(user, 'right')).toEqual(refused());
  });
});
