/**
 * MindStone Console #160: the Admin role is given and taken only on the Users page, so the roles
 * page refuses Admin membership changes. A real database and the real capability checks (the seeded
 * Admin grants); only the JWT check is replaced: a test header names the signed-in account.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const { SystemRoles } = require('librechat-data-provider');

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: async (req, res, next) => {
    const db = require('~/models');
    const id = req.headers['x-test-user'];
    const user = id ? await db.getUserById(id, '-password') : null;
    if (!user) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    user.id = user._id.toString();
    req.user = user;
    next();
  },
}));

let mongoServer;
let db;
let app;

async function makeAdmin(email, disabledAt = null) {
  const user = await db.createUser(
    {
      name: email.split('@')[0],
      email,
      username: email.split('@')[0],
      role: SystemRoles.ADMIN,
      provider: 'local',
      emailVerified: true,
      disabledAt,
    },
    undefined,
    true,
    true,
  );
  return user._id.toString();
}

const as = (id) => ({ 'x-test-user': id });
const roleOf = async (id) => (await mongoose.models.User.findById(id).lean()).role;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  Object.assign(mongoose.models, createModels(mongoose));
  db = require('~/models');
  await db.seedDatabase();
  app = express();
  app.use(express.json());
  app.use('/api/admin/roles', require('./roles'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await mongoose.models.User.deleteMany({});
});

describe('Admin role members on the roles page (MindStone Console #160)', () => {
  const refused = 'Give or take away the Admin role on the Users page.';

  it('refuses taking anyone out of the Admin role, the signed-in Admin included', async () => {
    const admin = await makeAdmin('admin@example.com');
    const other = await makeAdmin('other@example.com');

    for (const target of [admin, other]) {
      const res = await request(app)
        .delete(`/api/admin/roles/${SystemRoles.ADMIN}/members/${target}`)
        .set(as(admin));
      expect([res.status, res.body.error]).toEqual([403, refused]);
    }
    expect([await roleOf(admin), await roleOf(other)]).toEqual([
      SystemRoles.ADMIN,
      SystemRoles.ADMIN,
    ]);
  });

  it('refuses making anyone an Admin here', async () => {
    const admin = await makeAdmin('admin@example.com');
    const user = (
      await db.createUser(
        {
          name: 'u',
          email: 'u@example.com',
          username: 'u',
          provider: 'local',
          role: SystemRoles.USER,
        },
        undefined,
        true,
        true,
      )
    )._id.toString();

    const res = await request(app)
      .post(`/api/admin/roles/${SystemRoles.ADMIN}/members`)
      .set(as(admin))
      .send({ userId: user });

    expect([res.status, res.body.error]).toEqual([403, refused]);
    expect(await roleOf(user)).toBe(SystemRoles.USER);
  });
});
