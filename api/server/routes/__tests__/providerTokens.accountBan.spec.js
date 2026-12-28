/**
 * A banned account gets no provider token from the Console, cached or fresh (console #333). Each
 * exchange is run through the real routers (`/api/auth`, `/api/mcp`, `/api/actions`) with a stub
 * provider that records every call: a banned account is refused before the provider is asked, and
 * an ordinary account still gets its token.
 *
 * Runs the real auth, MCP and actions routers, the real ban read and ban store, the real flow
 * manager, the real MCP OAuth handler, token store and refresh, the real on-behalf-of exchange, and
 * the real models on an in-memory MongoDB.
 * - The identity provider is `openid-client`'s grant (a recording mock).
 * - The MCP server's authorization server and the action's token endpoint are a stub HTTP server on
 *   127.0.0.1 that records each request.
 * - Sign-in is the real `requireJwtAuth` with the JWT strategy for R-bytes and R-cookies (which
 *   also runs the real CloudFront signed-cookie refresh). The OpenID rows need
 *   provider tokens on the account and a session, so their sign-in is a stand-in that names the
 *   account, as #316's MCP rows do; each of their refusals asserts the bytes R-bytes pins.
 * - The MCP connection on reinitialize is a stub that runs the real on-behalf-of exchange or the
 *   real stored-token refresh, and connects to nothing.
 */
process.env.CREDS_KEY = 'f'.repeat(64);
process.env.CREDS_IV = 'e'.repeat(32);
process.env.DOMAIN_CLIENT = 'http://client.example';
process.env.DOMAIN_SERVER = 'http://server.example';

const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const cookieParser = require('cookie-parser');
const { Keyv } = require('keyv');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

const mockPort = Number(process.env.MINDSTONE_SMOKE_PORT_BASE ?? 45300) + 1;
const mockStub = `http://127.0.0.1:${mockPort}`;
const SERVER = 'ban-oauth';
const ACTION = 'ban-action';
const mockServerConfig = {
  type: 'streamable-http',
  source: 'yaml',
  url: `${mockStub}/mcp`,
  oauth: {
    authorization_url: `${mockStub}/authorize`,
    token_url: `${mockStub}/token`,
    client_id: 'stub-client',
  },
};
const mockAllowlists = { allowedDomains: [mockStub], allowedAddresses: ['127.0.0.1'] };

/** The sign-in for the next request: `real` runs the real `requireJwtAuth`. */
const mockAuth = { real: false, user: null, session: undefined };
/** What the stub MCP connection does on reinitialize, and what it was handed. */
const mockReinit = { mode: 'none', handed: [] };
/** Calls that reach a route's work, recorded so a refused row can show it never ran. */
const mockCalls = { status: 0, tools: 0 };
let mockFlows;

jest.mock('~/server/middleware', () => {
  const actual = jest.requireActual('~/server/middleware');
  return {
    ...actual,
    requireJwtAuth: (req, res, next) => {
      if (mockAuth.real) {
        return actual.requireJwtAuth(req, res, next);
      }
      req.user = mockAuth.user;
      req.session = mockAuth.session;
      return next();
    },
    configMiddleware: (req, _res, next) => {
      req.config = {};
      next();
    },
    canAccessMCPServerResource: () => (_req, _res, next) => next(),
  };
});

jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  getRoleByName: jest.fn().mockResolvedValue({ permissions: { MCP_SERVERS: { USE: true } } }),
}));

jest.mock('~/config', () => ({
  ...jest.requireActual('~/config'),
  getMCPManager: jest.fn(() => ({
    disconnectUserConnection: jest.fn().mockResolvedValue(),
    withUserConnectionLease: jest.fn().mockRejectedValue(new Error('no MCP server in this row')),
    clearCatalogRecoveryState: jest.fn(),
  })),
  getMCPServersRegistry: jest.fn(() => ({
    getServerConfig: jest.fn().mockResolvedValue(mockServerConfig),
    resolveAllowlists: jest.fn().mockResolvedValue(mockAllowlists),
  })),
  getFlowStateManager: jest.fn(() => mockFlows),
  getActionFlowStateManager: jest.fn(() => mockFlows),
  getOAuthReconnectionManager: jest.fn(() => ({ clearReconnection: jest.fn() })),
}));

jest.mock('~/server/services/MCP', () => ({
  ...jest.requireActual('~/server/services/MCP'),
  resolveConfigServers: jest.fn().mockResolvedValue({}),
  resolveAllMcpConfigs: jest.fn().mockResolvedValue({ 'ban-oauth': mockServerConfig }),
  getMCPSetupData: jest.fn().mockResolvedValue({
    mcpConfig: { 'ban-oauth': mockServerConfig },
    appConnections: new Map(),
    userConnections: new Map(),
    oauthServers: new Set(['ban-oauth']),
  }),
  getServerConnectionStatus: jest.fn(async () => {
    mockCalls.status += 1;
    return { connectionState: 'disconnected', requiresOAuth: true };
  }),
}));

jest.mock('~/server/controllers/mcp', () => ({
  ...jest.requireActual('~/server/controllers/mcp'),
  getMCPTools: jest.fn(async (_req, res) => {
    mockCalls.tools += 1;
    res.json({ tools: [] });
  }),
}));

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  invalidateCachedTools: jest.fn().mockResolvedValue(undefined),
  getMCPToolsCacheGeneration: jest.fn().mockResolvedValue(0),
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/server/services/Tools/mcp', () => ({
  ...jest.requireActual('~/server/services/Tools/mcp'),
  reinitMCPServer: async ({
    serverName,
    serverConfig,
    upstreamTokenProvider,
    oboIdentityContext,
  }) => {
    const api = jest.requireActual('@librechat/api');
    const db = jest.requireActual('~/models');
    if (mockReinit.mode === 'obo') {
      const { exchangeOboToken } = jest.requireActual('~/server/services/OboTokenService');
      const tokens = await api.resolveOboToken(
        mockAuth.user,
        { scopes: 'api://downstream/.default' },
        exchangeOboToken,
        upstreamTokenProvider,
        oboIdentityContext,
      );
      mockReinit.handed.push(tokens.access_token);
    }
    if (mockReinit.mode === 'refresh') {
      const tokens = await api.MCPTokenStorage.getTokens({
        userId: mockAuth.user.id,
        serverName,
        findToken: db.findToken,
        createToken: db.createToken,
        updateToken: db.updateToken,
        deleteTokens: db.deleteTokens,
        refreshTokens: (refreshToken, metadata) =>
          api.MCPOAuthHandler.refreshOAuthTokens(
            refreshToken,
            /** The connection adds the server's current URL, which the stored binding must match. */
            { ...metadata, serverUrl: serverConfig.url },
            {},
            serverConfig.oauth,
            mockAllowlists.allowedDomains,
            mockAllowlists.allowedAddresses,
          ),
      });
      mockReinit.handed.push(tokens?.access_token);
    }
    return { success: true, message: 'connected' };
  },
}));

/**
 * The action's token endpoint must be HTTPS. Its endpoint check runs for real; the POST to it is
 * answered here and recorded, as the stub server records the MCP server's.
 */
const mockActionCalls = [];
jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  const call = (config) => {
    if (typeof config?.url === 'string' && config.url.endsWith('/action/token')) {
      mockActionCalls.push(config);
      return Promise.resolve({
        status: 200,
        data: { access_token: 'act-at', refresh_token: 'act-rt', expires_in: 3600 },
      });
    }
    return actual(config);
  };
  return Object.assign(call, actual, { default: call });
});

jest.mock('~/strategies/openidStrategy', () => ({
  ...jest.requireActual('~/strategies/openidStrategy'),
  getOpenIdConfig: jest.fn(),
}));

const openIdClient = require('openid-client');
const {
  FlowStateManager,
  MCPOAuthHandler,
  OAUTH_CSRF_COOKIE,
  generateOAuthCsrfToken,
  encryptSensitiveValue,
  initializeCloudFront,
  getCloudFrontConfig,
  ErrorController,
} = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { getOpenIdConfig } = require('~/strategies/openidStrategy');
const { getLogStores } = require('~/cache');
const { jwtLogin } = require('~/strategies');
const db = require('~/models');
const { User } = require('~/db/models');

const ISSUER = 'https://issuer.example';
const UNAUTHORIZED = JSON.stringify({ message: 'Unauthorized' });

let mongoServer;
let stub;
let app;
/** Every request the stub provider received: `{ method, path, body }`. */
const provider = [];

const tokenCalls = (grantType) =>
  provider.filter((r) => r.path === '/token' && (!grantType || r.body.grant_type === grantType));
const actionTokenCalls = () => mockActionCalls;

const ban = (userId) =>
  getLogStores(ViolationTypes.BAN).set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

const answer = (res) => ({
  status: res.status,
  body: res.text,
  contentType: res.headers['content-type'],
});

/** The refusal every signed-in route gives a banned account: R-bytes pins it against a deleted one. */
const expectUnauthorized = (res) => {
  expect(res.status).toBe(401);
  expect(res.text).toBe(UNAUTHORIZED);
  expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
  expect(res.headers['set-cookie']).toBeUndefined();
};

const idToken = (sub) =>
  jwt.sign({ sub, iss: ISSUER, aud: 'client', email: `${sub}@example.com` }, 'idp-key', {
    expiresIn: 3600,
  });

/** A signed-in OpenID account with a live provider token in its session. */
const signedIn = async (sub) => {
  const user = await User.create({
    email: `${sub}@example.com`,
    name: sub,
    username: sub,
    provider: 'openid',
    openidId: sub,
    openidIssuer: ISSUER,
    emailVerified: true,
    role: 'USER',
  });
  const userId = user._id.toString();
  mockAuth.real = false;
  mockAuth.session = {
    save: jest.fn((cb) => cb?.()),
    openidTokens: {
      accessToken: `at-${sub}`,
      accessTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
      idToken: idToken(sub),
      refreshToken: `rt-${sub}`,
      browserRefreshToken: `rt-${sub}`,
      expiresAt: Date.now() + 7 * 24 * 3600 * 1000,
      lastRefreshedAt: Date.now(),
      appUserId: userId,
      openidSubject: sub,
      openidIssuer: ISSUER,
    },
  };
  mockAuth.user = {
    ...user.toObject(),
    id: userId,
    _id: user._id,
    provider: 'openid',
    federatedTokens: {
      access_token: `at-${sub}`,
      id_token: idToken(sub),
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    },
  };
  return userId;
};

/** A local account and a JWT for the real sign-in check. */
const localAccount = async (email) => {
  const user = await User.create({
    email,
    name: email,
    username: email.split('@')[0],
    provider: 'local',
    emailVerified: true,
    role: 'USER',
  });
  return { user, userId: user._id.toString(), token: await db.generateToken(user) };
};

const graphToken = () =>
  request(app)
    .get('/api/auth/graph-token')
    .query({ scopes: 'https://graph.microsoft.com/.default' });
const reinitialize = () => request(app).post(`/api/mcp/${SERVER}/reinitialize`);

const flowIdFor = (userId) => MCPOAuthHandler.generateFlowId(userId, SERVER);

/** Seeds the pending flow a connection makes when the server needs authorization. */
const seedPendingFlow = (userId) =>
  mockFlows.initFlow(flowIdFor(userId), 'mcp_oauth', {
    serverName: SERVER,
    userId,
    serverUrl: mockServerConfig.url,
    oauth: mockServerConfig.oauth,
  });

const initiate = (userId) =>
  request(app)
    .get(`/api/mcp/${SERVER}/oauth/initiate`)
    .query({ userId, flowId: flowIdFor(userId) });

const csrfCookie = (res) =>
  (res.headers['set-cookie'] ?? [])
    .find((cookie) => cookie.startsWith(`${OAUTH_CSRF_COOKIE}=`))
    ?.split(';')[0];

/** An ordinary initiate: the authorization URL's state and the browser's CSRF cookie. */
const authorize = async (userId) => {
  await seedPendingFlow(userId);
  const res = await initiate(userId);
  expect(res.status).toBe(302);
  return {
    state: new URL(res.headers.location).searchParams.get('state'),
    cookie: csrfCookie(res),
  };
};

const callback = ({ state, cookie }) =>
  request(app)
    .get(`/api/mcp/${SERVER}/oauth/callback`)
    .query({ code: 'code-1', state })
    .set('Cookie', cookie);

const storedTokens = (userId) =>
  mongoose.connection.db
    .collection('tokens')
    .countDocuments({ userId: new mongoose.Types.ObjectId(userId) });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  process.env.OPENID_REUSE_TOKENS = 'true';
  getOpenIdConfig.mockReturnValue({
    serverMetadata: () => ({ issuer: ISSUER, token_endpoint: `${ISSUER}/token` }),
    clientMetadata: () => ({ client_id: 'client' }),
  });
  stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const path = new URL(req.url, mockStub).pathname;
      provider.push({
        method: req.method,
        path,
        body: Object.fromEntries(new URLSearchParams(raw)),
      });
      const send = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (path === '/token') {
        const refreshed = new URLSearchParams(raw).get('grant_type') === 'refresh_token';
        return send(200, {
          access_token: refreshed ? 'mcp-at-refreshed' : 'mcp-at-code',
          refresh_token: refreshed ? 'mcp-rt-refreshed' : 'mcp-rt-code',
          token_type: 'Bearer',
          expires_in: 3600,
        });
      }
      return send(404, { error: 'not_found' });
    });
  });
  await new Promise((resolve) => stub.listen(mockPort, '127.0.0.1', resolve));
  passport.use(jwtLogin());
  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(passport.initialize());
  app.use('/api/auth', require('~/server/routes/auth'));
  app.use('/api/mcp', require('~/server/routes/mcp'));
  app.use('/api/actions', require('~/server/routes/actions'));
  /** Last, as production mounts it (`server/index.js`). */
  app.use(ErrorController);
});

afterAll(async () => {
  delete process.env.OPENID_REUSE_TOKENS;
  await new Promise((resolve) => stub?.close(resolve));
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  /** CloudFront's configuration can't be unset once made: only the last row may turn it on. */
  if (getCloudFrontConfig() !== null) {
    throw new Error('CloudFront is on: a row runs after the one that turns it on');
  }
  process.env.BAN_VIOLATIONS = 'true';
  provider.length = 0;
  mockActionCalls.length = 0;
  mockReinit.mode = 'none';
  mockReinit.handed.length = 0;
  mockCalls.status = 0;
  mockCalls.tools = 0;
  mockAuth.real = false;
  mockFlows = new FlowStateManager(new Keyv(), { ttl: 60000 });
  openIdClient.genericGrantRequest = jest.fn(async (_config, _grant, params) => ({
    access_token: `at-exchanged-${params.assertion}`,
    expires_in: 3600,
  }));
  await getLogStores(
    require('librechat-data-provider').CacheKeys.OPENID_EXCHANGED_TOKENS,
  ).clear?.();
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  await Promise.all(names.map((name) => mongoose.connection.db.collection(name).deleteMany({})));
});

describe('the refused answer (console #333)', () => {
  it('R-bytes: a banned account is answered as a token whose account no longer exists', async () => {
    mockAuth.real = true;
    const banned = await localAccount('bytes-banned@example.com');
    await ban(banned.userId);
    const gone = await localAccount('bytes-gone@example.com');
    await User.deleteOne({ _id: gone.user._id });
    for (const path of ['/api/auth/graph-token?scopes=x', '/api/mcp/tools']) {
      const refused = await request(app).get(path).set('Authorization', `Bearer ${banned.token}`);
      const unknown = await request(app).get(path).set('Authorization', `Bearer ${gone.token}`);
      expect(answer(unknown)).toEqual({
        status: 401,
        body: UNAUTHORIZED,
        contentType: 'application/json; charset=utf-8',
      });
      expect(answer(refused)).toEqual(answer(unknown));
    }
    expect(mockCalls.tools).toBe(0);
  });
});

describe('GET /api/auth/graph-token (console #333)', () => {
  it('G0: an ordinary account gets a Graph token from the provider', async () => {
    await signedIn('graph-ok');
    mockAuth.session = undefined;
    const res = await graphToken();
    expect(res.status).toBe(200);
    expect(res.body.access_token).toBe('at-exchanged-at-graph-ok');
    expect(openIdClient.genericGrantRequest).toHaveBeenCalledTimes(1);
  });

  it('G1: a banned account gets no Graph token: the provider is not asked, and a cached one is not returned', async () => {
    const userId = await signedIn('graph-banned');
    mockAuth.session = undefined;
    expect((await graphToken()).status).toBe(200);
    expect(openIdClient.genericGrantRequest).toHaveBeenCalledTimes(1);
    await ban(userId);
    const res = await graphToken();
    expectUnauthorized(res);
    expect(openIdClient.genericGrantRequest).toHaveBeenCalledTimes(1);
    expect(res.text).not.toContain('at-');
  });
});

describe('MCP on-behalf-of, through POST /api/mcp/:serverName/reinitialize (console #333)', () => {
  it('O0: an ordinary account is exchanged once and the server is handed the exchanged token', async () => {
    await signedIn('obo-ok');
    mockReinit.mode = 'obo';
    const res = await reinitialize();
    expect(res.status).toBe(200);
    expect(openIdClient.genericGrantRequest).toHaveBeenCalledTimes(1);
    expect(openIdClient.genericGrantRequest.mock.calls[0][1]).toBe(
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    );
    expect(mockReinit.handed).toEqual(['at-exchanged-at-obo-ok']);
  });

  it('O1: a banned account gets no on-behalf-of token, and no connection is made', async () => {
    const userId = await signedIn('obo-banned');
    await ban(userId);
    mockReinit.mode = 'obo';
    const res = await reinitialize();
    expectUnauthorized(res);
    expect(openIdClient.genericGrantRequest).not.toHaveBeenCalled();
    expect(mockReinit.handed).toEqual([]);
  });
});

describe("an MCP server's OAuth sign-in (console #333)", () => {
  it('I0: an ordinary account is sent to the authorization server, with the flow stored and the CSRF cookie set', async () => {
    const userId = await signedIn('init-ok');
    await seedPendingFlow(userId);
    const res = await initiate(userId);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(`${location.origin}${location.pathname}`).toBe(mockServerConfig.oauth.authorization_url);
    const state = location.searchParams.get('state');
    expect(await MCPOAuthHandler.resolveStateToFlowId(state, mockFlows)).toBe(flowIdFor(userId));
    expect((await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth')).metadata.state).toBe(
      state,
    );
    expect(csrfCookie(res)).toBeDefined();
    expect(provider.some((r) => r.path.startsWith('/.well-known/'))).toBe(true);
  });

  it('I1: a banned account is not sent to the authorization server, and the flow is unchanged', async () => {
    const userId = await signedIn('init-banned');
    await seedPendingFlow(userId);
    const before = JSON.stringify(await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth'));
    await ban(userId);
    const res = await initiate(userId);
    expectUnauthorized(res);
    expect(provider).toEqual([]);
    expect(JSON.stringify(await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth'))).toBe(
      before,
    );

    /** The stored authorization URL shortcut is refused too. */
    const flow = await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth');
    await mockFlows.initFlow(flowIdFor(userId), 'mcp_oauth', {
      ...flow.metadata,
      authorizationUrl: `${mockStub}/authorize?state=stored`,
    });
    const shortcut = await initiate(userId);
    expectUnauthorized(shortcut);
    expect(shortcut.headers.location).toBeUndefined();
    expect(provider).toEqual([]);
  });

  it('C0: an ordinary callback exchanges the code once, stores the tokens and completes the flow', async () => {
    const userId = await signedIn('cb-ok');
    const attempt = await authorize(userId);
    provider.length = 0;
    const res = await callback(attempt);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`/oauth/success?serverName=${SERVER}`);
    expect(tokenCalls('authorization_code')).toHaveLength(1);
    expect(await storedTokens(userId)).toBeGreaterThan(0);
    expect((await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth')).status).toBe('COMPLETED');
  });

  it("C1: a banned account's callback exchanges nothing and stores nothing; the flow fails and its state is dropped", async () => {
    const userId = await signedIn('cb-banned');
    const attempt = await authorize(userId);
    await ban(userId);
    provider.length = 0;
    mockAuth.user = null;
    mockAuth.session = undefined;
    const res = await callback(attempt);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/oauth/error?error=invalid_state');
    expect(provider).toEqual([]);
    expect(await storedTokens(userId)).toBe(0);
    expect((await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth')).status).toBe('FAILED');
    expect(await MCPOAuthHandler.resolveStateToFlowId(attempt.state, mockFlows)).toBeNull();
  });

  it('T0: an ordinary account gets the tokens of its completed flow', async () => {
    const userId = await signedIn('tok-ok');
    await mockFlows.initFlow(flowIdFor(userId), 'mcp_oauth', {});
    await mockFlows.completeFlow(flowIdFor(userId), 'mcp_oauth', { access_token: 'mcp-at-done' });
    const res = await request(app).get(
      `/api/mcp/oauth/tokens/${encodeURIComponent(flowIdFor(userId))}`,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tokens: { access_token: 'mcp-at-done' } });
  });

  it('T1: a banned account gets no tokens from its completed flow', async () => {
    const userId = await signedIn('tok-banned');
    await mockFlows.initFlow(flowIdFor(userId), 'mcp_oauth', {});
    await mockFlows.completeFlow(flowIdFor(userId), 'mcp_oauth', { access_token: 'mcp-at-done' });
    await ban(userId);
    const res = await request(app).get(
      `/api/mcp/oauth/tokens/${encodeURIComponent(flowIdFor(userId))}`,
    );
    expectUnauthorized(res);
    expect(res.text).not.toContain('mcp-at-done');
  });
});

describe('MCP stored-token refresh (console #333)', () => {
  /** Tokens stored by a real authorization (initiate, then the callback), with their binding. */
  const storeExpired = async (userId) => {
    const res = await callback(await authorize(userId));
    expect(res.headers.location).toBe(`/oauth/success?serverName=${SERVER}`);
    provider.length = 0;
  };
  const expire = (userId) =>
    mongoose.connection.db
      .collection('tokens')
      .updateMany(
        { userId: new mongoose.Types.ObjectId(userId), type: 'mcp_oauth' },
        { $set: { expiresAt: new Date(Date.now() - 60000) } },
      );
  const tokenRows = (userId) =>
    mongoose.connection.db
      .collection('tokens')
      .find({ userId: new mongoose.Types.ObjectId(userId) })
      .project({ _id: 0, type: 1, token: 1, expiresAt: 1 })
      .sort({ type: 1 })
      .toArray();

  it('F0: an ordinary account refreshes its expired MCP token once, and the new one is stored', async () => {
    const userId = await signedIn('ref-ok');
    await storeExpired(userId);
    await expire(userId);
    const before = await tokenRows(userId);
    mockReinit.mode = 'refresh';
    const res = await reinitialize();
    expect(res.status).toBe(200);
    expect(tokenCalls('refresh_token')).toHaveLength(1);
    expect(mockReinit.handed).toEqual(['mcp-at-refreshed']);
    expect(await tokenRows(userId)).not.toEqual(before);
  });

  it('F1: a banned account does not refresh: the token endpoint is not called and the stored rows are unchanged', async () => {
    const userId = await signedIn('ref-banned');
    await storeExpired(userId);
    await expire(userId);
    const before = await tokenRows(userId);
    await ban(userId);
    mockReinit.mode = 'refresh';
    const res = await reinitialize();
    expectUnauthorized(res);
    expect(provider).toEqual([]);
    expect(mockReinit.handed).toEqual([]);
    expect(await tokenRows(userId)).toEqual(before);
  });

  it('F2: a banned account gets no tool list, which would recover and refresh its servers', async () => {
    const userId = await signedIn('tools-banned');
    await ban(userId);
    const res = await request(app).get('/api/mcp/tools');
    expectUnauthorized(res);
    expect(mockCalls.tools).toBe(0);
    expect(provider).toEqual([]);
  });
});

describe('GET /api/mcp/connection/status (console #333)', () => {
  it("ST0: an ordinary account's server status is read", async () => {
    await signedIn('status-ok');
    const all = await request(app).get('/api/mcp/connection/status');
    expect(all.status).toBe(200);
    expect(all.body.connectionStatus[SERVER].connectionState).toBe('disconnected');
    const one = await request(app).get(`/api/mcp/connection/status/${SERVER}`);
    expect(one.status).toBe(200);
    expect(mockCalls.status).toBe(2);
  });

  it('ST1: a banned account gets no server status, which would exchange a Graph token for it', async () => {
    const userId = await signedIn('status-banned');
    await ban(userId);
    expectUnauthorized(await request(app).get('/api/mcp/connection/status'));
    expectUnauthorized(await request(app).get(`/api/mcp/connection/status/${SERVER}`));
    expect(mockCalls.status).toBe(0);
    expect(openIdClient.genericGrantRequest).not.toHaveBeenCalled();
  });
});

describe('GET /api/actions/:action_id/oauth/callback (console #333)', () => {
  const seedActionFlow = async (userId) => {
    const identifier = `${userId}:${ACTION}`;
    await mockFlows.initFlow(identifier, 'oauth', {
      action_name: 'Stub action',
      client_url: `https://127.0.0.1:${mockPort}/action/token`,
      redirect_uri: `http://server.example/api/actions/${ACTION}/oauth/callback`,
      token_exchange_method: 'default_post',
      allowedAddresses: [`127.0.0.1:${mockPort}`],
      encrypted_oauth_client_id: await encryptSensitiveValue('action-client'),
      encrypted_oauth_client_secret: await encryptSensitiveValue('action-secret'),
    });
    return identifier;
  };
  const actionCallback = (userId, identifier) =>
    request(app)
      .get(`/api/actions/${ACTION}/oauth/callback`)
      .query({
        code: 'action-code',
        state: jwt.sign({ action_id: ACTION, user: userId }, process.env.JWT_SECRET),
      })
      .set('Cookie', `${OAUTH_CSRF_COOKIE}=${generateOAuthCsrfToken(identifier)}`);

  it('AC0: an ordinary account exchanges the code once and the flow completes', async () => {
    const userId = await signedIn('act-ok');
    const identifier = await seedActionFlow(userId);
    const res = await actionCallback(userId, identifier);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/oauth/success?serverName=Stub%20action');
    expect(actionTokenCalls()).toHaveLength(1);
    expect((await mockFlows.getFlowState(identifier, 'oauth')).status).toBe('COMPLETED');
  });

  it("AC1: a banned account's code is not exchanged, nothing is stored and the flow fails", async () => {
    const userId = await signedIn('act-banned');
    const identifier = await seedActionFlow(userId);
    await ban(userId);
    const res = await actionCallback(userId, identifier);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/oauth/error?error=invalid_state');
    expect(actionTokenCalls()).toEqual([]);
    expect(await storedTokens(userId)).toBe(0);
    expect((await mockFlows.getFlowState(identifier, 'oauth')).status).toBe('FAILED');
  });

  it("PT-SD-AC: the account's ban can't be read from the store: the code is not exchanged and nothing is stored (console #378)", async () => {
    const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
    const userId = await signedIn('act-down');
    const identifier = await seedActionFlow(userId);
    breakBanStore();
    const res = await actionCallback(userId, identifier);
    mendBanStore();
    /** The generic answer for a callback that fails, not the refused state's (Q7). */
    expect(res.headers.location).toBe('/oauth/error?error=callback_failed');
    expect({ ...answer(res), setCookies: res.headers['set-cookie'] }).toEqual({
      status: 302,
      body: 'Found. Redirecting to /oauth/error?error=callback_failed',
      contentType: 'text/plain; charset=utf-8',
      setCookies: ['oauth_csrf=; Path=/api/actions; Expires=Thu, 01 Jan 1970 00:00:00 GMT'],
    });
    expect((await mockFlows.getFlowState(identifier, 'oauth')).status).toBe('FAILED');
    expect(actionTokenCalls()).toEqual([]);
    expect(await storedTokens(userId)).toBe(0);
    /** The callback's catch logs the error it was handed: the store's kind only. */
    expect(logger.error).toHaveBeenCalledWith('Error in OAuth callback:', expect.any(Error));
    expect(storeDetailsLogged(logger)).toEqual([]);
  });
});

/**
 * Console #378: with the ban store failing under the real store client, each provider-token read
 * refuses. Nothing is exchanged, stored or returned, and the request is answered.
 */
describe('provider tokens with the ban store failing (console #378)', () => {
  const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
  afterEach(() => mendBanStore());
  /** The error controller's answer to an error it has no answer for, as production gives it. */
  const ERROR_ANSWER = {
    status: 500,
    body: 'An unknown error occurred.',
    contentType: 'text/html; charset=utf-8',
  };

  it('PT-SD-O: MCP on-behalf-of: no exchange, and no connection is made', async () => {
    await signedIn('obo-down');
    mockReinit.mode = 'obo';
    breakBanStore();
    const res = await reinitialize();
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(openIdClient.genericGrantRequest).not.toHaveBeenCalled();
    expect(mockReinit.handed).toEqual([]);
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("PT-SD-I: an MCP server's OAuth sign-in is not sent to the authorization server, and the flow is unchanged", async () => {
    const userId = await signedIn('init-down');
    await seedPendingFlow(userId);
    const before = JSON.stringify(await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth'));
    breakBanStore();
    const res = await initiate(userId);
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(res.headers.location).toBeUndefined();
    expect(provider).toEqual([]);
    expect(JSON.stringify(await mockFlows.getFlowState(flowIdFor(userId), 'mcp_oauth'))).toBe(
      before,
    );
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it("PT-SD-C: an MCP server's OAuth callback exchanges nothing and stores nothing", async () => {
    const userId = await signedIn('cb-down');
    const attempt = await authorize(userId);
    provider.length = 0;
    mockAuth.user = null;
    mockAuth.session = undefined;
    breakBanStore();
    const res = await callback(attempt);
    mendBanStore();
    /** The generic answer for a callback that fails, not the refused state's (Q7). */
    expect(res.headers.location).toBe('/oauth/error?error=callback_failed');
    expect({ ...answer(res), setCookies: res.headers['set-cookie'] }).toEqual({
      status: 302,
      body: 'Found. Redirecting to /oauth/error?error=callback_failed',
      contentType: 'text/plain; charset=utf-8',
      setCookies: ['oauth_csrf=; Path=/api/mcp; Expires=Thu, 01 Jan 1970 00:00:00 GMT'],
    });
    expect(provider).toEqual([]);
    expect(await storedTokens(userId)).toBe(0);
    /** The callback's catch logs the error it was handed: the store's kind only. */
    expect(storeDetailsLogged(logger)).toEqual([]);
  });

  it('PT-SD-T: no tokens are returned from a completed MCP OAuth flow', async () => {
    const userId = await signedIn('tok-down');
    await mockFlows.initFlow(flowIdFor(userId), 'mcp_oauth', {});
    await mockFlows.completeFlow(flowIdFor(userId), 'mcp_oauth', { access_token: 'mcp-at-done' });
    breakBanStore();
    const res = await request(app).get(
      `/api/mcp/oauth/tokens/${encodeURIComponent(flowIdFor(userId))}`,
    );
    mendBanStore();
    expect(answer(res)).toEqual(ERROR_ANSWER);
    expect(res.text).not.toContain('mcp-at-done');
    expect(storeDetailsLogged(logger)).toEqual([]);
  });
});

/**
 * Last in this file: CloudFront's configuration stays set once it is made, so no row runs after it
 * (the file's `beforeEach` fails any row that does).
 * The sign-in check sets CloudFront's signed cookies on a signed-in request. Since console #364 it
 * reads the ban first and sets none for a banned account; the refusal's own drop of a cookie set
 * before it is pinned below the routers (C9 in cloudFrontCookies.accountBan.spec.js).
 */
describe('the refused answer with CloudFront signed cookies on (console #333)', () => {
  const cloudFrontEnv = {
    AWS_REGION: 'us-east-1',
    AWS_BUCKET_NAME: 'ban-bucket',
    CLOUDFRONT_KEY_PAIR_ID: 'K-BAN',
  };

  afterAll(() => {
    for (const key of [...Object.keys(cloudFrontEnv), 'CLOUDFRONT_PRIVATE_KEY']) {
      delete process.env[key];
    }
  });

  /** Every header but `Date`, which is the clock. */
  const headersOf = (res) => {
    const { date: _date, ...headers } = res.headers;
    return headers;
  };

  it('R-cookies: a banned account is answered as a token whose account no longer exists, headers included', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    });
    Object.assign(process.env, cloudFrontEnv, { CLOUDFRONT_PRIVATE_KEY: privateKey });
    expect(
      initializeCloudFront({
        domain: 'https://cdn.example.com',
        imageSigning: 'cookies',
        cookieDomain: '.example.com',
      }),
    ).toBe(true);
    mockAuth.real = true;
    const ordinary = await localAccount('cookies-ok@example.com');
    const banned = await localAccount('cookies-banned@example.com');
    await ban(banned.userId);
    const gone = await localAccount('cookies-gone@example.com');
    await User.deleteOne({ _id: gone.user._id });

    const signed = await request(app)
      .get('/api/mcp/tools')
      .set('Authorization', `Bearer ${ordinary.token}`);
    expect(signed.status).toBe(200);
    expect(signed.headers['set-cookie']).toEqual(
      expect.arrayContaining([expect.stringMatching(/^CloudFront-Key-Pair-Id=K-BAN;/)]),
    );

    for (const path of ['/api/auth/graph-token?scopes=x', '/api/mcp/tools']) {
      const refused = await request(app).get(path).set('Authorization', `Bearer ${banned.token}`);
      const unknown = await request(app).get(path).set('Authorization', `Bearer ${gone.token}`);
      expect(answer(unknown)).toEqual({
        status: 401,
        body: UNAUTHORIZED,
        contentType: 'application/json; charset=utf-8',
      });
      expect(unknown.headers['set-cookie']).toBeUndefined();
      expect(answer(refused)).toEqual(answer(unknown));
      expect(headersOf(refused)).toEqual(headersOf(unknown));
    }
    expect(mockCalls.tools).toBe(1);
  });
});
