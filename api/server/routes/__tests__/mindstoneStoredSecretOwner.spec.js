/**
 * The stored secret ownership rule through the Console's admin proxy (routes/mindstone.js): a stored secret is used
 * only by what stored it, so a registration naming, as a key, a secret whose name gives another owner (a local or
 * hosted provider's key, an enterprise endpoint's key or secret header, an MCP server's token, the web search key) is
 * refused here, with the rule and the fix, and never reaches the gateway. A name that gives no owner goes on to the
 * gateway, which decides by its records. Pinned on the wire against a stub gateway that records every request.
 * scripts/mindstone-stored-secret-owner-mutation.mjs removes the check and checks the tests named for it fail.
 *
 * requireCapability is a stand-in that checks the capability names the route asks for, as in mindstone.spec.js.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');
const {
  testIdentityKey,
} = require('../../../../packages/api/src/utils/__tests__/helpers/identity');

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) =>
    req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability:
    (capability, options = {}) =>
    (req, res, next) => {
      if (options.platformOnly && req.user.tenantId) {
        return res.status(403).json({ message: 'Forbidden' });
      }
      return req.user.capabilities.includes(capability)
        ? next()
        : res.status(403).json({ message: 'Forbidden' });
    },
}));

const { SystemCapabilities } = require('@librechat/data-schemas');

const KEY = testIdentityKey();
const ALL = [
  SystemCapabilities.ACCESS_ADMIN,
  SystemCapabilities.READ_CONFIGS,
  SystemCapabilities.MANAGE_CONFIGS,
];
const CALLERS = {
  manage: { id: '6650f1c2a9b3e4d5f6a7b811', role: 'ADMIN', capabilities: ALL },
  readOnly: {
    id: '6650f1c2a9b3e4d5f6a7b812',
    role: 'ADMIN',
    capabilities: [SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.READ_CONFIGS],
  },
};

let gateway;
let consoleServer;
/** What the gateway received, in order. */
let seen;
/** What the gateway answers: { status, body }; a 200 by default. */
let reply;
let savedEnv;
let savedAgent;

beforeAll(async () => {
  savedEnv = Object.fromEntries(
    [
      'MINDSTONE_GATEWAY_URL',
      'MINDSTONE_GATEWAY_TOKEN',
      'MINDSTONE_ADMIN_TOKEN',
      'MINDSTONE_IDENTITY_SIGNING_KEY',
    ].map((name) => [name, process.env[name]]),
  );
  gateway = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
  process.env.MINDSTONE_IDENTITY_SIGNING_KEY = KEY.privateKey;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const caller = CALLERS[req.headers['x-test-caller']];
    req.user = caller ? { ...caller } : undefined;
    next();
  });
  app.use('/api/mindstone', require('../mindstone'));
  // Each request gets its own connection (see mindstone.spec.js).
  savedAgent = http.globalAgent;
  http.globalAgent = new http.Agent({ keepAlive: false });
  await new Promise((resolve) => {
    consoleServer = app.listen(0, '127.0.0.1', resolve);
  });
});

afterAll(async () => {
  http.globalAgent = savedAgent;
  await new Promise((resolve) => consoleServer.close(resolve));
  await new Promise((resolve) => gateway.close(resolve));
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  seen = [];
  reply = { status: 200, body: { ok: true } };
});

function send(method, path, body) {
  return request(consoleServer)
    [method.toLowerCase()](`/api/mindstone/admin/${path}`)
    .set('x-test-caller', 'manage')
    .send(body);
}

/** Each request naming another owner's secret, and the secret's name. */
const REFUSED = [
  [
    'POST',
    'providers/openai-compatible',
    { secret: 'provider-openai.key', baseUrl: 'http://127.0.0.1:9/v1' },
    'provider-openai.key',
  ],
  ['POST', 'providers/lmstudio', { secret: 'mcp-docs.token' }, 'mcp-docs.token'],
  [
    'POST',
    'providers/ollama-cloud',
    { secret: 'web-search-brave', models: ['m1'] },
    'web-search-brave',
  ],
  [
    'POST',
    'providers/enterprise/enterprise-openai',
    { baseUrl: 'https://llm.example.com/v1', secret: 'enterprise-azure.secret' },
    'enterprise-azure.secret',
  ],
  [
    'POST',
    'providers/enterprise/enterprise-openai',
    {
      baseUrl: 'https://llm.example.com/v1',
      secret: 'enterprise-openai.secret',
      headers: { 'X-A': { secret: 'telegram-bot.token' } },
    },
    'telegram-bot.token',
  ],
  ['POST', 'auth/anthropic', { secret: 'provider-openai.key' }, 'provider-openai.key'],
  [
    'POST',
    'mcp/servers/other',
    { url: 'https://mcp.example.com/mcp', secret: 'mcp-docs.token' },
    'mcp-docs.token',
  ],
  [
    'PATCH',
    'config/tools',
    { web: { search: { provider: 'brave', tokenFile: 'secrets/provider-openai.key' } } },
    'provider-openai.key',
  ],
];

/** The same requests with the user's own secret, or one whose name gives no owner: the gateway decides. */
const PASSED = [
  [
    'POST',
    'providers/openai-compatible',
    { secret: 'local-openai.key', baseUrl: 'http://127.0.0.1:9/v1' },
  ],
  ['POST', 'providers/lmstudio', { secret: 'mine.secret' }],
  ['POST', 'providers/ollama-cloud', { secret: 'ollama-cloud.key', models: ['m1'] }],
  [
    'POST',
    'providers/enterprise/enterprise-openai',
    {
      baseUrl: 'https://llm.example.com/v1',
      secret: 'enterprise-openai.secret',
      headers: { 'X-A': { secret: 'enterprise-openai.header-x-a' } },
    },
  ],
  ['POST', 'auth/anthropic', { secret: 'provider-anthropic.key' }],
  ['POST', 'mcp/servers/docs', { url: 'https://mcp.example.com/mcp', secret: 'mcp-docs.token' }],
  [
    'PATCH',
    'config/tools',
    { web: { search: { provider: 'brave', tokenFile: 'secrets/web-search-brave' } } },
  ],
];

describe('a stored secret named through the proxy', () => {
  it.each(REFUSED)(
    "refused before the gateway: %s %s naming another owner's secret",
    async (method, path, body, name) => {
      const res = await send(method, path, body);
      expect(res.status).toBe(400);
      expect(res.body.ok).toBe(false);
      expect(res.body.error).toContain(name);
      expect(res.body.error).toContain('the stored secret ownership rule');
      expect(res.body.error).toContain('Fix: ');
      expect(seen).toHaveLength(0);
    },
  );

  it.each(PASSED)(
    'reaches the gateway: %s %s with its own secret or one the gateway decides',
    async (method, path, body) => {
      const res = await send(method, path, body);
      expect(res.status).toBe(200);
      expect(seen).toHaveLength(1);
      expect(JSON.parse(seen[0].body)).toEqual(body);
    },
  );

  it.each(PASSED)(
    "the gateway's 422 (a secret entered for another address) reaches the page as it was sent: %s %s",
    async (method, path, body) => {
      const error =
        'the stored secret local-openai.key was entered for http://127.0.0.1:9, not for http://127.0.0.1:10, ' +
        'and a stored secret is used only by what stored it, and sent only to the address it was entered for ' +
        '(the stored secret ownership rule). Fix: enter the key again where it is set.';
      reply = {
        status: 422,
        body: {
          error,
          errors: [{ path: 'tools.web.search.tokenFile', error }],
        },
      };
      const res = await send(method, path, body);
      expect(res.status).toBe(422);
      expect(res.body).toEqual(reply.body);
      expect(seen).toHaveLength(1);
    },
  );

  /**
   * The gateway's 409 on storing or deleting a secret whose name it can't confirm is its own: another stored secret's
   * name differs only in case or in letters the host's filesystem treats as the same (name_folded), or the secrets
   * folder can't be listed or searched (folder_unlisted). Each sentence is the gateway's, for that method.
   */
  const FOLDER_UNLISTED =
    "the stored secrets folder can't be listed or searched, so this name can't be confirmed; make the folder listable and searchable by the gateway on the gateway host";
  const NAME_REFUSALS = [
    [
      'POST',
      'name_folded',
      "another stored secret's name differs from mcp-docs.token only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one",
    ],
    [
      'DELETE',
      'name_folded',
      "no stored secret is named exactly mcp-docs.token; another one's name differs from it only in case or in letters the gateway host's filesystem treats as the same, and it is left as it is",
    ],
    ['POST', 'folder_unlisted', FOLDER_UNLISTED],
    ['DELETE', 'folder_unlisted', FOLDER_UNLISTED],
  ];
  it.each(NAME_REFUSALS)(
    "the gateway's 409 on a stored secret's name reaches the page as it was sent: %s secrets/<name> (%s)",
    async (method, _reason, error) => {
      reply = { status: 409, body: { error } };
      const res = await send(
        method,
        'secrets/mcp-docs.token',
        method === 'POST' ? { value: 'FAKE-value' } : undefined,
      );
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ method, url: '/admin/secrets/mcp-docs.token' });
    },
  );

  it('a caller without the manage capability is refused first, as before', async () => {
    const res = await request(consoleServer)
      .post('/api/mindstone/admin/providers/ollama')
      .set('x-test-caller', 'readOnly')
      .send({ secret: 'provider-openai.key' });
    expect(res.status).toBe(403);
    expect(seen).toHaveLength(0);
  });
});
