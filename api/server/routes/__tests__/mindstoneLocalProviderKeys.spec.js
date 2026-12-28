/**
 * A local provider's registration through the Console's admin proxy (routes/mindstone.js): a local provider's key
 * comes only from a stored secret or its own MINDSTONE_LOCAL_<ID>_API_KEY, and Ollama Cloud's only from a stored
 * secret, OLLAMA_API_KEY or MINDSTONE_OLLAMA_CLOUD_API_KEY, so a `POST providers/<preset>` whose `env` names any
 * other variable is refused here, with the rule and the fix, and never reaches the gateway.
 * Pinned on the wire against a stub gateway that records every request as it arrives.
 * scripts/mindstone-local-provider-keys-mutation.mjs removes the check and checks the tests named for it fail.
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

/** Each local preset and its provider's own variable (MindStone-Agent: MINDSTONE_LOCAL_<ID>_API_KEY). */
const LOCAL = [
  ['ollama', 'MINDSTONE_LOCAL_OLLAMA_API_KEY'],
  ['lmstudio', 'MINDSTONE_LOCAL_LMSTUDIO_API_KEY'],
  ['openai-compatible', 'MINDSTONE_LOCAL_LOCAL_OPENAI_API_KEY'],
];
/** Ollama Cloud's two variables (MindStone-Agent's names). */
const CLOUD = ['OLLAMA_API_KEY', 'MINDSTONE_OLLAMA_CLOUD_API_KEY'];
const { providerKeyFix } = require('@librechat/api');
/** The fixes, in the gateway's words (PROVIDER_KEY_TEXTS). */
const CLOUD_FIX = providerKeyFix('ollama-cloud');
const LOCAL_FIX = {
  ollama: providerKeyFix('ollama'),
  lmstudio: providerKeyFix('lmstudio'),
  'openai-compatible': providerKeyFix('local-openai'),
};
/** Every other source: other variables, a template, a command, another provider's own variable, not a name. */
const refusedFor = (own) => [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'EMBEDDER_API_KEY',
  'FOO_API_KEY',
  '${ANTHROPIC_API_KEY}',
  '!printf key',
  ...LOCAL.map(([, name]) => name).filter((name) => name !== own),
  ...CLOUD.filter((name) => name !== own),
  42,
];

let gateway;
let consoleServer;
/** What the gateway received, in order. */
let seen;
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
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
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
});

function register(caller, preset, body) {
  return request(consoleServer)
    .post(`/api/mindstone/admin/providers/${preset}`)
    .set('x-test-caller', caller)
    .send(body);
}

describe('a local provider registration through the proxy', () => {
  it.each(LOCAL)('refused before the gateway: %s with any env but its own', async (preset, own) => {
    for (const env of refusedFor(own)) {
      seen = [];
      const res = await register('manage', preset, { env, baseUrl: 'http://127.0.0.1:9/v1' });
      expect([env, res.status]).toEqual([env, 400]);
      expect([env, res.body.ok]).toEqual([env, false]);
      expect([env, res.body.error.includes(LOCAL_FIX[preset])]).toEqual([env, true]);
      expect([env, seen.length]).toEqual([env, 0]);
    }
  });

  it.each(LOCAL)('reaches the gateway: %s with its own variable', async (preset, own) => {
    const body = { env: own, baseUrl: 'http://127.0.0.1:9/v1' };
    const res = await register('manage', preset, body);
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(`${seen[0].method} ${seen[0].url}`).toBe(`POST /admin/providers/${preset}`);
    expect(JSON.parse(seen[0].body)).toEqual(body);
  });

  it('refused before the gateway: ollama-cloud with any env but its two variables', async () => {
    const cloudRefused = refusedFor(undefined).filter((env) => !CLOUD.includes(env));
    for (const env of [...cloudRefused, '${OLLAMA_API_KEY}', '$OLLAMA_API_KEY']) {
      seen = [];
      const res = await register('manage', 'ollama-cloud', { env, models: ['m1'] });
      expect([env, res.status]).toEqual([env, 400]);
      expect([env, res.body.ok]).toEqual([env, false]);
      expect([env, res.body.error.includes(CLOUD_FIX)]).toEqual([env, true]);
      expect([env, seen.length]).toEqual([env, 0]);
    }
  });

  it.each(CLOUD)('reaches the gateway: ollama-cloud with %s', async (env) => {
    const body = { env, models: ['m1'] };
    const res = await register('manage', 'ollama-cloud', body);
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(`${seen[0].method} ${seen[0].url}`).toBe('POST /admin/providers/ollama-cloud');
    expect(JSON.parse(seen[0].body)).toEqual(body);
  });

  it('reaches the gateway: a stored secret and no key', async () => {
    for (const [preset, body] of [
      ['ollama', { secret: 'ollama.key' }],
      ['lmstudio', { baseUrl: 'http://127.0.0.1:1234/v1' }],
      ['ollama-cloud', { secret: 'ollama-cloud.key' }],
    ]) {
      seen = [];
      const res = await register('manage', preset, body);
      expect([preset, res.status]).toEqual([preset, 200]);
      expect([preset, seen.length]).toEqual([preset, 1]);
    }
  });

  it('a caller without the manage capability is refused first, as before', async () => {
    const res = await register('readOnly', 'ollama', { env: 'FOO_API_KEY' });
    expect(res.status).toBe(403);
    expect(seen).toHaveLength(0);
  });
});
