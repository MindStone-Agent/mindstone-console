#!/usr/bin/env node
/**
 * Bans and Teams links (Teams link: honor account bans) on a real Console server and the real MindStone-Agent
 * gateway, built from source, with its Teams connector on MindStone-Agent's own Teams stub. Opt-in, not in CI.
 * MongoDB is in memory and the model is MindStone-Agent's stub, so there is no Docker and nothing leaves the
 * machine. Each ban is a real one: the account's request on a route that refuses a non-browser client, scored at
 * the ban interval, so the Console's own `banViolation` writes it.
 *
 *   E2E_MSA_DIR=/path/to/MindStone-Agent node scripts/mindstone-teams-link-bans-real-gateway.mjs
 *
 * E2E_MSA_DIR is a MindStone-Agent checkout (main 98b4841e or later, with Teams links): it is installed when it
 * has no node_modules and built (`npm run build:pi` when its vendored Pi isn't built yet, then
 * `npm run build:mindstone`) unless E2E_MSA_SKIP_BUILD=1. The Console's packages must be built
 * (`npm run build:packages`) and so must its client (`client/dist/index.html`, which the server needs to start).
 * Ports: MINDSTONE_SMOKE_PORT_BASE (default 19800) plus 210 for the Console, 220 for the gateway, 221 for the
 * Teams stub, 230 for the model stub and 260 for MongoDB; the run refuses to start when one is taken.
 *
 * Three people link their Teams accounts (each sender's 1:1 message then runs as that person's own agent):
 *   RG-B0 before any ban, each linked sender's 1:1 message runs as its person's agent
 *   RG-B1 a ban ends the account's Teams link: the sender's next 1:1 message isn't the account's agent
 *   RG-B2 the banned account gets no link code and can't change its link's agent; a request from the banned
 *         address gets no code either; reading the link stays open
 *   RG-B3 the gateway down at the ban, then started again: the link is gone within one pass (30 s)
 *   RG-B4 the gateway down at the ban, then the Console restarted: its startup pass ends the link
 * Prints `ok <row>` or `FAIL <row>: ...` for each row and goes on; exits 1 if any row failed.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MSA = process.env.E2E_MSA_DIR ? resolve(process.env.E2E_MSA_DIR) : '';
if (!MSA || !existsSync(join(MSA, 'scripts', 'start-gateway.sh'))) {
  console.log('FAIL set E2E_MSA_DIR to a MindStone-Agent checkout');
  process.exit(2);
}
if (!existsSync(join(ROOT, 'client', 'dist', 'index.html'))) {
  console.log('FAIL client/dist/index.html is missing: build the client first (npm run frontend)');
  process.exit(2);
}
const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE ?? 19800);
const PORTS = {
  console: base + 210,
  gateway: base + 220,
  teams: base + 221,
  model: base + 230,
  mongo: base + 260,
};
const CONSOLE = `http://127.0.0.1:${PORTS.console}`;
const GATEWAY = `http://127.0.0.1:${PORTS.gateway}`;
const TEAMS = `http://127.0.0.1:${PORTS.teams}`;
const RAND = randomBytes(12).toString('hex');
const SERVICE_TOKEN = `teams-bans-gateway-${RAND}`;
const ADMIN_TOKEN = `teams-bans-admin-${RAND}`;
const APP_ID = '11111111-2222-3333-4444-555555555555';
const APP_SECRET = `teams-bans-secret-${RAND}`;
const TENANT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** Each person's address (the Console trusts one proxy hop) and Teams sender. */
const PEOPLE = {
  admin: { address: '198.51.100.40' },
  u: {
    address: '198.51.100.41',
    sender: '0a0a0a0a-0000-4000-8000-00000000000a',
    mark: 'IDENT-U-MARK',
  },
  v: { address: '198.51.100.41' },
  w: {
    address: '198.51.100.42',
    sender: '0b0b0b0b-0000-4000-8000-00000000000b',
    mark: 'IDENT-W-MARK',
  },
  x: {
    address: '198.51.100.43',
    sender: '0c0c0c0c-0000-4000-8000-00000000000c',
    mark: 'IDENT-X-MARK',
  },
};
/** A pass every 30 s (services/MindStone/teamsLinkRevokes.js); a little over one, for the gateway's restart. */
const ONE_PASS_MS = 35_000;

const runtime = mkdtempSync(join(tmpdir(), 'mindstone-teams-bans-real-'));
const modelRecord = join(runtime, 'model-bodies.jsonl');
const children = new Set();
let consoleProcess;
let gatewayProcess;
let mongoServer;
let failures = 0;

function cleanup() {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  if (process.env.KEEP_RUNTIME === '1') console.log(`kept: ${runtime}`);
  else rmSync(runtime, { recursive: true, force: true });
}
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit(signal === 'SIGINT' ? 130 : 143));
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const check = (row, ok, what) => {
  if (!ok) throw new Error(`${row}: ${what}`);
};
async function row(name, run) {
  try {
    await run();
    console.log(`ok ${name}`);
  } catch (error) {
    failures += 1;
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
/** Whether a server answers 2xx at this address. */
const answers = (url) =>
  fetch(url)
    .then((r) => r.ok)
    .catch(() => false);
async function until(check, ms, step = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(step);
  }
  return false;
}
function start(command, args, options, label) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'ignore', 'pipe'] });
  children.add(child);
  child.tail = '';
  child.stderr.on('data', (chunk) => {
    child.tail = (child.tail + chunk).slice(-4000);
  });
  child.on('exit', () => children.delete(child));
  child.label = label;
  return child;
}
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  if (!(await Promise.race([exited.then(() => true), sleep(10_000).then(() => false)]))) {
    child.kill('SIGKILL');
    await exited;
  }
}

for (const [name, port] of Object.entries(PORTS)) {
  if (await portTaken(port)) {
    console.log(
      `FAIL port ${port} (${name}) is in use; set MINDSTONE_SMOKE_PORT_BASE to a free range`,
    );
    process.exit(1);
  }
}

// --- The gateway, built from source ---
const gatewayEnv = {
  ...process.env,
  MINDSTONE_AGENT_RUNTIME_DIR: runtime,
  MINDSTONE_AGENT_GATEWAY_PORT: String(PORTS.gateway),
  TB_GATEWAY_TOKEN: SERVICE_TOKEN,
  TB_ADMIN_TOKEN: ADMIN_TOKEN,
  TB_TEAMS_APP_ID: APP_ID,
  TB_TEAMS_APP_SECRET: APP_SECRET,
  TB_TEAMS_TENANT_ID: TENANT,
  MINDSTONE_TEAMS_ALLOW_STUB: '1',
};
if (!existsSync(join(MSA, 'node_modules'))) {
  console.log('-- npm ci in E2E_MSA_DIR');
  execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: MSA, stdio: 'inherit' });
}
if (process.env.E2E_MSA_SKIP_BUILD !== '1') {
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
execFileSync('./scripts/init-runtime.sh', [], { cwd: MSA, env: gatewayEnv, stdio: 'ignore' });
const msaHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: MSA,
  encoding: 'utf8',
}).trim();

// The model stub: answers every turn; each request's body is recorded, so a row reads which agent ran.
start(
  process.execPath,
  [join(MSA, 'scripts', 'stub-openai-server.mjs')],
  {
    cwd: MSA,
    env: {
      ...process.env,
      STUB_OPENAI_PORT: String(PORTS.model),
      STUB_OPENAI_RECORD_BODIES: modelRecord,
    },
  },
  'model stub',
);
const teamsStub = start(
  process.execPath,
  [join(MSA, 'scripts', 'stub-teams-server.mjs')],
  {
    cwd: MSA,
    env: {
      ...process.env,
      STUB_TEAMS_PORT: String(PORTS.teams),
      STUB_TEAMS_APP_ID: APP_ID,
      STUB_TEAMS_APP_PASSWORD: APP_SECRET,
    },
  },
  'Teams stub',
);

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
    baseUrl: `http://127.0.0.1:${PORTS.model}/v1`,
    api: 'openai-completions',
    apiKey: 'stub-key',
    models: [{ id: 'chat', contextWindow: 32000 }],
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
const linksPath = join(dataDir, 'connectors', 'teams', 'links.json');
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
config.memory = { ...(config.memory ?? {}), vectorStore: 'sqlite-vec', autoRecall: false };
delete config.memory.embeddingProvider;
config.multiUser = { enabled: true };
config.session = { mode: 'per_surface' };
config.gateway = {
  ...(config.gateway ?? {}),
  port: PORTS.gateway,
  auth: { mode: 'token', tokenEnv: 'TB_GATEWAY_TOKEN' },
  admin: { tokenEnv: 'TB_ADMIN_TOKEN' },
  consoleIdentity: { publicKeys: [keys.publicKey] },
};
config.channels = {
  teams: {
    enabled: true,
    appIdEnv: 'TB_TEAMS_APP_ID',
    tokenEnv: 'TB_TEAMS_APP_SECRET',
    tenantIdEnv: 'TB_TEAMS_TENANT_ID',
    tokenUrl: `${TEAMS}/tenant/oauth2/v2.0/token`,
    openIdMetadataUrl: `${TEAMS}/v1/.well-known/openidconfiguration`,
    allowedServiceUrls: [`${TEAMS}/teams/`],
    allowedSenders: [PEOPLE.u.sender, PEOPLE.w.sender, PEOPLE.x.sender],
    queueDrainMs: 250,
  },
};
writeFileSync(configPath, JSON.stringify(config, null, 2));

async function startGateway() {
  gatewayProcess = start(
    './scripts/start-gateway.sh',
    [],
    { cwd: MSA, env: gatewayEnv },
    'gateway',
  );
  const up = await until(() => answers(`${GATEWAY}/health`), 60_000, 500);
  if (!up) {
    console.log(`FAIL the gateway did not start\n${gatewayProcess.tail}`);
    process.exit(1);
  }
  // A signature dated within 2 s of the gateway's start is refused (identity_signature_before_restart).
  await sleep(3500);
  const running = await until(() => {
    try {
      const status = readFileSync(join(dataDir, 'connectors', 'teams', 'status.json'), 'utf8');
      return status.includes('"running"');
    } catch {
      return false;
    }
  }, 15_000);
  if (!running) {
    console.log(`FAIL the Teams connector did not start\n${gatewayProcess.tail}`);
    process.exit(1);
  }
}

// --- MongoDB and the Console server ---
const consoleRequire = createRequire(join(ROOT, 'api', 'package.json'));
const { MongoMemoryServer } = consoleRequire('mongodb-memory-server');
mongoServer = await MongoMemoryServer.create({
  instance: { ip: '127.0.0.1', port: PORTS.mongo, dbName: 'teams-bans', args: ['--nounixsocket'] },
});
process.on('exit', () => mongoServer?.stop().catch(() => undefined));
const consoleEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR ?? tmpdir(),
  NODE_ENV: 'CI',
  HOST: '127.0.0.1',
  PORT: String(PORTS.console),
  MONGO_URI: `${mongoServer.getUri()}teams-bans`,
  E2E_USE_MEMORY_MONGO: 'false',
  E2E_RUNTIME_ENV_PATH: join(runtime, 'console-runtime-env.json'),
  DOMAIN_CLIENT: CONSOLE,
  DOMAIN_SERVER: CONSOLE,
  NO_INDEX: 'true',
  SEARCH: 'false',
  EMAIL_HOST: '',
  CREDS_KEY: randomBytes(32).toString('hex'),
  CREDS_IV: randomBytes(16).toString('hex'),
  JWT_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
  SESSION_EXPIRY: '3600000',
  REFRESH_TOKEN_EXPIRY: '3600000',
  ALLOW_REGISTRATION: 'true',
  ALLOW_EMAIL_LOGIN: 'true',
  ALLOW_SOCIAL_LOGIN: 'false',
  ALLOW_UNVERIFIED_EMAIL_LOGIN: 'true',
  CHECK_BALANCE: 'false',
  TITLE_CONVO: 'false',
  USE_REDIS: 'false',
  USE_REDIS_STREAMS: 'false',
  TRUST_PROXY: '1',
  LOGIN_MAX: '100',
  REGISTER_MAX: '100',
  LOGIN_VIOLATION_SCORE: '0',
  REGISTRATION_VIOLATION_SCORE: '0',
  BAN_VIOLATIONS: 'true',
  BAN_DURATION: String(2 * 60 * 60 * 1000),
  BAN_INTERVAL: '20',
  NON_BROWSER_VIOLATION_SCORE: '20',
  CONFIG_PATH: join(ROOT, 'mindstone', 'librechat.yaml'),
  MINDSTONE_GATEWAY_URL: `${GATEWAY}/v1`,
  MINDSTONE_GATEWAY_TOKEN: SERVICE_TOKEN,
  MINDSTONE_ADMIN_TOKEN: ADMIN_TOKEN,
  MINDSTONE_IDENTITY_SIGNING_KEY: keys.privateKey,
};
async function startConsole() {
  consoleProcess = start(
    process.execPath,
    [join(ROOT, 'e2e', 'setup', 'start-server.js')],
    { cwd: ROOT, env: consoleEnv },
    'Console',
  );
  const up = await until(() => answers(`${CONSOLE}/health`), 180_000, 500);
  if (!up) {
    console.log(`FAIL the Console did not start\n${consoleProcess.tail}`);
    process.exit(1);
  }
}

/** One request to the Console, as a browser from this person's address (or as `ua`). */
async function browser(who, method, path, { token, body, ua = BROWSER_UA } = {}) {
  const res = await fetch(CONSOLE + path, {
    method,
    headers: {
      'user-agent': ua,
      'content-type': 'application/json',
      'x-forwarded-for': PEOPLE[who].address,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json };
}
async function signUp(who) {
  const email = `${who}-${RAND.slice(0, 8)}@teams-bans.example.com`;
  const password = `Teams-bans-${RAND}`;
  await browser(who, 'POST', '/api/auth/register', {
    body: {
      name: `Person ${who}`,
      username: `p${who}${RAND.slice(0, 6)}`,
      email,
      password,
      confirm_password: password,
    },
  });
  const login = await browser(who, 'POST', '/api/auth/login', { body: { email, password } });
  if (login.status !== 200 || !login.json?.token) {
    console.log(`FAIL ${who} could not sign in: ${login.status} ${login.text.slice(0, 200)}`);
    process.exit(1);
  }
  Object.assign(PEOPLE[who], {
    id: String(login.json.user._id ?? login.json.user.id),
    role: login.json.user.role,
    token: login.json.token,
  });
}

// --- Teams: activities the stub signs and posts, and the replies it receives ---
const sentList = async () => (await (await fetch(`${TEAMS}/_test/sent`)).json()).sent;
async function dm(who, text) {
  const sender = PEOPLE[who].sender;
  const before = (await sentList()).length;
  const activity = {
    type: 'message',
    id: `act-${randomUUID()}`,
    timestamp: new Date().toISOString(),
    serviceUrl: `${TEAMS}/teams/`,
    channelId: 'msteams',
    from: { id: `29:${sender.slice(0, 8)}`, name: `Sender ${who}`, aadObjectId: sender },
    recipient: { id: `28:${APP_ID}`, name: 'MindStone' },
    conversation: {
      id: `a:dm-${sender.slice(0, 8)}`,
      conversationType: 'personal',
      tenantId: TENANT,
    },
    channelData: { tenant: { id: TENANT } },
    text,
  };
  await fetch(`${TEAMS}/_test/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: `${GATEWAY}/api/messages`, activity, jwt: {} }),
  });
  await until(async () => (await sentList()).length > before, 30_000, 100);
  await sleep(300);
  return (await sentList()).slice(before).map((entry) => entry.body.text);
}
/** Which agent the model ran as for the turn that carried `marker`: the identity marks in its request. */
function ranAs(marker) {
  let lines = [];
  try {
    lines = readFileSync(modelRecord, 'utf8').split('\n').filter(Boolean);
  } catch {
    return 'no model call';
  }
  const hit = lines.filter((line) => line.includes(marker)).pop();
  if (!hit) return 'no model call';
  const marks = ['u', 'w', 'x'].map((who) => PEOPLE[who].mark).filter((mark) => hit.includes(mark));
  return marks.length ? marks.join(',') : 'the connector agent';
}
const linkedSenders = () => {
  try {
    return Object.keys(JSON.parse(readFileSync(linksPath, 'utf8')).links);
  } catch {
    return [];
  }
};
const codesIssued = () => {
  try {
    return readFileSync(join(dataDir, 'admin', 'audit.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('"teams_link_code_issued"')).length;
  } catch {
    return 0;
  }
};
/** The real ban: a request the Console scores at the ban interval (a non-browser client on /api/agents). */
async function ban(who) {
  await browser(who, 'GET', '/api/agents', { token: PEOPLE[who].token, ua: 'curl/8.5.0' });
  const after = await browser(who, 'GET', '/api/agents', { token: PEOPLE[who].token });
  if (after.status !== 403) {
    throw new Error(`the ban on ${who} did not take: GET /api/agents answered ${after.status}`);
  }
}

// --- Setup ---
await startConsole();
for (const who of ['admin', 'u', 'v', 'w', 'x']) await signUp(who);
for (const who of ['u', 'w', 'x']) {
  const person = PEOPLE[who];
  if (person.role !== 'USER') {
    console.log(`FAIL ${who} is ${person.role}, not USER`);
    process.exit(1);
  }
  // The agent as the gateway makes one; its identity (its description) is in every turn's request.
  const made = core.createUserAgent(dataDir, {
    ownerKey: core.consoleUserOwnerKey(person.id),
    name: `Agent ${who}`,
    description: person.mark,
    model: 'stub/chat',
    rankedRecall: false,
    maxPerOwner: 5,
    configAgentIds: ['default'],
  });
  if (!made.ok) {
    console.log(`FAIL ${who}'s agent was not made: ${JSON.stringify(made)}`);
    process.exit(1);
  }
}
const teamsUp = await until(() => answers(`${TEAMS}/_test/sent`), 15_000);
if (!teamsUp) {
  console.log(`FAIL the Teams stub did not start\n${teamsStub.tail}`);
  process.exit(1);
}
await startGateway();
console.log(`-- MindStone-Agent ${msaHead}; ports ${JSON.stringify(PORTS)}`);

const ROWS = {
  B0: "RG-B0 before any ban, each linked sender runs as its person's agent",
  B1: "RG-B1 a ban ends the account's Teams link: the next 1:1 message isn't the account's agent",
  B2: 'RG-B2 the banned account and the banned address get no code and change no agent; the link stays readable',
  B3: 'RG-B3 the gateway down at the ban, then started again: the link is gone within one pass',
  B4: 'RG-B4 the gateway down at the ban, then the Console restarted: its startup pass ends the link',
};
const isLinked = (who) => linkedSenders().includes(PEOPLE[who].sender);
const linkRoute = (who, method, body) =>
  browser(who, method, '/api/mindstone-teams/link', { token: PEOPLE[who].token, body });
const codeRoute = (who) =>
  browser(who, 'POST', '/api/mindstone-teams/link-code', { token: PEOPLE[who].token });

await row(ROWS.B0, async () => {
  for (const who of ['u', 'w', 'x']) {
    const code = await codeRoute(who);
    const got = `${code.status} ${code.text.slice(0, 120)}`;
    check('RG-B0', code.status === 200 && code.json?.code, `${who}'s code: ${got}`);
    const linked = await dm(who, code.json.code);
    check('RG-B0', /linked/i.test(linked.join(' ')), `${who}'s link: ${JSON.stringify(linked)}`);
    await dm(who, `B0-${who}-MARK hello`);
    const ran = ranAs(`B0-${who}-MARK`);
    check('RG-B0', ran === PEOPLE[who].mark, `${who}'s message ran as ${ran}`);
  }
});

await row(ROWS.B1, async () => {
  await ban('u');
  const gone = await until(() => !isLinked('u'), 10_000);
  check('RG-B1', gone, `u is still linked 10 s after the ban: ${JSON.stringify(linkedSenders())}`);
  const replies = await dm('u', 'B1-MARK hello after the ban');
  check('RG-B1', replies.length > 0, 'no reply to the message after the ban');
  const ran = ranAs('B1-MARK');
  check('RG-B1', ran !== PEOPLE.u.mark, `the message after the ban ran as ${ran}`);
});

await row(ROWS.B2, async () => {
  const issued = codesIssued();
  const code = await codeRoute('u');
  const put = await linkRoute('u', 'PUT', { agentId: null });
  const fromAddress = await codeRoute('v');
  const read = await linkRoute('u', 'GET');
  const got = [code.status, put.status, fromAddress.status, read.status];
  check(
    'RG-B2',
    JSON.stringify(got) === '[403,403,403,200]',
    `code, agent change, the banned address's code, read: ${JSON.stringify(got)}`,
  );
  const more = codesIssued() - issued;
  check('RG-B2', more === 0, `the gateway issued ${more} code(s) after the ban`);
  check('RG-B2', read.json?.linked === false, `the read says linked=${read.json?.linked}`);
});

await row(ROWS.B3, async () => {
  await stop(gatewayProcess);
  await ban('w');
  // links.json is read from disk: the ban's own revoke couldn't reach the stopped gateway.
  check('RG-B3', isLinked('w'), 'w was not linked while the gateway was down');
  await startGateway();
  const restarted = Date.now();
  const gone = await until(() => !isLinked('w'), ONE_PASS_MS + 10_000, 500);
  const seconds = Math.round((Date.now() - restarted) / 1000);
  const inTime = gone && seconds <= ONE_PASS_MS / 1000;
  check('RG-B3', inTime, `w was still linked ${seconds} s after the gateway started`);
  console.log(`   RG-B3: the link was gone ${seconds} s after the gateway started again`);
  await dm('w', 'B3-MARK hello after the restart');
  check('RG-B3', ranAs('B3-MARK') !== PEOPLE.w.mark, `the message ran as ${ranAs('B3-MARK')}`);
});

await row(ROWS.B4, async () => {
  await stop(gatewayProcess);
  await ban('x');
  await stop(consoleProcess);
  await startGateway();
  check('RG-B4', isLinked('x'), 'x was not linked before the Console restarted');
  await startConsole();
  const gone = await until(() => !isLinked('x'), 20_000, 500);
  check('RG-B4', gone, 'x is still linked 20 s after the Console started again');
  await dm('x', 'B4-MARK hello after the Console restart');
  check('RG-B4', ranAs('B4-MARK') !== PEOPLE.x.mark, `the message ran as ${ranAs('B4-MARK')}`);
});

await stop(consoleProcess);
await stop(gatewayProcess);
await mongoServer.stop();
mongoServer = undefined;
console.log(
  failures
    ? `\nteams link bans, real gateway: ${failures} row(s) failed`
    : '\nteams link bans, real gateway: all rows passed',
);
process.exit(failures ? 1 : 0);
