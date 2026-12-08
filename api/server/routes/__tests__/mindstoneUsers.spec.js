/**
 * MindStone Console #160: the Users routes against a real database, real capability checks (the
 * seeded Admin grants) and the real audit log. Only the JWT check is replaced: a test header names the
 * signed-in account, which is then loaded from the database as requireJwtAuth would.
 */
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const { SystemRoles, PrincipalType } = require('librechat-data-provider');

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

const mockDeleteUserAccount = jest.fn();
jest.mock('~/server/controllers/UserController', () => ({
  deleteUserAccount: (...args) => mockDeleteUserAccount(...args),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => ({ fileStrategy: 'local' })),
}));

let mongoServer;
let db;
let app;
let logger;

const PASSWORD = 'Typed-pass-123';

async function makeUser({
  email,
  role = SystemRoles.USER,
  disabledAt = null,
  password = PASSWORD,
}) {
  const user = await db.createUser(
    {
      name: email.split('@')[0],
      email,
      username: email.split('@')[0],
      role,
      provider: 'local',
      emailVerified: true,
      password: await bcrypt.hash(password, 4),
      disabledAt,
    },
    undefined,
    true,
    true,
  );
  return user._id.toString();
}

const as = (id) => ({ 'x-test-user': id });
/** The audit log is append-only, so a test reads only what was written since it began. */
let since;
const auditDocs = () =>
  mongoose.models.AuditLog.find({ createdAt: { $gte: since } })
    .sort({ createdAt: 1, _id: 1 })
    .lean();

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  Object.assign(mongoose.models, createModels(mongoose));
  db = require('~/models');
  await db.seedDatabase();
  logger = require('@librechat/data-schemas').logger;
  app = express();
  app.use(express.json());
  app.use('/api/mindstone-users', require('../mindstoneUsers'));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

let adminId;
let otherAdminId;
let userId;

beforeEach(async () => {
  for (const name of ['User', 'Session']) {
    await mongoose.models[name].deleteMany({});
  }
  mockDeleteUserAccount.mockReset();
  mockDeleteUserAccount.mockImplementation(async ({ user }) => {
    await mongoose.models.User.deleteOne({ _id: user._id });
  });
  adminId = await makeUser({ email: 'admin@example.com', role: SystemRoles.ADMIN });
  otherAdminId = await makeUser({ email: 'admin2@example.com', role: SystemRoles.ADMIN });
  userId = await makeUser({ email: 'user@example.com' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  since = new Date();
});

describe('Users routes (console #160)', () => {
  it('a User gets 403 on every route, read or write', async () => {
    const calls = [
      request(app).get('/api/mindstone-users'),
      request(app).get('/api/mindstone-users/audit'),
      request(app).post('/api/mindstone-users').send({}),
      request(app).patch(`/api/mindstone-users/${adminId}`).send({ name: 'x' }),
      request(app).post(`/api/mindstone-users/${adminId}/reset-password`),
      request(app).post(`/api/mindstone-users/${adminId}/disable`),
      request(app).post(`/api/mindstone-users/${adminId}/enable`),
      request(app).delete(`/api/mindstone-users/${adminId}`).send({ confirm: 'admin@example.com' }),
    ];
    for (const call of calls) {
      const res = await call.set(as(userId));
      expect([res.req.method, res.req.path, res.status]).toEqual([
        res.req.method,
        res.req.path,
        403,
      ]);
    }
    expect((await db.getUserById(adminId)).disabledAt ?? null).toBeNull();
  });

  it('lists accounts without passwords, and searches name, email and username', async () => {
    const res = await request(app).get('/api/mindstone-users').set(as(adminId)).expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.total).toBe(3);
    expect(JSON.stringify(res.body)).not.toMatch(/password"|\$2[aby]\$/);
    const item = res.body.users.find((u) => u.email === 'user@example.com');
    expect(item).toMatchObject({ role: 'USER', status: 'active', mustChangePassword: false });
    const found = await request(app).get('/api/mindstone-users?q=ADMIN2').set(as(adminId));
    expect(found.body.users.map((u) => u.email)).toEqual(['admin2@example.com']);
    const regex = await request(app).get('/api/mindstone-users?q=.*').set(as(adminId));
    expect(regex.body.total).toBe(0);
  });

  it('creates an account with a temporary password: shown once, must be changed, audited without it', async () => {
    const info = jest.spyOn(logger, 'info');
    const error = jest.spyOn(logger, 'error');
    const res = await request(app)
      .post('/api/mindstone-users')
      .set(as(adminId))
      .send({ name: 'New Person', email: ' New@Example.com ', username: 'newperson', role: 'USER' })
      .expect(201);
    const temp = res.body.temporaryPassword;
    expect(temp).toMatch(/^[A-Za-z0-9_-]{18}$/);
    expect(res.body.user).toMatchObject({
      email: 'new@example.com',
      role: 'USER',
      status: 'active',
      mustChangePassword: true,
    });
    const stored = await mongoose.models.User.findOne({ email: 'new@example.com' })
      .select('+password')
      .lean();
    expect(await bcrypt.compare(temp, stored.password)).toBe(true);
    expect(stored.emailVerified).toBe(true);
    expect(stored.expiresAt).toBeUndefined();
    const [entry] = await auditDocs();
    expect(entry).toMatchObject({
      action: 'user.created',
      actor: { type: 'user', id: adminId, name: 'admin@example.com' },
      target: { type: 'user', name: 'new@example.com' },
      metadata: { role: 'USER', password: 'temporary' },
    });
    expect(JSON.stringify(await auditDocs())).not.toContain(temp);
    const logged = JSON.stringify([...info.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain(temp);
    info.mockRestore();
    error.mockRestore();
  });

  it('creates an account with a typed password: nothing shown back, no forced change', async () => {
    const res = await request(app)
      .post('/api/mindstone-users')
      .set(as(adminId))
      .send({
        name: 'Typed',
        email: 'typed@example.com',
        username: 'typed',
        role: 'ADMIN',
        password: PASSWORD,
      })
      .expect(201);
    expect(res.body.temporaryPassword).toBeUndefined();
    expect(res.body.user).toMatchObject({ role: 'ADMIN', mustChangePassword: false });
    const [entry] = await auditDocs();
    expect(entry.metadata).toEqual({ role: 'ADMIN', password: 'typed' });
    expect(JSON.stringify(entry)).not.toContain(PASSWORD);
  });

  it('refuses a duplicate email or username, a bad role, and a short password', async () => {
    const base = { name: 'Dup', email: 'user@example.com', username: 'fresh', role: 'USER' };
    const post = (body) => request(app).post('/api/mindstone-users').set(as(adminId)).send(body);
    expect((await post(base)).status).toBe(409);
    expect((await post({ ...base, email: 'fresh@example.com', username: 'user' })).status).toBe(
      409,
    );
    expect((await post({ ...base, email: 'fresh@example.com', role: 'OWNER' })).status).toBe(400);
    expect((await post({ ...base, email: 'fresh@example.com', password: 'short' })).status).toBe(
      400,
    );
    expect(await auditDocs()).toHaveLength(0);
    expect(await mongoose.models.User.countDocuments({})).toBe(3);
  });

  it('an account the audit log cannot record is never made', async () => {
    const spy = jest.spyOn(db, 'recordAuditEntry').mockRejectedValueOnce(new Error('audit down'));
    const res = await request(app)
      .post('/api/mindstone-users')
      .set(as(adminId))
      .send({ name: 'No Audit', email: 'noaudit@example.com', username: 'noaudit', role: 'USER' });
    expect(res.status).toBe(500);
    expect(res.body.temporaryPassword).toBeUndefined();
    expect(await mongoose.models.User.findOne({ email: 'noaudit@example.com' })).toBeNull();
    spy.mockRestore();
  });

  it('an Admin cannot disable, delete or demote their own account', async () => {
    const disable = await request(app)
      .post(`/api/mindstone-users/${adminId}/disable`)
      .set(as(adminId));
    expect(disable.status).toBe(403);
    const del = await request(app)
      .delete(`/api/mindstone-users/${adminId}`)
      .set(as(adminId))
      .send({ confirm: 'admin@example.com' });
    expect(del.status).toBe(403);
    const demote = await request(app)
      .patch(`/api/mindstone-users/${adminId}`)
      .set(as(adminId))
      .send({ role: 'USER' });
    expect(demote.status).toBe(403);
    const me = await db.getUserById(adminId);
    expect([me.role, me.disabledAt ?? null]).toEqual(['ADMIN', null]);
    expect(mockDeleteUserAccount).not.toHaveBeenCalled();
    expect(await auditDocs()).toHaveLength(0);
  });

  describe('the last enabled Admin', () => {
    /** A User granted the Users capabilities can reach the guard with only one Admin left. */
    let managerId;
    beforeEach(async () => {
      await mongoose.models.User.deleteOne({ _id: otherAdminId });
      managerId = await makeUser({ email: 'manager@example.com' });
      for (const capability of ['access:admin', 'read:users', 'manage:users']) {
        await db.grantCapability({
          principalType: PrincipalType.USER,
          principalId: managerId,
          capability,
        });
      }
    });

    it('cannot be disabled, deleted or made a User', async () => {
      const disable = await request(app)
        .post(`/api/mindstone-users/${adminId}/disable`)
        .set(as(managerId));
      expect(disable.status).toBe(409);
      const del = await request(app)
        .delete(`/api/mindstone-users/${adminId}`)
        .set(as(managerId))
        .send({ confirm: 'admin@example.com' });
      expect(del.status).toBe(409);
      const demote = await request(app)
        .patch(`/api/mindstone-users/${adminId}`)
        .set(as(managerId))
        .send({ role: 'USER' });
      expect(demote.status).toBe(409);
      const admin = await db.getUserById(adminId);
      expect([admin.role, admin.disabledAt ?? null]).toEqual(['ADMIN', null]);
    });

    it('a User granted the Users capabilities still cannot disable or delete their own account', async () => {
      const disable = await request(app)
        .post(`/api/mindstone-users/${managerId}/disable`)
        .set(as(managerId));
      expect(disable.status).toBe(403);
      const del = await request(app)
        .delete(`/api/mindstone-users/${managerId}`)
        .set(as(managerId))
        .send({ confirm: 'manager@example.com' });
      expect(del.status).toBe(403);
      expect((await db.getUserById(managerId)).disabledAt ?? null).toBeNull();
    });

    it('a disabled second Admin does not count as another Admin', async () => {
      await makeUser({ email: 'off@example.com', role: SystemRoles.ADMIN, disabledAt: new Date() });
      const res = await request(app)
        .post(`/api/mindstone-users/${adminId}/disable`)
        .set(as(managerId));
      expect(res.status).toBe(409);
    });
  });

  it('disabling ends every session at once and is audited; enabling lets the account back', async () => {
    await db.createSession(userId);
    await db.createSession(userId);
    expect(await mongoose.models.Session.countDocuments({ user: userId })).toBe(2);
    const res = await request(app)
      .post(`/api/mindstone-users/${userId}/disable`)
      .set(as(adminId))
      .expect(200);
    expect(res.body.user.status).toBe('disabled');
    expect(await mongoose.models.Session.countDocuments({ user: userId })).toBe(0);
    expect((await db.getUserById(userId)).disabledAt).toBeInstanceOf(Date);
    const enabled = await request(app)
      .post(`/api/mindstone-users/${userId}/enable`)
      .set(as(adminId))
      .expect(200);
    expect(enabled.body.user.status).toBe('active');
    expect((await db.getUserById(userId)).disabledAt ?? null).toBeNull();
    expect((await auditDocs()).map((e) => e.action)).toEqual(['user.disabled', 'user.enabled']);
  });

  it('resetting a password gives a new temporary one, ends sessions, and the old password stops working', async () => {
    await db.createSession(userId);
    const res = await request(app)
      .post(`/api/mindstone-users/${userId}/reset-password`)
      .set(as(adminId))
      .expect(200);
    const stored = await mongoose.models.User.findById(userId).select('+password').lean();
    expect(await bcrypt.compare(res.body.temporaryPassword, stored.password)).toBe(true);
    expect(await bcrypt.compare(PASSWORD, stored.password)).toBe(false);
    expect(stored.mustChangePassword).toBe(true);
    expect(await mongoose.models.Session.countDocuments({ user: userId })).toBe(0);
    const [entry] = await auditDocs();
    expect(entry.action).toBe('user.password_reset');
    expect(JSON.stringify(entry)).not.toContain(res.body.temporaryPassword);
  });

  it('edits fields, records which changed (and the role move), and refuses another account’s email', async () => {
    const res = await request(app)
      .patch(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ name: 'Renamed', role: 'ADMIN' })
      .expect(200);
    expect(res.body.user).toMatchObject({ name: 'Renamed', role: 'ADMIN' });
    const [entry] = await auditDocs();
    expect(entry.metadata).toEqual({ fields: 'name,role', roleFrom: 'USER', roleTo: 'ADMIN' });
    const clash = await request(app)
      .patch(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ email: 'admin2@example.com' });
    expect(clash.status).toBe(409);
  });

  it('deletes only with the account’s email typed, through the full cascade, and audits it', async () => {
    const wrong = await request(app)
      .delete(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ confirm: 'someone@example.com' });
    expect(wrong.status).toBe(400);
    expect(mockDeleteUserAccount).not.toHaveBeenCalled();
    await request(app)
      .delete(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ confirm: 'USER@example.com' })
      .expect(200);
    expect(mockDeleteUserAccount).toHaveBeenCalledTimes(1);
    const [{ user, config }] = mockDeleteUserAccount.mock.calls[0];
    expect([user.id, user.email, config]).toEqual([
      userId,
      'user@example.com',
      { fileStrategy: 'local' },
    ]);
    expect(await mongoose.models.User.findById(userId)).toBeNull();
    const [entry] = await auditDocs();
    expect(entry).toMatchObject({ action: 'user.deleted', target: { name: 'user@example.com' } });
  });

  it('the audit list shows only account changes, newest first', async () => {
    await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId));
    await request(app).post(`/api/mindstone-users/${userId}/enable`).set(as(adminId));
    const res = await request(app).get('/api/mindstone-users/audit').set(as(adminId)).expect(200);
    expect(res.body.entries.slice(0, 2).map((e) => [e.action, e.actor, e.target])).toEqual([
      ['user.enabled', 'admin@example.com', 'user@example.com'],
      ['user.disabled', 'admin@example.com', 'user@example.com'],
    ]);
  });
});
