/**
 * MindStone-Agent #786: the Teams Admin list (services/MindStone/teamsAdmins.js), against a real database
 * (the seeded Admin grants, the real capability check, the real ban store) and a stub gateway that records
 * every request as it arrives on the wire:
 * - the list is the Console's current Admins by id, sorted, leaving out a disabled, a banned, a
 *   mid-deletion and a capability-stripped Admin, a User, and a custom role that holds access:admin;
 * - the push is POST /admin/teams/admins as the Console itself, with the admin credential and a
 *   `request`-scope signature that verifies for exactly the received bytes, and the body is exactly
 *   { purpose, sequence, issuedAt, admins };
 * - the sequence rises, across pushes, concurrent callers and a reloaded module (a restart);
 * - the list is read from the primary with majority read concern;
 * - the push at boot and every 60 s is the leader's only; a push after a change is sent by whichever
 *   process made it; two processes pushing at once end with the gateway holding the list read later;
 * - never two at once in one process; a failure is logged without ids and the next push tries again;
 *   without a gateway configured nothing is sent.
 */
const http = require('http');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');
const { SystemRoles, PrincipalType, ViolationTypes } = require('librechat-data-provider');
const {
  testIdentityKey,
  verifiesFor,
  parseSignature,
  receivedValues,
} = require('../../../../../packages/api/src/utils/__tests__/helpers/identity');

const mockIsLeader = jest.fn(async () => true);
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  isLeader: (...args) => mockIsLeader(...args),
}));
jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const KEY = testIdentityKey();
const SIGNATURE = 'x-mindstone-identity-signature';
const ENV = [
  'MINDSTONE_GATEWAY_URL',
  'MINDSTONE_GATEWAY_TOKEN',
  'MINDSTONE_ADMIN_TOKEN',
  'MINDSTONE_IDENTITY_SIGNING_KEY',
  'BAN_VIOLATIONS',
];

let mongoServer;
let gateway;
let gatewayUrl;
let savedEnv;
let savedAgent;
let db;
let logger;
let sender;
/** What the gateway received, in order. */
let seen;
/** The gateway's answer: { status, body, type }, or a promise of one. */
let answer;
let concurrent;
let maxConcurrent;

beforeAll(async () => {
  savedEnv = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri(), { monitorCommands: true });
  Object.assign(mongoose.models, createModels(mongoose));
  db = require('~/models');
  await db.seedDatabase();
  await mongoose.models.User.init();
  logger = require('@librechat/data-schemas').logger;

  gateway = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      seen.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks),
        headers: req.headers,
      });
      const { status = 200, body = '{"ok":true}', type = 'application/json' } = await answer(req);
      concurrent -= 1;
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  gatewayUrl = `http://127.0.0.1:${gateway.address().port}/v1`;
  savedAgent = http.globalAgent;
  http.globalAgent = new http.Agent({ keepAlive: false });
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;
  sender = require('../teamsAdmins');
});

afterAll(async () => {
  sender.stopTeamsAdminsSender();
  http.globalAgent = savedAgent;
  await new Promise((resolve) => gateway.close(resolve));
  await mongoose.disconnect();
  await mongoServer.stop();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

let admins;

async function makeUser(email, { role = SystemRoles.ADMIN, ...extra } = {}) {
  const user = await db.createUser(
    {
      name: email.split('@')[0],
      email,
      username: email.split('@')[0],
      role,
      provider: 'local',
      emailVerified: true,
      password: await bcrypt.hash('Typed-pass-123', 4),
      ...extra,
    },
    undefined,
    true,
    true,
  );
  return user._id.toString();
}

beforeEach(async () => {
  sender.stopTeamsAdminsSender();
  await mongoose.models.User.deleteMany({});
  await mongoose.connection.collection('logs').deleteMany({});
  process.env.MINDSTONE_GATEWAY_URL = gatewayUrl;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
  process.env.BAN_VIOLATIONS = 'true';
  mockIsLeader.mockReset();
  mockIsLeader.mockResolvedValue(true);
  logger.error.mockClear();
  logger.warn.mockClear();
  seen = [];
  concurrent = 0;
  maxConcurrent = 0;
  answer = async () => ({});
  admins = {
    a: await makeUser('a@example.com'),
    b: await makeUser('b@example.com'),
  };
});

const until = async (check, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

/** The received push, parsed: what was sent, and whether it verifies as the Console signs it. */
function received(push) {
  const header = push.headers[SIGNATURE];
  return {
    method: push.method,
    url: push.url,
    body: JSON.parse(push.body.toString('utf8')),
    scope: parseSignature(header)?.scope,
    who: receivedValues(push.headers),
    admin: push.headers['x-mindstone-admin-token'],
    service: push.headers.authorization,
    type: push.headers['content-type'],
    verifies: verifiesFor(header, KEY.publicKey, {
      method: push.method,
      target: push.url,
      body: push.body,
      values: receivedValues(push.headers),
    }),
  };
}

describe('the Admin list (MindStone-Agent #786)', () => {
  it('is every enabled, unbanned Admin holding access:admin, by id, sorted', async () => {
    expect(await sender.listTeamsAdmins()).toEqual([admins.a, admins.b].sort());
  });

  it('leaves out a disabled, a banned, a mid-deletion Admin, a User and a custom role with access:admin', async () => {
    const disabled = await makeUser('disabled@example.com', { disabledAt: new Date() });
    const banned = await makeUser('banned@example.com');
    const deleting = await makeUser('deleting@example.com');
    await mongoose.models.User.updateOne(
      { _id: deleting },
      { $set: { agentTriggerDeletionStartedAt: new Date() } },
    );
    await makeUser('user@example.com', { role: SystemRoles.USER });
    const custom = await makeUser('operator@example.com', { role: 'OPERATOR' });
    const operatorGrant = {
      principalType: PrincipalType.ROLE,
      principalId: 'OPERATOR',
      capability: 'access:admin',
    };
    await db.grantCapability(operatorGrant);
    // The custom role really does pass the capability check the admin routes run.
    const { hasCapability } = require('~/server/middleware/roles/capabilities');
    expect(await hasCapability({ id: custom, role: 'OPERATOR' }, 'access:admin')).toBe(true);
    const banLogs = require('~/cache/getLogStores')(ViolationTypes.BAN);
    await banLogs.set(banned, { type: 'concurrent', expiresAt: Date.now() + 60_000 });

    const list = await sender.listTeamsAdmins();
    expect(list).toEqual([admins.a, admins.b].sort());
    for (const left of [disabled, banned, deleting, custom]) {
      expect(list).not.toContain(left);
    }
    // A ban that has run out no longer counts.
    await banLogs.set(banned, { type: 'concurrent', expiresAt: Date.now() - 1 });
    expect(await sender.listTeamsAdmins()).toContain(banned);
    await db.revokeCapability(operatorGrant);
  });

  it("asks the approve route's own function, mayDecideApprovals, for each candidate, and only its yes counts", async () => {
    const deciders = require('../approvalDeciders');
    const spy = jest
      .spyOn(deciders, 'mayDecideApprovals')
      .mockImplementation(async (subject) => subject.id === admins.a);
    try {
      expect(await sender.listTeamsAdmins()).toEqual([admins.a]);
      expect(spy.mock.calls.map(([subject]) => subject.id).sort()).toEqual(
        [admins.a, admins.b].sort(),
      );
      expect(spy.mock.calls[0][0]).toMatchObject({ role: SystemRoles.ADMIN });
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves out an Admin waiting to change a temporary password, as the approve route refuses them', async () => {
    await mongoose.models.User.updateOne({ _id: admins.b }, { $set: { mustChangePassword: true } });
    expect(await sender.listTeamsAdmins()).toEqual([admins.a]);
    await mongoose.models.User.updateOne(
      { _id: admins.b },
      { $set: { mustChangePassword: false } },
    );
    expect(await sender.listTeamsAdmins()).toEqual([admins.a, admins.b].sort());
  });

  it('under strict tenant isolation, leaves out an Admin with no tenant, as the request would be refused', async () => {
    const saved = process.env.TENANT_ISOLATION_STRICT;
    process.env.TENANT_ISOLATION_STRICT = 'true';
    try {
      expect(await sender.listTeamsAdmins()).toEqual([]);
    } finally {
      if (saved === undefined) delete process.env.TENANT_ISOLATION_STRICT;
      else process.env.TENANT_ISOLATION_STRICT = saved;
    }
    expect(await sender.listTeamsAdmins()).toEqual([admins.a, admins.b].sort());
  });

  it('mayDecideApprovals refuses the reserved system tenant, even with every capability granted directly', async () => {
    const deciders = require('../approvalDeciders');
    const {
      SYSTEM_TENANT_ID,
      SystemCapabilities,
      runAsSystem,
    } = require('@librechat/data-schemas');
    const grants = [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.MANAGE_CONFIGS].map(
      (capability) => ({ principalType: PrincipalType.USER, principalId: admins.a, capability }),
    );
    for (const grant of grants) await db.grantCapability(grant);
    try {
      const ask = (tenantId) =>
        runAsSystem(() =>
          deciders.mayDecideApprovals({ id: admins.a, role: SystemRoles.ADMIN, tenantId }),
        );
      // The control: the same account and grants in an ordinary tenant may decide.
      expect(await ask('tenant-z')).toBe(true);
      expect(await ask(SYSTEM_TENANT_ID)).toBe(false);
    } finally {
      for (const grant of grants) await db.revokeCapability(grant);
    }
  });

  it('mayDecideApprovals needs the Admin role too: every capability granted directly is not enough', async () => {
    const deciders = require('../approvalDeciders');
    const { SystemCapabilities, runAsSystem } = require('@librechat/data-schemas');
    const id = await makeUser('capable-user@example.com', { role: SystemRoles.USER });
    const grants = [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.MANAGE_CONFIGS].map(
      (capability) => ({
        principalType: PrincipalType.USER,
        principalId: id,
        capability,
      }),
    );
    for (const grant of grants) await db.grantCapability(grant);
    try {
      const ask = (role) =>
        runAsSystem(() =>
          deciders.mayDecideApprovals({ id, role, tenantId: undefined, idOnTheSource: null }),
        );
      expect(await ask(SystemRoles.USER)).toBe(false);
      // The control: the same grants with the Admin role.
      expect(await ask(SystemRoles.ADMIN)).toBe(true);
      expect(await runAsSystem(() => deciders.mayDecideApprovals(undefined))).toBe(false);
    } finally {
      for (const grant of grants) await db.revokeCapability(grant);
    }
  });

  it('is exactly who the approve route lets decide: a tenant Admin only by a direct manage:configs grant', async () => {
    // The approve route's gate (routes/mindstone.js): access:admin in the account's tenant, the Admin role,
    // then manage:configs with platformOnly, which counts only a grant to the account itself when it has a
    // tenant. The same middleware, run for each account, says who it lets in.
    const { requireCapability } = require('~/server/middleware/roles/capabilities');
    const { SystemCapabilities, tenantStorage, runAsSystem } = require('@librechat/data-schemas');
    const gate = [
      requireCapability(SystemCapabilities.ACCESS_ADMIN),
      requireCapability(SystemCapabilities.MANAGE_CONFIGS, { platformOnly: true }),
    ];
    const passes = async (id) => {
      const user = await mongoose.models.User.findById(id).lean();
      const req = {
        user: { id, _id: user._id, role: user.role, tenantId: user.tenantId, idOnTheSource: null },
      };
      const run = async () => {
        for (const middleware of gate) {
          let passed = false;
          const res = { status: () => res, json: () => res };
          await middleware(req, res, () => {
            passed = true;
          });
          if (!passed) return false;
        }
        return user.role === SystemRoles.ADMIN;
      };
      return user.tenantId ? tenantStorage.run({ tenantId: user.tenantId }, run) : runAsSystem(run);
    };
    const tenantAdmin = await makeUser('tenant-admin@example.com', { tenantId: 'tenant-a' });
    const tenantGranted = await makeUser('tenant-granted@example.com', { tenantId: 'tenant-a' });
    const direct = {
      principalType: PrincipalType.USER,
      principalId: tenantGranted,
      capability: SystemCapabilities.MANAGE_CONFIGS,
    };
    await db.grantCapability(direct);
    try {
      const list = await sender.listTeamsAdmins();
      for (const id of [admins.a, admins.b, tenantAdmin, tenantGranted]) {
        expect([id, list.includes(id)]).toEqual([id, await passes(id)]);
      }
      expect(list).not.toContain(tenantAdmin);
      expect(list).toContain(tenantGranted);
      expect(list).toContain(admins.a);
    } finally {
      await db.revokeCapability(direct);
    }
  });

  it("leaves out every Admin once the Admin role's manage:configs is taken, except one who holds it directly", async () => {
    const { SystemCapabilities } = require('@librechat/data-schemas');
    const grant = {
      principalType: PrincipalType.ROLE,
      principalId: SystemRoles.ADMIN,
      capability: SystemCapabilities.MANAGE_CONFIGS,
    };
    const direct = {
      principalType: PrincipalType.USER,
      principalId: admins.a,
      capability: grant.capability,
    };
    await db.revokeCapability(grant);
    try {
      expect(await sender.listTeamsAdmins()).toEqual([]);
      await db.grantCapability(direct);
      expect(await sender.listTeamsAdmins()).toEqual([admins.a]);
    } finally {
      await db.grantCapability(grant);
      await db.revokeCapability(direct);
    }
  });

  it("leaves out an Admin once the Admin role's access:admin is taken, except one who holds it directly", async () => {
    const grant = {
      principalType: PrincipalType.ROLE,
      principalId: SystemRoles.ADMIN,
      capability: 'access:admin',
    };
    await db.revokeCapability(grant);
    try {
      expect(await sender.listTeamsAdmins()).toEqual([]);
      await db.grantCapability({
        principalType: PrincipalType.USER,
        principalId: admins.b,
        capability: 'access:admin',
      });
      expect(await sender.listTeamsAdmins()).toEqual([admins.b]);
    } finally {
      await db.grantCapability(grant);
      await db.revokeCapability({
        ...grant,
        principalType: PrincipalType.USER,
        principalId: admins.b,
      });
    }
  });
});

describe('the push (MindStone-Agent #786)', () => {
  it('is POST /admin/teams/admins as the Console, request-scope signed over exactly that body', async () => {
    const before = Date.now();
    expect(await sender.pushTeamsAdmins()).toBe('pushed');
    expect(seen).toHaveLength(1);
    const push = received(seen[0]);
    expect(push).toMatchObject({
      method: 'POST',
      url: '/admin/teams/admins',
      scope: 'request',
      who: ['mindstone-console', 'admin', null, null, null],
      admin: 'admin-token-synthetic',
      service: 'Bearer service-token-synthetic',
      type: 'application/json',
      verifies: true,
    });
    expect(Object.keys(push.body)).toEqual(['purpose', 'sequence', 'issuedAt', 'admins']);
    expect(push.body).toEqual({
      purpose: 'mindstone.teams.admins.v1',
      sequence: expect.any(Number),
      issuedAt: expect.any(String),
      admins: [admins.a, admins.b].sort(),
    });
    expect(new Date(push.body.issuedAt).toISOString()).toBe(push.body.issuedAt);
    expect(Date.parse(push.body.issuedAt)).toBeGreaterThanOrEqual(before - 1);
    expect(Date.parse(push.body.issuedAt)).toBeLessThanOrEqual(Date.now());
    // The signature binds the route and the body: another route or another list doesn't verify.
    const header = seen[0].headers[SIGNATURE];
    const values = receivedValues(seen[0].headers);
    expect(
      verifiesFor(header, KEY.publicKey, {
        method: 'POST',
        target: '/admin/teams/links/x',
        body: seen[0].body,
        values,
      }),
    ).toBe(false);
    expect(
      verifiesFor(header, KEY.publicKey, {
        method: 'POST',
        target: '/admin/teams/admins',
        body: Buffer.from(JSON.stringify({ ...push.body, admins: [] })),
        values,
      }),
    ).toBe(false);
  });

  it('the sequence rises on every push, for concurrent callers, and after a restart', async () => {
    await sender.pushTeamsAdmins();
    await sender.pushTeamsAdmins();
    const [first, second] = seen.map((push) => received(push).body.sequence);
    expect(first).toBeGreaterThanOrEqual(1);
    expect(second).toBe(first + 1);
    const many = await Promise.all(Array.from({ length: 20 }, () => sender.nextSequence()));
    expect(new Set(many).size).toBe(20);
    expect(Math.min(...many)).toBe(second + 1);
    // Another process raising the counter: this one reads on from Mongo, never from memory.
    const counters = mongoose.connection.collection(sender.COUNTERS_COLLECTION);
    await counters.updateOne({ _id: sender.SEQUENCE_ID }, { $inc: { sequence: 5 } });
    expect(await sender.nextSequence()).toBe(Math.max(...many) + 6);
    // A restart: the module loaded afresh (on the same connection) reads on from the counter too.
    let reloaded;
    jest.isolateModules(() => {
      jest.doMock('mongoose', () => mongoose);
      reloaded = require('../teamsAdmins');
    });
    expect(await reloaded.nextSequence()).toBe(Math.max(...many) + 7);
  });

  it('takes the sequence before it reads the list, so a list read before a change is always lower', async () => {
    // Watched through Mongo's own command log: the counter's findAndModify, then the users read.
    const commands = [];
    const client = mongoose.connection.getClient();
    const onStart = (event) => {
      if (event.commandName === 'findAndModify' || event.commandName === 'find') {
        commands.push(`${event.commandName}:${event.command[event.commandName]}`);
      }
    };
    client.on('commandStarted', onStart);
    try {
      await sender.pushTeamsAdmins();
    } finally {
      client.off('commandStarted', onStart);
    }
    const sequenceAt = commands.indexOf(`findAndModify:${sender.COUNTERS_COLLECTION}`);
    const listAt = commands.indexOf('find:users');
    expect(sequenceAt).toBeGreaterThan(-1);
    expect(listAt).toBeGreaterThan(sequenceAt);
  });

  it('reads the list from the primary with majority read concern', async () => {
    // What Mongoose was asked for, and what reached the server: the read preference is only on the wire
    // for a replica set, so it is read from the query; the read concern is on the wire here too.
    const asked = [];
    const originalExec = mongoose.Query.prototype.exec;
    mongoose.Query.prototype.exec = function (...args) {
      if (this.model?.modelName === 'User' && this.op === 'find') asked.push(this.getOptions());
      return originalExec.apply(this, args);
    };
    const wire = [];
    const client = mongoose.connection.getClient();
    const onStart = (event) => {
      if (event.commandName === 'find' && event.command.find === 'users') wire.push(event.command);
    };
    client.on('commandStarted', onStart);
    try {
      expect(await sender.pushTeamsAdmins()).toBe('pushed');
    } finally {
      mongoose.Query.prototype.exec = originalExec;
      client.off('commandStarted', onStart);
    }
    expect(asked).toHaveLength(1);
    expect(asked[0].readPreference).toMatchObject({ mode: 'primary' });
    expect(asked[0].readConcern).toEqual({ level: 'majority' });
    expect(wire).toHaveLength(1);
    expect(wire[0].readConcern).toEqual({ level: 'majority' });
  });

  it('the push at boot and every 60 s is the leader’s only; a push after a change is sent by any process', async () => {
    mockIsLeader.mockResolvedValue(false);
    expect(await sender.pushTeamsAdmins()).toBe('skipped');
    expect(await sender.requestTeamsAdminsPush({ tick: true })).toBe('skipped');
    expect(seen).toEqual([]);
    // A demotion handled by a follower: it pushes at once, and the list leaves the demoted Admin out.
    await mongoose.models.User.updateOne({ _id: admins.b }, { $set: { role: SystemRoles.USER } });
    expect(await sender.requestTeamsAdminsPush()).toBe('pushed');
    expect(seen).toHaveLength(1);
    expect(received(seen[0]).body.admins).toEqual([admins.a]);
    // The CLI scripts, outside the cluster, push without asking too.
    expect(await sender.pushTeamsAdmins({ requireLeader: false })).toBe('pushed');
    expect(seen).toHaveLength(2);
  });

  it('a change asked for while a tick waits makes the next push a change’s, sent by a follower too', async () => {
    mockIsLeader.mockResolvedValue(false);
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    // The first push is a change's, held on the wire; a tick and then a change are asked meanwhile.
    answer = async () => {
      if (seen.length === 1) await held;
      return {};
    };
    const first = sender.requestTeamsAdminsPush();
    await until(() => seen.length === 1);
    const tick = sender.requestTeamsAdminsPush({ tick: true });
    const change = sender.requestTeamsAdminsPush();
    release();
    expect(await first).toBe('pushed');
    expect(await Promise.all([tick, change])).toEqual(['pushed', 'pushed']);
    expect(seen).toHaveLength(2);
    // Ticks alone, on a follower, still send nothing.
    expect(await sender.requestTeamsAdminsPush({ tick: true })).toBe('skipped');
    expect(seen).toHaveLength(2);
  });

  it('two processes pushing at once: the gateway ends holding the list read later', async () => {
    // A gateway that keeps only a higher sequence, as /admin/teams/admins does (MindStone-Agent #786).
    let heldList = null;
    let releaseFirst;
    const firstHeld = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    answer = async () => {
      const push = seen[seen.length - 1];
      const index = seen.length;
      // The first push to arrive is delayed on its way in, so the later one is taken first.
      if (index === 1) await firstHeld;
      const body = received(push).body;
      if (heldList && body.sequence <= heldList.sequence) {
        return { status: 409, body: JSON.stringify({ ok: false, code: 'behind' }) };
      }
      heldList = body;
      return {};
    };
    let other;
    jest.isolateModules(() => {
      jest.doMock('mongoose', () => mongoose);
      other = require('../teamsAdmins');
    });
    // Process one reads its list (b still an Admin), then b is demoted and process two pushes.
    const older = sender.requestTeamsAdminsPush();
    await until(() => seen.length === 1);
    await mongoose.models.User.updateOne({ _id: admins.b }, { $set: { role: SystemRoles.USER } });
    expect(await other.requestTeamsAdminsPush()).toBe('pushed');
    releaseFirst();
    expect(await older).toBe('failed');
    expect(seen).toHaveLength(2);
    const [olderBody, newerBody] = seen.map((push) => received(push).body);
    expect(olderBody.admins).toEqual([admins.a, admins.b].sort());
    expect(olderBody.sequence).toBeLessThan(newerBody.sequence);
    expect(heldList.admins).toEqual([admins.a]);
    expect(heldList.sequence).toBe(newerBody.sequence);
    other.stopTeamsAdminsSender();
  });

  it('sends nothing, quietly, without a gateway configured', async () => {
    delete process.env.MINDSTONE_ADMIN_TOKEN;
    expect(await sender.pushTeamsAdmins()).toBe('skipped');
    expect(await sender.requestTeamsAdminsPush()).toBe('skipped');
    expect(seen).toEqual([]);
    expect(mockIsLeader).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('a push the gateway refuses is logged without ids, and the next one is sent', async () => {
    answer = async () => ({
      status: 409,
      body: JSON.stringify({ ok: false, code: 'teams_admins_sequence_behind', error: 'behind' }),
    });
    expect(await sender.pushTeamsAdmins()).toBe('failed');
    const logged = JSON.stringify(logger.error.mock.calls);
    expect(logged).toContain('409');
    expect(logged).toContain('teams_admins_sequence_behind');
    expect(logged).not.toContain(admins.a);
    expect(logged).not.toContain(admins.b);
    answer = async () => ({});
    expect(await sender.pushTeamsAdmins()).toBe('pushed');
    expect(seen).toHaveLength(2);
  });

  it('a gateway from before #786 (its JSON 404) is said once, not every minute; a non-JSON 404 is a failure', async () => {
    answer = async () => ({ status: 404, body: '{"ok":false,"error":"not found"}' });
    expect(await sender.pushTeamsAdmins()).toBe('unsupported');
    expect(await sender.pushTeamsAdmins()).toBe('unsupported');
    expect(
      logger.warn.mock.calls.filter(([m]) => /before MindStone-Agent #786/.test(m)),
    ).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
    answer = async () => ({ status: 404, body: 'Not Found', type: 'text/plain' });
    expect(await sender.pushTeamsAdmins()).toBe('failed');
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('a gateway that cannot be reached fails the push, logged without ids, and never throws', async () => {
    process.env.MINDSTONE_GATEWAY_URL = 'http://127.0.0.1:1/v1';
    expect(await sender.pushTeamsAdmins()).toBe('failed');
    expect(await sender.requestTeamsAdminsPush()).toBe('failed');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(admins.a);
  });

  it('a ban store that cannot be read fails the push and sends nothing, for the ban cache and the ban log (console #376, #378)', async () => {
    const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
    // One Admin's record only: the other Admin's reads answer, so the push fails on the read it can't make.
    const unreadable = [
      ['the ban cache', (key) => key === `ban-cache-v2:user:${admins.a}`],
      ['the ban log', (key) => key === `BANS:${admins.a}`],
    ];
    for (const [store, keys] of unreadable) {
      seen = [];
      logger.error.mockClear();
      breakBanStore({ keys });
      try {
        // Value matchers first: under a mutant the push answers 'pushed', a failure the mutation check counts.
        expect(await sender.pushTeamsAdmins()).toBe('failed');
        expect(await sender.requestTeamsAdminsPush()).toBe('failed');
        await expect(sender.listTeamsAdmins()).rejects.toThrow();
      } finally {
        mendBanStore();
      }
      expect({ store, sent: seen.length }).toEqual({ store, sent: 0 });
      const logged = JSON.stringify(logger.error.mock.calls);
      expect(logged).toContain('the push failed');
      expect(logged).not.toContain(admins.a);
      expect(logged).not.toContain(admins.b);
      expect(storeDetailsLogged(logger)).toEqual([]);
    }
    // With the store back, the next push is sent, with both Admins.
    expect(await sender.pushTeamsAdmins()).toBe('pushed');
    expect(received(seen[0]).body.admins).toEqual([admins.a, admins.b].sort());
  });

  it('pushes never overlap: asks made while one runs share the one push that follows it', async () => {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    answer = async () => {
      if (seen.length === 1) await held;
      return {};
    };
    const first = sender.requestTeamsAdminsPush();
    await until(() => seen.length === 1);
    const asks = [
      sender.requestTeamsAdminsPush(),
      sender.requestTeamsAdminsPush(),
      sender.requestTeamsAdminsPush(),
    ];
    // A change made while the first push is on the wire: the push that follows carries it.
    const late = await makeUser('late@example.com');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen).toHaveLength(1);
    release();
    expect(await first).toBe('pushed');
    expect(await Promise.all(asks)).toEqual(['pushed', 'pushed', 'pushed']);
    expect(seen).toHaveLength(2);
    expect(maxConcurrent).toBe(1);
    expect(received(seen[1]).body.admins).toContain(late);
    expect(received(seen[1]).body.sequence).toBe(received(seen[0]).body.sequence + 1);
  });

  it('pushes, as a change, on the admin-change signal (an automatic ban)', async () => {
    mockIsLeader.mockResolvedValue(false);
    require('../adminChangeSignal').adminChanged();
    await until(() => seen.length === 1);
    await until(() => concurrent === 0);
    expect(received(seen[0]).body.admins).toEqual([admins.a, admins.b].sort());
  });

  it('starts at boot, then every 60 s on an unref’d timer', async () => {
    let tick;
    const timer = { unref: jest.fn() };
    const setIntervalSpy = jest.spyOn(global, 'setInterval').mockImplementation((fn, ms) => {
      tick = { fn, ms };
      return timer;
    });
    try {
      sender.startTeamsAdminsSender();
      sender.startTeamsAdminsSender();
      await until(() => seen.length === 1);
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(tick.ms).toBe(60_000);
      expect(timer.unref).toHaveBeenCalledTimes(1);
      await until(() => concurrent === 0);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await tick.fn()).toBe('pushed');
      expect(seen).toHaveLength(2);
      expect(seen.map((push) => push.url)).toEqual(['/admin/teams/admins', '/admin/teams/admins']);
      // On a follower the boot push and the ticks send nothing.
      mockIsLeader.mockResolvedValue(false);
      expect(await tick.fn()).toBe('skipped');
      expect(seen).toHaveLength(2);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });
});
