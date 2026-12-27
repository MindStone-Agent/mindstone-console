/**
 * The in-request provider refresh door (console #316), through an MCP route: a banned OpenID
 * account's request to reinitialize an MCP server that carries the account's provider token never
 * reaches the provider, and one banned while the provider answers gets nothing stored and nothing
 * returned. An ordinary account's token is refreshed.
 *
 * Runs the real MCP router (`POST /api/mcp/:serverName/reinitialize`), the real OpenID session
 * token provider and refresh service, and the real models and ban store on an in-memory MongoDB.
 * The identity provider is a fake (`openid-client`'s grant). The MCP connection is a stub that
 * resolves the server's `{{LIBRECHAT_OPENID_ACCESS_TOKEN}}` header with the real
 * `resolveDirectOpenIDBearerConfig`, as a connection to that server does, and connects to nothing.
 * The route's sign-in and app config are stand-ins: the account is named by the test, as
 * `requireJwtAuth` would name it, and the role grants MCP use.
 */
process.env.CREDS_KEY = 'f'.repeat(64);
process.env.CREDS_IV = 'e'.repeat(32);

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

/** What the stub connection resolved the server's Authorization header to. */
const resolvedHeaders = [];
const SERVER = 'ban-probe';
const SERVER_CONFIG = {
  type: 'streamable-http',
  source: 'yaml',
  url: 'http://127.0.0.1:46299/mcp',
  headers: { Authorization: 'Bearer {{LIBRECHAT_OPENID_ACCESS_TOKEN}}' },
};

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (_req, _res, next) => next(),
  configMiddleware: (req, _res, next) => {
    req.config = {};
    next();
  },
  canAccessMCPServerResource: () => (_req, _res, next) => next(),
}));

/**
 * The route's own ban read (console #333) is taken out here, so MC0-MC2 keep pinning the
 * in-request refresh door beneath it. `providerTokens.accountBan.spec.js` pins the route's read.
 */
jest.mock('~/server/middleware/refuseBannedAccount', () => (_req, _res, next) => next());

jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  getRoleByName: jest.fn().mockResolvedValue({ permissions: { MCP_SERVERS: { USE: true } } }),
}));

jest.mock('~/config', () => ({
  getMCPManager: jest.fn(() => ({ disconnectUserConnection: jest.fn().mockResolvedValue() })),
  getMCPServersRegistry: jest.fn(() => ({
    getServerConfig: jest.fn().mockResolvedValue(SERVER_CONFIG),
  })),
  getFlowStateManager: jest.fn(() => ({})),
  getOAuthReconnectionManager: jest.fn(),
}));

jest.mock('~/server/services/MCP', () => ({
  ...jest.requireActual('~/server/services/MCP'),
  resolveConfigServers: jest.fn().mockResolvedValue({}),
}));

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  invalidateCachedTools: jest.fn().mockResolvedValue(undefined),
  getAppConfig: jest.fn().mockResolvedValue({ fileStrategy: 'local', balance: { enabled: false } }),
}));

jest.mock('~/server/services/Tools/mcp', () => ({
  ...jest.requireActual('~/server/services/Tools/mcp'),
  reinitMCPServer: async ({ serverConfig, upstreamTokenProvider }) => {
    const { resolveDirectOpenIDBearerConfig } = jest.requireActual('@librechat/api');
    const resolved = await resolveDirectOpenIDBearerConfig({
      config: serverConfig,
      upstreamTokenProvider,
    });
    resolvedHeaders.push(resolved.headers?.Authorization);
    return { success: true, message: 'connected' };
  },
}));

jest.mock('~/strategies/openidStrategy', () => ({
  ...jest.requireActual('~/strategies/openidStrategy'),
  getOpenIdConfig: jest.fn(),
}));

const openIdClient = require('openid-client');
const { getOpenIdConfig } = require('~/strategies/openidStrategy');
const { getLogStores } = require('~/cache');
const { User } = require('~/db/models');

const ISSUER = 'https://issuer.example';

let mongoServer;
let app;
/** The account and session the next request carries. */
let current;

const idToken = (sub, expiresIn) =>
  jwt.sign({ sub, iss: ISSUER, aud: 'client', email: `${sub}@example.com` }, 'idp-key', {
    expiresIn,
  });

const grantFor = (sub) => {
  const token = idToken(sub, 3600);
  const claims = jwt.decode(token);
  return {
    access_token: `at-next-${sub}`,
    id_token: token,
    refresh_token: `rt-next-${sub}`,
    expires_in: 3600,
    claims: () => claims,
  };
};

const ban = (userId) =>
  getLogStores(ViolationTypes.BAN).set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

/** A signed-in OpenID account whose session access token has expired, so a use refreshes it. */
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
  const session = {
    save: jest.fn((cb) => cb?.()),
    openidTokens: {
      accessToken: `at-expired-${sub}`,
      accessTokenExpiresAt: Math.floor(Date.now() / 1000) - 60,
      idToken: idToken(sub, -60),
      refreshToken: `rt-${sub}`,
      browserRefreshToken: `rt-${sub}`,
      expiresAt: Date.now() + 7 * 24 * 3600 * 1000,
      lastRefreshedAt: Date.now() - 24 * 3600 * 1000,
      appUserId: userId,
      openidSubject: sub,
      openidIssuer: ISSUER,
    },
  };
  current = {
    user: { ...user.toObject(), id: userId, _id: user._id, provider: 'openid' },
    session,
  };
  return { userId, session };
};

const reinitialize = () =>
  request(app).post(`/api/mcp/${SERVER}/reinitialize`).set('User-Agent', 'TestBrowser/1.0');

const sessionDocs = () => mongoose.connection.db.collection('sessions').countDocuments({});
const refreshCookie = (res) =>
  (res.headers['set-cookie'] ?? []).some((cookie) => cookie.startsWith('refreshToken='));

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
  process.env.OPENID_REUSE_TOKENS = 'true';
  getOpenIdConfig.mockReturnValue({
    serverMetadata: () => ({ issuer: ISSUER }),
    clientMetadata: () => ({ client_id: 'client' }),
  });
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = current.user;
    req.session = current.session;
    next();
  });
  app.use('/api/mcp', require('~/server/routes/mcp'));
  /** As the app's error handler does for an error passed on: an answer with no token in it. */
  app.use((error, _req, res, _next) => {
    res.status(401).json({ message: error?.message ?? 'Unauthorized' });
  });
});

afterAll(async () => {
  delete process.env.OPENID_REUSE_TOKENS;
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  process.env.BAN_VIOLATIONS = 'true';
  resolvedHeaders.length = 0;
  openIdClient.refreshTokenGrant = jest.fn();
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  await Promise.all(names.map((name) => mongoose.connection.db.collection(name).deleteMany({})));
});

describe('POST /api/mcp/:serverName/reinitialize: the in-request refresh door (console #316)', () => {
  it("MC0: an ordinary account's provider token is refreshed and handed to the server", async () => {
    const { session } = await signedIn('mcp-ok');
    openIdClient.refreshTokenGrant.mockResolvedValue(grantFor('mcp-ok'));
    const res = await reinitialize();
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(openIdClient.refreshTokenGrant).toHaveBeenCalledTimes(1);
    expect(resolvedHeaders).toEqual(['Bearer at-next-mcp-ok']);
    expect(session.openidTokens.refreshToken).toBe('rt-next-mcp-ok');
  });

  it("MC1: banned before the grant: the provider's token endpoint is not called, and nothing is stored or returned", async () => {
    const { userId, session } = await signedIn('mcp-banned');
    await ban(userId);
    const before = JSON.stringify(session.openidTokens);
    const res = await reinitialize();
    expect(openIdClient.refreshTokenGrant).not.toHaveBeenCalled();
    expect(resolvedHeaders).toEqual([]);
    expect(JSON.stringify(session.openidTokens)).toBe(before);
    expect(refreshCookie(res)).toBe(false);
    expect(res.text).not.toContain('at-');
    expect(await sessionDocs()).toBe(0);
  });

  it('MC2: banned during the grant: nothing is stored for the account, and nothing is returned', async () => {
    const { userId, session } = await signedIn('mcp-late');
    openIdClient.refreshTokenGrant.mockImplementation(async () => {
      await ban(userId);
      return grantFor('mcp-late');
    });
    const before = JSON.stringify(session.openidTokens);
    const res = await reinitialize();
    expect(openIdClient.refreshTokenGrant).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(session.openidTokens)).toBe(before);
    expect(session.openidTokens.refreshToken).toBe('rt-mcp-late');
    expect(refreshCookie(res)).toBe(false);
    expect(resolvedHeaders).toEqual([]);
    expect(res.text).not.toContain('at-next-');
    expect(await sessionDocs()).toBe(0);
  });
});
