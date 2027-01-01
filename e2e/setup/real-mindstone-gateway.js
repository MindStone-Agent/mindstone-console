/**
 * The real MindStone-Agent gateway for the Console's real-browser specs (console #268): built from source in a
 * MindStone-Agent checkout (E2E_MSA_DIR), run on a model stub, with no Docker and nothing leaving the machine. It is
 * the first web server of e2e/playwright.config.mindstone-real.ts; the Console is the second.
 *
 * What it runs, all on 127.0.0.1:
 * - MindStone-Agent's own model stub (scripts/stub-openai-server.mjs), registered as the provider `stub` with the
 *   models `stub/chat` and `stub/other`. It answers every chat turn with E2E_REAL_STUB_REPLY. The gateway reaches it
 *   through the control server's `/v1`, which holds each model request for E2E_REAL_MODEL_LATENCY_MS (1500 ms) as a
 *   real model takes a moment to answer: a turn never ends before the browser has opened its reply stream, which
 *   a page's first message takes most of a second to do.
 * - The gateway (scripts/start-gateway.sh) in a temporary runtime folder made by scripts/init-runtime.sh, with Users'
 *   agents on (`multiUser`, at most E2E_REAL_MAX_AGENTS each), token auth, the admin credential and the Console's
 *   public key (E2E_REAL_CONSOLE_PUBLIC_KEY; the config passes the private key to the Console). Two configured
 *   agents: `default` (Juniper) and `analyst` (Threat Analyst), each with a description.
 * - A control server for the specs (E2E_REAL_CONTROL_PORT). Each control makes the gateway give one of the answers
 *   the Console's user agents router has to show, so a spec can produce it through the page:
 *     POST /__control/signing  { refuse: true | false }  the gateway refuses the Console's signature (the router's
 *                                                         502), by trusting another key; false trusts the Console's
 *     POST /__control/pause    { ms }                    the gateway process is stopped for `ms` and then resumed:
 *                                                         a request in that time gets the router's 504 (15 s)
 *     POST /__control/hold-turns { on: true | false }    a User agent's turn is held after its owner check (the
 *                                                         gateway's MINDSTONE_TEST_TURN_PAUSE_FILE, at most 20 s), so
 *                                                         a DELETE of that agent waits for it (a long DELETE). Only in
 *                                                         a run started with E2E_REAL_HOLD_TURNS=1; otherwise 400
 *     GET  /__control/turn-held                           { reached }: a held turn got to its pause (the same rule)
 *     POST /__control/unremovable { agentId, on }         the agent's folder holds a folder it can't remove, so its
 *                                                         removal answers 202 with `finished: false`; `on: false`
 *                                                         lets the next removal finish
 *     POST /__control/config   { multiUser }              merges into the gateway's multiUser config (read per
 *                                                         request)
 *     POST /__control/memory   { on }                     merges MindStone-Agent's lexical recall over memory files
 *                                                         into the gateway's memory config (no embedding model), or
 *                                                         puts back what was there (read per request)
 *     POST /__control/memory-file { agentId?, name, text } writes one memory file, <name>.md, into the default
 *                                                         store's memory folder or an existing User agent's
 *     POST /__control/memory-fields { agentId?, name }    { hits, prevented } from that file's front matter: the
 *                                                         gateway's own record of the marks (null when absent)
 *     POST /__control/latency  { ms }                     the hold on each model request from now on (0 to 60000);
 *                                                         no `ms` puts back E2E_REAL_MODEL_LATENCY_MS
 *     POST /__control/model-fail { on }                   while on, each model request answers 500, so the turn
 *                                                         ends in an error
 *     POST /__control/counts   { mark? }                  { gatewayChat, modelCalls, sideEffects }: the Console's
 *                                                         chat requests to the gateway (through the counting
 *                                                         proxy, E2E_REAL_PROXY_PORT), the model requests, and
 *                                                         the lines the tool model's `bash` call wrote for `mark`
 *   With E2E_REAL_TOOL_MODEL=1 the gateway runs Pi's `bash` built-in for the Console's turns
 *   (routing.pi.gatewayBuiltinTools), and a user message holding `E2E-TOOL-<mark>` gets one `bash` call that
 *   appends a line to <runtime>/side-<mark>.txt; its tool result gets the stub's reply. A user message holding
 *   `E2E-PLAN-<mark>` gets one call of the gateway's `todo` tool instead: a plan of three steps, each naming the mark,
 *   which the Console's plan card shows. Off by default.
 *     GET  /__control/info                                { msaHead, gateway, runtime, gatewayPid, gatewayStarts,
 *                                                         holdTurns }: the gateway process running now, and how many
 *                                                         times this run started one
 *     GET  /__health                                      200 once the gateway answers its /health
 *   Each control answers 200 with JSON, or 400 for a body it can't use. Controls change only this run's runtime
 *   folder and processes.
 *
 * Holding turns: the gateway gets MINDSTONE_TEST_TURN_PAUSE_FILE only in a run started with E2E_REAL_HOLD_TURNS=1
 * (a variable of that name in this process's own environment isn't passed on). The gateway refuses to turn
 * Users' agents on while that variable is set, so a run that turns them on from the Console starts without it.
 *
 * Restarts (console #387): the gateway is started under a declared supervisor (MINDSTONE_AGENT_SUPERVISOR=systemd,
 * with an INVOCATION_ID as its evidence), so the Console can ask it to restart (POST /admin/restart). It then exits
 * with code 75, and the harness starts it again in the same runtime folder, as a supervisor would. Any other exit
 * still ends the harness. The pause control and the cleanup follow the process running now.
 *
 * E2E_MSA_DIR is a MindStone-Agent checkout (main aeb9de7e or later). It is installed when it has no node_modules and
 * built (`npm run build:pi` when its vendored Pi isn't built, then `npm run build:mindstone`) unless
 * E2E_MSA_SKIP_BUILD=1. On macOS the run holds a power assertion (`caffeinate -s`) so the machine doesn't sleep
 * mid-row. On exit (the runner sends SIGTERM) the processes are stopped, any stopped gateway is resumed first, and
 * the runtime folder is removed (KEEP_RUNTIME=1 keeps it).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const MSA = process.env.E2E_MSA_DIR ? path.resolve(process.env.E2E_MSA_DIR) : '';
const need = (name) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set (e2e/playwright.config.mindstone-real.ts sets it)`);
  }
  return value;
};
if (!MSA || !fs.existsSync(path.join(MSA, 'scripts', 'start-gateway.sh'))) {
  throw new Error('set E2E_MSA_DIR to a MindStone-Agent checkout');
}
const GATEWAY_PORT = Number(need('E2E_REAL_GATEWAY_PORT'));
const STUB_PORT = Number(need('E2E_REAL_STUB_PORT'));
const CONTROL_PORT = Number(need('E2E_REAL_CONTROL_PORT'));
const SERVICE_TOKEN = need('E2E_REAL_GATEWAY_TOKEN');
const ADMIN_TOKEN = need('E2E_REAL_ADMIN_TOKEN');
const CONSOLE_PUBLIC_KEY = need('E2E_REAL_CONSOLE_PUBLIC_KEY');
const STUB_REPLY = process.env.E2E_REAL_STUB_REPLY || 'Stub model reply.';
const MAX_AGENTS = Number(process.env.E2E_REAL_MAX_AGENTS || 3);
const DEFAULT_MODEL_LATENCY_MS = Number(process.env.E2E_REAL_MODEL_LATENCY_MS || 1500);
/** The hold on each model request; `POST /__control/latency` changes it for the rows that follow. */
let modelLatencyMs = DEFAULT_MODEL_LATENCY_MS;
const TOOL_MODEL = process.env.E2E_REAL_TOOL_MODEL === '1';
/** Whether the gateway gets the turn pause (MINDSTONE_TEST_TURN_PAUSE_FILE), for the hold-turns control. */
const HOLD_TURNS = process.env.E2E_REAL_HOLD_TURNS === '1';
const HOLD_TURNS_OFF =
  'turns can be held only in a run started with E2E_REAL_HOLD_TURNS=1 (the gateway then gets MINDSTONE_TEST_TURN_PAUSE_FILE)';
/** The exit code of a gateway that was asked to restart (MindStone-Agent POST /admin/restart). */
const RESTART_EXIT_CODE = 75;
const PROXY_PORT = Number(process.env.E2E_REAL_PROXY_PORT || 0);
/** While on, each model request answers 500 (`POST /__control/model-fail`). */
let modelFail = false;
const counts = { gatewayChat: 0, modelCalls: 0 };

const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'mindstone-real-e2e-'));
const pauseFile = path.join(runtime, 'turn-pause');
/** Folders made unremovable by a control, so exit can give them back their mode. */
const locked = new Set();
/** The gateway process running now; a restart replaces it. */
let gateway;
/** How many times this run started a gateway (1 at first, one more for each restart). */
let gatewayStarts = 0;
let stub;
let control;
let resumeTimer;
let awake;
let stopping = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (line) => console.log(`[e2e real gateway] ${line}`);

function portTaken(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });
}

function stopAll() {
  if (stopping) {
    return;
  }
  stopping = true;
  clearTimeout(resumeTimer);
  for (const folder of locked) {
    try {
      fs.chmodSync(folder, 0o700);
    } catch {
      // already gone
    }
  }
  for (const child of [gateway, stub]) {
    if (child && child.exitCode === null) {
      try {
        // A stopped process can't act on SIGTERM until it is resumed.
        process.kill(child.pid, 'SIGCONT');
        child.kill('SIGTERM');
      } catch {
        // already gone
      }
    }
  }
  control?.close();
  if (awake && awake.exitCode === null) {
    awake.kill('SIGTERM');
  }
  if (process.env.KEEP_RUNTIME === '1') {
    log(`kept ${runtime}`);
  } else {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
}
process.on('exit', stopAll);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    // A stopped harness leaves a trace: which signal, and which process sent the run here.
    log(`stopping on ${signal} (pid ${process.pid}, parent ${process.ppid})`);
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}

function buildMsa() {
  if (!fs.existsSync(path.join(MSA, 'node_modules'))) {
    log('npm ci in E2E_MSA_DIR');
    execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: MSA, stdio: 'inherit' });
  }
  if (process.env.E2E_MSA_SKIP_BUILD === '1') {
    return;
  }
  if (!fs.existsSync(path.join(MSA, 'vendor/pi/packages/coding-agent/dist'))) {
    log('npm run build:pi in E2E_MSA_DIR');
    execFileSync('npm', ['run', 'build:pi'], { cwd: MSA, stdio: ['ignore', 'ignore', 'inherit'] });
  }
  log('npm run build:mindstone in E2E_MSA_DIR');
  execFileSync('npm', ['run', 'build:mindstone'], {
    cwd: MSA,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

/**
 * On macOS, a power assertion for the run (`caffeinate -s`, which also holds off the return to sleep after a dark
 * wake), held by this process: a sleep in the middle of a row would stretch it past its timeout without failing it.
 * `-w` ends it with this process.
 */
function stayAwake() {
  if (process.platform !== 'darwin') {
    return;
  }
  awake = spawn('caffeinate', ['-s', '-w', String(process.pid)], { stdio: 'ignore' });
  awake.on('error', (error) => log(`caffeinate did not start: ${error.message}`));
  log(`holding a power assertion (caffeinate -s, pid ${awake.pid})`);
}

/** MindStone-Agent's model stub, on its own port: it prints {"port": N} once it listens. */
async function startStub() {
  stub = spawn(process.execPath, [path.join(MSA, 'scripts', 'stub-openai-server.mjs')], {
    env: { ...process.env, STUB_OPENAI_PORT: String(STUB_PORT), STUB_OPENAI_SENTINEL: STUB_REPLY },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  stub.stdout.on('data', (chunk) => {
    out += chunk;
  });
  for (let i = 0; i < 100; i += 1) {
    if (/"port"\s*:\s*\d+/.test(out)) {
      return;
    }
    if (stub.exitCode !== null) {
      break;
    }
    await sleep(100);
  }
  throw new Error(`the model stub did not start: ${out}`);
}

function gatewayEnv() {
  const env = {
    ...process.env,
    MINDSTONE_AGENT_RUNTIME_DIR: runtime,
    MINDSTONE_AGENT_GATEWAY_PORT: String(GATEWAY_PORT),
    E2E_REAL_GATEWAY_TOKEN: SERVICE_TOKEN,
    E2E_REAL_ADMIN_TOKEN: ADMIN_TOKEN,
    // A declared supervisor, with its evidence, so the gateway restarts itself when asked (exit 75, then started
    // again below).
    MINDSTONE_AGENT_SUPERVISOR: 'systemd',
    INVOCATION_ID: `e2e-real-${process.pid}`,
  };
  delete env.MINDSTONE_TEST_TURN_PAUSE_FILE;
  if (HOLD_TURNS) {
    env.MINDSTONE_TEST_TURN_PAUSE_FILE = pauseFile;
  }
  return env;
}

let configPath;
let dataDir;
const readConfig = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
const writeConfig = (value) => fs.writeFileSync(configPath, JSON.stringify(value, null, 2));

async function prepareRuntime() {
  execFileSync('./scripts/init-runtime.sh', [], { cwd: MSA, env: gatewayEnv(), stdio: 'ignore' });
  process.env.MINDSTONE_AGENT_RUNTIME_DIR = runtime;
  const core = await import(
    pathToFileURL(path.join(MSA, 'packages/mindstone-core/dist/index.js')).href
  );
  const registered = core.upsertIsolatedProvider(
    path.join(runtime, 'pi-agent'),
    'stub',
    {
      name: 'Model stub',
      baseUrl: `http://127.0.0.1:${CONTROL_PORT}/v1`,
      api: 'openai-completions',
      apiKey: 'stub-key',
      models: [{ id: 'chat', contextWindow: 32000 }, { id: 'other' }],
    },
    { replace: true },
  );
  if (!registered.wrote) {
    throw new Error(`the model stub was not registered: ${registered.error}`);
  }
  dataDir = core.runtimePathsFromEnv().dataDir;
  configPath = path.join(dataDir, 'config.json');
  const config = readConfig();
  config.routing = {
    mode: 'pi-session',
    defaultAgentId: 'default',
    defaultModel: 'stub/chat',
    availableModels: ['stub/chat', 'stub/other'],
    pi: {
      agentDir: path.join(runtime, 'pi-agent'),
      noSkills: true,
      noContextFiles: true,
      ...(TOOL_MODEL && { gatewayBuiltinTools: ['bash'] }),
    },
  };
  config.agents = {
    ...(config.agents ?? {}),
    default: {
      ...(config.agents?.default ?? {}),
      id: 'default',
      defaultModel: 'stub/chat',
      description: 'Answers questions about the plant.',
    },
    analyst: {
      id: 'analyst',
      defaultModel: 'stub/chat',
      description: 'Reads alerts.',
      identityPath: 'agents/analyst/IDENTITY.md',
    },
  };
  fs.mkdirSync(path.join(dataDir, 'agents', 'analyst'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dataDir, 'agents', 'analyst', 'IDENTITY.md'), '# Threat Analyst\n');
  const defaultIdentity = path.join(
    dataDir,
    config.agents.default.identityPath ?? 'agents/default/IDENTITY.md',
  );
  fs.mkdirSync(path.dirname(defaultIdentity), { recursive: true, mode: 0o700 });
  fs.writeFileSync(defaultIdentity, '# Juniper\n');
  config.onboarding = { ...(config.onboarding ?? {}), identity: { mode: 'defer' } };
  config.multiUser = { enabled: true, maxAgentsPerUser: MAX_AGENTS };
  config.gateway = {
    ...(config.gateway ?? {}),
    auth: { mode: 'token', tokenEnv: 'E2E_REAL_GATEWAY_TOKEN' },
    admin: { tokenEnv: 'E2E_REAL_ADMIN_TOKEN' },
    consoleIdentity: { publicKeys: [CONSOLE_PUBLIC_KEY] },
    // The Console's chat and model list are the gateway's OpenAI-compatible surfaces.
    http: { chatCompletions: { enabled: true }, responses: { enabled: true } },
  };
  writeConfig(config);
}

/**
 * Starts the gateway and waits for its /health. The first start then waits past the window in which the gateway
 * refuses signatures dated before its start (identity_signature_before_restart, 2 s); a restart doesn't, since the
 * Console's own wait reads the status until a new process answers.
 */
async function startGateway({ restart = false } = {}) {
  const child = spawn('./scripts/start-gateway.sh', [], {
    cwd: MSA,
    env: gatewayEnv(),
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  gateway = child;
  gatewayStarts += 1;
  log(`gateway start ${gatewayStarts}: pid ${child.pid}`);
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.on('exit', (code, signal) => {
    if (stopping) {
      return;
    }
    if (code === RESTART_EXIT_CODE && child === gateway) {
      // Asked to restart: started again, as a supervisor would.
      log(`the gateway (pid ${child.pid}) exited ${code} to restart; starting it again`);
      startGateway({ restart: true }).catch((error) => {
        log(`the gateway did not start again: ${error?.message ?? error}`);
        process.exit(1);
      });
      return;
    }
    log(`the gateway exited (${code ?? signal})\n${stderr}`);
    process.exit(1);
  });
  for (let i = 0; i < 240; i += 1) {
    if (child.exitCode !== null) {
      throw new Error(`the gateway exited (${child.exitCode}) before it answered\n${stderr}`);
    }
    const up = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/health`)
      .then((r) => r.ok)
      .catch(() => false);
    if (up) {
      if (!restart) {
        // A signature dated within 2 s of the gateway's start is refused (identity_signature_before_restart).
        await sleep(3500);
      }
      return;
    }
    await sleep(500);
  }
  throw new Error(`the gateway did not start\n${stderr}`);
}

/** Another key, valid in form: with only it trusted, the Console's signature is refused. */
function otherPublicKey() {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return `ed25519:${spki.subarray(spki.length - 32).toString('base64')}`;
}

/** An agent's own folder in the runtime, for an id of the gateway's form only. */
function agentFolder(agentId) {
  if (typeof agentId !== 'string' || !/^ua-[a-z0-9]{1,61}$/.test(agentId)) {
    return undefined;
  }
  return path.join(dataDir, 'agents', agentId);
}

/**
 * MindStone-Agent's lexical recall over memory files, with no embedding model (its own smoke,
 * scripts/smoke-experiential-weighting.sh): a memory file whose words a message shares is recalled into that turn.
 */
const LEXICAL_RECALL = {
  autoRecall: true,
  vectorStore: 'memory',
  files: { enabled: true },
  index: { enabled: false },
  recall: { minScore: 0.05, maxResults: 8, maxPromptTokens: 4000 },
};
/** The memory config before `POST /__control/memory { on: true }`, put back by `on: false`. */
let memoryBefore;

/**
 * The memory folder a control writes to or reads from: the default store's (`<data>/memory`), or a User agent's
 * (`<data>/agents/<id>/memory`, the agent's folder must exist). One memory file by a plain name, `<name>.md`, in it.
 * undefined for anything else.
 */
function memoryFile(agentId, name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}\.md$/.test(name)) {
    return undefined;
  }
  if (agentId === undefined) {
    return path.join(dataDir, 'memory', name);
  }
  const folder = agentFolder(agentId);
  if (!folder || !fs.existsSync(folder)) {
    return undefined;
  }
  return path.join(folder, 'memory', name);
}

/** A whole-number field of a memory file's front matter (`hits: 1`), or null when the file has none. */
function frontMatterCount(text, field) {
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  const line = match ? new RegExp(`^${field}:\\s*(\\d+)\\s*$`, 'm').exec(match[1]) : null;
  return line ? Number(line[1]) : null;
}

const controls = {
  'POST /__control/signing': ({ refuse }) => {
    if (typeof refuse !== 'boolean') {
      return [400, { error: 'refuse must be true or false' }];
    }
    const config = readConfig();
    config.gateway.consoleIdentity = {
      publicKeys: [refuse ? otherPublicKey() : CONSOLE_PUBLIC_KEY],
    };
    writeConfig(config);
    return [200, { ok: true, refusing: refuse }];
  },
  'POST /__control/pause': ({ ms }) => {
    if (!Number.isInteger(ms) || ms < 1 || ms > 60_000) {
      return [400, { error: 'ms must be a whole number from 1 to 60000' }];
    }
    // The process running now, and that same process resumed afterwards.
    const { pid } = gateway;
    process.kill(pid, 'SIGSTOP');
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => process.kill(pid, 'SIGCONT'), ms);
    return [200, { ok: true, pausedFor: ms }];
  },
  'POST /__control/hold-turns': ({ on }) => {
    if (!HOLD_TURNS) {
      return [400, { error: HOLD_TURNS_OFF }];
    }
    if (typeof on !== 'boolean') {
      return [400, { error: 'on must be true or false' }];
    }
    fs.rmSync(`${pauseFile}.reached`, { force: true });
    if (on) {
      fs.writeFileSync(pauseFile, '');
    } else {
      fs.rmSync(pauseFile, { force: true });
    }
    return [200, { ok: true, holding: on }];
  },
  'GET /__control/turn-held': () =>
    HOLD_TURNS
      ? [200, { reached: fs.existsSync(`${pauseFile}.reached`) }]
      : [400, { error: HOLD_TURNS_OFF }],
  'POST /__control/unremovable': ({ agentId, on }) => {
    const folder = agentFolder(agentId);
    if (!folder || typeof on !== 'boolean' || !fs.existsSync(folder)) {
      return [400, { error: "agentId must be an existing User agent's id, on true or false" }];
    }
    const inner = path.join(folder, 'files', 'locked');
    if (on) {
      fs.mkdirSync(inner, { recursive: true });
      fs.writeFileSync(path.join(inner, 'x.txt'), 'x');
      fs.chmodSync(inner, 0o500);
      locked.add(inner);
    } else if (fs.existsSync(inner)) {
      fs.chmodSync(inner, 0o700);
      locked.delete(inner);
    }
    return [200, { ok: true, unremovable: on }];
  },
  'POST /__control/config': ({ multiUser }) => {
    if (multiUser === null || typeof multiUser !== 'object' || Array.isArray(multiUser)) {
      return [400, { error: 'multiUser must be an object' }];
    }
    const config = readConfig();
    config.multiUser = { ...config.multiUser, ...multiUser };
    writeConfig(config);
    return [200, { ok: true, multiUser: config.multiUser }];
  },
  'POST /__control/memory': ({ on }) => {
    if (typeof on !== 'boolean') {
      return [400, { error: 'on must be true or false' }];
    }
    const config = readConfig();
    if (on) {
      if (memoryBefore === undefined) {
        memoryBefore = { had: Object.hasOwn(config, 'memory'), value: config.memory };
      }
      config.memory = { ...(config.memory ?? {}), ...LEXICAL_RECALL };
    } else if (memoryBefore !== undefined) {
      if (memoryBefore.had) {
        config.memory = memoryBefore.value;
      } else {
        delete config.memory;
      }
      memoryBefore = undefined;
    }
    writeConfig(config);
    return [200, { ok: true, recall: on }];
  },
  'POST /__control/memory-file': ({ agentId, name, text }) => {
    const file = memoryFile(agentId, name);
    if (!file || typeof text !== 'string' || text.length > 10_000) {
      return [
        400,
        {
          error:
            "name must be <letters, digits and dashes>.md, agentId absent or an existing User agent's id, text at most 10000 characters",
        },
      ];
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, text);
    return [200, { ok: true }];
  },
  'POST /__control/memory-fields': ({ agentId, name }) => {
    const file = memoryFile(agentId, name);
    if (!file || !fs.existsSync(file)) {
      return [400, { error: 'no such memory file' }];
    }
    const text = fs.readFileSync(file, 'utf8');
    return [
      200,
      { hits: frontMatterCount(text, 'hits'), prevented: frontMatterCount(text, 'prevented') },
    ];
  },
  'POST /__control/model-fail': ({ on }) => {
    if (typeof on !== 'boolean') {
      return [400, { error: 'on must be true or false' }];
    }
    modelFail = on;
    return [200, { ok: true, on }];
  },
  'POST /__control/counts': ({ mark }) => {
    if (mark !== undefined && (typeof mark !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(mark))) {
      return [400, { error: 'mark must be letters, digits and dashes' }];
    }
    let sideEffects = 0;
    if (mark !== undefined) {
      try {
        sideEffects = fs
          .readFileSync(path.join(runtime, `side-${mark}.txt`), 'utf8')
          .split('\n')
          .filter(Boolean).length;
      } catch {
        sideEffects = 0;
      }
    }
    return [200, { ...counts, sideEffects }];
  },
  'POST /__control/latency': ({ ms }) => {
    const value = ms === undefined ? DEFAULT_MODEL_LATENCY_MS : ms;
    if (!Number.isInteger(value) || value < 0 || value > 60_000) {
      return [400, { error: 'ms must be a whole number of milliseconds from 0 to 60000' }];
    }
    modelLatencyMs = value;
    return [200, { ok: true, ms: modelLatencyMs }];
  },
  'GET /__control/info': () => [
    200,
    {
      msaHead: execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: MSA,
        encoding: 'utf8',
      }).trim(),
      gateway: `http://127.0.0.1:${GATEWAY_PORT}`,
      runtime,
      gatewayPid: gateway?.pid ?? null,
      gatewayStarts,
      holdTurns: HOLD_TURNS,
    },
  ],
  'GET /__health': () => [200, { ok: true }],
};

/** The text of a chat-completions message, whichever form its content takes. */
const messageText = (message) => {
  if (typeof message?.content === 'string') {
    return message.content;
  }
  return Array.isArray(message?.content)
    ? message.content.map((part) => part?.text ?? '').join(' ')
    : '';
};

/**
 * With E2E_REAL_TOOL_MODEL=1, a model request whose last message is a user message holding `E2E-PLAN-<mark>` gets
 * one call of the gateway's `todo` tool (a plan of three steps naming the mark), and one holding `E2E-TOOL-<mark>`
 * gets one `bash` call that appends a line to <runtime>/side-<mark>.txt (the plan wins when both are there).
 * Answers true when it answered.
 */
function answerWithToolCall(body, res) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const last = messages[messages.length - 1];
  const text = last?.role === 'user' ? messageText(last) : '';
  const mark = text.match(/E2E-TOOL-([A-Za-z0-9-]{1,64})/);
  const plan = text.match(/E2E-PLAN-([A-Za-z0-9-]{1,64})/);
  if (!TOOL_MODEL || (!mark && !plan)) {
    return false;
  }
  const call = plan
    ? {
        // The gateway's own `todo` tool: a plan of three steps, each naming the mark, as a model writes one.
        id: `call-plan-${plan[1]}`,
        type: 'function',
        function: {
          name: 'todo',
          arguments: JSON.stringify({
            items: [
              { text: `Tagline ${plan[1]}`, status: 'done' },
              { text: `Blurb ${plan[1]}`, status: 'in_progress' },
              { text: `Tweet ${plan[1]}`, status: 'pending' },
            ],
          }),
        },
      }
    : {
        id: `call-${mark[1]}`,
        type: 'function',
        function: {
          name: 'bash',
          arguments: JSON.stringify({
            command: `echo ran >> ${path.join(runtime, `side-${mark[1]}.txt`)}`,
          }),
        },
      };
  const base = { id: 'tool-model', created: 1, model: body.model };
  if (body.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunks = [
      {
        ...base,
        object: 'chat.completion.chunk',
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', tool_calls: [{ index: 0, ...call }] },
            finish_reason: null,
          },
        ],
      },
      {
        ...base,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      },
    ];
    for (const chunk of chunks) {
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  } else {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ...base,
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: null, tool_calls: [call] },
            finish_reason: 'tool_calls',
          },
        ],
      }),
    );
  }
  return true;
}

/** A model request to the stub, sent on after the model hold; its answer is passed back as the stub gives it. */
function forwardToStub(req, res) {
  if (req.method === 'POST' && /\/chat\/completions/.test(req.url ?? '')) {
    counts.modelCalls += 1;
    if (modelFail) {
      req.resume();
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'the model stub was told to fail' } }));
      return;
    }
    if (TOOL_MODEL) {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        let body = {};
        try {
          body = JSON.parse(raw.toString('utf8'));
        } catch {
          body = {};
        }
        setTimeout(() => {
          if (answerWithToolCall(body, res)) {
            return;
          }
          const upstream = http.request(
            {
              host: '127.0.0.1',
              port: STUB_PORT,
              path: req.url,
              method: req.method,
              headers: { ...req.headers, 'content-length': String(raw.length) },
            },
            (answer) => {
              res.writeHead(answer.statusCode ?? 502, answer.headers);
              answer.pipe(res);
            },
          );
          upstream.on('error', (error) => {
            if (!res.headersSent) {
              res.writeHead(502, { 'content-type': 'text/plain' });
            }
            res.end(`the model stub did not answer: ${error.message}`);
          });
          upstream.end(raw);
        }, modelLatencyMs);
      });
      return;
    }
  }
  const forward = () => {
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: STUB_PORT,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on('error', (error) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain' });
      }
      res.end(`the model stub did not answer: ${error.message}`);
    });
    req.pipe(upstream);
  };
  if (req.method === 'POST') {
    setTimeout(forward, modelLatencyMs);
  } else {
    forward();
  }
}

/**
 * With E2E_REAL_PROXY_PORT, a pass-through proxy in front of the gateway that counts the Console's chat requests
 * (`POST .../chat/completions`). A config points the Console's MINDSTONE_GATEWAY_URL at it.
 */
function startProxy() {
  if (!PROXY_PORT) {
    return Promise.resolve();
  }
  const proxy = http.createServer((req, res) => {
    if (req.method === 'POST' && /\/chat\/completions/.test(req.url ?? '')) {
      counts.gatewayChat += 1;
    }
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: GATEWAY_PORT,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.on('error', () => res.destroy());
        answer.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain' });
      }
      res.end('the gateway did not answer');
    });
    // The Console closing its side (a restart, a Stop) ends the gateway request too, and never stops the harness.
    req.on('error', () => upstream.destroy());
    res.on('error', () => upstream.destroy());
    res.on('close', () => {
      if (!res.writableFinished) {
        upstream.destroy();
      }
    });
    req.pipe(upstream);
  });
  proxy.on('clientError', (_error, socket) => socket.destroy());
  return new Promise((resolve) => proxy.listen(PROXY_PORT, '127.0.0.1', resolve));
}

function startControl() {
  control = http.createServer((req, res) => {
    if (req.url?.startsWith('/v1/')) {
      forwardToStub(req, res);
      return;
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const handler = controls[`${req.method} ${req.url}`];
      let status = 404;
      let body = { error: 'no such control' };
      if (handler) {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          [status, body] = handler(text ? JSON.parse(text) : {});
        } catch (error) {
          [status, body] = [400, { error: String(error?.message ?? error) }];
        }
      }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  return new Promise((resolve) => control.listen(CONTROL_PORT, '127.0.0.1', resolve));
}

(async () => {
  for (const port of [GATEWAY_PORT, STUB_PORT, CONTROL_PORT, ...(PROXY_PORT ? [PROXY_PORT] : [])]) {
    if (await portTaken(port)) {
      throw new Error(`port ${port} is in use; set MINDSTONE_SMOKE_PORT_BASE to a free range`);
    }
  }
  stayAwake();
  buildMsa();
  await startStub();
  await prepareRuntime();
  await startGateway();
  await startControl();
  await startProxy();
  log(`gateway on ${GATEWAY_PORT}, controls on ${CONTROL_PORT}, runtime ${runtime}`);
})().catch((error) => {
  console.error(`[e2e real gateway] ${error?.stack ?? error}`);
  process.exit(1);
});
