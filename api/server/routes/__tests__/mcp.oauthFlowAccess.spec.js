/**
 * An MCP OAuth flow's status and tokens are readable only by the account that started the flow
 * (console #342). The flow access check grants no other account access, including a flow whose user
 * part is `system`, which names no account.
 *
 * Runs the real MCP router (`GET /api/mcp/oauth/tokens/:flowId` and `GET /api/mcp/oauth/status/:flowId`),
 * the real sign-in (`requireJwtAuth` with the JWT strategy, then #333's ban read), the real flow
 * manager over the real flow store, the real `MCPOAuthHandler.parseFlowId`, and the real models on
 * an in-memory MongoDB. Nothing in the request path is a stand-in: each account signs in with its
 * own JWT, and each flow is seeded through the flow manager the routes read.
 */
process.env.CREDS_KEY = 'f'.repeat(64);
process.env.CREDS_IV = 'e'.repeat(32);

/** The api workspace's jest setup replaces `~/config` with a logger stub; this spec uses the real one. */
jest.mock('~/config', () => jest.requireActual('~/config'));

const express = require('express');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { CacheKeys } = require('librechat-data-provider');
const { MCPOAuthHandler } = require('@librechat/api');
const { getFlowStateManager } = require('~/config');
const { jwtLogin } = require('~/strategies');
const { getLogStores } = require('~/cache');
const db = require('~/models');
const { User } = require('~/db/models');

const SERVER = 'flow-probe';
const TENANT = 't1';
const ROUTES = ['tokens', 'status'];
/** What a signed-in account gets for a flow it did not start. */
const DENIED = {
  status: 403,
  contentType: 'application/json; charset=utf-8',
  body: '{"error":"Access denied"}',
};

let mongoServer;
let app;
let flows;
let flowReads;
/** A: the flow's owner. B: another account. T: an account in tenant `t1`. */
let A;
let B;
let T;

const account = async (name, tenantId) => {
  const user = await User.create({
    email: `${name}@example.com`,
    name,
    username: name,
    provider: 'local',
    emailVerified: true,
    role: 'USER',
    ...(tenantId ? { tenantId } : {}),
  });
  return { id: user._id.toString(), token: await db.generateToken(user) };
};

/** A completed flow holding an access token, seeded through the flow manager the routes read. */
const seedCompleted = async (flowId, accessToken) => {
  await flows.initFlow(flowId, 'mcp_oauth', { serverName: SERVER });
  await flows.completeFlow(flowId, 'mcp_oauth', { access_token: accessToken });
};

const read = (route, flowId, caller) =>
  request(app)
    .get(`/api/mcp/oauth/${route}/${encodeURIComponent(flowId)}`)
    .set('Authorization', `Bearer ${caller.token}`);

const answer = (res) => ({
  status: res.status,
  contentType: res.headers['content-type'],
  body: res.text,
});

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  passport.use(jwtLogin());
  app = express();
  app.use(express.json());
  app.use(passport.initialize());
  app.use('/api/mcp', require('~/server/routes/mcp'));
  flows = getFlowStateManager(getLogStores(CacheKeys.FLOWS));
  flowReads = jest.spyOn(flows, 'getFlowState');
  A = await account('flow-owner');
  B = await account('flow-other');
  T = await account('flow-tenant', TENANT);
});

afterAll(async () => {
  flowReads?.mockRestore();
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await getLogStores(CacheKeys.FLOWS).clear();
  await seedCompleted(MCPOAuthHandler.generateFlowId(A.id, SERVER), 'at-A');
  await seedCompleted(`system:${SERVER}`, 'at-system');
  await seedCompleted(`tenant:${TENANT}:system:${SERVER}`, 'at-system');
  await seedCompleted(MCPOAuthHandler.generateFlowId(T.id, SERVER, TENANT), 'at-T');
  flowReads.mockClear();
});

describe('GET /api/mcp/oauth/{tokens,status}/:flowId: only the account that started the flow reads it (console #342)', () => {
  it("R0: the owner reads its own flow's tokens", async () => {
    const res = await read('tokens', MCPOAuthHandler.generateFlowId(A.id, SERVER), A);
    expect(res.status).toBe(200);
    expect(res.text).toBe(JSON.stringify({ tokens: { access_token: 'at-A' } }));
  });

  it("R0s: the owner reads its own flow's status", async () => {
    const res = await read('status', MCPOAuthHandler.generateFlowId(A.id, SERVER), A);
    expect(res.status).toBe(200);
    expect(res.text).toBe(JSON.stringify({ status: 'COMPLETED', completed: true, failed: false }));
  });

  it("R1: another account is refused on another account's flow, before the flow is read", async () => {
    for (const route of ROUTES) {
      const res = await read(route, MCPOAuthHandler.generateFlowId(A.id, SERVER), B);
      expect(answer(res)).toEqual(DENIED);
      expect(res.text).not.toContain('at-A');
    }
    expect(flowReads).not.toHaveBeenCalled();
  });

  it("R2: another account gets R1's bytes for a missing flow, another tenant's flow and a malformed id", async () => {
    const ids = [
      MCPOAuthHandler.generateFlowId(new mongoose.Types.ObjectId().toString(), SERVER),
      MCPOAuthHandler.generateFlowId(B.id, SERVER, 'another-tenant'),
      'no-server-part',
    ];
    for (const route of ROUTES) {
      for (const flowId of ids) {
        expect(answer(await read(route, flowId, B))).toEqual(DENIED);
      }
    }
    expect(flowReads).not.toHaveBeenCalled();
  });

  it("R3: no account reads a flow whose user part is `system`, and each gets R1's bytes", async () => {
    for (const route of ROUTES) {
      for (const caller of [B, A]) {
        const res = await read(route, `system:${SERVER}`, caller);
        expect(answer(res)).toEqual(DENIED);
        expect(res.text).not.toContain('at-system');
      }
    }
    expect(flowReads).not.toHaveBeenCalled();
  });

  it("R4: an account in tenant t1 reads its own tenant flow, and not that tenant's `system` flow", async () => {
    const own = await read('tokens', MCPOAuthHandler.generateFlowId(T.id, SERVER, TENANT), T);
    expect(own.status).toBe(200);
    expect(own.text).toBe(JSON.stringify({ tokens: { access_token: 'at-T' } }));
    flowReads.mockClear();
    for (const route of ROUTES) {
      const res = await read(route, `tenant:${TENANT}:system:${SERVER}`, T);
      expect(answer(res)).toEqual(DENIED);
      expect(res.text).not.toContain('at-system');
    }
    expect(flowReads).not.toHaveBeenCalled();
  });

  it('R5: only the owner can tell a missing flow from one that exists', async () => {
    for (const route of ROUTES) {
      const res = await read(route, MCPOAuthHandler.generateFlowId(A.id, 'missing'), A);
      expect(answer(res)).toEqual({ ...DENIED, status: 404, body: '{"error":"Flow not found"}' });
    }
  });
});
