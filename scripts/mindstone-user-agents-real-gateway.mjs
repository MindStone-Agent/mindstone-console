#!/usr/bin/env node
/**
 * A User's own agents (console #267) against the real MindStone-Agent gateway, built from source. Opt-in, not in
 * CI. The Console's real router (api/server/routes/mindstoneUserAgents.js) runs in this process, with a signed-in
 * session stood in for as the specs do (so no MongoDB), and the gateway runs from a MindStone-Agent checkout on a
 * local model stub that lists two models and is never asked to answer (no Docker, nothing leaves the machine).
 *
 *   E2E_MSA_DIR=/path/to/MindStone-Agent npm run test:mindstone-user-agents-real
 *
 * E2E_MSA_DIR is a MindStone-Agent checkout (main 62daf41a or later): it is installed when it has no
 * node_modules and built (`npm run build:pi` when its vendored Pi isn't built yet, then
 * `npm run build:mindstone`) unless E2E_MSA_SKIP_BUILD=1. The Console's packages must be
 * built (`npm run build:packages`). The gateway listens on MINDSTONE_SMOKE_PORT_BASE + 150 (default 19950);
 * the run refuses to start when that port is taken.
 *
 * What it checks, each through the Console's router:
 *   RG1 two Users and an Admin each create an agent and list only their own
 *   RG2 the gateway's not-found answer for another user's agent and for an unknown id has the same bytes as the
 *       router's own refusal of a malformed id (ua- and 62, UA-abc)
 *   RG3 an agent whose id is ua- and 61 characters (64 in all): its owner renames it (both accept the id); for
 *       another user it is the same not-found answer
 *   RG4 without the Console's signing key: the gateway's refusal reaches the browser as 502
 *       identity_signature_required, never 401
 *   RG5 no model to choose: a create is 503 no_models with the gateway's own sentence
 *   RG6 Users' agents off: the gateway's plain not-found, passed through
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = join(ROOT, 'api');
const MSA = process.env.E2E_MSA_DIR ? resolve(process.env.E2E_MSA_DIR) : '';
if (!MSA || !existsSync(join(MSA, 'scripts', 'start-gateway.sh'))) {
  console.log('FAIL set E2E_MSA_DIR to a MindStone-Agent checkout');
  process.exit(2);
}
const PORT = Number(process.env.MINDSTONE_SMOKE_PORT_BASE ?? 19800) + 150;
const BASE = `http://127.0.0.1:${PORT}`;
const RAND = Math.random().toString(36).slice(2);
const SERVICE_TOKEN = `user-agents-real-gateway-${RAND}`;
const ADMIN_TOKEN = `user-agents-real-admin-${RAND}`;
const ETAG_RE = /^"[0-9a-f]{32}"$/;
/** ua- and 61: the longest id the gateway's route check takes, 64 characters in all. */
const LONG_ID = `ua-${'a1b2c3d4e5'.repeat(6)}z`;
const USERS = {
  one: { id: '6650f1c2a9b3e4d5f6a7c001', role: 'USER' },
  two: { id: '6650f1c2a9b3e4d5f6a7c002', role: 'USER' },
  admin: { id: '6650f1c2a9b3e4d5f6a7c003', role: 'ADMIN' },
};

const runtime = mkdtempSync(join(tmpdir(), 'mindstone-user-agents-real-'));
let gatewayProcess;
let modelStub;
let consoleServer;
let failures = 0;

function cleanup() {
  if (gatewayProcess && gatewayProcess.exitCode === null) gatewayProcess.kill('SIGTERM');
  modelStub?.close();
  consoleServer?.close();
  if (process.env.KEEP_RUNTIME === '1') console.log(`kept: ${runtime}`);
  else rmSync(runtime, { recursive: true, force: true });
}
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit(signal === 'SIGINT' ? 130 : 143));
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const check = (row, ok, what) => {
  if (ok) return;
  failures += 1;
  throw new Error(`${row}: ${what}`);
};
async function row(name, run) {
  try {
    await run();
    console.log(`ok ${name}`);
  } catch (error) {
    if (!String(error?.message).startsWith(name.split(' ')[0])) failures += 1;
    console.log(`FAIL ${error?.message ?? error}`);
  }
}

const portTaken = (port) =>
  new Promise((done) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.on('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.on('error', () => done(false));
  });

// --- The gateway, built from source ---
if (await portTaken(PORT)) {
  console.log(`FAIL port ${PORT} is in use; set MINDSTONE_SMOKE_PORT_BASE to a free range`);
  process.exit(1);
}
const env = {
  ...process.env,
  MINDSTONE_AGENT_RUNTIME_DIR: runtime,
  MINDSTONE_AGENT_GATEWAY_PORT: String(PORT),
  UA_REAL_GATEWAY_TOKEN: SERVICE_TOKEN,
  UA_REAL_ADMIN_TOKEN: ADMIN_TOKEN,
};
if (!existsSync(join(MSA, 'node_modules'))) {
  console.log('-- npm ci in E2E_MSA_DIR');
  execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: MSA, stdio: 'inherit' });
}
if (process.env.E2E_MSA_SKIP_BUILD !== '1') {
  // The vendored Pi first (the gateway's model registry is in it), then the MindStone packages.
  if (!existsSync(join(MSA, 'vendor/pi/packages/coding-agent/dist'))) {
    console.log('-- npm run build:pi in E2E_MSA_DIR');
    execFileSync('npm', ['run', 'build:pi'], { cwd: MSA, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  console.log('-- npm run build:mindstone in E2E_MSA_DIR');
  execFileSync('npm', ['run', 'build:mindstone'], {
    cwd: MSA,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
execFileSync('./scripts/init-runtime.sh', [], { cwd: MSA, env, stdio: 'ignore' });
const msaHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: MSA,
  encoding: 'utf8',
}).trim();

// A model stub: lists two models, answers nothing else (no turn is ever run here).
modelStub = createServer((req, res) => {
  if (req.method === 'GET' && req.url?.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: 'chat' }, { id: 'other' }] }));
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  return res.end('{}');
});
await new Promise((done) => modelStub.listen(0, '127.0.0.1', done));

process.env.MINDSTONE_AGENT_RUNTIME_DIR = runtime;
const core = await import(pathToFileURL(join(MSA, 'packages/mindstone-core/dist/index.js')).href);
const { generateIdentityKeys } = await import(
  pathToFileURL(join(MSA, 'scripts/lib/sign-identity.mjs')).href
);
const registered = core.upsertIsolatedProvider(
  join(runtime, 'pi-agent'),
  'stub',
  {
    name: 'Model stub',
    baseUrl: `http://127.0.0.1:${modelStub.address().port}/v1`,
    api: 'openai-completions',
    apiKey: 'stub-key',
    models: [{ id: 'chat', contextWindow: 32000 }, { id: 'other' }],
  },
  { replace: true },
);
if (!registered.wrote) {
  console.log(`FAIL the model stub was not registered: ${registered.error}`);
  process.exit(1);
}
const keys = generateIdentityKeys();
const dataDir = core.runtimePathsFromEnv().dataDir;
const configPath = join(dataDir, 'config.json');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
config.routing = {
  mode: 'pi-session',
  defaultAgentId: 'default',
  defaultModel: 'stub/chat',
  pi: { agentDir: join(runtime, 'pi-agent'), noSkills: true, noContextFiles: true },
};
config.agents = {
  ...(config.agents ?? {}),
  default: { ...(config.agents?.default ?? {}), id: 'default', defaultModel: 'stub/chat' },
};
config.onboarding = { ...(config.onboarding ?? {}), identity: { mode: 'defer' } };
config.multiUser = { enabled: true };
config.gateway = {
  ...(config.gateway ?? {}),
  auth: { mode: 'token', tokenEnv: 'UA_REAL_GATEWAY_TOKEN' },
  admin: { tokenEnv: 'UA_REAL_ADMIN_TOKEN' },
  consoleIdentity: { publicKeys: [keys.publicKey] },
};
const writeConfig = (value) => writeFileSync(configPath, JSON.stringify(value, null, 2));
writeConfig(config);
// User one's agent with the longest id the route check takes, made as the gateway makes one.
const seeded = core.createUserAgent(dataDir, {
  ownerKey: core.consoleUserOwnerKey(USERS.one.id),
  name: 'Long id',
  description: 'Seeded with a 64-character id.',
  model: 'stub/chat',
  rankedRecall: true,
  maxPerOwner: 5,
  configAgentIds: ['default'],
  newId: () => LONG_ID,
});
if (!seeded.ok || seeded.record.id !== LONG_ID) {
  console.log(`FAIL the 64-character agent was not seeded: ${JSON.stringify(seeded)}`);
  process.exit(1);
}

async function startGateway() {
  gatewayProcess = spawn('./scripts/start-gateway.sh', [], {
    cwd: MSA,
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  gatewayProcess.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  for (let i = 0; i < 120; i += 1) {
    const up = await fetch(`${BASE}/health`)
      .then((r) => r.ok)
      .catch(() => false);
    if (up) {
      // A signature dated within 2 s of the gateway's start is refused (identity_signature_before_restart).
      await sleep(3500);
      return;
    }
    if (gatewayProcess.exitCode !== null) break;
    await sleep(500);
  }
  console.log(`FAIL the gateway did not start\n${stderr}`);
  process.exit(1);
}
await startGateway();

// --- The Console's router, in this process ---
const require = createRequire(join(API, 'server', 'index.js'));
require('module-alias')({ base: API });
process.env.MINDSTONE_GATEWAY_URL = `${BASE}/v1`;
process.env.MINDSTONE_GATEWAY_TOKEN = SERVICE_TOKEN;
process.env.MINDSTONE_ADMIN_TOKEN = ADMIN_TOKEN;
process.env.MINDSTONE_IDENTITY_SIGNING_KEY = keys.privateKey;
// The signed-in session, stood in for as the specs do: the user named by a test header.
require.cache[require.resolve('~/server/middleware')] = {
  id: 'session-stand-in',
  loaded: true,
  exports: {
    requireJwtAuth: (req, res, next) =>
      req.user ? next() : res.status(401).json({ message: 'Unauthorized' }),
  },
};
const express = require('express');
const { resetMindStoneIdentityKey } = require('@librechat/api');
const userAgents = require('~/server/routes/mindstoneUserAgents');
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const who = USERS[req.headers['x-test-caller']];
  req.user = who ? { ...who } : undefined;
  next();
});
app.use('/api/mindstone/agents', userAgents);
await new Promise((done) => {
  consoleServer = app.listen(0, '127.0.0.1', done);
});

/** One browser request to the Console: { status, text, json, type, cache }. */
function browser(who, method, path, body) {
  return new Promise((done, fail) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: consoleServer.address().port,
        method,
        path: `/api/mindstone/agents${path}`,
        headers: {
          'x-test-caller': who,
          ...(payload ? { 'content-type': 'application/json' } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          done({
            status: res.statusCode,
            text,
            json,
            type: res.headers['content-type'],
            cache: res.headers['cache-control'],
          });
        });
      },
    );
    req.on('error', fail);
    req.end(payload);
  });
}
const form = (r) => JSON.stringify([r.status, r.text, r.type, r.cache]);
const ifMatch = (etag) => `?ifMatch=${encodeURIComponent(etag)}`;

console.log(`-- MindStone-Agent ${msaHead} on port ${PORT}; the Console's router in this process`);
const created = {};

await row('RG1 two Users and an Admin each create an agent and list only their own', async () => {
  for (const who of ['one', 'two', 'admin']) {
    const res = await browser(who, 'POST', '', {
      name: `Scout ${who}`,
      purpose: 'Finds sources.',
      model: 'stub/chat',
    });
    check('RG1', res.status === 201, `${who}'s create answered ${res.status} ${res.text}`);
    check('RG1', /^ua-[a-z0-9]{12}$/.test(res.json?.agent?.id ?? ''), `${who}'s id ${res.text}`);
    check('RG1', ETAG_RE.test(res.json.agent.etag ?? ''), `${who}'s etag ${res.text}`);
    created[who] = res.json.agent;
  }
  const lists = {};
  for (const who of ['one', 'two', 'admin']) {
    const res = await browser(who, 'GET', '');
    check('RG1', res.status === 200, `${who}'s list answered ${res.status}`);
    check('RG1', res.cache === 'private, no-store', `${who}'s list cache ${res.cache}`);
    lists[who] = res.json.agents.map((agent) => agent.id).sort();
  }
  const expected = {
    one: [created.one.id, LONG_ID].sort(),
    two: [created.two.id],
    admin: [created.admin.id],
  };
  check(
    'RG1',
    JSON.stringify(lists) === JSON.stringify(expected),
    `lists ${JSON.stringify(lists)}`,
  );
  console.log(`   lists: ${JSON.stringify(lists)}`);
});

await row("RG2 the gateway's not-found answer has the router's refusal bytes", async () => {
  const target = created.one;
  check('RG2', target, 'no agent of User one to aim at (RG1 failed)');
  const passed = [
    await browser('two', 'PATCH', `/${target.id}${ifMatch(target.etag)}`, { name: 'Taken' }),
    await browser('two', 'DELETE', `/${target.id}${ifMatch(target.etag)}`),
    await browser('one', 'PATCH', `/ua-zzzzzzzzzzzz${ifMatch(target.etag)}`, { name: 'X' }),
  ];
  const refused = [
    await browser('two', 'PATCH', `/ua-${'a'.repeat(62)}${ifMatch(target.etag)}`, { name: 'X' }),
    await browser('two', 'DELETE', '/UA-abc'),
  ];
  const expected = form(passed[0]);
  console.log(`   the gateway's answer, through the router: ${expected}`);
  check(
    'RG2',
    passed[0].status === 404 && passed[0].json?.code === 'agent_unavailable',
    `another user's id answered ${passed[0].status} ${passed[0].text}`,
  );
  for (const r of [...passed, ...refused]) {
    check('RG2', form(r) === expected, `${form(r)} differs from ${expected}`);
  }
  const still = await browser('one', 'GET', '');
  const mine = still.json.agents.find((agent) => agent.id === target.id);
  check('RG2', mine?.name === target.name, `User one's agent changed: ${JSON.stringify(mine)}`);
});

await row('RG3 a 61-character id after ua-: both accept it, for its owner only', async () => {
  const list = await browser('one', 'GET', '');
  const agent = list.json.agents.find((a) => a.id === LONG_ID);
  check(
    'RG3',
    agent && ETAG_RE.test(agent.etag ?? ''),
    `the seeded agent ${JSON.stringify(agent)}`,
  );
  const other = await browser('two', 'PATCH', `/${LONG_ID}${ifMatch(agent.etag)}`, {
    name: 'Not yours',
  });
  check(
    'RG3',
    other.status === 404 && other.json?.code === 'agent_unavailable',
    `another user's rename answered ${other.status} ${other.text}`,
  );
  const renamed = await browser('one', 'PATCH', `/${LONG_ID}${ifMatch(agent.etag)}`, {
    name: 'Long id renamed',
  });
  check(
    'RG3',
    renamed.status === 200 && renamed.json?.agent?.name === 'Long id renamed',
    `the owner's rename answered ${renamed.status} ${renamed.text}`,
  );
  check('RG3', renamed.json.agent.id === LONG_ID, `the id came back as ${renamed.json.agent.id}`);
  console.log(`   ${LONG_ID} (${LONG_ID.length} characters) renamed: ${renamed.status}`);
});

await row('RG4 without the signing key: 502 identity_signature_required, never 401', async () => {
  delete process.env.MINDSTONE_IDENTITY_SIGNING_KEY;
  resetMindStoneIdentityKey();
  try {
    for (const [method, path, body] of [
      ['GET', '', undefined],
      ['POST', '', { name: 'Unsigned', purpose: '', model: 'stub/chat' }],
    ]) {
      const res = await browser('one', method, path, body);
      check(
        'RG4',
        res.status === 502 && res.json?.code === 'identity_signature_required',
        `${method} answered ${res.status} ${res.text}`,
      );
    }
  } finally {
    process.env.MINDSTONE_IDENTITY_SIGNING_KEY = keys.privateKey;
    resetMindStoneIdentityKey();
  }
  const after = await browser('one', 'GET', '');
  check('RG4', after.status === 200, `signed again, the list answered ${after.status}`);
  check(
    'RG4',
    after.json.agents.every((agent) => agent.name !== 'Unsigned'),
    'the unsigned create made an agent',
  );
});

await row("RG5 no model to choose: 503 no_models with the gateway's own sentence", async () => {
  const { NO_MODELS_TEXT } = await import(
    pathToFileURL(join(MSA, 'packages/mindstone-gateway/dist/user-api.js')).href
  );
  const without = structuredClone(config);
  delete without.routing.defaultModel;
  delete without.agents.default.defaultModel;
  writeConfig(without);
  try {
    const res = await browser('two', 'POST', '', {
      name: 'No model',
      purpose: '',
      model: 'stub/chat',
    });
    check(
      'RG5',
      res.status === 503 &&
        res.json?.code === 'no_models' &&
        res.json?.error === NO_MODELS_TEXT &&
        res.json?.field === 'model',
      `answered ${res.status} ${res.text}`,
    );
    console.log(`   ${res.status} ${res.text}`);
  } finally {
    writeConfig(config);
  }
});

await row("RG6 Users' agents off: the gateway's plain not-found, passed through", async () => {
  writeConfig({ ...config, multiUser: { enabled: false } });
  try {
    const res = await browser('one', 'GET', '');
    check(
      'RG6',
      res.status === 404 && res.text === '{"ok":false,"error":"not found"}',
      `answered ${res.status} ${res.text}`,
    );
    check('RG6', res.cache === 'private, no-store', `cache ${res.cache}`);
  } finally {
    writeConfig(config);
  }
});

console.log(
  failures
    ? `\nreal gateway: ${failures} problem(s)`
    : '\nreal gateway: all 6 rows passed (RG1 to RG6)',
);
process.exit(failures ? 1 : 0);
