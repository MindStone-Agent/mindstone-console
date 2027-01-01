/**
 * MindStone Console proxy (routes/mindstone.js): who may call which gateway
 * admin endpoint, and what the browser gets back. requireCapability is
 * replaced by a stand-in that checks the capability names the route asks for
 * (and platformOnly), so these tests pin the route's wiring; the real
 * capability check is LibreChat's own.
 *
 * The stand-in is stricter than production for tenant users: it refuses any
 * user with a tenantId when platformOnly is set, while the real check
 * (packages/api/src/middleware/capabilities.ts) looks for that user's own
 * grants at platform level. In the single-tenant compose nobody has a
 * tenantId, so it makes no difference there.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');
const mongoSanitize = require('express-mongo-sanitize');

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  SystemCapabilities: {
    ACCESS_ADMIN: 'access:admin',
    READ_CONFIGS: 'read:configs',
    MANAGE_CONFIGS: 'manage:configs',
  },
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));

jest.mock('~/server/middleware/roles/capabilities', () => ({
  // The same rule as requireCapability below, for mayDecideApprovals (MindStone-Agent #786).
  hasCapability: async (user, capability, options = {}) =>
    !(options.platformOnly && user.tenantId) && user.capabilities.includes(capability),
  requireCapability:
    (capability, options = {}) =>
    (req, res, next) => {
      const user = req.user;
      if (options.platformOnly && user.tenantId) {
        return res.status(403).json({ message: 'Forbidden' });
      }
      return user.capabilities.includes(capability)
        ? next()
        : res.status(403).json({ message: 'Forbidden' });
    },
}));

const ADMIN = 'access:admin';
const READ = 'read:configs';
const MANAGE = 'manage:configs';

/**
 * The callers. The Admin ones have the Admin role and differ in capabilities, which these tests pin; the role
 * check (#391, C-1) is pinned by `userWithAdminCaps` and `customRoleWithAdminCaps`, who hold every capability
 * but not the Admin role, and must never reach the gateway.
 */
const CALLERS = {
  none: undefined,
  user: { id: 'u-user', role: 'USER', capabilities: [] },
  adminOnly: { id: 'u-admin-only', role: 'ADMIN', capabilities: [ADMIN] },
  readOnly: { id: 'u-read', role: 'ADMIN', capabilities: [ADMIN, READ] },
  manage: { id: 'u-manage', role: 'ADMIN', capabilities: [ADMIN, READ, MANAGE] },
  noAdminAccess: { id: 'u-no-admin', role: 'ADMIN', capabilities: [READ, MANAGE] },
  tenant: { id: 'u-tenant', role: 'ADMIN', tenantId: 't1', capabilities: [ADMIN, READ, MANAGE] },
  userWithAdminCaps: { id: 'u-user-caps', role: 'USER', capabilities: [ADMIN, READ, MANAGE] },
  customRoleWithAdminCaps: {
    id: 'u-custom',
    role: 'OPERATORS',
    capabilities: [ADMIN, READ, MANAGE],
  },
};

const ENDPOINTS = [
  { method: 'get', path: 'status', write: false },
  { method: 'get', path: 'config', write: false },
  { method: 'get', path: 'permissions', write: false },
  { method: 'patch', path: 'config/memory', write: true },
  { method: 'post', path: 'secrets/telegram-token', write: true },
  { method: 'post', path: 'permissions/advanced', write: true },
  { method: 'get', path: 'models', write: false },
  { method: 'post', path: 'providers/ollama-cloud', write: true },
  { method: 'post', path: 'providers/enterprise/azure-openai', write: true },
  { method: 'post', path: 'providers/enterprise-azure/test', write: true },
  { method: 'post', path: 'providers/ollama-cloud/test', write: true },
  { method: 'delete', path: 'providers/enterprise-azure', write: true },
  { method: 'get', path: 'auth', write: false },
  { method: 'post', path: 'auth/anthropic', write: true },
  { method: 'delete', path: 'auth/openai', write: true },
  { method: 'get', path: 'mcp', write: false },
  { method: 'post', path: 'mcp/servers/docs', write: true },
  { method: 'post', path: 'mcp/servers/docs/discover', write: true },
  { method: 'post', path: 'mcp/servers/docs/tools', write: true },
  { method: 'post', path: 'mcp/servers/docs/tools/remove', write: true },
  { method: 'delete', path: 'mcp/servers/docs', write: true },
  { method: 'post', path: 'restart', write: true },
  { method: 'get', path: 'updates', write: false },
  { method: 'post', path: 'updates/check', write: true },
  { method: 'post', path: 'updates/apply', write: true },
  { method: 'delete', path: 'updates/request', write: true },
  { method: 'get', path: 'usage/prices', write: false },
  { method: 'put', path: 'usage/prices', write: true },
  { method: 'get', path: 'doctor', write: false },
  { method: 'get', path: 'tools/shell', write: false },
  { method: 'put', path: 'tools/shell', write: true },
  { method: 'post', path: 'connectors/teams/test', write: true },
  { method: 'get', path: 'logs', write: false },
  { method: 'get', path: 'approvals', write: false },
  { method: 'get', path: 'approvals/0b5e7c1a-1111-4222-8333-444455556666', write: false },
  { method: 'get', path: 'approvals/0b5e7c1a', write: false },
  { method: 'post', path: 'approvals/0b5e7c1a-1111-4222-8333-444455556666/approve', write: true },
  { method: 'post', path: 'approvals/0b5e7c1a/reject', write: true },
  { method: 'get', path: 'secrets', write: false },
  { method: 'delete', path: 'secrets/telegram-token', write: true },
  { method: 'get', path: 'skills', write: false },
  { method: 'get', path: 'skills/weekly-report', write: false },
  { method: 'get', path: 'skills/integration-builder', write: false },
  { method: 'post', path: 'skills/drafts', write: true },
  { method: 'delete', path: 'skills/drafts/weekly-report', write: true },
  // Uninstall (#117): the longest id a skill can have is accepted too (64 characters).
  { method: 'delete', path: 'skills/weekly-report', write: true },
  { method: 'delete', path: `skills/${'a'.repeat(64)}`, write: true },
  { method: 'post', path: 'skills/weekly-report/install', write: true },
  // Disable and enable (MindStone-Agent #287).
  { method: 'post', path: 'skills/weekly-report/disable', write: true },
  { method: 'post', path: 'skills/weekly-report/enable', write: true },
  { method: 'post', path: `skills/${'a'.repeat(64)}/disable`, write: true },
  // The upgraded install's skills note (MindStone-Agent #462): read it, trim or keep.
  { method: 'get', path: 'skill-defaults', write: false },
  { method: 'post', path: 'skill-defaults/trim', write: true },
  { method: 'post', path: 'skill-defaults/keep', write: true },
  { method: 'post', path: 'onboarding/complete', write: true },
  { method: 'post', path: 'memory/check', write: true },
  { method: 'post', path: 'memory/pull', write: true },
  // What the agent learned, and undoing one (MindStone-Agent #317): the gateway's own id shape.
  { method: 'get', path: 'memory/learned', write: false },
  { method: 'post', path: 'memory/learned/20261205T140233123Z-1a2b3c4d/undo', write: true },
  { method: 'post', path: 'memory/learned/00000101T000000000Z-00000000/undo', write: true },
  // One memory's weights, read only (MindStone-Agent #188), with an id in a shape the gateway gives out.
  {
    method: 'get',
    path: 'memory/weights?id=learned%3Amemory%2Flearned%2F2026%2F12%2F20261205T140233123Z-1a2b3c4d.md',
    write: false,
  },
  { method: 'get', path: 'personas', write: false },
  // The persona builder (MindStone-Agent #125).
  { method: 'post', path: 'personas', write: true },
  { method: 'get', path: 'personas/analyst', write: false },
  { method: 'get', path: 'personas/Pack.Analyst_2', write: false },
  { method: 'patch', path: 'personas/analyst', write: true },
  { method: 'get', path: 'workflows', write: false },
  { method: 'post', path: 'workflows', write: true },
  { method: 'get', path: 'workflows/triage', write: false },
  { method: 'patch', path: 'workflows/triage', write: true },
  { method: 'get', path: 'knowledgebases', write: false },
  { method: 'get', path: 'personas/analyst/knowledgebases', write: false },
  { method: 'post', path: 'personas/analyst/knowledgebases', write: true },
  { method: 'get', path: 'personas/analyst/knowledgebases/notes/sources', write: false },
  { method: 'post', path: 'personas/analyst/knowledgebases/notes/sources', write: true },
  { method: 'post', path: 'personas/analyst/knowledgebases/notes/ingest', write: true },
  // Remove an uploaded document (#279).
  {
    method: 'delete',
    path: 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab',
    write: true,
  },
  // The agent's own documents (#279): the one shared knowledge base the Documents page manages.
  { method: 'get', path: 'knowledgebases/documents/sources', write: false },
  { method: 'post', path: 'knowledgebases/documents/sources', write: true },
  {
    method: 'delete',
    path: 'knowledgebases/documents/sources/doc-0k3j5x9ab-0123456789ab',
    write: true,
  },
  // A shared knowledge base whose folder is named "documents" is still re-embedded by its own rule.
  { method: 'post', path: 'knowledgebases/documents/reembed', write: true },
  { method: 'post', path: 'knowledgebases/g1/reembed', write: true },
  { method: 'post', path: 'knowledgebases/HR_Hand.book/reembed', write: true },
  // Any folder name the list shows (MindStone-Agent #166): spaces, # ? % and an accent, encoded.
  {
    method: 'post',
    path: 'knowledgebases/HR%20Policies%20%231%20%C3%A9%3F%25/reembed',
    write: true,
  },
  // The longest name a folder can have is accepted too (255 characters).
  { method: 'post', path: `knowledgebases/${'k'.repeat(255)}/reembed`, write: true },
  { method: 'post', path: 'personas/analyst/knowledgebases/notes/reembed', write: true },
  // USER.md from Settings (MindStone-Agent #140).
  { method: 'get', path: 'user', write: false },
  { method: 'patch', path: 'user', write: true },
  // The Agents page (MindStone-Agent #534); the id rule and the rest are in mindstoneAgentsProxy.spec.js.
  { method: 'get', path: 'agents', write: false },
  { method: 'get', path: 'agents/options', write: false },
  { method: 'post', path: 'agents', write: true },
  { method: 'patch', path: 'agents/research_bot', write: true },
  { method: 'delete', path: 'agents/research_bot', write: true },
];

/** What each caller should get from an allowlisted endpoint. */
function expectedStatus(caller, endpoint) {
  if (caller === 'none') {
    return 401;
  }
  if (
    caller === 'user' ||
    caller === 'adminOnly' ||
    caller === 'noAdminAccess' ||
    caller === 'tenant' ||
    // Every capability, but not the Admin role (#391, C-1): refused before the gateway.
    caller === 'userWithAdminCaps' ||
    caller === 'customRoleWithAdminCaps'
  ) {
    return 403;
  }
  if (caller === 'readOnly') {
    return endpoint.write ? 403 : 200;
  }
  return 200;
}

function gatewayAnswer(status, body, headers = {}) {
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () => body,
  };
}

describe('MindStone admin proxy', () => {
  let app;
  /**
   * One server for the requests below, bound to 127.0.0.1: supertest's own listen(0) per request binds "::", and
   * with another local process on the same port number a request could reach that one instead (405s, hang-ups).
   */
  let proxyServer;
  let savedAgent;
  let fetchMock;
  /** How much of the last request's body had been read when its answer was finished. */
  let bodyAtAnswer;
  /** The last request the app saw, and how many listeners of each kind it had before the router ran. */
  let lastRequest;
  let listenersBefore;
  const savedEnv = {};
  const ENV = {
    MINDSTONE_GATEWAY_URL: 'http://gateway.test:19790/v1',
    MINDSTONE_GATEWAY_TOKEN: 'service-token-synthetic',
    MINDSTONE_ADMIN_TOKEN: 'admin-token-synthetic',
  };

  beforeAll(async () => {
    for (const [key, value] of Object.entries(ENV)) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
    const router = require('../mindstone');
    app = express();
    // As the server mounts it: the app-wide parser and its limit, except for a document upload.
    app.use(router.exceptKbDocumentUpload(express.json({ limit: '3mb' })));
    app.use((req, res, next) => {
      // `complete` is true once the whole body has come off the socket; `parsed` once a parser set req.body.
      res.on('finish', () => {
        bodyAtAnswer = { complete: req.complete, parsed: req.body !== undefined };
      });
      lastRequest = req;
      listenersBefore = Object.fromEntries(
        ['data', 'end', 'aborted', 'close', 'error'].map((name) => [name, req.listenerCount(name)]),
      );
      const caller = req.get('x-test-caller');
      if (caller && CALLERS[caller]) {
        req.user = CALLERS[caller];
      }
      next();
    });
    app.use('/api/mindstone', router);
    // Node's global agent keeps sockets alive, so a request could go out on a socket the server had just closed after
    // an early answer (a refusal before the body arrived): a socket hang-up. Each request gets its own connection.
    savedAgent = http.globalAgent;
    http.globalAgent = new http.Agent({ keepAlive: false });
    await new Promise((resolve) => {
      proxyServer = app.listen(0, '127.0.0.1', resolve);
    });
  });

  afterAll(async () => {
    // The agent and the env are put back even if the server never listened (close() would throw).
    http.globalAgent = savedAgent;
    try {
      await new Promise((resolve) => proxyServer.close(resolve));
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  beforeEach(() => {
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => gatewayAnswer(200, '{"ok":true}', { etag: '"abc123"' }));
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  describe('deciding an approval (MindStone-Agent #786)', () => {
    const DECISIONS = [
      'approvals/0b5e7c1a-1111-4222-8333-444455556666/approve',
      'approvals/0b5e7c1a/reject',
    ];

    it.each(DECISIONS)(
      '%s asks mayDecideApprovals, the function the Teams Admin list uses, and a no is refused before the gateway',
      async (path) => {
        const deciders = require('~/server/services/MindStone/approvalDeciders');
        const spy = jest.spyOn(deciders, 'mayDecideApprovals').mockResolvedValue(false);
        try {
          const response = await call('manage', { method: 'post', path });
          expect(response.status).toBe(403);
          expect(response.body.error).toBe(
            'Deciding approvals is for Admins who can manage the configuration.',
          );
          expect(fetchMock).not.toHaveBeenCalled();
          expect(spy).toHaveBeenCalledTimes(1);
          expect(spy.mock.calls[0][0]).toMatchObject({ id: 'u-manage', role: 'ADMIN' });
          spy.mockResolvedValue(true);
          expect((await call('manage', { method: 'post', path })).status).toBe(200);
          expect(fetchMock).toHaveBeenCalledTimes(1);
        } finally {
          spy.mockRestore();
        }
      },
    );

    it('a check that fails is a 500, never a decision', async () => {
      const deciders = require('~/server/services/MindStone/approvalDeciders');
      const spy = jest
        .spyOn(deciders, 'mayDecideApprovals')
        .mockRejectedValue(new Error('db down'));
      try {
        const response = await call('manage', { method: 'post', path: DECISIONS[0] });
        expect(response.status).toBe(500);
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });

    it('reading approvals does not ask it', async () => {
      const deciders = require('~/server/services/MindStone/approvalDeciders');
      const spy = jest.spyOn(deciders, 'mayDecideApprovals');
      try {
        expect((await call('readOnly', { method: 'get', path: 'approvals' })).status).toBe(200);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });

  function call(caller, { method, path }) {
    const req = request(proxyServer)[method](`/api/mindstone/admin/${path}`);
    if (caller !== 'none') {
      req.set('x-test-caller', caller);
    }
    return method === 'get' ? req : req.send({ value: 1 });
  }

  describe('every allowlisted endpoint, for every caller', () => {
    const cases = [];
    for (const caller of Object.keys(CALLERS)) {
      for (const endpoint of ENDPOINTS) {
        cases.push([caller, endpoint.method.toUpperCase(), endpoint.path, endpoint]);
      }
    }
    it.each(cases)('%s: %s %s', async (caller, _method, _path, endpoint) => {
      const response = await call(caller, endpoint);
      const expected = expectedStatus(caller, endpoint);
      expect(response.status).toBe(expected);
      if (expected === 200) {
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } else {
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });
  });

  it('a read-only admin is refused any other method before the allowlist', async () => {
    for (const method of ['put', 'delete']) {
      const response = await call('readOnly', { method, path: 'config' });
      expect(response.status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an endpoint outside the allowlist is 404 and never reaches the gateway', async () => {
    const outside = [
      ['post', 'v1/chat/completions'],
      ['post', 'config/..%2F..%2Fv1'],
      ['post', 'secrets/../config'],
      // A secret name that can hold a slash would reach any gateway path.
      ['post', 'secrets/a/..%2F..%2Fv1%2Fchat%2Fcompletions'],
      ['post', 'secrets/a%2F..%2F..%2Fv1%2Fchat%2Fcompletions'],
      ['post', 'secrets/..'],
      ['post', 'secrets/.env'],
      ['post', 'secrets/'],
      // Anchored at both ends.
      ['get', 'statusx'],
      ['get', 'xstatus'],
      ['get', 'config/memory'],
      ['get', 'permissionsx'],
      ['patch', 'config/memory/extra'],
      ['patch', 'config/memory%2F..%2F..%2Fv1'],
      ['post', 'permissions/advanced/x'],
      ['post', 'secrets/telegram-token/x'],
      ['get', 'modelsx'],
      ['post', 'providers/ollama/x'],
      ['post', 'providers/Ollama'],
      ['post', 'providers/..%2F..%2Fv1'],
      ['get', 'providers/ollama'],
      ['post', 'providers/'],
      ['post', 'providers/..'],
      ['post', 'providers/%2E%2E'],
      ['post', 'providers/.ollama'],
      ['post', 'providers/-'],
      ['post', 'providers/ollama%00'],
      ['post', 'providers/ollama%0A'],
      ['post', 'providers/ol.lama'],
      ['post', 'x/providers/ollama'],
      // MCP servers: list, add, discover, allow, remove, exactly.
      ['get', 'mcp/servers'],
      ['get', 'mcp/servers/docs'],
      ['post', 'mcp'],
      ['post', 'mcp/servers'],
      ['post', 'mcp/servers/Docs'],
      ['post', 'mcp/servers/..%2F..%2Fv1'],
      ['post', 'mcp/servers/docs/discover/x'],
      ['post', 'mcp/servers/docs/tools/remove/x'],
      ['post', 'mcp/servers/docs/call'],
      ['delete', 'mcp/servers/docs/tools'],
      ['delete', 'mcp/servers/docs/tools/remove'],
      ['delete', 'mcp/servers/docs/discover'],
      ['delete', 'mcp'],
      ['put', 'mcp'],
      ['patch', 'mcp/servers/docs'],
      ['post', `mcp/servers/${'a'.repeat(33)}`],
      ['post', 'mcp/servers/-docs'],
      ['post', 'mcp/servers/do.cs'],
      ['post', 'mcp/servers/do_cs'],
      ['post', 'mcp/servers/docs/'],
      // Enterprise endpoints: register, test and remove, exactly.
      ['post', 'providers/enterprise/azure-openai/x'],
      ['post', 'providers/enterprise/..%2F..%2Fv1'],
      ['post', 'providers/enterprise/'],
      ['get', 'providers/enterprise/azure-openai'],
      ['post', 'providers/enterprise-azure/testx'],
      ['post', 'providers/enterprise-azure/test/x'],
      ['get', 'providers/enterprise-azure/test'],
      ['post', 'providers/-x/test'],
      ['post', 'providers/../test'],
      ['delete', 'providers/ollama'],
      ['delete', 'providers/enterprise-azure/x'],
      ['delete', 'providers/enterprise-'],
      ['delete', 'providers/enterprise-Azure'],
      ['delete', 'providers/enterprise'],
      ['get', 'x/models'],
      // Hosted-provider keys: GET the list; POST or DELETE one lowercase provider id, exactly.
      ['get', 'authx'],
      ['get', 'Auth'],
      ['get', 'auth/'],
      ['get', 'auth/anthropic'],
      ['get', 'x/auth'],
      ['post', 'auth'],
      ['post', 'auth/'],
      ['post', 'auth/Anthropic'],
      ['post', 'auth/anth.ropic'],
      ['post', 'auth/..'],
      ['post', 'auth/%2E%2E'],
      ['post', 'auth/anthropic/x'],
      ['post', 'x/auth/anthropic'],
      ['post', `auth/${'a'.repeat(41)}`],
      ['patch', 'auth/anthropic'],
      ['delete', 'auth'],
      ['delete', 'auth/'],
      ['delete', 'auth/Anthropic'],
      ['delete', 'auth/anth.ropic'],
      ['delete', 'auth/..'],
      ['delete', 'auth/%2E%2E'],
      ['delete', 'auth/anthropic/x'],
      ['delete', 'x/auth/anthropic'],
      ['delete', 'auth/anthropic%2Fx'],
      ['delete', `auth/${'a'.repeat(41)}`],
      // Restart: POST only, exactly.
      ['get', 'restart'],
      ['post', 'restartx'],
      ['post', 'restart/now'],
      ['post', 'x/restart'],
      ['delete', 'restart'],
      // Release checks: GET updates and POST updates/check only.
      ['post', 'updates'],
      ['get', 'updates/check'],
      ['get', 'updates/'],
      ['get', 'updatesx'],
      ['post', 'updates/check/now'],
      ['post', 'x/updates/check'],
      ['delete', 'updates'],
      // An update: POST updates/apply and DELETE updates/request only, exactly.
      ['get', 'updates/apply'],
      ['delete', 'updates/apply'],
      ['post', 'updates/request'],
      ['get', 'updates/request'],
      ['post', 'updates/applyx'],
      ['delete', 'updates/request/x'],
      // The price table: GET and PUT usage/prices only; no other usage route through the admin proxy.
      ['post', 'usage/prices'],
      ['patch', 'usage/prices'],
      ['delete', 'usage/prices'],
      ['get', 'usage/summary'],
      ['put', 'usage/prices/x'],
      // Shell tools: GET and PUT tools/shell only.
      ['post', 'tools/shell'],
      ['patch', 'tools/shell'],
      ['delete', 'tools/shell'],
      ['put', 'tools/shellx'],
      ['put', 'tools/shell/x'],
      ['get', 'tools'],
      // Microsoft Teams (MindStone-Agent #405): POST connectors/teams/test only; no other connector route.
      ['get', 'connectors/teams/test'],
      ['post', 'connectors/telegram/test'],
      ['post', 'connectors/teams'],
      ['post', 'connectors/teams/testx'],
      ['post', 'connectors/teams/test/x'],
      ['get', 'connectors'],
      // Diagnostics: GET doctor and logs only.
      ['get', 'doctorx'],
      ['get', 'doctor/x'],
      ['get', 'logs/'],
      ['get', 'logs/x'],
      ['get', 'x/logs'],
      ['get', 'x/doctor'],
      ['post', 'doctor'],
      ['post', 'logs'],
      ['patch', 'logs'],
      // Approvals: lowercase ids of 8 to 36 characters, approve or reject, nothing else.
      ['get', 'approvalsx'],
      ['get', 'approvals/'],
      ['get', 'approvals/0b5e7c1'],
      ['get', 'approvals/0B5E7C1A'],
      ['get', 'approvals/0b5e7c1a-1111-4222-8333-4444555566667'],
      ['get', 'approvals/0b5e7c1a/approve'],
      ['get', 'approvals/..%2Fconfig'],
      ['get', 'approvals/0b5e7c1a%2F..'],
      ['post', 'approvals'],
      ['post', 'approvals/0b5e7c1a'],
      ['post', 'approvals/0b5e7c1a/approvex'],
      ['post', 'approvals/0b5e7c1a/delete'],
      ['post', 'approvals/0b5e7c1a/approve/x'],
      ['post', 'approvals/0b5e7c1g/approve'],
      ['post', 'approvals/0B5E7C1A/approve'],
      ['post', 'approvals/0b5e.7c1a/approve'],
      ['post', 'x/approvals/0b5e7c1a/approve'],
      ['patch', 'approvals/0b5e7c1a/approve'],
      // Stored secrets: list, and delete one by a plain name.
      ['get', 'secretsx'],
      ['get', 'secrets/'],
      ['get', 'secrets/telegram-token'],
      ['get', 'x/secrets'],
      ['delete', 'secrets'],
      ['delete', 'secrets/'],
      ['delete', 'secrets/..'],
      ['delete', 'secrets/.env'],
      ['delete', 'secrets/..%2Fconfig.json'],
      ['delete', 'secrets/a%2F..%2F..%2Fconfig.json'],
      ['delete', 'secrets/a/b'],
      ['delete', 'x/secrets/a'],
      ['delete', `secrets/${'a'.repeat(65)}`],
      ['delete', 'config/memory'],
      ['delete', 'permissions/advanced'],
      ['patch', 'config/mem.ory'],
      // Skills: lowercase ids of up to 64 characters; list, show, draft, discard, install.
      ['get', 'skillsx'],
      ['get', 'skills/'],
      ['get', 'skills/Weekly-Report'],
      ['get', 'skills/-weekly'],
      ['get', 'skills/weekly_report'],
      ['get', 'skills/weekly.report'],
      ['get', `skills/${'a'.repeat(65)}`],
      ['get', 'skills/..%2Fconfig'],
      ['get', 'skills/a%2F..%2F..%2Fconfig'],
      ['get', 'skills/weekly-report/install'],
      ['get', 'skills/drafts/weekly-report'],
      ['get', 'x/skills'],
      ['post', 'skills'],
      ['post', 'skills/weekly-report'],
      ['post', 'skills/drafts/weekly-report'],
      ['post', 'skills/drafts/x/install'],
      ['post', 'skills/weekly-report/install/x'],
      ['post', 'skills/Weekly/install'],
      ['post', 'skills/..%2Fconfig/install'],
      ['post', 'skills/weekly-report/installx'],
      // Disable and enable (#287): POST only, one skill id, nothing after.
      ['get', 'skills/weekly-report/disable'],
      ['delete', 'skills/weekly-report/enable'],
      ['post', 'skills/weekly-report/disablex'],
      ['post', 'skills/weekly-report/enable/x'],
      ['post', 'skills/Weekly/disable'],
      ['post', 'skills/..%2Fconfig/enable'],
      ['post', `skills/${'a'.repeat(65)}/disable`],
      ['post', 'skills/drafts/x/disable'],
      // The skills note (#462): GET the note, POST trim or keep, nothing else.
      ['post', 'skill-defaults'],
      ['get', 'skill-defaults/trim'],
      ['delete', 'skill-defaults/keep'],
      ['post', 'skill-defaults/trimx'],
      ['post', 'skill-defaults/trim/x'],
      ['post', 'skill-defaults/other'],
      ['post', 'skill-defaults%2Ftrim'],
      ['patch', 'skills/drafts'],
      ['patch', 'skills/weekly-report'],
      ['delete', 'skills'],
      ['delete', 'skills/'],
      ['delete', 'skills/drafts/'],
      // Uninstall (#117): DELETE on one lowercase skill id, exactly. "drafts" alone is not one.
      ['delete', 'skills/drafts'],
      ['delete', 'skills/Weekly-Report'],
      ['delete', 'skills/-weekly'],
      ['delete', 'skills/weekly_report'],
      ['delete', 'skills/weekly.report'],
      ['delete', 'skills/.hidden'],
      ['delete', 'skills/%2E%2E'],
      ['delete', 'skills/..%2Fconfig'],
      ['delete', 'skills/a%2F..%2F..%2Fconfig'],
      ['delete', 'skills/weekly-report%2Finstall'],
      ['delete', 'skills/weekly-report%00'],
      ['delete', 'skills/weekly-report%0A'],
      ['delete', 'skills/weekly-report/'],
      ['delete', 'skills/weekly-report/x'],
      ['delete', `skills/${'a'.repeat(65)}`],
      ['delete', 'skillsx/weekly-report'],
      ['delete', 'x/skills/weekly-report'],
      ['delete', 'v1/skills/weekly-report'],
      ['put', 'skills/weekly-report'],
      ['delete', 'skills/drafts/..'],
      ['delete', 'skills/drafts/a%2F..%2F..%2Fconfig'],
      ['delete', 'skills/drafts/a/b'],
      ['delete', `skills/drafts/${'a'.repeat(65)}`],
      ['delete', 'skills/weekly-report/install'],
      // Anchored at the start too: a prefix never reaches a skill route.
      ['get', 'x/skills/a'],
      ['post', 'x/skills/drafts'],
      ['delete', 'x/skills/drafts/a'],
      ['post', 'x/skills/a/install'],
      ['get', '..%2Fv1%2Fskills/a'],
      ['post', '..%2Fv1%2Fskills/a/install'],
      ['delete', 'v1/skills/drafts/a'],
      // Guided setup (MindStone-Agent #102): POST onboarding/complete, memory/check and memory/pull only.
      ['get', 'onboarding/complete'],
      ['delete', 'onboarding/complete'],
      ['post', 'onboarding'],
      ['post', 'onboarding/completex'],
      ['post', 'onboarding/complete/x'],
      ['post', 'x/onboarding/complete'],
      ['get', 'memory/check'],
      ['patch', 'memory/check'],
      ['post', 'memory'],
      ['post', 'memory/checkx'],
      ['post', 'memory/check/x'],
      ['post', 'memory/check%2F..%2F..%2Fv1'],
      ['post', 'x/memory/check'],
      ['get', 'memory/pull'],
      ['delete', 'memory/pull'],
      ['post', 'memory/pullx'],
      ['post', 'memory/pull/x'],
      ['post', 'x/memory/pull'],
      ['post', 'memory/models/pull'],
      // A memory's weights (#188): GET only, no trailing slash, no path after it.
      ['post', 'memory/weights?id=memory%3Amemory%2Fa.md'],
      ['delete', 'memory/weights?id=memory%3Amemory%2Fa.md'],
      ['patch', 'memory/weights'],
      ['get', 'memory/weights/'],
      ['get', 'memory/weights/?id=memory%3Amemory%2Fa.md'],
      ['get', 'memory/weightsx'],
      ['get', 'memory/weights/memory%3Amemory%2Fa.md'],
      ['get', 'x/memory/weights'],
      // Learned memories (#317): GET the list; POST undo on one learned-memory id, exactly.
      ['post', 'memory/learned'],
      ['delete', 'memory/learned'],
      ['get', 'memory/learnedx'],
      ['get', 'memory/learned/'],
      ['get', 'memory/learned/20261205T140233123Z-1a2b3c4d'],
      ['get', 'memory/learned/20261205T140233123Z-1a2b3c4d/undo'],
      ['delete', 'memory/learned/20261205T140233123Z-1a2b3c4d'],
      ['delete', 'memory/learned/20261205T140233123Z-1a2b3c4d/undo'],
      ['patch', 'memory/learned/20261205T140233123Z-1a2b3c4d/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d/undox'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d/undo/x'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d/'],
      ['post', 'x/memory/learned/20261205T140233123Z-1a2b3c4d/undo'],
      ['post', 'memory/learned/../config/undo'],
      ['post', 'memory/learned/..%2F..%2Fconfig/undo'],
      ['post', 'memory/learned/%2E%2E/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d%2F..%2F..%2Fv1/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d%2Fundo'],
      ['post', 'memory/learned/a%2F..%2F..%2Fconfig/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d%00/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d%0A/undo'],
      ['post', 'memory/learned/2026/12/20261205T140233123Z-1a2b3c4d/undo'],
      // Not the gateway's id shape: uppercase hex, a short or long part, no Z, a seconds-only time.
      ['post', 'memory/learned/20261205T140233123Z-1A2B3C4D/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d5/undo'],
      ['post', 'memory/learned/20261205T140233123-1a2b3c4d/undo'],
      ['post', 'memory/learned/20261205T140233Z-1a2b3c4d/undo'],
      ['post', 'memory/learned/2026125T140233123Z-1a2b3c4d/undo'],
      ['post', 'memory/learned/20261205t140233123z-1a2b3c4d/undo'],
      ['post', 'memory/learned/x20261205T140233123Z-1a2b3c4d/undo'],
      ['post', 'memory/learned/20261205T140233123Z-1a2b3c4d.md/undo'],
      ['post', 'memory/learned/.undone/undo'],
      // Personas (#105, #125): no delete, no path tricks, no other methods.
      ['get', 'personas/'],
      ['get', 'personasx'],
      ['get', 'x/personas'],
      ['delete', 'personas'],
      ['patch', 'personas'],
      ['delete', 'personas/x'],
      ['post', 'personas/x'],
      ['get', 'personas/..'],
      ['get', 'personas/.hidden'],
      ['patch', 'personas/..'],
      ['get', 'personas%2F..%2Fconfig'],
      ['get', 'personas/a%2F..%2F..%2Fconfig'],
      ['get', `personas/${'a'.repeat(129)}`],
      ['delete', 'workflows/triage'],
      ['post', 'workflows/triage'],
      ['get', 'workflows/Triage'],
      ['get', 'workflows/..'],
      ['post', 'knowledgebases'],
      ['get', 'knowledgebases/g1'],
      ['get', 'knowledgebases/g1/reembed'],
      ['post', 'knowledgebases/.hidden/reembed'],
      ['post', 'knowledgebases/%2Ehidden/reembed'],
      ['post', 'knowledgebases/a%2Fb/reembed'],
      ['post', 'knowledgebases/..%2Fpersonas/reembed'],
      ['post', 'knowledgebases/%2E%2E/reembed'],
      // Past the length a folder name can have (MindStone-Agent #166).
      ['post', `knowledgebases/${'a'.repeat(1025)}/reembed`],
      ['post', 'knowledgebases/g1/reembed/x'],
      ['patch', 'personas/analyst/knowledgebases'],
      ['post', 'personas/analyst/knowledgebases/Notes/sources'],
      ['post', 'personas/analyst/knowledgebases/../sources'],
      ['post', 'personas/analyst/knowledgebases/notes/sources/x'],
      ['get', 'personas/analyst/knowledgebases/notes/ingest'],
      ['delete', 'personas/analyst/knowledgebases/notes'],
      ['post', 'personas/analyst/knowledgebases/notes/sources%2F..%2F..'],
      // USER.md (#140): read and replace only, at exactly that path.
      ['post', 'user'],
      ['delete', 'user'],
      ['get', 'user/x'],
      ['patch', 'users'],
      ['get', 'user%2F..%2Fconfig'],
    ];
    for (const [method, path] of outside) {
      const response = await call('manage', { method, path });
      expect([path, response.status]).toEqual([path, 404]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('a knowledge-base document upload and its larger body (#279)', () => {
    const SOURCES = '/api/mindstone/admin/personas/analyst/knowledgebases/notes/sources';
    const MIB = 1024 * 1024;
    const document = (bytes) => ({
      kind: 'document',
      title: 'handbook.md',
      content: 'a'.repeat(bytes),
    });

    // One listening server on 127.0.0.1 for these: a refusal is answered before the body has all
    // arrived, and a server that closes on its first answer resets the upload under the client.
    let server;
    beforeAll(
      () =>
        new Promise((resolve) => {
          server = app.listen(0, '127.0.0.1', resolve);
        }),
    );
    const agent = new http.Agent({ keepAlive: true });
    afterAll(() => {
      agent.destroy();
      return new Promise((resolve) => server.close(resolve));
    });

    /**
     * A POST the way a browser sends it: on a kept-alive connection, so an answer that comes before
     * the whole body has arrived (401, 403, 413) is read while the server discards the rest.
     */
    function post(path, caller, body) {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: server.address().port,
            path,
            method: 'POST',
            agent,
            headers: {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(text),
              ...(caller === 'none' ? {} : { 'x-test-caller': caller }),
            },
          },
          (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
              const answer = Buffer.concat(chunks).toString('utf8');
              let json;
              try {
                json = JSON.parse(answer);
              } catch {
                json = undefined;
              }
              resolve({ status: res.statusCode, body: json });
            });
          },
        );
        req.on('error', reject);
        req.end(text);
      });
    }

    // Removing a document: DELETE only, on the gateway's own id shape, exactly.
    it.each([
      ['delete', 'personas/analyst/knowledgebases/notes/sources'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/notes'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/notes.md'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789a'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789abc'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9a-0123456789ab'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0K3J5X9AB-0123456789ab'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789AB'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ag'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/xdoc-0k3j5x9ab-0123456789ab'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab.md'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab/x'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab/'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab%0A'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab%00'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/..'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/%2E%2E'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/..%2F..%2Fconfig'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab%2F..'],
      ['delete', 'personas/analyst/knowledgebases/notes/sources/..%2Fdoc-0k3j5x9ab-0123456789ab'],
      ['delete', 'personas/analyst/knowledgebases/Notes/sources/doc-0k3j5x9ab-0123456789ab'],
      ['delete', 'personas/an%2Fyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab'],
      ['delete', 'personas/analyst/knowledgebases/notes/ingest/doc-0k3j5x9ab-0123456789ab'],
      ['delete', 'knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab'],
      ['delete', 'x/personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab'],
      ['delete', 'personas/analyst/knowledgebases/notes'],
      ['delete', 'personas/analyst'],
      ['get', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab'],
      ['post', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab'],
      ['patch', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab'],
      ['put', 'personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab'],
    ])('refuses %s %s without asking the gateway', async (method, path) => {
      const response = await call('manage', { method, path });
      expect(response.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('removes a document with a DELETE to the same path on the gateway', async () => {
      const response = await request(server)
        .delete(`${SOURCES}/doc-0k3j5x9ab-0123456789ab`)
        .set('x-test-caller', 'manage');
      expect(response.status).toBe(200);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        'http://gateway.test:19790/admin/personas/analyst/knowledgebases/notes/sources/doc-0k3j5x9ab-0123456789ab',
      );
      expect(init.method).toBe('DELETE');
    });

    it('forwards a body of about 6 MiB intact', async () => {
      const body = document(6 * MIB);
      const response = await post(SOURCES, 'manage', body);
      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        'http://gateway.test:19790/admin/personas/analyst/knowledgebases/notes/sources',
      );
      expect(init.body.length).toBe(Buffer.byteLength(JSON.stringify(body)));
      expect(Buffer.from(JSON.stringify(body)).equals(init.body)).toBe(true);
    });

    it('takes its limit from the one constant, the gateway request limit', () => {
      expect(require('../mindstone').KB_DOCUMENT_BODY_BYTES).toBe(12582912);
    });

    it('refuses a body over the limit with a JSON error, and never calls the gateway', async () => {
      const response = await post(SOURCES, 'manage', document(12 * MIB));
      expect(response.status).toBe(413);
      expect(response.body).toEqual({
        ok: false,
        error:
          'This file is too large to send in one request. Files with many special characters take more room.',
        code: 'request_too_large',
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('answers a body that is not JSON with fixed words, never the body', async () => {
      const response = await post(
        SOURCES,
        'manage',
        '{"kind":"document","title":"<script>x</script>"',
      );
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        ok: false,
        error: 'the request body is not valid JSON',
        code: 'invalid_json',
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['none', 401],
      ['user', 403],
      ['adminOnly', 403],
      ['readOnly', 403],
      ['noAdminAccess', 403],
      ['tenant', 403],
    ])(
      'refuses a large body from the caller "%s" with %i, without reading it',
      async (caller, status) => {
        bodyAtAnswer = undefined;
        const response = await post(SOURCES, caller, document(6 * MIB));
        // Refused on who is asking, before the body was read: none of it parsed, most of it not yet arrived.
        expect([response.status, bodyAtAnswer]).toEqual([
          status,
          { complete: false, parsed: false },
        ]);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it('reads a large body from an admin who may change the config', async () => {
      // The same record does show a body that was read.
      bodyAtAnswer = undefined;
      const accepted = await post(SOURCES, 'manage', document(6 * MIB));
      expect([accepted.status, bodyAtAnswer]).toEqual([200, { complete: true, parsed: true }]);
    });

    it('keeps the app-wide limit on every other route, and on other spellings of this one', async () => {
      const others = [
        'personas/analyst/knowledgebases/notes/ingest',
        'personas/analyst/knowledgebases',
        'secrets/telegram-token',
        // Reaches the same rule decoded, but the larger limit is for the exact path only.
        'personas/analyst/knowledgebases/notes/%73ources',
        'personas/analyst/knowledgebases/notes/sources/',
      ];
      for (const path of others) {
        const response = await post(`/api/mindstone/admin/${path}`, 'manage', document(4 * MIB));
        expect([path, response.status]).toEqual([path, 413]);
      }
      const small = await post(
        '/api/mindstone/admin/personas/analyst/knowledgebases/notes/%73ources',
        'manage',
        document(1024),
      );
      expect(small.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('a skill draft with files and its larger body (MindStone-Agent #403)', () => {
    const DRAFTS = '/api/mindstone/admin/skills/drafts';
    const MIB = 1024 * 1024;
    const LIMIT = 12 * MIB;
    /** A draft whose one file is `bytes` long once in base64 (the gateway decodes and checks it). */
    const draft = (bytes) => ({
      id: 'receipts',
      label: 'Receipts',
      description: 'Checks receipts',
      instructions: '# Receipts',
      files: [{ path: 'references/big.md', contentBase64: 'QUJD'.repeat(Math.ceil(bytes / 4)) }],
    });

    let server;
    beforeAll(
      () =>
        new Promise((resolve) => {
          server = app.listen(0, '127.0.0.1', resolve);
        }),
    );
    // Kept alive, as a browser sends it: an answer that comes before the whole body has gone (401, 403,
    // 413) is read while the proxy drops the rest.
    const agent = new http.Agent({ keepAlive: true });
    afterAll(() => {
      agent.destroy();
      return new Promise((resolve) => server.close(resolve));
    });

    /**
     * A POST to the proxy. `chunked` sends no length, so only the running count can stop the read;
     * `bytes` sends that many bytes of the given text; an answer before the whole body went is kept.
     */
    function post(path, caller, body, { chunked = false, bytes } = {}) {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      const payload = bytes === undefined ? Buffer.from(text) : Buffer.alloc(bytes, 'a');
      return new Promise((resolve, reject) => {
        let answered;
        const req = http.request(
          {
            host: '127.0.0.1',
            port: server.address().port,
            path,
            method: 'POST',
            agent,
            headers: {
              'content-type': 'application/json',
              ...(chunked ? {} : { 'content-length': payload.length }),
              ...(caller === 'none' ? {} : { 'x-test-caller': caller }),
            },
          },
          (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
              let json;
              try {
                json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              } catch {
                json = undefined;
              }
              answered = { status: res.statusCode, body: json };
              resolve(answered);
            });
          },
        );
        // A refused upload can be cut off under the sender once the answer is out.
        req.on('error', (error) => (answered ? resolve(answered) : reject(error)));
        if (chunked) {
          for (let at = 0; at < payload.length; at += 256 * 1024) {
            req.write(payload.subarray(at, at + 256 * 1024));
          }
          req.end();
        } else {
          req.end(payload);
        }
      });
    }

    const until = async (check, ms = 3000) => {
      const started = Date.now();
      while (!check()) {
        if (Date.now() - started > ms) {
          throw new Error('timed out waiting');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    /** How the last request's draft read went (the reader keeps it on that request's res.locals). */
    const draftRead = () => lastRequest?.res?.locals?.skillDraftRead;
    /** This reader's listeners are gone from the request: none more than before the router ran. */
    const listenersReleased = () =>
      ['data', 'aborted', 'close', 'error'].every(
        (name) => lastRequest.listenerCount(name) <= listenersBefore[name],
      );

    it('takes its limit from the one constant, the gateway request limit', () => {
      expect(require('../mindstone').SKILL_DRAFT_BODY_BYTES).toBe(12582912);
    });

    it('forwards a draft with about 6 MiB of files intact (S1)', async () => {
      const body = draft(6 * MIB);
      const response = await post(DRAFTS, 'manage', body);
      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://gateway.test:19790/admin/skills/drafts');
      expect(init.method).toBe('POST');
      expect(Buffer.from(JSON.stringify(body)).equals(init.body)).toBe(true);
    });

    it('forwards a small draft read by the same reader, and its answer', async () => {
      const response = await post(DRAFTS, 'manage', draft(16));
      expect(response.status).toBe(200);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).files[0].path).toBe('references/big.md');
      expect(draftRead().outcome).toBe('read');
    });

    it('refuses a declared length over the limit at once, reading none of it (S2)', async () => {
      bodyAtAnswer = undefined;
      const response = await post(DRAFTS, 'manage', '', { bytes: LIMIT + 1 });
      expect(response.status).toBe(413);
      expect(response.body).toEqual({
        ok: false,
        error:
          'This skill is too large to send: a draft with files is at most 12 MiB as JSON (its files at most 8 MiB).',
        code: 'request_too_large',
      });
      expect(bodyAtAnswer).toEqual({ complete: false, parsed: false });
      expect(draftRead().maxHeld).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('stops a body sent without a length at 12 MiB + 1 byte, holding no more than the cap and one chunk (S2b)', async () => {
      const response = await post(DRAFTS, 'manage', '', { bytes: LIMIT + 1, chunked: true });
      expect(response.status).toBe(413);
      expect(response.body.code).toBe('request_too_large');
      const reads = draftRead();
      expect(reads.outcome).toBe('too_large');
      // The count ran up to the cap: it stopped there, not at a declared length.
      expect(reads.maxHeld).toBeGreaterThan(LIMIT);
      expect(reads.maxHeld).toBeLessThanOrEqual(LIMIT + 256 * 1024);
      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(listenersReleased()).toBe(true);
    });

    it('drops a body whose sender goes away part-way: no gateway request and no error (S2c)', async () => {
      const unhandled = [];
      const onError = (error) => unhandled.push(error);
      process.on('unhandledRejection', onError);
      process.on('uncaughtException', onError);
      try {
        lastRequest = undefined;
        await new Promise((resolve) => {
          const req = http.request({
            host: '127.0.0.1',
            port: server.address().port,
            path: DRAFTS,
            method: 'POST',
            agent: false,
            headers: {
              'content-type': 'application/json',
              'content-length': 8 * MIB,
              'x-test-caller': 'manage',
            },
          });
          req.on('error', () => resolve());
          req.write(Buffer.alloc(MIB, 'a'), () => {
            // Part of the body has gone: wait until the proxy is reading it, then go away.
            until(() => (draftRead()?.maxHeld ?? 0) > 0).then(() => {
              req.destroy();
              resolve();
            });
          });
        });
        await until(() => draftRead()?.outcome === 'gone');
        // A moment for anything that would come after: a forward, an error.
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(listenersReleased()).toBe(true);
        expect(unhandled).toEqual([]);
      } finally {
        process.removeListener('unhandledRejection', onError);
        process.removeListener('uncaughtException', onError);
      }
    });

    it.each([
      ['none', 401],
      ['user', 403],
      ['adminOnly', 403],
      ['readOnly', 403],
      ['noAdminAccess', 403],
      ['tenant', 403],
      ['userWithAdminCaps', 403],
      ['customRoleWithAdminCaps', 403],
    ])(
      'refuses a large draft from the caller "%s" with %i, without reading it (S3)',
      async (caller, status) => {
        bodyAtAnswer = undefined;
        const response = await post(DRAFTS, caller, draft(6 * MIB));
        expect([response.status, bodyAtAnswer]).toEqual([
          status,
          { complete: false, parsed: false },
        ]);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("passes the gateway's file refusal through as it came (S4)", async () => {
      const refusal = {
        ok: false,
        error: 'the path "a/-rf" has a part that isn\'t allowed',
        code: 'invalid_files',
        path: 'a/-rf',
      };
      fetchMock.mockImplementationOnce(async () => gatewayAnswer(400, JSON.stringify(refusal)));
      const response = await post(DRAFTS, 'manage', draft(16));
      expect([response.status, response.body]).toEqual([400, refusal]);
    });

    it("passes the gateway's 403 on install through as it came (S4)", async () => {
      const refusal = {
        ok: false,
        error: 'installing a skill needs the advanced-settings permission',
      };
      fetchMock.mockImplementationOnce(async () => gatewayAnswer(403, JSON.stringify(refusal)));
      const response = await request(proxyServer)
        .post('/api/mindstone/admin/skills/receipts/install')
        .set('x-test-caller', 'manage')
        .send({});
      expect([response.status, response.body]).toEqual([403, refusal]);
    });

    it('keeps the app-wide limit on other spellings of the path (S5)', async () => {
      for (const path of [
        'skills/%64rafts',
        'skills/drafts/',
        'Skills/drafts',
        'skills/drafts/x',
      ]) {
        const response = await post(`/api/mindstone/admin/${path}`, 'manage', draft(4 * MIB));
        expect([path, response.status]).toEqual([path, 413]);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("writes nothing to the Console's disk while it carries a draft (S6)", async () => {
      const fs = require('fs');
      const spies = [
        jest.spyOn(fs, 'writeFile'),
        jest.spyOn(fs, 'writeFileSync'),
        jest.spyOn(fs, 'appendFile'),
        jest.spyOn(fs, 'appendFileSync'),
        jest.spyOn(fs, 'createWriteStream'),
        jest.spyOn(fs, 'mkdir'),
        jest.spyOn(fs, 'mkdirSync'),
        jest.spyOn(fs, 'openSync'),
        jest.spyOn(fs.promises, 'writeFile'),
        jest.spyOn(fs.promises, 'mkdir'),
        jest.spyOn(fs.promises, 'open'),
      ];
      try {
        const response = await post(DRAFTS, 'manage', draft(2 * MIB));
        expect(response.status).toBe(200);
        for (const spy of spies) {
          expect(spy).not.toHaveBeenCalled();
        }
      } finally {
        for (const spy of spies) {
          spy.mockRestore();
        }
      }
    });

    it('answers a body that is not JSON with fixed words, never the body', async () => {
      const response = await post(DRAFTS, 'manage', '{"id":"<script>x</script>"');
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        ok: false,
        error: 'the request body is not valid JSON',
        code: 'invalid_json',
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('the reader on its own, for each way a sender can go away (S2c)', () => {
      const { EventEmitter } = require('events');
      /** A request as the reader sees one: a POST to skills/drafts, its body still arriving. */
      function arriving() {
        const req = new EventEmitter();
        Object.assign(req, {
          method: 'POST',
          params: { path: ['skills', 'drafts'] },
          headers: {},
          complete: false,
          body: undefined,
          resume: jest.fn(),
          destroy: jest.fn(),
        });
        const res = {
          status: jest.fn(() => res),
          json: jest.fn(() => res),
          set: jest.fn(() => res),
          locals: {},
        };
        const next = jest.fn();
        require('../mindstone').readSkillDraft(req, res, next);
        return { req, res, next };
      }
      const counts = (req) =>
        ['data', 'end', 'aborted', 'close', 'error'].map((name) => req.listenerCount(name));

      it.each([
        ['aborted', (req) => req.emit('aborted')],
        ['close before the end', (req) => req.emit('close')],
        ['an error', (req) => req.emit('error', new Error('aborted'))],
      ])(
        'drops what arrived on %s: nothing forwarded, nothing answered, listeners gone',
        (_name, goAway) => {
          const { req, res, next } = arriving();
          req.emit('data', Buffer.from('{"id":"receipts","files":['));
          goAway(req);
          expect(res.locals.skillDraftRead.outcome).toBe('gone');
          // A late end after the sender went is ignored.
          req.emit('end');
          expect(next).not.toHaveBeenCalled();
          expect(res.status).not.toHaveBeenCalled();
          expect(counts(req)).toEqual([0, 0, 0, 0, 0]);
        },
      );

      it('reads a body that had all arrived when close came before its end', () => {
        const { req, next } = arriving();
        req.emit('data', Buffer.from('{"id":"receipts"}'));
        // Every byte came off the socket; the end is still to be read.
        req.complete = true;
        req.emit('close');
        req.emit('end');
        expect(next).toHaveBeenCalledTimes(1);
        expect(req.body).toEqual({ id: 'receipts' });
      });

      it('reads a whole body, and a close after its end changes nothing', () => {
        const { req, next } = arriving();
        req.emit('data', Buffer.from('{"id":"receipts"}'));
        req.complete = true;
        req.emit('end');
        req.emit('close');
        expect(next).toHaveBeenCalledTimes(1);
        expect(req.body).toEqual({ id: 'receipts' });
        expect(counts(req)).toEqual([0, 0, 0, 0, 0]);
      });
    });

    it('drops keys that start with $ or hold a dot, as the app-wide sanitizer does', async () => {
      const response = await post(DRAFTS, 'manage', {
        ...draft(16),
        $where: 'x',
        'a.b': 'y',
      });
      expect(response.status).toBe(200);
      const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(Object.keys(sent).sort()).toEqual(
        ['description', 'files', 'id', 'instructions', 'label'].sort(),
      );
    });
  });

  describe("the agent's own documents, the Documents page (#279)", () => {
    const SOURCES = '/api/mindstone/admin/knowledgebases/documents/sources';
    const DOC = 'doc-0k3j5x9ab-0123456789ab';
    const MIB = 1024 * 1024;
    const document = (bytes) => ({
      kind: 'document',
      title: 'handbook.md',
      content: 'a'.repeat(bytes),
    });

    // A listening server, as for a persona's upload above: a refusal comes before the body has all arrived.
    let server;
    beforeAll(
      () =>
        new Promise((resolve) => {
          server = app.listen(0, '127.0.0.1', resolve);
        }),
    );
    const agent = new http.Agent({ keepAlive: true });
    afterAll(() => {
      agent.destroy();
      return new Promise((resolve) => server.close(resolve));
    });

    function post(path, caller, body) {
      const text = JSON.stringify(body);
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: server.address().port,
            path,
            method: 'POST',
            agent,
            headers: {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(text),
              ...(caller === 'none' ? {} : { 'x-test-caller': caller }),
            },
          },
          (res) => {
            res.on('data', () => undefined);
            res.on('end', () => resolve({ status: res.statusCode }));
          },
        );
        req.on('error', reject);
        req.end(text);
      });
    }

    // Only the one knowledge base, by its literal id, in these three forms.
    it.each([
      // Another id.
      ['get', 'knowledgebases/other/sources'],
      ['post', 'knowledgebases/other/sources'],
      ['delete', `knowledgebases/other/sources/${DOC}`],
      ['get', 'knowledgebases/Documents/sources'],
      ['get', 'knowledgebases/documents2/sources'],
      ['get', 'knowledgebases/xdocuments/sources'],
      ['get', 'knowledgebases/documents.md/sources'],
      ['get', 'knowledgebases/sources'],
      ['get', 'knowledgebases//sources'],
      // Traversal, plain and encoded.
      ['get', 'knowledgebases/../sources'],
      ['get', 'knowledgebases/%2E%2E/sources'],
      ['get', 'knowledgebases/documents/../sources'],
      ['get', 'knowledgebases/documents%2F..%2Fother/sources'],
      ['get', 'knowledgebases/documents/sources%2F..%2F..%2Fconfig'],
      ['post', 'knowledgebases/documents/sources%2F..'],
      ['get', 'knowledgebases/documents/sources%00'],
      ['get', 'knowledgebases/documents/sources%0A'],
      ['delete', 'knowledgebases/documents/sources/..'],
      ['delete', 'knowledgebases/documents/sources/%2E%2E'],
      ['delete', 'knowledgebases/documents/sources/..%2F..%2Fconfig'],
      ['delete', `knowledgebases/documents/sources/${DOC}%2F..`],
      ['delete', `knowledgebases/documents/sources/..%2F${DOC}`],
      // Extra segments, before and after.
      ['get', 'knowledgebases/documents'],
      ['get', 'knowledgebases/documents/sources/x'],
      ['get', `knowledgebases/documents/sources/${DOC}`],
      ['post', 'knowledgebases/documents/sources/x'],
      ['post', `knowledgebases/documents/sources/${DOC}`],
      ['get', 'x/knowledgebases/documents/sources'],
      ['get', 'personas/knowledgebases/documents/sources'],
      ['delete', `knowledgebases/documents/sources/${DOC}/x`],
      ['delete', `x/knowledgebases/documents/sources/${DOC}`],
      // Other methods.
      ['put', 'knowledgebases/documents/sources'],
      ['patch', 'knowledgebases/documents/sources'],
      ['delete', 'knowledgebases/documents/sources'],
      ['delete', 'knowledgebases/documents'],
      ['put', `knowledgebases/documents/sources/${DOC}`],
      ['patch', `knowledgebases/documents/sources/${DOC}`],
      ['get', 'knowledgebases/documents/reembed'],
      ['post', 'knowledgebases/documents/ingest'],
      // A document id in any other shape.
      ['delete', 'knowledgebases/documents/sources/notes'],
      ['delete', 'knowledgebases/documents/sources/notes.md'],
      ['delete', 'knowledgebases/documents/sources/doc-0k3j5x9ab-0123456789a'],
      ['delete', 'knowledgebases/documents/sources/doc-0k3j5x9ab-0123456789abc'],
      ['delete', 'knowledgebases/documents/sources/doc-0k3j5x9a-0123456789ab'],
      ['delete', 'knowledgebases/documents/sources/doc-0K3J5X9AB-0123456789ab'],
      ['delete', 'knowledgebases/documents/sources/doc-0k3j5x9ab-0123456789ag'],
      ['delete', `knowledgebases/documents/sources/x${DOC}`],
      ['delete', `knowledgebases/documents/sources/${DOC}.md`],
      ['delete', `knowledgebases/documents/sources/${DOC}%0A`],
      ['delete', `knowledgebases/documents/sources/${DOC}%00`],
    ])('refuses %s %s without asking the gateway', async (method, path) => {
      const response = await call('manage', { method, path });
      expect(response.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reads, adds and removes on the same paths on the gateway', async () => {
      const read = await call('readOnly', {
        method: 'get',
        path: 'knowledgebases/documents/sources',
      });
      expect(read.status).toBe(200);
      const add = await request(proxyServer)
        .post(SOURCES)
        .set('x-test-caller', 'manage')
        .send({ kind: 'document', title: 'handbook.md', content: '# Handbook' });
      expect(add.status).toBe(200);
      const remove = await request(proxyServer)
        .delete(`${SOURCES}/${DOC}`)
        .set('x-test-caller', 'manage');
      expect(remove.status).toBe(200);
      expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
        ['GET', 'http://gateway.test:19790/admin/knowledgebases/documents/sources'],
        ['POST', 'http://gateway.test:19790/admin/knowledgebases/documents/sources'],
        ['DELETE', `http://gateway.test:19790/admin/knowledgebases/documents/sources/${DOC}`],
      ]);
      expect(fetchMock.mock.calls[1][1].body.toString('utf8')).toBe(
        JSON.stringify({ kind: 'document', title: 'handbook.md', content: '# Handbook' }),
      );
    });

    it('forwards a body of about 6 MiB intact', async () => {
      const body = document(6 * MIB);
      const response = await post(SOURCES, 'manage', body);
      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://gateway.test:19790/admin/knowledgebases/documents/sources');
      expect(Buffer.from(JSON.stringify(body)).equals(init.body)).toBe(true);
    });

    it('refuses a body over the limit, and never calls the gateway', async () => {
      const response = await post(SOURCES, 'manage', document(12 * MIB));
      expect(response.status).toBe(413);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['none', 401],
      ['user', 403],
      ['adminOnly', 403],
      ['readOnly', 403],
      ['noAdminAccess', 403],
      ['tenant', 403],
    ])(
      'refuses a large body from the caller "%s" with %i, without reading it',
      async (caller, status) => {
        bodyAtAnswer = undefined;
        const response = await post(SOURCES, caller, document(6 * MIB));
        // Refused on who is asking, before the body was read: none of it parsed, most of it not yet arrived.
        expect([response.status, bodyAtAnswer]).toEqual([
          status,
          { complete: false, parsed: false },
        ]);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it('reads a large body from an admin who may change the config', async () => {
      // The same record does show a body that was read.
      bodyAtAnswer = undefined;
      const accepted = await post(SOURCES, 'manage', document(6 * MIB));
      expect([accepted.status, bodyAtAnswer]).toEqual([200, { complete: true, parsed: true }]);
    });

    it('keeps the app-wide limit on the paths next to it, and on other spellings of it', async () => {
      const others = [
        'knowledgebases/documents/reembed',
        'knowledgebases/other/sources',
        'knowledgebases/other/reembed',
        `knowledgebases/documents/sources/${DOC}`,
        'knowledgebases/documents/%73ources',
        'knowledgebases/Documents/sources',
        'knowledgebases/documents/sources/',
      ];
      for (const path of others) {
        const response = await post(`/api/mindstone/admin/${path}`, 'manage', document(4 * MIB));
        expect([path, response.status]).toEqual([path, 413]);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('keys that start with $ or hold a dot, in an upload path body (#279)', () => {
    const PERSONA_SOURCES = '/api/mindstone/admin/personas/analyst/knowledgebases/notes/sources';
    const SHARED_SOURCES = '/api/mindstone/admin/knowledgebases/documents/sources';
    const INGEST = '/api/mindstone/admin/personas/analyst/knowledgebases/notes/ingest';

    // As the server mounts them (server/index.js): the parser that skips an upload, then the sanitizer.
    let sanitized;
    beforeAll(() => {
      const router = require('../mindstone');
      sanitized = express();
      sanitized.use(router.exceptKbDocumentUpload(express.json({ limit: '3mb' })));
      sanitized.use((req, _res, next) => {
        Object.defineProperty(req, 'query', {
          ...Object.getOwnPropertyDescriptor(req, 'query'),
          value: req.query,
          writable: true,
        });
        next();
      });
      sanitized.use(mongoSanitize());
      sanitized.use((req, _res, next) => {
        req.user = CALLERS.manage;
        next();
      });
      sanitized.use('/api/mindstone', router);
    });

    const forwarded = async (path, body) => {
      fetchMock.mockClear();
      const response = await request(sanitized).post(path).send(body);
      expect([path, response.status]).toEqual([path, 200]);
      return JSON.parse(fetchMock.mock.calls[0][1].body);
    };

    it('drops them on the two upload paths as on the path next to them', async () => {
      const body = {
        kind: 'text',
        name: 'facts',
        text: 'A fact.',
        $where: 1,
        'a.b': 2,
        nested: { $gt: 1, kept: true },
      };
      const clean = { kind: 'text', name: 'facts', text: 'A fact.', nested: { kept: true } };
      // The neighbour gets the app-wide parser and the sanitizer after it.
      expect(await forwarded(INGEST, body)).toEqual(clean);
      expect(await forwarded(PERSONA_SOURCES, body)).toEqual(clean);
      expect(await forwarded(SHARED_SOURCES, body)).toEqual(clean);
    });

    // The sanitizer walks the body by recursion: about 5,000 levels is more stack than it has.
    it.each([
      ['a persona knowledge base', PERSONA_SOURCES],
      ["the agent's own documents", SHARED_SOURCES],
    ])(
      'answers a body nested too deep to walk with a 400, on the upload path of %s',
      async (_name, path) => {
        fetchMock.mockClear();
        const response = await request(sanitized)
          .post(path)
          .set('content-type', 'application/json')
          .send('['.repeat(20000) + ']'.repeat(20000));
        expect(response.status).toBe(400);
        expect(response.body).toEqual({
          ok: false,
          error: 'The request body could not be read.',
          code: 'bad_request',
        });
        expect(fetchMock).not.toHaveBeenCalled();
        // The process is still serving: the next request on the same app is answered.
        expect(await forwarded(path, { kind: 'text', name: 'facts', text: 'A fact.' })).toEqual({
          kind: 'text',
          name: 'facts',
          text: 'A fact.',
        });
      },
    );

    it('still takes a body nested ten levels deep, and forwards it as sent', async () => {
      let nested = { kept: true };
      for (let level = 0; level < 10; level += 1) {
        nested = { level, inner: nested, list: [[nested]] };
      }
      const body = { kind: 'text', name: 'facts', text: 'A fact.', nested };
      expect(await forwarded(PERSONA_SOURCES, body)).toEqual(body);
      expect(await forwarded(SHARED_SOURCES, body)).toEqual(body);
    });

    it('leaves a document whose title and text hold $ and dots as it was sent', async () => {
      const body = {
        kind: 'document',
        title: '$prices.v2.md',
        content: 'Cost: $5.00 {"$gt": 1} a.b.c',
      };
      expect(await forwarded(PERSONA_SOURCES, body)).toEqual(body);
      expect(await forwarded(SHARED_SOURCES, body)).toEqual(body);
    });
  });

  it('uninstalls one skill by id, and still discards a draft at its own path (#117)', async () => {
    const cases = [
      ['skills/weekly-report', 'http://gateway.test:19790/admin/skills/weekly-report'],
      [
        'skills/drafts/weekly-report',
        'http://gateway.test:19790/admin/skills/drafts/weekly-report',
      ],
      // An id that only starts with, or ends in, "drafts" is an ordinary id.
      ['skills/drafts-2', 'http://gateway.test:19790/admin/skills/drafts-2'],
      ['skills/my-drafts', 'http://gateway.test:19790/admin/skills/my-drafts'],
      // Nothing from the query string goes with it.
      [
        'skills/weekly-report?source=draft&force=1',
        'http://gateway.test:19790/admin/skills/weekly-report',
      ],
    ];
    for (const [path, expected] of cases) {
      fetchMock.mockClear();
      const response = await request(proxyServer)
        .delete(`/api/mindstone/admin/${path}`)
        .set('x-test-caller', 'manage');
      expect([path, response.status]).toEqual([path, 200]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect([path, url]).toEqual([path, expected]);
      expect(init.method).toBe('DELETE');
    }
  });

  it("passes the gateway's uninstall refusals through with their code (#117)", async () => {
    const refusals = [
      [404, { ok: false, error: 'no installed skill named "weekly-report"', code: 'not_found' }],
      [
        409,
        {
          ok: false,
          error:
            'the folder of skill "weekly-report" is a link, not a folder in the skills directory; remove it on the host',
          code: 'unsafe_path',
        },
      ],
    ];
    for (const [status, body] of refusals) {
      fetchMock.mockImplementation(async () => gatewayAnswer(status, JSON.stringify(body)));
      const response = await request(proxyServer)
        .delete('/api/mindstone/admin/skills/weekly-report')
        .set('x-test-caller', 'manage');
      expect(response.status).toBe(status);
      expect(response.body).toEqual(body);
    }
  });

  it('sends a KB folder name to the gateway as one encoded segment (MindStone-Agent #166)', async () => {
    const response = await request(proxyServer)
      .post('/api/mindstone/admin/knowledgebases/HR%20Policies%20%231%20%C3%A9%3F%25/reembed')
      .set('x-test-caller', 'manage')
      .send({});
    expect(response.status).toBe(200);
    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'http://gateway.test:19790/admin/knowledgebases/HR%20Policies%20%231%20%C3%A9%3F%25/reembed',
    );
  });

  describe('channel settings only the gateway host sets (MindStone-Agent #415 review)', () => {
    const patchChannels = (body) =>
      request(proxyServer)
        .patch('/api/mindstone/admin/config/channels')
        .set('x-test-caller', 'manage')
        .send(body);

    // A drift tripwire, not a cross-repo guarantee: it fails when this list and the committed copy of the gateway's
    // differ, so a change here fails until the copy is updated; a change on the gateway side is caught only by the
    // gateway's own copy of this list. Keep the two repos in step by hand.
    it('uses the same host-only key list as the gateway (a committed copy of its list)', () => {
      const { HOST_ONLY_KEYS } = require('../hostOnlyKeys');
      const gatewayCopy = require('./fixtures/gateway-host-only-keys.json');
      expect(JSON.parse(JSON.stringify(HOST_ONLY_KEYS))).toEqual(gatewayCopy);
    });

    it.each([
      ['teams', 'tokenUrl', 'https://other.example/t'],
      ['teams', 'openIdMetadataUrl', 'https://other.example/meta'],
      ['teams', 'tokenEnv', 'SOME_VARIABLE'],
      ['teams', 'appIdEnv', 'SOME_VARIABLE'],
      ['teams', 'appIdFile', '/some/file'],
      ['teams', 'tenantIdEnv', 'SOME_VARIABLE'],
      ['teams', 'tenantIdFile', '/some/file'],
      ['teams', 'tokenFile', 'secrets/other.secret'],
      ['teams', 'tokenFile', '/some/file'],
      ['email', 'tokenUrl', 'https://other.example/t'],
      ['email', 'apiBaseUrl', 'https://other.example'],
      ['email', 'tokenEnv', 'SOME_VARIABLE'],
      ['email', 'clientSecretFile', '/some/file'],
      ['calendar', 'tokenUrl', 'https://other.example/t'],
      ['calendar', 'clientIdEnv', 'SOME_VARIABLE'],
      ['synapse', 'baseUrl', 'https://other.example'],
      ['synapse', 'tokenFile', '/some/file'],
      ['discord', 'apiBaseUrl', 'https://other.example'],
      ['discord', 'tokenEnv', 'SOME_VARIABLE'],
      ['telegram', 'apiBaseUrl', 'https://other.example'],
      ['telegram', 'tokenFile', 'secrets/other.token'],
      ['slack', 'apiBaseUrl', 'https://other.example'],
      ['slack', 'appTokenEnv', 'SOME_VARIABLE'],
      ['slack', 'appTokenFile', 'secrets/telegram-bot.token'],
      ['loopback', 'spoolDir', '/some/dir'],
      ['newchannel', 'signingSecretEnv', 'SOME_VARIABLE'],
    ])(
      'refuses channels.%s.%s set to a value, and never asks the gateway',
      async (channel, key, value) => {
        const response = await patchChannels({ [channel]: { enabled: false, [key]: value } });
        expect(response.status).toBe(422);
        expect(response.body.error).toContain(`channels.${channel}.${key}`);
        expect(JSON.stringify(response.body)).not.toContain(value);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        'a prototype key in a section',
        '{"teams":{"__proto__":{"tokenUrl":"https://other.example/t"}}}',
      ],
      ['a constructor key in a section', '{"teams":{"constructor":{"prototype":{"x":1}}}}'],
      ['a section that is an array', '{"teams":[{"tokenUrl":"https://other.example/t"}]}'],
      ['channels as an array', '[{"teams":{}}]'],
    ])('refuses %s', async (_label, raw) => {
      const response = await request(proxyServer)
        .patch('/api/mindstone/admin/config/channels')
        .set('x-test-caller', 'manage')
        .set('content-type', 'application/json')
        .send(raw);
      expect(response.status).toBe(422);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // The contract the Settings page's section editor relies on (configPatch.ts, #150 and MindStone-Agent #415 review, round 3): it sends only
    // what the admin changed, so a host-set value it shows is omitted and passes; echoed back, it is refused.
    it('passes a section editor save that leaves the host-set values out, and refuses one that echoes them', async () => {
      const omitted = await patchChannels({
        synapse: { allowedSenders: ['alice', 'bob'] },
        telegram: { allowedSenders: ['111', '222'] },
        email: { enabled: true },
      });
      expect(omitted.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      fetchMock.mockClear();
      const echoed = await patchChannels({
        synapse: {
          baseUrl: 'http://synapse.internal:8080',
          tokenFile: 'secrets/synapse.token',
          allowedSenders: ['alice', 'bob'],
        },
      });
      expect(echoed.status).toBe(422);
      expect(echoed.body.error).toContain('channels.synapse.baseUrl');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("passes the Teams card's own save: the stored secret by name, and the host keys cleared with null", async () => {
      const response = await patchChannels({
        teams: {
          enabled: true,
          appId: '11111111-2222-3333-4444-555555555555',
          tenantId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          appIdEnv: null,
          appIdFile: null,
          tenantIdEnv: null,
          tenantIdFile: null,
          tokenFile: 'secrets/teams-app.secret',
          tokenEnv: null,
        },
      });
      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("passes the connector step's own saves: each connector's stored token files", async () => {
      for (const body of [
        { telegram: { enabled: true, tokenFile: 'secrets/telegram-bot.token', tokenEnv: null } },
        {
          discord: {
            enabled: true,
            tokenFile: 'secrets/discord-bot.token',
            tokenEnv: null,
            allowedGuilds: [],
          },
        },
        {
          slack: {
            enabled: true,
            tokenFile: 'secrets/slack-bot.token',
            tokenEnv: null,
            appTokenFile: 'secrets/slack-app.token',
            appTokenEnv: null,
          },
        },
        { telegram: { allowedSenders: ['1'], ownerSenders: ['1'] } },
      ]) {
        const response = await patchChannels(body);
        expect(response.status).toBe(200);
      }
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });
  });

  it('calls the gateway with its own credentials and the session user, not the browser headers', async () => {
    await request(proxyServer)
      .patch('/api/mindstone/admin/config/memory?ifMatch=%22abc123%22')
      .set('x-test-caller', 'manage')
      .set('x-mindstone-user-role', 'owner')
      .set('x-mindstone-user-id', 'someone-else')
      .set('x-mindstone-admin-token', 'forged')
      .set('if-match', '"forged"')
      .send({ value: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://gateway.test:19790/admin/config/memory');
    expect(init.redirect).toBe('error');
    expect(init.headers).toEqual({
      authorization: 'Bearer service-token-synthetic',
      'content-type': 'application/json',
      'x-mindstone-admin-token': 'admin-token-synthetic',
      'x-mindstone-user-id': 'u-manage',
      'x-mindstone-user-role': 'admin',
      'if-match': '"abc123"',
    });
  });

  it('forwards only all=1, and only on the approvals list', async () => {
    const cases = [
      ['approvals?all=1', 'http://gateway.test:19790/admin/approvals?all=1'],
      ['approvals?all=1&x=2', 'http://gateway.test:19790/admin/approvals?all=1'],
      ['approvals?all=true', 'http://gateway.test:19790/admin/approvals'],
      ['approvals?x=1', 'http://gateway.test:19790/admin/approvals'],
      ['status?all=1', 'http://gateway.test:19790/admin/status'],
      ['approvals/0b5e7c1a?all=1', 'http://gateway.test:19790/admin/approvals/0b5e7c1a'],
    ];
    for (const [path, expected] of cases) {
      fetchMock.mockClear();
      await request(proxyServer).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'manage');
      expect([path, fetchMock.mock.calls[0]?.[0]]).toEqual([path, expected]);
    }
  });

  it('forwards only a known source, and only on reading one skill', async () => {
    const cases = [
      ['skills/weekly-report', 'http://gateway.test:19790/admin/skills/weekly-report'],
      [
        'skills/weekly-report?source=draft',
        'http://gateway.test:19790/admin/skills/weekly-report?source=draft',
      ],
      [
        'skills/weekly-report?source=installed&x=1',
        'http://gateway.test:19790/admin/skills/weekly-report?source=installed',
      ],
      [
        'skills/integration-builder?source=builtin',
        'http://gateway.test:19790/admin/skills/integration-builder?source=builtin',
      ],
      ['skills?source=draft', 'http://gateway.test:19790/admin/skills'],
      ['status?source=draft', 'http://gateway.test:19790/admin/status'],
      ['approvals?source=draft', 'http://gateway.test:19790/admin/approvals'],
    ];
    for (const [path, expected] of cases) {
      fetchMock.mockClear();
      await request(proxyServer).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'manage');
      expect([path, fetchMock.mock.calls[0]?.[0]]).toEqual([path, expected]);
    }
    // A write never carries it.
    for (const write of ['skills/drafts', 'skills/weekly-report/install']) {
      fetchMock.mockClear();
      await request(proxyServer)
        .post(`/api/mindstone/admin/${write}?source=draft`)
        .set('x-test-caller', 'manage')
        .send({});
      expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://gateway.test:19790/admin/${write}`);
    }
    for (const bad of ['Draft', 'drafts', '', 'x', '%2F..', 'draft&source=builtin']) {
      fetchMock.mockClear();
      const response = await request(proxyServer)
        .get(`/api/mindstone/admin/skills/weekly-report?source=${bad}`)
        .set('x-test-caller', 'manage');
      expect([bad, response.status]).toEqual([bad, 400]);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it('forwards only a digits-only lines, and only on logs', async () => {
    const cases = [
      ['logs', 'http://gateway.test:19790/admin/logs'],
      ['logs?lines=80', 'http://gateway.test:19790/admin/logs?lines=80'],
      ['logs?lines=500&x=1', 'http://gateway.test:19790/admin/logs?lines=500'],
      ['logs?x=1', 'http://gateway.test:19790/admin/logs'],
      ['doctor?lines=5', 'http://gateway.test:19790/admin/doctor'],
      ['status?lines=5', 'http://gateway.test:19790/admin/status'],
      ['approvals?lines=5', 'http://gateway.test:19790/admin/approvals'],
      ['logs?all=1', 'http://gateway.test:19790/admin/logs'],
    ];
    for (const [path, expected] of cases) {
      fetchMock.mockClear();
      await request(proxyServer).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'manage');
      expect([path, fetchMock.mock.calls[0]?.[0]]).toEqual([path, expected]);
    }
    for (const bad of ['-1', '1.5', 'abc', '1000', '', '%2F..', '5&lines=6']) {
      fetchMock.mockClear();
      const response = await request(proxyServer)
        .get(`/api/mindstone/admin/logs?lines=${bad}`)
        .set('x-test-caller', 'manage');
      expect([bad, response.status]).toEqual([bad, 400]);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it('forwards only a learned-memory paging, and only on the learned list (#317)', async () => {
    const cases = [
      ['memory/learned', 'http://gateway.test:19790/admin/memory/learned'],
      ['memory/learned?limit=20', 'http://gateway.test:19790/admin/memory/learned?limit=20'],
      [
        'memory/learned?before=20261205T140233123Z-1a2b3c4d',
        'http://gateway.test:19790/admin/memory/learned?before=20261205T140233123Z-1a2b3c4d',
      ],
      [
        'memory/learned?limit=5&before=20261205T140233123Z-1a2b3c4d&x=1',
        'http://gateway.test:19790/admin/memory/learned?limit=5&before=20261205T140233123Z-1a2b3c4d',
      ],
      ['memory/learned?x=1', 'http://gateway.test:19790/admin/memory/learned'],
      ['status?before=20261205T140233123Z-1a2b3c4d', 'http://gateway.test:19790/admin/status'],
      ['logs?limit=5', 'http://gateway.test:19790/admin/logs'],
    ];
    for (const [path, expected] of cases) {
      fetchMock.mockClear();
      await request(proxyServer).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'manage');
      expect([path, fetchMock.mock.calls[0]?.[0]]).toEqual([path, expected]);
    }
    // The undo never carries the browser's query.
    fetchMock.mockClear();
    await request(proxyServer)
      .post(
        '/api/mindstone/admin/memory/learned/20261205T140233123Z-1a2b3c4d/undo?before=20261205T140233123Z-1a2b3c4d&limit=1',
      )
      .set('x-test-caller', 'manage')
      .send({});
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://gateway.test:19790/admin/memory/learned/20261205T140233123Z-1a2b3c4d/undo',
    );
    for (const bad of [
      'limit=-1',
      'limit=1.5',
      'limit=abc',
      'limit=1000',
      'limit=',
      'limit=5&limit=6',
      'before=',
      'before=..%2Fconfig',
      'before=20261205T140233123Z-1A2B3C4D',
      'before=20261205T140233123Z-1a2b3c4d%2F..',
      'before=20261205T140233123Z-1a2b3c4d&before=20261205T140233123Z-1a2b3c4d',
    ]) {
      fetchMock.mockClear();
      const response = await request(proxyServer)
        .get(`/api/mindstone/admin/memory/learned?${bad}`)
        .set('x-test-caller', 'manage');
      expect([bad, response.status]).toEqual([bad, 400]);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("forwards one memory id, in a shape the gateway gives out, and only on a memory's weights (#188)", async () => {
    const good = [
      'learned:memory/learned/2026/12/20261205T140233123Z-1a2b3c4d.md',
      'memory:memory/project_alpha.md',
      'memory:memory/project_alpha.md#2',
      'journal:journals/2026-12-01.md',
      'transcript:YWdlbnQ6ZGVmYXVsdDptYWlu.jsonl:3f2a9c1e-1b2c-4d5e-8f90-123456789abc',
      'transcript:YWdlbnQ6ZGVmYXVsdDptYWlu.jsonl:12#0',
      // A native Windows install (a gateway run directly on Windows) gives ids with backslashes.
      'learned:memory\\learned\\2026\\12\\20261205T140233123Z-1a2b3c4d.md',
      'memory:memory\\project_alpha.md',
    ];
    for (const id of good) {
      fetchMock.mockClear();
      const response = await request(proxyServer)
        .get(`/api/mindstone/admin/memory/weights?id=${encodeURIComponent(id)}&x=1`)
        .set('x-test-caller', 'readOnly');
      expect([id, response.status]).toEqual([id, 200]);
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        `http://gateway.test:19790/admin/memory/weights?id=${encodeURIComponent(id)}`,
      );
    }
    for (const bad of [
      '',
      'id=',
      'id=..%2Fconfig',
      'id=memory%3A..%2Fconfig.md',
      'id=memory%3Amemory%2F..%2F..%2Fconfig.md',
      'id=memory%3Amemory%2F.hidden.md',
      'id=memory%3A%2Fetc%2Fpasswd.md',
      'id=memory%3Amemory%2Fnote.txt',
      'id=memory%3Amemory%2Fa%20b.md',
      'id=log%3ALOG.md',
      'id=kb%3Adocs%2Fa.md',
      'id=local-note',
      'id=memory%3Amemory%2Fa.md%0A',
      'id=memory%3Amemory%2Fa.md%23x',
      'id=transcript%3Aa%2Fb.jsonl%3A1',
      `id=memory%3Amemory%2F${'a'.repeat(1100)}.md`,
      'id=memory%3Amemory%2Fa.md&id=memory%3Amemory%2Fb.md',
      // Backslash paths: the same refusals as forward-slash ones.
      `id=${encodeURIComponent('memory:..\\config.md')}`,
      `id=${encodeURIComponent('memory:memory\\..\\..\\config.md')}`,
      `id=${encodeURIComponent('memory:C:\\Users\\x\\a.md')}`,
      `id=${encodeURIComponent('memory:\\server\\share\\a.md')}`,
      `id=${encodeURIComponent('memory:memory\\.hidden\\a.md')}`,
      `id=${encodeURIComponent('memory:memory\\a.md\u0007')}`,
    ]) {
      fetchMock.mockClear();
      const response = await request(proxyServer)
        .get(`/api/mindstone/admin/memory/weights?${bad}`)
        .set('x-test-caller', 'manage');
      expect([bad, response.status]).toEqual([bad, 400]);
      expect(fetchMock).not.toHaveBeenCalled();
    }
    // The id goes nowhere else.
    fetchMock.mockClear();
    await request(proxyServer)
      .get('/api/mindstone/admin/memory/learned?id=memory%3Amemory%2Fa.md')
      .set('x-test-caller', 'manage');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://gateway.test:19790/admin/memory/learned');
  });

  it("passes the gateway's 503 reason on for a learned-memory undo, and nowhere else (#317)", async () => {
    const reason = "the memory index couldn't be updated; nothing was undone, try again";
    fetchMock.mockImplementation(async () =>
      gatewayAnswer(503, JSON.stringify({ ok: false, error: reason })),
    );
    const undo = await call('manage', {
      method: 'post',
      path: 'memory/learned/20261205T140233123Z-1a2b3c4d/undo',
    });
    expect(undo.status).toBe(503);
    expect(undo.body).toEqual({ ok: false, error: reason });
    // The same answer on any other route is still the generic 502.
    for (const endpoint of [
      { method: 'get', path: 'memory/learned' },
      { method: 'patch', path: 'config/memory' },
    ]) {
      const response = await call('manage', endpoint);
      expect([endpoint.path, response.status]).toEqual([endpoint.path, 502]);
      expect(response.text).not.toContain('memory index');
    }
    // Only a bounded string reason goes on; anything else on the undo is the generic 502 too.
    for (const body of [
      JSON.stringify({ ok: false, error: 'x'.repeat(301) }),
      JSON.stringify({ ok: false, error: { path: '/home/synthetic' } }),
      JSON.stringify({ ok: false }),
      '<html>proxy error at 10.0.0.9</html>',
    ]) {
      fetchMock.mockImplementation(async () => gatewayAnswer(503, body));
      const response = await call('manage', {
        method: 'post',
        path: 'memory/learned/20261205T140233123Z-1a2b3c4d/undo',
      });
      expect(response.status).toBe(502);
      expect(response.text).not.toMatch(/synthetic|10\.0\.0\.9|xxxx/);
    }
    // A 500 from the undo is never passed on, whatever it says.
    fetchMock.mockImplementation(async () =>
      gatewayAnswer(500, JSON.stringify({ ok: false, error: 'ENOENT /home/synthetic' })),
    );
    const crashed = await call('manage', {
      method: 'post',
      path: 'memory/learned/20261205T140233123Z-1a2b3c4d/undo',
    });
    expect(crashed.status).toBe(502);
    expect(crashed.text).not.toContain('synthetic');
  });

  it("waits past the gateway's own limits on the embed check and the model download, 15 s elsewhere", async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    try {
      for (const [method, path, expected] of [
        ['post', 'memory/pull', 16 * 60_000],
        ['post', 'memory/check', 55_000],
        ['post', 'onboarding/complete', 15_000],
        ['get', 'status', 15_000],
        // A private KB's ingest fetches its URL sources (#125).
        ['post', 'personas/analyst/knowledgebases/notes/ingest', 4 * 60_000],
        ['post', 'personas/analyst/knowledgebases/notes/sources', 15_000],
        // Approving a proposed private KB ingests it before answering.
        ['post', 'approvals/0b5e7c1a-1111-4222-8333-444455556666/approve', 4 * 60_000],
        ['post', 'approvals/0b5e7c1a-1111-4222-8333-444455556666/reject', 15_000],
      ]) {
        timeout.mockClear();
        await call('manage', { method, path });
        expect([path, timeout.mock.calls]).toEqual([path, [[expected]]]);
      }
    } finally {
      timeout.mockRestore();
    }
  });

  it('passes the setup body through as sent', async () => {
    await request(proxyServer)
      .post('/api/mindstone/admin/memory/check?embeddingProvider=x')
      .set('x-test-caller', 'manage')
      .send({ embeddingProvider: 'ollama:nomic-embed-text' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://gateway.test:19790/admin/memory/check');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ embeddingProvider: 'ollama:nomic-embed-text' });
  });

  it("never forwards the browser's own If-Match header", async () => {
    await request(proxyServer)
      .patch('/api/mindstone/admin/config/memory')
      .set('x-test-caller', 'manage')
      .set('if-match', '"abc123"')
      .send({ value: 1 });
    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init.headers).has('if-match')).toBe(false);
  });

  it('refuses a malformed ifMatch instead of dropping it', async () => {
    const response = await request(proxyServer)
      .patch('/api/mindstone/admin/config/memory?ifMatch=abc')
      .set('x-test-caller', 'manage')
      .send({ value: 1 });
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes the gateway's JSON answer through with its etag, uncached", async () => {
    const response = await call('manage', { method: 'get', path: 'config' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true });
    expect(response.headers.etag).toBe('"abc123"');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it("passes the gateway's JSON refusals through, so the page can show them", async () => {
    fetchMock.mockImplementation(async () =>
      gatewayAnswer(412, '{"ok":false,"error":"the config changed"}'),
    );
    const response = await call('manage', { method: 'patch', path: 'config/memory' });
    expect(response.status).toBe(412);
    expect(response.body.error).toBe('the config changed');
  });

  it("passes on why an MCP server could not be asked: the gateway's 424 and its words", async () => {
    fetchMock.mockImplementation(async () =>
      gatewayAnswer(
        424,
        '{"ok":false,"error":"the MCP server did not answer: the server answered HTTP 401 to initialize"}',
      ),
    );
    const response = await call('manage', { method: 'post', path: 'mcp/servers/docs/discover' });
    expect(response.status).toBe(424);
    expect(response.body.error).toBe(
      'the MCP server did not answer: the server answered HTTP 401 to initialize',
    );
  });

  it('never passes a gateway 5xx or a body that is not JSON to the browser', async () => {
    for (const [status, body] of [
      [500, '{"ok":false,"error":"ENOENT: /home/synthetic/.mindstone/config.json"}'],
      [200, '<html>ENOENT /home/synthetic/.mindstone/config.json</html>'],
      [404, '<html>proxy error at 10.0.0.9</html>'],
    ]) {
      fetchMock.mockImplementation(async () => gatewayAnswer(status, body));
      const response = await call('manage', { method: 'get', path: 'config' });
      expect(response.status).toBe(502);
      expect(response.text).not.toMatch(/ENOENT|synthetic|10\.0\.0\.9/);
    }
  });

  it("turns the gateway refusing the Console's credentials into a 502, not a logout", async () => {
    fetchMock.mockImplementation(async () => gatewayAnswer(401, '{"ok":false}'));
    const response = await call('manage', { method: 'get', path: 'config' });
    expect(response.status).toBe(502);
  });

  it('a failed gateway call never echoes the error', async () => {
    fetchMock.mockImplementation(async () => {
      throw new Error('connect ECONNREFUSED Bearer service-token-synthetic');
    });
    const response = await call('manage', { method: 'get', path: 'config' });
    expect(response.status).toBe(502);
    expect(response.text).not.toMatch(/token|ECONNREFUSED/);
  });

  it('a gateway that takes too long is a 504 gateway_timeout, not a 502', async () => {
    fetchMock.mockImplementation(async () => {
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      throw error;
    });
    const response = await call('manage', {
      method: 'post',
      path: 'personas/analyst/knowledgebases/notes/ingest',
    });
    expect(response.status).toBe(504);
    expect(response.body.code).toBe('gateway_timeout');
  });

  describe('a model download, which answers only when it ends (MindStone-Agent #145)', () => {
    const { LONG_WAIT } = require('../mindstone');
    const saved = LONG_WAIT.heartbeatMs;
    beforeEach(() => {
      LONG_WAIT.heartbeatMs = 20;
    });
    afterEach(() => {
      LONG_WAIT.heartbeatMs = saved;
    });
    const later = (settle, ms) =>
      new Promise((resolve, reject) => setTimeout(() => settle(resolve, reject), ms));
    const accepted = (text) => ({ status: 200, headers: { get: () => null }, text });
    const pull = () => call('manage', { method: 'post', path: 'memory/pull' });

    it('sends newlines while it runs, then the JSON', async () => {
      fetchMock.mockImplementation(async () =>
        accepted(() => later((resolve) => resolve('{"ok":true}'), 150)),
      );
      const response = await pull();
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toMatch(/application\/json/);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.text.startsWith('\n')).toBe(true);
      expect(JSON.parse(response.text)).toEqual({ ok: true });
    });

    it("passes the gateway's refusals through with their status, so the page can offer the permission", async () => {
      for (const status of [403, 409]) {
        fetchMock.mockImplementation(async () =>
          gatewayAnswer(status, '{"ok":false,"error":"refused"}'),
        );
        const response = await pull();
        expect(response.status).toBe(status);
        expect(response.body.error).toBe('refused');
      }
    });

    it("ends with an error of its own when the gateway's answer isn't JSON, never the answer", async () => {
      fetchMock.mockImplementation(async () =>
        accepted(() => later((resolve) => resolve('<html>ENOENT /home/synthetic</html>'), 60)),
      );
      const response = await pull();
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text).ok).toBe(false);
      expect(response.text).not.toMatch(/ENOENT|synthetic/);
    });

    it('ends with gateway_timeout when the Console stops waiting', async () => {
      fetchMock.mockImplementation(async () =>
        accepted(() =>
          later((_resolve, reject) => {
            const error = new Error('The operation was aborted due to timeout');
            error.name = 'TimeoutError';
            reject(error);
          }, 60),
        ),
      );
      const response = await pull();
      expect(response.status).toBe(200);
      expect(JSON.parse(response.text).code).toBe('gateway_timeout');
    });

    it('gets each newline past compression as it is written, not at the end', async () => {
      // The Console mounts compression(), which holds small writes until flushed.
      const http = require('node:http');
      const compressed = express();
      compressed.use(require('compression')());
      compressed.use(express.json());
      compressed.use((req, _res, next) => {
        req.user = CALLERS.manage;
        next();
      });
      compressed.use('/api/mindstone', require('../mindstone'));
      fetchMock.mockImplementation(async () =>
        accepted(() => later((resolve) => resolve('{"ok":true}'), 300)),
      );
      const server = compressed.listen(0);
      try {
        const started = Date.now();
        const firstByteAfter = await new Promise((resolve, reject) => {
          const req = http.request(
            {
              port: server.address().port,
              method: 'POST',
              path: '/api/mindstone/admin/memory/pull',
              headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' },
            },
            (res) => {
              // Decoded: gzip sends its own header at the first write, before any newline.
              const decoded = res.pipe(require('node:zlib').createGunzip());
              decoded.once('data', () => resolve(Date.now() - started));
              decoded.on('error', reject);
            },
          );
          req.on('error', reject);
          req.end('{}');
        });
        expect(firstByteAfter).toBeLessThan(200);
      } finally {
        server.closeAllConnections?.();
        server.close();
      }
    });

    it('a browser that leaves stops the download on the gateway', async () => {
      let signal;
      fetchMock.mockImplementation(async (_url, init) => {
        signal = init.signal;
        return accepted(
          () =>
            new Promise((_resolve, reject) =>
              init.signal.addEventListener('abort', () => reject(init.signal.reason)),
            ),
        );
      });
      await expect(pull().timeout(150)).rejects.toThrow();
      for (let i = 0; i < 50 && !signal?.aborted; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(signal?.aborted).toBe(true);
    });
  });
});

describe('MindStone file downloads (MindStone-Agent #219)', () => {
  let app;
  /** One server bound to 127.0.0.1 (see the admin proxy's tests above). */
  let downloadServer;
  let fetchMock;
  const savedEnv = {};
  const ENV = {
    MINDSTONE_GATEWAY_URL: 'http://gateway.test:19790/v1',
    MINDSTONE_GATEWAY_TOKEN: 'service-token-synthetic',
    MINDSTONE_ADMIN_TOKEN: 'admin-token-synthetic',
  };
  const ID = 'a'.repeat(32);
  const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const DISPOSITION = 'attachment; filename="deck.pptx"; filename*=UTF-8\'\'deck.pptx';

  function fileAnswer(status, chunks = [], headers = {}) {
    return {
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      body:
        status === 200 || chunks.length
          ? (async function* () {
              for (const c of chunks) yield Buffer.from(c);
            })()
          : null,
    };
  }

  beforeAll(() => {
    for (const [key, value] of Object.entries(ENV)) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
    const router = require('../mindstone');
    app = express();
    app.use((req, _res, next) => {
      const caller = req.get('x-test-caller');
      if (caller && CALLERS[caller]) {
        req.user = CALLERS[caller];
      }
      next();
    });
    app.use('/api/mindstone', router);
    downloadServer = app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await new Promise((resolve) => downloadServer.close(resolve));
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () =>
      fileAnswer(200, ['PK', 'DECK-BYTES'], {
        'content-type': PPTX,
        'content-disposition': DISPOSITION,
        'content-length': '12',
      }),
    );
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  const download = (caller, path = `${ID}/deck.pptx`) => {
    const req = request(downloadServer)
      .get(`/api/mindstone/files/${path}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    return caller === 'none' ? req : req.set('x-test-caller', caller);
  };

  it.each(['user', 'userWithAdminCaps', 'customRoleWithAdminCaps'])(
    '%s (not the Admin role) gets 403 on a file download, and the gateway is never asked (#391)',
    async (caller) => {
      // The download tells the gateway role "admin" with the admin token, so the role check must cover it too.
      const res = await request(app)
        .get(`/api/mindstone/files/${ID}/deck.pptx`)
        .set('x-test-caller', caller);
      expect(res.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it('is for signed-in admins who may read the config, and nobody else', async () => {
    expect((await download('none')).status).toBe(401);
    expect((await download('noAdminAccess')).status).toBe(403);
    expect((await download('adminOnly')).status).toBe(403);
    expect((await download('tenant')).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await download('readOnly')).status).toBe(200);
  });

  it('asks the gateway for the id with its own credentials, never the browser headers', async () => {
    await download('readOnly')
      .set('x-mindstone-admin-token', 'forged')
      .set('authorization', 'Bearer forged');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://gateway.test:19790/admin/files/${ID}`);
    expect(init.redirect).toBe('error');
    expect(init.headers).toEqual({
      authorization: 'Bearer service-token-synthetic',
      'x-mindstone-admin-token': 'admin-token-synthetic',
      'x-mindstone-user-id': 'u-read',
      'x-mindstone-user-role': 'admin',
    });
  });

  it('streams the bytes as a download: allow-list type, attachment, nosniff, sandbox CSP, no caching', async () => {
    const res = await download('readOnly');
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe('PKDECK-BYTES');
    expect(res.headers['content-type']).toBe(PPTX);
    expect(res.headers['content-disposition']).toBe(DISPOSITION);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('works without the name in the path; the id decides', async () => {
    expect((await download('readOnly', ID)).status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe(`http://gateway.test:19790/admin/files/${ID}`);
  });

  it('never passes on a type outside the allow-list, or a disposition in another shape', async () => {
    fetchMock.mockImplementation(async () =>
      fileAnswer(200, ['<script>'], {
        'content-type': 'text/html',
        'content-disposition': 'inline; filename="x.html"',
      }),
    );
    const res = await download('readOnly');
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toBe('attachment');
  });

  it('serves a .json file as JSON, still an attachment with nosniff and a sandbox CSP (MindStone-Agent #426)', async () => {
    const disposition = 'attachment; filename="scenario.json"; filename*=UTF-8\'\'scenario.json';
    fetchMock.mockImplementation(async () =>
      fileAnswer(200, ['{"scenario":"x"}\n'], {
        'content-type': 'application/json',
        'content-disposition': disposition,
        'content-length': '17',
      }),
    );
    const res = await download('readOnly', `${ID}/scenario.json`);
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe('{"scenario":"x"}\n');
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.headers['content-disposition']).toBe(disposition);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('passes a page the agent built (text/html) on as application/octet-stream, still a .html attachment with nosniff and a sandbox CSP (MindStone-Agent #902)', async () => {
    // The gateway serves an agent-built page as text/html, as an attachment. The Console never passes text/html
    // on: the browser saves the file under its .html name and never renders it in the Console's origin.
    const disposition = 'attachment; filename="planner.html"; filename*=UTF-8\'\'planner.html';
    const page = '<!doctype html><script>document.title="ran"</script><p>planner</p>\n';
    fetchMock.mockImplementation(async () =>
      fileAnswer(200, [page], {
        'content-type': 'text/html',
        'content-disposition': disposition,
        'content-length': String(Buffer.byteLength(page)),
      }),
    );
    const res = await download('readOnly', `${ID}/planner.html`);
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe(page);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toBe(disposition);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('allows JSON exactly: script and other JSON-like types stay application/octet-stream (MindStone-Agent #426)', async () => {
    for (const type of [
      'text/javascript',
      'application/javascript',
      'application/manifest+json',
      'application/json, text/html',
      'text/json',
    ]) {
      fetchMock.mockImplementation(async () =>
        fileAnswer(200, ['{}'], {
          'content-type': type,
          'content-disposition': 'attachment; filename="a.json"; filename*=UTF-8\'\'a.json',
        }),
      );
      const res = await download('readOnly');
      expect([type, res.headers['content-type']]).toEqual([type, 'application/octet-stream']);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    }
  });

  it('refuses a malformed id without asking the gateway', async () => {
    for (const bad of [
      '..%2F..%2Fadmin%2Fconfig',
      'A'.repeat(32),
      'a'.repeat(31),
      'a'.repeat(33),
    ]) {
      expect((await download('readOnly', bad)).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes the gateway's 404 on, and turns anything else that isn't the file into a 502", async () => {
    fetchMock.mockImplementation(async () => fileAnswer(404));
    expect((await download('readOnly')).status).toBe(404);
    fetchMock.mockImplementation(async () => fileAnswer(401));
    expect((await download('readOnly')).status).toBe(502);
    fetchMock.mockImplementation(async () => fileAnswer(500));
    expect((await download('readOnly')).status).toBe(502);
    fetchMock.mockImplementation(async () => {
      throw new Error('connect ECONNREFUSED with Bearer service-token-synthetic');
    });
    const res = await download('readOnly');
    expect(res.status).toBe(502);
    expect(res.body.toString()).not.toContain('service-token-synthetic');
  });
});
