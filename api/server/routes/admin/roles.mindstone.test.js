/**
 * MindStone Console #160: the Admin role's members against a real database and the real capability
 * checks (the seeded Admin grants). A disabled Admin can't govern, so it doesn't count toward
 * keeping one. Only the JWT check is replaced: a test header names the signed-in account.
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

describe('Admin role members (MindStone Console #160)', () => {
  it('the only enabled Admin cannot leave the Admin role, though a disabled Admin is on record', async () => {
    const enabled = await makeAdmin('enabled@example.com');
    await makeAdmin('disabled@example.com', new Date());

    const res = await request(app)
      .delete(`/api/admin/roles/${SystemRoles.ADMIN}/members/${enabled}`)
      .set(as(enabled));

    expect([res.status, res.body.error]).toEqual([400, 'Cannot remove the last admin user']);
    expect(await roleOf(enabled)).toBe(SystemRoles.ADMIN);
  });

  it('a disabled Admin can be taken out of the Admin role while an enabled Admin remains', async () => {
    const enabled = await makeAdmin('enabled@example.com');
    const disabled = await makeAdmin('disabled@example.com', new Date());

    const res = await request(app)
      .delete(`/api/admin/roles/${SystemRoles.ADMIN}/members/${disabled}`)
      .set(as(enabled));

    expect(res.status).toBe(200);
    expect(await roleOf(disabled)).toBe(SystemRoles.USER);
    expect(await roleOf(enabled)).toBe(SystemRoles.ADMIN);
  });
});
