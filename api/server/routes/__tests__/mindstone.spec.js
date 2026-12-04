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

/**
 * Each suite listens once, on the loopback address only, and every request goes to that server.
 * Handing the app itself to the test client makes it listen on every address for each request
 * and then call 127.0.0.1; where another process is already listening on that port on loopback
 * alone, that process can get the request, and a row that expects a 404 can pass for the wrong
 * reason.
 */
const LOOPBACK = '127.0.0.1';
function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, LOOPBACK, () => resolve(server));
    server.once('error', reject);
  });
}
function close(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

/** One request with its path sent exactly as written; the test client would tidy some of them first. */
function sendAsWritten(server, method, path, caller = 'manage') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: LOOPBACK,
        port: server.address().port,
        method: method.toUpperCase(),
        path: `/api/mindstone/admin/${path}`,
        headers: { 'x-test-caller': caller },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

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

const CALLERS = {
  none: undefined,
  adminOnly: { id: 'u-admin-only', capabilities: [ADMIN] },
  readOnly: { id: 'u-read', capabilities: [ADMIN, READ] },
  manage: { id: 'u-manage', capabilities: [ADMIN, READ, MANAGE] },
  noAdminAccess: { id: 'u-no-admin', capabilities: [READ, MANAGE] },
  tenant: { id: 'u-tenant', tenantId: 't1', capabilities: [ADMIN, READ, MANAGE] },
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
  { method: 'get', path: 'doctor', write: false },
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
  { method: 'post', path: 'skills/weekly-report/install', write: true },
  { method: 'post', path: 'onboarding/complete', write: true },
  { method: 'post', path: 'memory/check', write: true },
  { method: 'post', path: 'memory/pull', write: true },
  // The memory viewer: the list, and one entry by its id (names with / between them, ending in .md).
  { method: 'get', path: 'memory/entries', write: false },
  { method: 'get', path: 'memory/entries/MEMORY.md', write: false },
  { method: 'get', path: 'memory/entries/notes/project.md', write: false },
  { method: 'get', path: 'memory/entries/a/b/c/d.md', write: false },
  { method: 'get', path: 'memory/entries/notes/READ.ME.MD', write: false },
  { method: 'get', path: 'memory/entries/notes/a..b.md', write: false },
  // Any name the list shows: a space, # ? % and an accent, each name encoded.
  { method: 'get', path: 'memory/entries/my%20notes/plan%20%231%20%C3%A9%3F%25.md', write: false },
  // The longest id the gateway lists (512 characters).
  { method: 'get', path: `memory/entries/${'m'.repeat(509)}.md`, write: false },
  // The characters next to each refused range are ordinary ones: U+00A0, U+200A, U+2010, U+2027,
  // U+202F, U+205F, U+206A, U+FEFE and U+FF00.
  {
    method: 'get',
    path: 'memory/entries/a%C2%A0%E2%80%8A%E2%80%90%E2%80%A7%E2%80%AF%E2%81%9F%E2%81%AA%EF%BB%BE%EF%BC%80.md',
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
];

/**
 * Memory viewer calls the proxy refuses. The test client resolves . and .. names (plain or as
 * %2E) before it sends, so these rows also go through a plain HTTP request that sends each path
 * exactly as written: that is the request the rule itself has to refuse.
 */
const MEMORY_OUTSIDE = [
  // The memory viewer: read only, at exactly these paths, and only an id the list can give.
  ['post', 'memory/entries'],
  ['put', 'memory/entries'],
  ['patch', 'memory/entries'],
  ['delete', 'memory/entries'],
  ['post', 'memory/entries/notes/project.md'],
  ['put', 'memory/entries/notes/project.md'],
  ['patch', 'memory/entries/notes/project.md'],
  ['delete', 'memory/entries/notes/project.md'],
  ['get', 'memory/entriesx'],
  ['get', 'memory/entries/'],
  ['get', 'x/memory/entries'],
  ['get', 'x/memory/entries/notes/project.md'],
  ['get', 'Memory/entries'],
  ['get', 'memory/Entries'],
  ['get', 'MEMORY/ENTRIES/notes/project.md'],
  ['get', 'memory/Entries/notes/project.md'],
  // Anchored at the end: a memory file's name ends in .md.
  ['get', 'memory/entries/notes'],
  ['get', 'memory/entries/notes/project'],
  ['get', 'memory/entries/notes/project.md/'],
  ['get', 'memory/entries/notes/project.mdx'],
  ['get', 'memory/entries/notes/project.md/x'],
  ['get', 'memory/entries/notes/project.md%2F'],
  ['get', 'memory/entries/notes/project.txt'],
  ['get', 'memory/entries/notes/project.md%00'],
  ['get', 'memory/entries/notes/project.md%0A'],
  // No . or .. name, written plainly or encoded, anywhere in the id.
  ['get', 'memory/entries/../config'],
  ['get', 'memory/entries/../secrets.md'],
  ['get', 'memory/entries/notes/../../x.md'],
  ['get', 'memory/entries/%2E%2E/x.md'],
  ['get', 'memory/entries/%2e%2e/x.md'],
  ['get', 'memory/entries/.%2E/x.md'],
  ['get', 'memory/entries/..%2Fx.md'],
  ['get', 'memory/entries/..%2F..%2Fx.md'],
  ['get', 'memory/entries/notes%2F..%2F..%2Fx.md'],
  ['get', 'memory/entries/notes%2F%2E%2E%2Fx.md'],
  ['get', 'memory/entries/notes/..%2Fx.md'],
  ['get', 'memory/entries/..md'],
  ['get', 'memory/entries/%2E%2Emd'],
  ['get', 'memory/entries/...md'],
  ['get', 'memory/entries/.../x.md'],
  ['get', 'memory/entries/..%5Cx.md'],
  ['get', 'memory/entries/%252E%252E/x.md/..'],
  // No name starting with a dot, and no node_modules.
  ['get', 'memory/entries/.md'],
  ['get', 'memory/entries/.hidden.md'],
  ['get', 'memory/entries/%2Ehidden.md'],
  ['get', 'memory/entries/.git/x.md'],
  ['get', 'memory/entries/notes/.hidden.md'],
  ['get', 'memory/entries/notes%2F.hidden.md'],
  ['get', 'memory/entries/node_modules/x.md'],
  ['get', 'memory/entries/notes/node_modules/x.md'],
  // No empty name: no leading, doubled or trailing slash, encoded or not.
  ['get', 'memory/entries//x.md'],
  ['get', 'memory/entries/%2Fx.md'],
  ['get', 'memory/entries/%2Fetc%2Fx.md'],
  ['get', 'memory/entries/notes//x.md'],
  ['get', 'memory/entries/notes%2F%2Fx.md'],
  ['get', 'memory/entries/notes/%2Fx.md'],
  ['get', 'memory//entries/x.md'],
  // No backslash, NUL or other control character.
  ['get', 'memory/entries/notes%5Cx.md'],
  ['get', 'memory/entries/notes/%5C..%5Cx.md'],
  ['get', 'memory/entries/x%00.md'],
  ['get', 'memory/entries/%00/x.md'],
  ['get', 'memory/entries/x%0Ay.md'],
  ['get', 'memory/entries/x%0D%0Ay.md'],
  ['get', 'memory/entries/x%09y.md'],
  ['get', 'memory/entries/x%1By.md'],
  ['get', 'memory/entries/x%7Fy.md'],
  // No C1 control character (U+0080 to U+009F), in a file name or a folder name.
  ['get', 'memory/entries/x%C2%80y.md'],
  ['get', 'memory/entries/x%C2%85y.md'],
  ['get', 'memory/entries/x%C2%9Fy.md'],
  ['get', 'memory/entries/x%C2%85y/z.md'],
  // No line separator (U+2028) or paragraph separator (U+2029).
  ['get', 'memory/entries/x%E2%80%A8y.md'],
  ['get', 'memory/entries/x%E2%80%A9y.md'],
  ['get', 'memory/entries/x%E2%80%A8y/z.md'],
  // No zero-width character or direction mark (U+200B to U+200F).
  ['get', 'memory/entries/x%E2%80%8By.md'],
  ['get', 'memory/entries/x%E2%80%8Cy.md'],
  ['get', 'memory/entries/x%E2%80%8Dy.md'],
  ['get', 'memory/entries/x%E2%80%8Ey.md'],
  ['get', 'memory/entries/x%E2%80%8Fy.md'],
  ['get', 'memory/entries/%E2%80%8B/z.md'],
  // No direction embedding or override (U+202A to U+202E).
  ['get', 'memory/entries/x%E2%80%AAy.md'],
  ['get', 'memory/entries/x%E2%80%ACy.md'],
  ['get', 'memory/entries/x%E2%80%AEy.md'],
  ['get', 'memory/entries/notes%E2%80%AE/z.md'],
  ['get', 'memory/entries/notes/x%E2%80%AE.md'],
  // No word joiner, invisible operator or direction isolate (U+2060 to U+2069).
  ['get', 'memory/entries/x%E2%81%A0y.md'],
  ['get', 'memory/entries/x%E2%81%A4y.md'],
  ['get', 'memory/entries/x%E2%81%A6y.md'],
  ['get', 'memory/entries/x%E2%81%A9y.md'],
  ['get', 'memory/entries/x%E2%81%A6y/z.md'],
  // No byte order mark (U+FEFF), at the start or anywhere else.
  ['get', 'memory/entries/%EF%BB%BFx.md'],
  ['get', 'memory/entries/x%EF%BB%BFy.md'],
  ['get', 'memory/entries/%EF%BB%BFnotes/z.md'],
  ['get', 'memory/entries/notes/x%EF%BB%BF.md'],
  // Past the longest id the gateway lists (512 characters).
  ['get', `memory/entries/${'m'.repeat(510)}.md`],
  ['get', `memory/entries/${'m/'.repeat(255)}mm.md`],
  ['get', `memory/entries/${'m'.repeat(4000)}.md`],
];

/** What each caller should get from an allowlisted endpoint. */
function expectedStatus(caller, endpoint) {
  if (caller === 'none') {
    return 401;
  }
  if (caller === 'adminOnly' || caller === 'noAdminAccess' || caller === 'tenant') {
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
  let server;
  let fetchMock;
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
    app.use(express.json());
    app.use((req, _res, next) => {
      const caller = req.get('x-test-caller');
      if (caller && CALLERS[caller]) {
        req.user = CALLERS[caller];
      }
      next();
    });
    app.use('/api/mindstone', router);
    server = await listen(app);
  });

  afterAll(async () => {
    await close(server);
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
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

  function call(caller, { method, path }) {
    const req = request(server)[method](`/api/mindstone/admin/${path}`);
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
      ['patch', 'skills/drafts'],
      ['patch', 'skills/weekly-report'],
      ['delete', 'skills'],
      ['delete', 'skills/weekly-report'],
      ['delete', 'skills/drafts'],
      ['delete', 'skills/drafts/'],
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
      // The memory viewer: the rows are below, and are also sent unnormalized in their own test.
      ...MEMORY_OUTSIDE,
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

  it('sends a KB folder name to the gateway as one encoded segment (MindStone-Agent #166)', async () => {
    const response = await request(server)
      .post('/api/mindstone/admin/knowledgebases/HR%20Policies%20%231%20%C3%A9%3F%25/reembed')
      .set('x-test-caller', 'manage')
      .send({});
    expect(response.status).toBe(200);
    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'http://gateway.test:19790/admin/knowledgebases/HR%20Policies%20%231%20%C3%A9%3F%25/reembed',
    );
  });

  it('calls the gateway with its own credentials and the session user, not the browser headers', async () => {
    await request(server)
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
      await request(server).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'manage');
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
      await request(server).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'manage');
      expect([path, fetchMock.mock.calls[0]?.[0]]).toEqual([path, expected]);
    }
    // A write never carries it.
    for (const write of ['skills/drafts', 'skills/weekly-report/install']) {
      fetchMock.mockClear();
      await request(server)
        .post(`/api/mindstone/admin/${write}?source=draft`)
        .set('x-test-caller', 'manage')
        .send({});
      expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://gateway.test:19790/admin/${write}`);
    }
    for (const bad of ['Draft', 'drafts', '', 'x', '%2F..', 'draft&source=builtin']) {
      fetchMock.mockClear();
      const response = await request(server)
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
      await request(server).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'manage');
      expect([path, fetchMock.mock.calls[0]?.[0]]).toEqual([path, expected]);
    }
    for (const bad of ['-1', '1.5', 'abc', '1000', '', '%2F..', '5&lines=6']) {
      fetchMock.mockClear();
      const response = await request(server)
        .get(`/api/mindstone/admin/logs?lines=${bad}`)
        .set('x-test-caller', 'manage');
      expect([bad, response.status]).toEqual([bad, 400]);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it('refuses every memory viewer path outside the allowlist when it arrives exactly as written', async () => {
    const send = async (method, path) => (await sendAsWritten(server, method, path)).status;
    // The path reaches the route as sent: an allowed id is passed on, so a refusal is the rule's.
    expect(await send('get', 'memory/entries/notes/project.md')).toBe(200);
    fetchMock.mockClear();
    const unnormalized = [
      ...MEMORY_OUTSIDE,
      // Rows the test client would turn into an allowed path before sending.
      ['get', 'memory/entries/notes/%2E%2E/x.md'],
      ['get', 'memory/entries/%2E/x.md'],
      ['get', 'memory/entries/./x.md'],
      ['get', 'memory/entries/notes/../x.md'],
      ['get', 'memory/entries/notes/./x.md'],
      ['get', 'memory/entries/notes/%2E/x.md'],
      ['get', 'memory/entries/notes/.%2e/x.md'],
      ['get', 'memory/entries/notes/x.md/..'],
      ['get', 'memory/entries/notes/x.md/.'],
    ];
    for (const [method, path] of unnormalized) {
      expect([method, path.slice(0, 80), await send(method, path)]).toEqual([
        method,
        path.slice(0, 80),
        404,
      ]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('takes the memory viewer paths only when memory and entries are written out, with a real slash after each', async () => {
    // Each of these decodes to a path the two rules allow, so only the written form refuses it.
    const encoded = [
      'memory%2Fentries',
      'memory%2fentries',
      'memory%2Fentries?q=plan&offset=200',
      'memory%2Fentries%2Fnotes%2Fproject.md',
      'memory%2Fentries/notes/project.md',
      'memory/entries%2Fnotes%2Fproject.md',
      'memory/entries%2Fnotes/project.md',
      'memory/entries%2FMEMORY.md',
      '%6Demory/entries',
      'memory/entrie%73',
      'memory/%65ntries/notes/project.md',
    ];
    for (const caller of ['readOnly', 'manage']) {
      for (const path of encoded) {
        const answer = await sendAsWritten(server, 'get', path, caller);
        expect([path, answer.status, JSON.parse(answer.text)]).toEqual([
          path,
          404,
          { ok: false, error: 'unknown MindStone admin endpoint' },
        ]);
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // Written out, the same paths are passed on; an encoded slash inside the id is part of a name.
    const base = 'http://gateway.test:19790/admin';
    for (const [path, upstream] of [
      ['memory/entries', `${base}/memory/entries`],
      ['memory/entries?q=plan&offset=200', `${base}/memory/entries?q=plan&offset=200`],
      ['memory/entries/notes/project.md', `${base}/memory/entries/notes/project.md`],
      ['memory/entries/notes%2Fproject.md', `${base}/memory/entries/notes%2Fproject.md`],
    ]) {
      fetchMock.mockClear();
      const answer = await sendAsWritten(server, 'get', path, 'readOnly');
      expect([path, answer.status, fetchMock.mock.calls[0]?.[0]]).toEqual([path, 200, upstream]);
    }
  });

  it('sends a memory entry id to the gateway name by name, each one encoded again', async () => {
    const cases = [
      ['notes/project.md', 'notes/project.md'],
      ['my%20notes/plan%20%231%20%C3%A9%3F%25.md', 'my%20notes/plan%20%231%20%C3%A9%3F%25.md'],
      // An encoded slash inside a name stays encoded on the way out; the gateway reads the same id.
      ['notes%2Fproject.md', 'notes%2Fproject.md'],
    ];
    for (const [path, expected] of cases) {
      fetchMock.mockClear();
      const response = await request(server)
        .get(`/api/mindstone/admin/memory/entries/${path}`)
        .set('x-test-caller', 'readOnly');
      expect([path, response.status]).toEqual([path, 200]);
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        `http://gateway.test:19790/admin/memory/entries/${expected}`,
      );
      expect(fetchMock.mock.calls[0]?.[1].method).toBe('GET');
      expect(fetchMock.mock.calls[0]?.[1].body).toBeUndefined();
    }
  });

  it('a regular user, or an admin who may not read the config, is refused both memory viewer paths', async () => {
    for (const path of ['memory/entries', 'memory/entries/notes/project.md']) {
      for (const [caller, status] of [
        ['none', 401],
        ['noAdminAccess', 403],
        ['adminOnly', 403],
        ['tenant', 403],
      ]) {
        const response = await call(caller, { method: 'get', path });
        expect([path, caller, response.status]).toEqual([path, caller, status]);
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('forwards only q and a digits-only offset, and only on the memory entries list', async () => {
    const base = 'http://gateway.test:19790/admin';
    const cases = [
      ['memory/entries', `${base}/memory/entries`],
      ['memory/entries?q=plan', `${base}/memory/entries?q=plan`],
      ['memory/entries?offset=200', `${base}/memory/entries?offset=200`],
      ['memory/entries?offset=200&q=plan', `${base}/memory/entries?q=plan&offset=200`],
      ['memory/entries?q=', `${base}/memory/entries?q=`],
      // The filter text is encoded again, so it can never add a parameter or a path.
      [
        'memory/entries?q=a%20b%26offset%3D5%23%2F..%3F&x=1',
        `${base}/memory/entries?q=a%20b%26offset%3D5%23%2F..%3F`,
      ],
      [`memory/entries?q=${'q'.repeat(200)}`, `${base}/memory/entries?q=${'q'.repeat(200)}`],
      ['memory/entries?offset=999999', `${base}/memory/entries?offset=999999`],
      ['memory/entries?x=1&all=1&lines=5', `${base}/memory/entries`],
      ['memory/entries?q[x]=a&offset[]=5', `${base}/memory/entries`],
      // Never on one entry, or anywhere else.
      [
        'memory/entries/notes/project.md?q=plan&offset=5',
        `${base}/memory/entries/notes/project.md`,
      ],
      ['status?q=plan&offset=5', `${base}/status`],
      ['skills?q=plan&offset=5', `${base}/skills`],
      ['logs?q=plan&offset=5', `${base}/logs`],
    ];
    for (const [path, expected] of cases) {
      fetchMock.mockClear();
      await request(server).get(`/api/mindstone/admin/${path}`).set('x-test-caller', 'readOnly');
      expect([path, fetchMock.mock.calls[0]?.[0]]).toEqual([path, expected]);
    }
    const bad = [
      `q=${'q'.repeat(201)}`,
      'q=a&q=b',
      'offset=-1',
      'offset=1.5',
      'offset=abc',
      'offset=',
      'offset=1000000',
      'offset=1&offset=2',
      'offset=%2F..',
      'q=plan&offset=x',
    ];
    for (const queryString of bad) {
      fetchMock.mockClear();
      const response = await request(server)
        .get(`/api/mindstone/admin/memory/entries?${queryString}`)
        .set('x-test-caller', 'readOnly');
      expect([queryString.slice(0, 40), response.status]).toEqual([queryString.slice(0, 40), 400]);
      expect(fetchMock).not.toHaveBeenCalled();
    }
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
    await request(server)
      .post('/api/mindstone/admin/memory/check?embeddingProvider=x')
      .set('x-test-caller', 'manage')
      .send({ embeddingProvider: 'ollama:nomic-embed-text' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://gateway.test:19790/admin/memory/check');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ embeddingProvider: 'ollama:nomic-embed-text' });
  });

  it("never forwards the browser's own If-Match header", async () => {
    await request(server)
      .patch('/api/mindstone/admin/config/memory')
      .set('x-test-caller', 'manage')
      .set('if-match', '"abc123"')
      .send({ value: 1 });
    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init.headers).has('if-match')).toBe(false);
  });

  it('refuses a malformed ifMatch instead of dropping it', async () => {
    const response = await request(server)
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
      const compressedServer = await listen(compressed);
      try {
        const started = Date.now();
        const firstByteAfter = await new Promise((resolve, reject) => {
          const req = http.request(
            {
              host: LOOPBACK,
              port: compressedServer.address().port,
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
        await close(compressedServer);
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
  let server;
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

  beforeAll(async () => {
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
    server = await listen(app);
  });

  afterAll(async () => {
    await close(server);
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
    const req = request(server)
      .get(`/api/mindstone/files/${path}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    return caller === 'none' ? req : req.set('x-test-caller', caller);
  };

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
