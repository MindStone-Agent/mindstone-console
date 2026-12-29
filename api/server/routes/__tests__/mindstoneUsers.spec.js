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
const { createModels, isValidObjectIdString } = require('@librechat/data-schemas');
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
const mockStopAccountWork = jest.fn();
const mockResumeAccountSchedules = jest.fn();
jest.mock('~/server/controllers/UserController', () => ({
  deleteUserAccount: (...args) => mockDeleteUserAccount(...args),
  stopAccountWork: (...args) => mockStopAccountWork(...args),
  resumeAccountSchedules: (...args) => mockResumeAccountSchedules(...args),
}));

// MindStone-Agent #491: the gateway's Teams revoke, answered here (its own spec covers the wire).
const mockRevokeTeamsLink = jest.fn(async () => true);
const mockRefreshTeamsLinkRole = jest.fn(async () => true);
jest.mock('~/server/services/MindStone/teamsLinks', () => ({
  revokeTeamsLink: (...args) => mockRevokeTeamsLink(...args),
  refreshTeamsLinkRole: (...args) => mockRefreshTeamsLinkRole(...args),
}));

// MindStone-Agent #786: the Teams Admin list push, asked for after each change (its own spec covers the wire).
const mockRequestTeamsAdminsPush = jest.fn(async () => 'pushed');
jest.mock('~/server/services/MindStone/teamsAdmins', () => ({
  requestTeamsAdminsPush: (...args) => mockRequestTeamsAdminsPush(...args),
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
const until = async (check, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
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
  // The duplicate-account tests rely on the unique email index, which builds in the background.
  await mongoose.models.User.init();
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
  mockResumeAccountSchedules.mockReset();
  mockRevokeTeamsLink.mockReset();
  mockRevokeTeamsLink.mockImplementation(async () => true);
  mockRefreshTeamsLinkRole.mockReset();
  mockRefreshTeamsLinkRole.mockImplementation(async () => true);
  mockRequestTeamsAdminsPush.mockReset();
  mockRequestTeamsAdminsPush.mockImplementation(async () => 'pushed');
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

  it('creates an account with a typed password: nothing shown back, and they must change it too (no Admin keeps a way in)', async () => {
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
    expect(res.body.user).toMatchObject({ role: 'ADMIN', mustChangePassword: true });
    const [entry] = await auditDocs();
    expect(entry.metadata).toEqual({ role: 'ADMIN', password: 'set by Admin' });
    expect(JSON.stringify(entry)).not.toContain(PASSWORD);
  });

  it('does not reset the password of an account that signs in with single sign-on, and lists how each account signs in', async () => {
    await mongoose.models.User.updateOne({ _id: userId }, { $set: { provider: 'openid' } });
    const before = await mongoose.models.User.findById(userId).select('+password').lean();
    const res = await request(app)
      .post(`/api/mindstone-users/${userId}/reset-password`)
      .set(as(adminId));
    expect([res.status, res.body.error]).toEqual([
      409,
      'This account signs in with openid, so its password is set there, not here.',
    ]);
    const after = await mongoose.models.User.findById(userId).select('+password').lean();
    expect(after.password).toBe(before.password);
    expect(await auditDocs()).toHaveLength(0);
    const list = await request(app).get('/api/mindstone-users').set(as(adminId));
    const providers = Object.fromEntries(list.body.users.map((u) => [u.email, u.provider]));
    expect(providers).toMatchObject({ 'user@example.com': 'openid', 'admin@example.com': 'local' });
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

  describe('a role granted the Users capabilities (not the Admin role)', () => {
    let managerId;
    beforeEach(async () => {
      managerId = await makeUser({ email: 'manager@example.com' });
      for (const capability of ['access:admin', 'read:users', 'manage:users']) {
        await db.grantCapability({
          principalType: PrincipalType.USER,
          principalId: managerId,
          capability,
        });
      }
    });

    it('is refused every route, so it cannot make itself or anyone an Admin, or take over an Admin', async () => {
      const calls = [
        request(app).get('/api/mindstone-users'),
        request(app).patch(`/api/mindstone-users/${managerId}`).send({ role: 'ADMIN' }),
        request(app)
          .post('/api/mindstone-users')
          .send({ name: 'Boss', email: 'boss@example.com', username: 'boss', role: 'ADMIN' }),
        request(app).post(`/api/mindstone-users/${adminId}/reset-password`),
        request(app).post(`/api/mindstone-users/${adminId}/disable`),
      ];
      for (const call of calls) {
        const res = await call.set(as(managerId));
        expect([res.req.method, res.req.path, res.status, res.body.temporaryPassword]).toEqual([
          res.req.method,
          res.req.path,
          403,
          undefined,
        ]);
      }
      expect((await db.getUserById(managerId)).role).toBe('USER');
      expect(await mongoose.models.User.findOne({ email: 'boss@example.com' })).toBeNull();
      expect(await auditDocs()).toHaveLength(0);
    });
  });

  describe('the last enabled Admin', () => {
    it('two Admins disabling each other at once leave one enabled Admin, never none', async () => {
      const [a, b] = await Promise.all([
        request(app).post(`/api/mindstone-users/${otherAdminId}/disable`).set(as(adminId)),
        request(app).post(`/api/mindstone-users/${adminId}/disable`).set(as(otherAdminId)),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(await db.countUsers({ role: SystemRoles.ADMIN, disabledAt: null })).toBe(1);
    });

    it('a disable and a demote at once leave one enabled Admin', async () => {
      const [a, b] = await Promise.all([
        request(app).post(`/api/mindstone-users/${otherAdminId}/disable`).set(as(adminId)),
        request(app)
          .patch(`/api/mindstone-users/${adminId}`)
          .set(as(otherAdminId))
          .send({ role: 'USER' }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(await db.countUsers({ role: SystemRoles.ADMIN, disabledAt: null })).toBe(1);
    });

    it('the guard refuses taking away the only enabled Admin (a disabled Admin does not count)', async () => {
      const users = require('~/server/services/MindStone/users');
      await mongoose.models.User.deleteOne({ _id: otherAdminId });
      await makeUser({ email: 'off@example.com', role: SystemRoles.ADMIN, disabledAt: new Date() });
      const target = await db.getUserById(adminId);
      for (const [change, nextRole] of [['disable'], ['delete'], ['role', 'USER']]) {
        const refused = await users.guardAccountChange({
          actorId: userId,
          target,
          change,
          nextRole,
        });
        expect([change, refused?.status]).toEqual([change, 409]);
      }
      expect(
        await users.guardAccountChange({
          actorId: userId,
          target,
          change: 'role',
          nextRole: 'ADMIN',
        }),
      ).toBeNull();
    });
  });

  describe('custom roles (made under Roles)', () => {
    let helpId;
    beforeEach(async () => {
      helpId = await makeUser({ email: 'help@example.com', role: 'HELPDESK' });
    });

    it('are listed as they are, and an edit that leaves the role alone keeps it', async () => {
      const list = await request(app).get('/api/mindstone-users?q=help').set(as(adminId));
      expect(list.body.users[0].role).toBe('HELPDESK');
      await request(app)
        .patch(`/api/mindstone-users/${helpId}`)
        .set(as(adminId))
        .send({ name: 'Renamed' })
        .expect(200);
      await request(app)
        .patch(`/api/mindstone-users/${helpId}`)
        .set(as(adminId))
        .send({ name: 'Renamed again', role: 'HELPDESK' })
        .expect(200);
      const after = await db.getUserById(helpId);
      expect([after.name, after.role]).toEqual(['Renamed again', 'HELPDESK']);
      const entries = await auditDocs();
      expect(entries.map((e) => e.metadata.fields)).toEqual(['name', 'name']);
    });

    it('this page sets only Admin or User', async () => {
      const res = await request(app)
        .patch(`/api/mindstone-users/${helpId}`)
        .set(as(adminId))
        .send({ role: 'OTHERROLE' });
      expect(res.status).toBe(400);
      expect((await db.getUserById(helpId)).role).toBe('HELPDESK');
    });
  });

  it('creating the same account several times at once makes one, answers the rest 409, and audits one with its id', async () => {
    const body = { name: 'Dup', email: 'dup@example.com', username: 'dup', role: 'USER' };
    const results = await Promise.all(
      [1, 2, 3].map(() => request(app).post('/api/mindstone-users').set(as(adminId)).send(body)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await mongoose.models.User.countDocuments({ email: 'dup@example.com' })).toBe(1);
    const created = await mongoose.models.User.findOne({ email: 'dup@example.com' }).lean();
    const entries = (await auditDocs()).filter((e) => e.action === 'user.created');
    expect(entries.map((e) => e.target.id)).toEqual([created._id.toString()]);
  });

  it('gives a new account the starting balance, as registration does', async () => {
    const { getAppConfig } = require('~/server/services/Config');
    getAppConfig.mockResolvedValueOnce({ balance: { enabled: true, startBalance: 1234 } });
    await request(app)
      .post('/api/mindstone-users')
      .set(as(adminId))
      .send({ name: 'Bal', email: 'bal@example.com', username: 'bal', role: 'USER' })
      .expect(201);
    const created = await mongoose.models.User.findOne({ email: 'bal@example.com' }).lean();
    const balance = await mongoose.models.Balance.findOne({ user: created._id }).lean();
    expect(balance?.tokenCredits).toBe(1234);
    // The tenant's config (no tenant here), never the creating Admin's role or user overrides.
    expect(getAppConfig).toHaveBeenLastCalledWith({});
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

  it('disabling then stops what the account has running, once it is marked disabled and signed out (#164)', async () => {
    await db.createSession(userId);
    let seenAtStop;
    mockStopAccountWork.mockImplementationOnce(async () => {
      seenAtStop = {
        disabled: (await db.getUserById(userId)).disabledAt instanceof Date,
        sessions: await mongoose.models.Session.countDocuments({ user: userId }),
      };
    });
    await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId)).expect(200);
    expect(mockStopAccountWork).toHaveBeenCalledTimes(1);
    expect(mockStopAccountWork.mock.calls[0][0]).toMatchObject({ userId });
    // Nothing new can start while it runs: the account is already disabled and signed out.
    expect(seenAtStop).toEqual({ disabled: true, sessions: 0 });
  });

  describe("the account's Teams link (MindStone-Agent #491)", () => {
    it('a Disable revokes it as the Admin, once the account is disabled', async () => {
      let disabledAtRevoke;
      mockRevokeTeamsLink.mockImplementationOnce(async () => {
        disabledAtRevoke = (await db.getUserById(userId)).disabledAt instanceof Date;
        return true;
      });
      await request(app)
        .post(`/api/mindstone-users/${userId}/disable`)
        .set(as(adminId))
        .expect(200);
      expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(1);
      expect(mockRevokeTeamsLink.mock.calls[0][0]).toEqual({
        targetId: userId,
        targetRole: SystemRoles.USER,
        admin: { id: adminId, role: SystemRoles.ADMIN },
      });
      expect(disabledAtRevoke).toBe(true);
    });

    it('a revoke the gateway does not confirm leaves the Disable unconfirmed, and Stop running work retries it', async () => {
      mockRevokeTeamsLink.mockImplementationOnce(async () => false);
      const res = await request(app)
        .post(`/api/mindstone-users/${userId}/disable`)
        .set(as(adminId));
      expect([res.status, res.body.code]).toEqual([500, 'stop_unconfirmed']);
      expect((await db.getUserById(userId)).disabledAt).toBeInstanceOf(Date);
      await request(app)
        .post(`/api/mindstone-users/${userId}/stop-work`)
        .set(as(adminId))
        .expect(200);
      expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(2);
      expect(mockRevokeTeamsLink.mock.calls[1][0]).toMatchObject({
        targetId: userId,
        admin: { id: adminId },
      });
    });

    it('a Delete revokes it first; one the gateway does not confirm deletes nothing and records nothing', async () => {
      mockRevokeTeamsLink.mockImplementationOnce(async () => false);
      const res = await request(app)
        .delete(`/api/mindstone-users/${userId}`)
        .set(as(adminId))
        .send({ confirm: 'user@example.com' });
      expect([res.status, res.body.code]).toEqual([502, 'teams_link_unconfirmed']);
      expect(mockDeleteUserAccount).not.toHaveBeenCalled();
      expect(await mongoose.models.User.countDocuments({ _id: userId })).toBe(1);
      expect(await auditDocs()).toEqual([]);
      await request(app)
        .delete(`/api/mindstone-users/${userId}`)
        .set(as(adminId))
        .send({ confirm: 'user@example.com' })
        .expect(200);
      expect(mockRevokeTeamsLink.mock.calls[1][0]).toEqual({
        targetId: userId,
        targetRole: SystemRoles.USER,
        admin: { id: adminId, role: SystemRoles.ADMIN },
      });
      expect(mockDeleteUserAccount).toHaveBeenCalledTimes(1);
      // And once more after it, for a link made while the deletion ran.
      expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(3);
      expect(mockRevokeTeamsLink.mock.invocationCallOrder[2]).toBeGreaterThan(
        mockDeleteUserAccount.mock.invocationCallOrder[0],
      );
    });
  });

  describe('a gateway without its admin API enabled confirms no Teams link change', () => {
    // The real revoke and role refresh, on the wire, against a gateway whose every answer is the admin
    // API's own JSON 404 (MindStone-Agent admin-api.ts): each caller takes its unconfirmed path. Its
    // GET /health answers as an older gateway (0.3.22-beta, below MIN_GATEWAY_WITH_CODES), so these
    // rows test the older gateway's rule; /health is kept out of `asked`.
    const http = require('http');
    const {
      testIdentityKey,
    } = require('../../../../packages/api/src/utils/__tests__/helpers/identity');
    const actual = jest.requireActual('~/server/services/MindStone/teamsLinks');
    const ENV = [
      'MINDSTONE_GATEWAY_URL',
      'MINDSTONE_GATEWAY_TOKEN',
      'MINDSTONE_ADMIN_TOKEN',
      'MINDSTONE_IDENTITY_SIGNING_KEY',
    ];
    let gateway;
    let savedEnv;
    let asked;

    beforeAll(async () => {
      savedEnv = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
      gateway = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          if (req.method === 'GET' && req.url === '/health') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(
              '{"ok":true,"service":"mindstone-agent-gateway","version":"0.3.22-beta","paths":{}}',
            );
          }
          asked.push([req.method, req.url]);
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end('{"ok":false,"error":"the admin API is not enabled on this gateway"}');
        });
      });
      // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 57).
      const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
      const port = Number.isInteger(base) && base > 0 ? base + 57 : 0;
      await new Promise((resolve) => gateway.listen(port, '127.0.0.1', resolve));
      process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
      process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
      process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
      process.env.MINDSTONE_IDENTITY_SIGNING_KEY = testIdentityKey().privateKey;
    });

    afterAll(async () => {
      gateway.closeAllConnections?.();
      await new Promise((resolve) => gateway.close(resolve));
      for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    beforeEach(() => {
      asked = [];
      mockRevokeTeamsLink.mockImplementation(actual.revokeTeamsLink);
      mockRefreshTeamsLinkRole.mockImplementation(actual.refreshTeamsLinkRole);
    });

    it('TF5-disable: a Disable is left unconfirmed, as for any revoke the gateway does not confirm', async () => {
      const res = await request(app)
        .post(`/api/mindstone-users/${userId}/disable`)
        .set(as(adminId));
      expect([res.status, res.body.code]).toEqual([500, 'stop_unconfirmed']);
      expect(asked).toEqual([['DELETE', `/admin/teams/links/${userId}`]]);
      expect((await db.getUserById(userId)).disabledAt).toBeInstanceOf(Date);
    });

    it('TF5-delete: a Delete deletes nothing, as for any revoke the gateway does not confirm', async () => {
      const res = await request(app)
        .delete(`/api/mindstone-users/${userId}`)
        .set(as(adminId))
        .send({ confirm: 'user@example.com' });
      expect([res.status, res.body.code]).toEqual([502, 'teams_link_unconfirmed']);
      expect(asked).toEqual([['DELETE', `/admin/teams/links/${userId}`]]);
      expect(mockDeleteUserAccount).not.toHaveBeenCalled();
      expect(await mongoose.models.User.countDocuments({ _id: userId })).toBe(1);
    });

    it('TF5-role: a move away from Admin answers 502, as when neither the refresh nor the revoke is confirmed', async () => {
      const res = await request(app)
        .patch(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ role: 'USER' });
      expect([res.status, res.body.code]).toEqual([502, 'teams_link_unconfirmed']);
      expect(asked).toEqual([
        ['GET', '/user/teams/link'],
        ['DELETE', `/admin/teams/links/${otherAdminId}`],
      ]);
      expect((await db.getUserById(otherAdminId)).role).toBe('USER');
    });
  });

  describe('a gateway that sends codes (0.3.24-beta) confirms a Teams link change only with a 200 (Console #419)', () => {
    // The real revoke and role refresh, on the wire, against a gateway whose GET /health says 0.3.24-beta
    // (MIN_GATEWAY_WITH_CODES, MindStone-Agent #845). From it nothing but a 200 confirms: each caller
    // takes its unconfirmed path on a 404, whatever its body says, and a 200 with removed: 0 (the revoke)
    // or linked: false (the role refresh) is done. /health is kept out of `asked`.
    const http = require('http');
    const {
      testIdentityKey,
    } = require('../../../../packages/api/src/utils/__tests__/helpers/identity');
    const actual = jest.requireActual('~/server/services/MindStone/teamsLinks');
    const ENV = [
      'MINDSTONE_GATEWAY_URL',
      'MINDSTONE_GATEWAY_TOKEN',
      'MINDSTONE_ADMIN_TOKEN',
      'MINDSTONE_IDENTITY_SIGNING_KEY',
    ];
    /** 404s from a gateway that sends codes: no code, and its refusals that never reached a link. */
    const UNCONFIRMED = [
      '{"ok":false,"error":"not found"}',
      '{"ok":false,"error":"not found","code":"endpoint_not_found"}',
      '{"ok":false,"error":"not found","code":"user_api_disabled"}',
      '{"ok":false,"error":"the admin API is not enabled on this gateway","code":"admin_api_disabled"}',
    ];
    /** The gateway's 200 when there is no link: removed 0 (a revoke), linked false (a role refresh). */
    const NO_LINK_200 = (req) =>
      req.method === 'GET'
        ? { status: 200, body: '{"ok":true,"linked":false,"agentId":null}' }
        : { status: 200, body: '{"ok":true,"removed":0}' };
    let gateway;
    let savedEnv;
    let asked;
    /** How the gateway answers a link request: { status, body }, or a function of the request. */
    let linkAnswer;
    let nextAccount = 0;
    const account = (role = SystemRoles.USER, disabledAt = null) =>
      makeUser({ email: `coded${nextAccount++}@example.com`, role, disabledAt });

    beforeAll(async () => {
      savedEnv = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
      gateway = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          if (req.method === 'GET' && req.url === '/health') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(
              '{"ok":true,"service":"mindstone-agent-gateway","version":"0.3.24-beta","paths":{}}',
            );
          }
          asked.push([req.method, req.url]);
          const { status, body } = typeof linkAnswer === 'function' ? linkAnswer(req) : linkAnswer;
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(body);
        });
      });
      // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 60).
      const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
      const port = Number.isInteger(base) && base > 0 ? base + 60 : 0;
      await new Promise((resolve) => gateway.listen(port, '127.0.0.1', resolve));
      process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
      process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
      process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
      process.env.MINDSTONE_IDENTITY_SIGNING_KEY = testIdentityKey().privateKey;
    });

    afterAll(async () => {
      gateway.closeAllConnections?.();
      await new Promise((resolve) => gateway.close(resolve));
      for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    beforeEach(() => {
      asked = [];
      linkAnswer = { status: 404, body: UNCONFIRMED[0] };
      mockRevokeTeamsLink.mockImplementation(actual.revokeTeamsLink);
      mockRefreshTeamsLinkRole.mockImplementation(actual.refreshTeamsLinkRole);
    });

    it('TC-disable: a Disable whose revoke gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) is left unconfirmed', async () => {
      for (const body of UNCONFIRMED) {
        linkAnswer = { status: 404, body };
        asked = [];
        const id = await account();
        const res = await request(app).post(`/api/mindstone-users/${id}/disable`).set(as(adminId));
        expect([body, res.status, res.body.code]).toEqual([body, 500, 'stop_unconfirmed']);
        expect([body, asked]).toEqual([body, [['DELETE', `/admin/teams/links/${id}`]]]);
        expect((await db.getUserById(id)).disabledAt).toBeInstanceOf(Date);
      }
    });

    it('TC-stop: Stop running work whose revoke gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) is left unconfirmed', async () => {
      const id = await account(SystemRoles.USER, new Date());
      for (const body of UNCONFIRMED) {
        linkAnswer = { status: 404, body };
        asked = [];
        const res = await request(app)
          .post(`/api/mindstone-users/${id}/stop-work`)
          .set(as(adminId));
        expect([body, res.status, res.body.code]).toEqual([body, 500, 'stop_unconfirmed']);
        expect([body, asked]).toEqual([body, [['DELETE', `/admin/teams/links/${id}`]]]);
      }
    });

    it('TC-delete: a Delete whose revoke gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) deletes nothing', async () => {
      for (const body of UNCONFIRMED) {
        linkAnswer = { status: 404, body };
        asked = [];
        const res = await request(app)
          .delete(`/api/mindstone-users/${userId}`)
          .set(as(adminId))
          .send({ confirm: 'user@example.com' });
        expect([body, res.status, res.body.code]).toEqual([body, 502, 'teams_link_unconfirmed']);
        expect([body, asked]).toEqual([body, [['DELETE', `/admin/teams/links/${userId}`]]]);
      }
      expect(mockDeleteUserAccount).not.toHaveBeenCalled();
      expect(await mongoose.models.User.countDocuments({ _id: userId })).toBe(1);
    });

    it('TC-role: a move away from Admin whose refresh and revoke get a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) answers 502', async () => {
      for (const body of UNCONFIRMED) {
        linkAnswer = { status: 404, body };
        asked = [];
        const id = await account(SystemRoles.ADMIN);
        const res = await request(app)
          .patch(`/api/mindstone-users/${id}`)
          .set(as(adminId))
          .send({ role: 'USER' });
        expect([body, res.status, res.body.code]).toEqual([body, 502, 'teams_link_unconfirmed']);
        expect([body, asked]).toEqual([
          body,
          [
            ['GET', '/user/teams/link'],
            ['DELETE', `/admin/teams/links/${id}`],
          ],
        ]);
        expect((await db.getUserById(id)).role).toBe('USER');
      }
    });

    it('TC-role-off: with Users\' agents off, a move away from Admin whose refresh gets user_api_disabled ends the link with the Admin\'s revoke, and the change is done', async () => {
      linkAnswer = (req) =>
        req.method === 'GET'
          ? { status: 404, body: '{"ok":false,"error":"not found","code":"user_api_disabled"}' }
          : { status: 200, body: '{"ok":true,"removed":1}' };
      asked = [];
      const id = await account(SystemRoles.ADMIN);
      const res = await request(app)
        .patch(`/api/mindstone-users/${id}`)
        .set(as(adminId))
        .send({ role: 'USER' });
      expect(res.status).toBe(200);
      expect(asked).toEqual([
        ['GET', '/user/teams/link'],
        ['DELETE', `/admin/teams/links/${id}`],
      ]);
      expect((await db.getUserById(id)).role).toBe('USER');
    });

    it('TC-done: a 200 with removed: 0 (the revoke) or linked: false (the role refresh) is done, for a Disable, Stop running work, a move away from Admin and a Delete', async () => {
      linkAnswer = NO_LINK_200;
      const disabled = await account();
      const off = await request(app)
        .post(`/api/mindstone-users/${disabled}/disable`)
        .set(as(adminId));
      const stop = await request(app)
        .post(`/api/mindstone-users/${disabled}/stop-work`)
        .set(as(adminId));
      const demoted = await account(SystemRoles.ADMIN);
      const role = await request(app)
        .patch(`/api/mindstone-users/${demoted}`)
        .set(as(adminId))
        .send({ role: 'USER' });
      const gone = await request(app)
        .delete(`/api/mindstone-users/${userId}`)
        .set(as(adminId))
        .send({ confirm: 'user@example.com' });
      expect([off.status, stop.status, role.status, gone.status, gone.body]).toEqual([
        200,
        200,
        200,
        200,
        { deleted: true },
      ]);
      // A confirmed refresh needs no revoke; the Delete checks again after the deletion.
      expect(asked).toEqual([
        ['DELETE', `/admin/teams/links/${disabled}`],
        ['DELETE', `/admin/teams/links/${disabled}`],
        ['GET', '/user/teams/link'],
        ['DELETE', `/admin/teams/links/${userId}`],
        ['DELETE', `/admin/teams/links/${userId}`],
      ]);
      expect(mockDeleteUserAccount).toHaveBeenCalledTimes(1);
    });
  });

  it('a Disable whose running work cannot be confirmed stopped says so, and the account stays disabled', async () => {
    mockStopAccountWork.mockRejectedValueOnce(
      new Error('Timed out draining detached subagent tasks'),
    );
    const res = await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId));
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(
      /disabled, but ending its sessions, removing its Teams link and stopping what it had running couldn't all be confirmed\. Use Stop running work/,
    );
    expect(res.body).toMatchObject({ code: 'stop_unconfirmed', user: { status: 'disabled' } });
    expect((await db.getUserById(userId)).disabledAt).toBeInstanceOf(Date);
    expect((await auditDocs()).map((e) => e.action)).toEqual(['user.disabled']);
  });

  it('Stop running work retries a stop that was not confirmed, and the audit log records who used it', async () => {
    mockStopAccountWork.mockRejectedValueOnce(new Error('timed out'));
    await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId)).expect(500);
    const again = await request(app)
      .post(`/api/mindstone-users/${userId}/stop-work`)
      .set(as(adminId))
      .expect(200);
    expect(again.body.user.status).toBe('disabled');
    expect(mockStopAccountWork).toHaveBeenCalledTimes(2);
    expect(
      (await auditDocs()).map((e) => [e.action, e.actor?.name, e.target?.name, e.target?.id]),
    ).toEqual([
      ['user.disabled', 'admin@example.com', 'user@example.com', userId],
      ['user.work_stopped', 'admin@example.com', 'user@example.com', userId],
    ]);
  });

  it('Stop running work that the audit log cannot record stops nothing', async () => {
    await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId)).expect(200);
    await db.createSession(userId);
    const spy = jest.spyOn(db, 'recordAuditEntry').mockRejectedValueOnce(new Error('audit down'));
    const res = await request(app)
      .post(`/api/mindstone-users/${userId}/stop-work`)
      .set(as(adminId));
    spy.mockRestore();
    expect([res.status, res.body.error]).toEqual([
      500,
      'Could not stop what the account has running.',
    ]);
    expect(mockStopAccountWork).toHaveBeenCalledTimes(1);
    expect(await mongoose.models.Session.countDocuments({ user: userId })).toBe(1);
    expect((await auditDocs()).map((e) => e.action)).toEqual(['user.disabled']);
  });

  it('Enable turns the schedules the Disable paused back on before the account is enabled', async () => {
    await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId)).expect(200);
    let disabledAtResume;
    mockResumeAccountSchedules.mockImplementationOnce(async () => {
      disabledAtResume = (await db.getUserById(userId)).disabledAt instanceof Date;
    });
    await request(app).post(`/api/mindstone-users/${userId}/enable`).set(as(adminId)).expect(200);
    expect(mockResumeAccountSchedules.mock.calls).toEqual([[userId]]);
    expect(disabledAtResume).toBe(true);
  });

  it("an Enable whose schedules can't be turned back on leaves the account disabled, with nothing recorded", async () => {
    await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId)).expect(200);
    mockResumeAccountSchedules.mockRejectedValueOnce(new Error('restore failed'));
    const res = await request(app).post(`/api/mindstone-users/${userId}/enable`).set(as(adminId));
    expect([res.status, res.body.error]).toEqual([500, 'Could not enable the user.']);
    expect((await db.getUserById(userId)).disabledAt).toBeInstanceOf(Date);
    expect((await auditDocs()).map((e) => e.action)).toEqual(['user.disabled']);
    // Tried again, it works.
    await request(app).post(`/api/mindstone-users/${userId}/enable`).set(as(adminId)).expect(200);
    expect(mockResumeAccountSchedules).toHaveBeenCalledTimes(2);
    expect((await db.getUserById(userId)).disabledAt ?? null).toBeNull();
  });

  it('enabling an account that is not disabled turns nothing back on', async () => {
    await request(app).post(`/api/mindstone-users/${userId}/enable`).set(as(adminId)).expect(200);
    expect(mockResumeAccountSchedules).not.toHaveBeenCalled();
  });

  it('Stop running work refuses an account that is not disabled, and never disables it', async () => {
    await db.createSession(userId);
    const res = await request(app)
      .post(`/api/mindstone-users/${userId}/stop-work`)
      .set(as(adminId));
    expect([res.status, res.body.error]).toEqual([
      409,
      "This account isn't disabled, so nothing was stopped.",
    ]);
    expect(mockStopAccountWork).not.toHaveBeenCalled();
    expect((await db.getUserById(userId)).disabledAt ?? null).toBeNull();
    expect(await mongoose.models.Session.countDocuments({ user: userId })).toBe(1);
    expect(await auditDocs()).toHaveLength(0);
  });

  it('a slow stop does not hold up other account changes', async () => {
    let finishStop;
    mockStopAccountWork.mockImplementationOnce(
      () => new Promise((resolve) => (finishStop = resolve)),
    );
    const disabling = request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId));
    const disablePromise = disabling.then((r) => r);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const edit = await request(app)
      .patch(`/api/mindstone-users/${adminId}`)
      .set(as(adminId))
      .send({ name: 'Renamed while a stop runs' });
    expect(edit.status).toBe(200);
    finishStop();
    expect((await disablePromise).status).toBe(200);
  });

  it('a Disable whose sessions cannot all be ended still stops what the account has running', async () => {
    const sessions = jest
      .spyOn(db, 'deleteAllUserSessions')
      .mockRejectedValueOnce(new Error('session store down'));
    const res = await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId));
    sessions.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ code: 'stop_unconfirmed', user: { status: 'disabled' } });
    expect(mockStopAccountWork).toHaveBeenCalledTimes(1);
  });

  it('an Enable waits for a stop still running, so the stop never reaches work started after it', async () => {
    let finishStop;
    mockStopAccountWork.mockImplementationOnce(
      () => new Promise((resolve) => (finishStop = resolve)),
    );
    const disabling = request(app)
      .post(`/api/mindstone-users/${userId}/disable`)
      .set(as(adminId))
      .then((r) => r);
    await new Promise((resolve) => setTimeout(resolve, 200));
    let enabledAt = 0;
    const enabling = request(app)
      .post(`/api/mindstone-users/${userId}/enable`)
      .set(as(adminId))
      .then((r) => {
        enabledAt = Date.now();
        return r;
      });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(enabledAt).toBe(0);
    expect((await db.getUserById(userId)).disabledAt).toBeInstanceOf(Date);
    const stopFinishedAt = Date.now();
    finishStop();
    expect((await disabling).status).toBe(200);
    expect((await enabling).status).toBe(200);
    expect(enabledAt).toBeGreaterThanOrEqual(stopFinishedAt);
    expect((await db.getUserById(userId)).disabledAt ?? null).toBeNull();
  });

  it.each([
    ['as stored', (id) => id],
    ['in upper case', (id) => id.toUpperCase()],
  ])(
    'a Delete (id %s) waits for a stop still running, and passes on that the account is disabled',
    async (_, idForm) => {
      let finishStop;
      mockStopAccountWork.mockImplementationOnce(
        () => new Promise((resolve) => (finishStop = resolve)),
      );
      const disabling = request(app)
        .post(`/api/mindstone-users/${userId}/disable`)
        .set(as(adminId))
        .then((r) => r);
      await new Promise((resolve) => setTimeout(resolve, 200));
      let deleteStartedAt = 0;
      mockDeleteUserAccount.mockImplementationOnce(async ({ user }) => {
        deleteStartedAt = Date.now();
        await mongoose.models.User.deleteOne({ _id: user._id });
      });
      const deleting = request(app)
        .delete(`/api/mindstone-users/${idForm(userId)}`)
        .set(as(adminId))
        .send({ confirm: 'user@example.com' })
        .then((r) => r);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(deleteStartedAt).toBe(0);
      const stopFinishedAt = Date.now();
      finishStop();
      expect((await disabling).status).toBe(200);
      expect((await deleting).status).toBe(200);
      expect(deleteStartedAt).toBeGreaterThanOrEqual(stopFinishedAt);
      // Delete keeps a disabled account's schedules under the Disable's pause (UserController).
      expect(mockDeleteUserAccount.mock.calls[0][0].user.disabledAt).toBeInstanceOf(Date);
    },
  );

  it('Stop running work ends the sessions too, so it also retries a revoke that failed', async () => {
    await db.updateUser(userId, { disabledAt: new Date() });
    await db.createSession(userId);
    await request(app)
      .post(`/api/mindstone-users/${userId}/stop-work`)
      .set(as(adminId))
      .expect(200);
    expect(await mongoose.models.Session.countDocuments({ user: userId })).toBe(0);
    expect(mockStopAccountWork).toHaveBeenCalledTimes(1);
  });

  it('an Enable that waited behind a stop answers 404 when the account was deleted meanwhile', async () => {
    let finishStop;
    mockStopAccountWork.mockImplementationOnce(
      () => new Promise((resolve) => (finishStop = resolve)),
    );
    const disabling = request(app)
      .post(`/api/mindstone-users/${userId}/disable`)
      .set(as(adminId))
      .then((r) => r);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const enabling = request(app)
      .post(`/api/mindstone-users/${userId}/enable`)
      .set(as(adminId))
      .then((r) => r);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await mongoose.models.User.deleteOne({ _id: userId });
    finishStop();
    expect((await disabling).status).toBe(200);
    const enabled = await enabling;
    expect([enabled.status, enabled.body.error]).toEqual([404, 'No such user.']);
  });

  it('an Enable that arrives just after Disable marks the account waits until its work is stopped', async () => {
    const realUpdate = db.updateUser.bind(db);
    let wrote = false;
    let releaseWrite;
    const update = jest.spyOn(db, 'updateUser').mockImplementationOnce(async (...args) => {
      const result = await realUpdate(...args);
      wrote = true;
      await new Promise((resolve) => (releaseWrite = resolve));
      return result;
    });
    let stopFinishedAt = 0;
    mockStopAccountWork.mockImplementationOnce(async () => {
      stopFinishedAt = Date.now();
    });
    const disabling = request(app)
      .post(`/api/mindstone-users/${userId}/disable`)
      .set(as(adminId))
      .then((r) => r);
    for (let waited = 0; !wrote; waited += 10) {
      if (waited > 5000) throw new Error('the Disable never reached its write');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    let enabledAt = 0;
    const enabling = request(app)
      .post(`/api/mindstone-users/${userId}/enable`)
      .set(as(adminId))
      .then((r) => {
        enabledAt = Date.now();
        return r;
      });
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Still waiting: the Disable holds the account's turn from before its write.
    expect(enabledAt).toBe(0);
    releaseWrite();
    try {
      expect((await disabling).body.user.status).toBe('disabled');
      expect((await enabling).status).toBe(200);
    } finally {
      update.mockRestore();
    }
    // The Disable stopped the work before the Enable went through, never the other way round.
    expect(mockStopAccountWork).toHaveBeenCalledTimes(1);
    expect(enabledAt).toBeGreaterThanOrEqual(stopFinishedAt);
    expect((await db.getUserById(userId)).disabledAt ?? null).toBeNull();
  });

  it('Stop running work that waited behind a stop answers 404 when the account was deleted meanwhile', async () => {
    let finishStop;
    mockStopAccountWork.mockImplementationOnce(
      () => new Promise((resolve) => (finishStop = resolve)),
    );
    const disabling = request(app)
      .post(`/api/mindstone-users/${userId}/disable`)
      .set(as(adminId))
      .then((r) => r);
    await new Promise((resolve) => setTimeout(resolve, 200));
    let stoppedAt = 0;
    const stopping = request(app)
      .post(`/api/mindstone-users/${userId}/stop-work`)
      .set(as(adminId))
      .then((r) => {
        stoppedAt = Date.now();
        return r;
      });
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Still waiting behind the stop, so the 404 below comes from the turn, not from loading it.
    expect(stoppedAt).toBe(0);
    await mongoose.models.User.deleteOne({ _id: userId });
    finishStop();
    expect((await disabling).status).toBe(200);
    const stopped = await stopping;
    expect([stopped.status, stopped.body.error]).toEqual([404, 'No such user.']);
  });

  it('a refused Disable stops nothing', async () => {
    await request(app).post(`/api/mindstone-users/${adminId}/disable`).set(as(adminId)).expect(403);
    expect(mockStopAccountWork).not.toHaveBeenCalled();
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
    // MindStone-Agent #786: the Teams Admin list is sent after the reset is saved.
    expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    const [entry] = await auditDocs();
    expect(entry.action).toBe('user.password_reset');
    expect(JSON.stringify(entry)).not.toContain(res.body.temporaryPassword);
  });

  it('a password reset sends the Teams Admin list even when ending the sessions fails (MindStone-Agent #786)', async () => {
    const users = require('~/server/services/MindStone/users');
    const spy = jest.spyOn(users, 'revokeSessions').mockRejectedValue(new Error('sessions down'));
    try {
      const res = await request(app)
        .post(`/api/mindstone-users/${userId}/reset-password`)
        .set(as(adminId));
      expect(res.status).toBe(500);
      const stored = await mongoose.models.User.findById(userId).lean();
      expect(stored.mustChangePassword).toBe(true);
      expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  describe('a move away from Admin and its Teams link (MindStone-Agent #786)', () => {
    const demote = () =>
      request(app)
        .patch(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ role: 'USER' });

    it('a refresh and a revoke that are both unconfirmed answer 502; the role change itself stays saved', async () => {
      mockRefreshTeamsLinkRole.mockImplementationOnce(async () => false);
      mockRevokeTeamsLink.mockImplementationOnce(async () => false);
      const res = await demote();
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({
        code: 'teams_link_unconfirmed',
        error:
          "The role changed, but its Teams link couldn't be updated. Revoke it on the Users page.",
        user: { id: otherAdminId, role: 'USER' },
      });
      expect((await db.getUserById(otherAdminId)).role).toBe('USER');
      expect((await auditDocs()).map((e) => [e.action, e.metadata])).toEqual([
        ['user.updated', { fields: 'role', roleFrom: 'ADMIN', roleTo: 'USER' }],
      ]);
      expect(mockRevokeTeamsLink).toHaveBeenCalledWith({
        targetId: otherAdminId,
        targetRole: 'USER',
        admin: { id: adminId, role: SystemRoles.ADMIN },
      });
      // And the Admin list is pushed, which drops the person whatever the link says.
      expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    });

    it('a refresh that is unconfirmed and a revoke that is confirmed answer 200', async () => {
      mockRefreshTeamsLinkRole.mockImplementationOnce(async () => false);
      const res = await demote().expect(200);
      expect(res.body.user.role).toBe('USER');
      expect(mockRefreshTeamsLinkRole).toHaveBeenCalledWith({
        targetId: otherAdminId,
        role: 'USER',
      });
      expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(1);
      expect(mockRevokeTeamsLink.mock.invocationCallOrder[0]).toBeGreaterThan(
        mockRefreshTeamsLinkRole.mock.invocationCallOrder[0],
      );
      expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    });

    it('a confirmed refresh is enough: no revoke', async () => {
      await demote().expect(200);
      expect(mockRevokeTeamsLink).not.toHaveBeenCalled();
      expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    });

    it('a move toward Admin whose refresh is unconfirmed stands, with no revoke (a stale link only refuses)', async () => {
      mockRefreshTeamsLinkRole.mockImplementationOnce(async () => false);
      await request(app)
        .patch(`/api/mindstone-users/${userId}`)
        .set(as(adminId))
        .send({ role: 'ADMIN' })
        .expect(200);
      expect(mockRevokeTeamsLink).not.toHaveBeenCalled();
      expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    });

    it('a refresh or a revoke that throws counts as unconfirmed, never as done', async () => {
      const boom = async () => {
        throw new Error('boom');
      };
      mockRefreshTeamsLinkRole.mockImplementationOnce(boom);
      await demote().expect(200);
      expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(1);
      await request(app)
        .patch(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ role: 'ADMIN' })
        .expect(200);
      mockRefreshTeamsLinkRole.mockImplementationOnce(boom);
      mockRevokeTeamsLink.mockImplementationOnce(boom);
      const res = await demote();
      expect([res.status, res.body.code]).toEqual([502, 'teams_link_unconfirmed']);
      expect((await db.getUserById(otherAdminId)).role).toBe('USER');
      expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(3);
    });
  });

  describe('the Teams Admin list is pushed right after each change (MindStone-Agent #786)', () => {
    /** The pushes asked for, each with what the database said about the account at that moment. */
    let pushedAt;
    beforeEach(() => {
      pushedAt = [];
      mockRequestTeamsAdminsPush.mockImplementation(async () => {
        const user = await mongoose.models.User.findById(otherAdminId).lean();
        pushedAt.push(user ? { role: user.role, disabled: Boolean(user.disabledAt) } : 'gone');
        return 'pushed';
      });
    });

    it('after a role change, once it is saved; not after an edit that changes no role', async () => {
      await request(app)
        .patch(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ name: 'Renamed' })
        .expect(200);
      expect(mockRequestTeamsAdminsPush).not.toHaveBeenCalled();
      await request(app)
        .patch(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ role: 'USER' })
        .expect(200);
      await until(() => pushedAt.length === 1);
      expect(pushedAt).toEqual([{ role: 'USER', disabled: false }]);
    });

    it('after a Disable and an Enable, each once it is saved', async () => {
      await request(app)
        .post(`/api/mindstone-users/${otherAdminId}/disable`)
        .set(as(adminId))
        .expect(200);
      await until(() => pushedAt.length === 1);
      expect(pushedAt).toEqual([{ role: 'ADMIN', disabled: true }]);
      await request(app)
        .post(`/api/mindstone-users/${otherAdminId}/enable`)
        .set(as(adminId))
        .expect(200);
      await until(() => pushedAt.length === 2);
      expect(pushedAt[1]).toEqual({ role: 'ADMIN', disabled: false });
    });

    it('after a Delete, finished or not; never for one refused before it began', async () => {
      await request(app)
        .delete(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ confirm: 'nobody@example.com' })
        .expect(400);
      mockRevokeTeamsLink.mockImplementationOnce(async () => false);
      await request(app)
        .delete(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ confirm: 'admin2@example.com' })
        .expect(502);
      expect(mockRequestTeamsAdminsPush).not.toHaveBeenCalled();
      await request(app)
        .delete(`/api/mindstone-users/${otherAdminId}`)
        .set(as(adminId))
        .send({ confirm: 'admin2@example.com' })
        .expect(200);
      await until(() => pushedAt.length === 1);
      expect(pushedAt).toEqual(['gone']);
      mockDeleteUserAccount.mockImplementationOnce(async () => {
        throw new Error('the message store failed');
      });
      await request(app)
        .delete(`/api/mindstone-users/${userId}`)
        .set(as(adminId))
        .send({ confirm: 'user@example.com' })
        .expect(500);
      expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(2);
    });
  });

  it('no account can have the Console’s own gateway identity as its id (MindStone-Agent #786)', async () => {
    // A person's id is a Mongo ObjectId; the literal the Console signs as itself can't be one.
    await expect(
      db.createUser(
        {
          _id: 'mindstone-console',
          name: 'x',
          email: 'console@example.com',
          username: 'console',
          provider: 'local',
          emailVerified: true,
        },
        undefined,
        true,
        true,
      ),
    ).rejects.toThrow(/Cast to ObjectId failed/);
    expect(isValidObjectIdString('mindstone-console')).toBe(false);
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
    // MindStone-Agent #491: the gateway is told the new role, so a linked Teams account's default follows.
    expect(mockRefreshTeamsLinkRole).toHaveBeenCalledWith({ targetId: userId, role: 'ADMIN' });
    mockRefreshTeamsLinkRole.mockClear();
    await request(app)
      .patch(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ name: 'Again' })
      .expect(200);
    expect(mockRefreshTeamsLinkRole).not.toHaveBeenCalled();
    // MindStone-Agent #786: the link's role gates approval cards in Teams, so a move away from Admin whose
    // refresh the gateway doesn't confirm revokes the link (as the Admin); the change stands once it's gone.
    mockRefreshTeamsLinkRole.mockImplementationOnce(async () => false);
    const unconfirmed = await request(app)
      .patch(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ role: 'USER' })
      .expect(200);
    expect(unconfirmed.body.user.role).toBe('USER');
    expect(mockRefreshTeamsLinkRole).toHaveBeenLastCalledWith({ targetId: userId, role: 'USER' });
    expect(mockRevokeTeamsLink).toHaveBeenCalledWith({
      targetId: userId,
      targetRole: 'USER',
      admin: { id: adminId, role: SystemRoles.ADMIN },
    });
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
    const entries = await auditDocs();
    expect(entries.map((e) => [e.action, e.outcome, e.target.name])).toEqual([
      ['user.deleted', 'pending', 'user@example.com'],
      ['user.deleted', 'success', 'user@example.com'],
    ]);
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

  it('a delete is recorded before anything is removed, and one the audit log cannot record does not happen', async () => {
    const recordAuditEntry = jest
      .spyOn(db, 'recordAuditEntry')
      .mockRejectedValueOnce(new Error('audit store down'));
    const res = await request(app)
      .delete(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ confirm: 'user@example.com' });
    recordAuditEntry.mockRestore();
    expect([res.status, res.body.error]).toEqual([500, 'Could not delete the user.']);
    expect(mockDeleteUserAccount).not.toHaveBeenCalled();
    expect(await mongoose.models.User.countDocuments({ _id: userId })).toBe(1);
  });

  it('a delete that does not finish says so, and is recorded as started, then failed', async () => {
    mockDeleteUserAccount.mockImplementationOnce(async () => {
      throw new Error('conversations removed, then the message store failed');
    });
    const res = await request(app)
      .delete(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ confirm: 'user@example.com' });
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/didn't finish\. If the account is still listed, try again/);
    const entries = (await auditDocs()).filter((e) => e.action === 'user.deleted');
    expect(entries.map((e) => [e.target.id, e.outcome])).toEqual([
      [userId, 'pending'],
      [userId, 'failure'],
    ]);
    const list = await request(app).get('/api/mindstone-users/audit').set(as(adminId));
    expect(list.body.entries[0]).toMatchObject({ action: 'user.deleted', outcome: 'failure' });
  });

  it('a delete that fails before the audit entry removes nothing and is not audited', async () => {
    const { getAppConfig } = require('~/server/services/Config');
    getAppConfig.mockRejectedValueOnce(new Error('config unavailable'));
    const res = await request(app)
      .delete(`/api/mindstone-users/${userId}`)
      .set(as(adminId))
      .send({ confirm: 'user@example.com' });
    expect([res.status, res.body.error]).toEqual([500, 'Could not delete the user.']);
    expect(mockDeleteUserAccount).not.toHaveBeenCalled();
    expect(await auditDocs()).toHaveLength(0);
  });

  it('the audit list pages back through older changes', async () => {
    for (let i = 0; i < 3; i++) {
      await request(app).post(`/api/mindstone-users/${userId}/disable`).set(as(adminId));
      await request(app).post(`/api/mindstone-users/${userId}/enable`).set(as(adminId));
    }
    const first = await request(app).get('/api/mindstone-users/audit?limit=4').set(as(adminId));
    expect(first.body.entries).toHaveLength(4);
    expect(first.body.nextCursor).toEqual(expect.any(Number));
    const second = await request(app)
      .get(`/api/mindstone-users/audit?limit=4&cursor=${first.body.nextCursor}`)
      .set(as(adminId));
    const ids = [...first.body.entries, ...second.body.entries].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(second.body.entries.length).toBeGreaterThan(0);
  });
});
