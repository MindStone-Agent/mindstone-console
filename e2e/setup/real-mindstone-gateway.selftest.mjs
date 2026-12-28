#!/usr/bin/env node
/**
 * Self-test for the real-gateway harness's restart rule (e2e/setup/real-mindstone-gateway.js, console #387): a gateway
 * that exits with code 75 (a requested restart) is started again, and any other exit ends the harness with no restart.
 *
 * It runs the real harness against a stand-in MindStone-Agent folder made in a temporary folder: its "gateway" answers
 * /health and exits with the code a request names (POST /exit/<code>), its model stub only prints its port, and its
 * runtime setup writes an empty config. Nothing is built or installed, and no real gateway runs.
 *   1. The harness starts; the stand-in gateway exits 75; the harness starts it again (its log says "gateway start 2")
 *      and keeps running.
 *   2. The gateway exits 3; the harness exits 1 within 15 s, says so, and starts no third gateway.
 * Then the same steps run against a copy of the harness that restarts the gateway on any exit, and step 2 must fail
 * there: the check is shown able to fail.
 *
 * Ports: MINDSTONE_SMOKE_PORT_BASE (required) plus 100, 101 and 102. The harness, and every process it started, is
 * stopped at the end; a harness still running is stopped by its PID, only after its parent is this process and its
 * working folder is this repository.
 *
 *   MINDSTONE_SMOKE_PORT_BASE=21800 node e2e/setup/real-mindstone-gateway.selftest.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS = join(ROOT, 'e2e/setup/real-mindstone-gateway.js');
const BASE = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
if (!Number.isInteger(BASE) || BASE < 1024) {
  console.log('FAIL set MINDSTONE_SMOKE_PORT_BASE to the start of an assigned port range');
  process.exit(2);
}
const PORTS = { gateway: BASE + 100, stub: BASE + 101, control: BASE + 102 };
/** The harness's restart rule, and the copy that restarts on any exit. */
const RULE = 'if (code === RESTART_EXIT_CODE && child === gateway) {';
const ANY_EXIT = 'if (child === gateway) {';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const scratch = mkdtempSync(join(tmpdir(), 'real-gateway-selftest-'));
const running = new Set();

/** A stand-in MindStone-Agent folder: the files the harness runs or reads, and nothing else. */
function standIn() {
  const msa = join(scratch, 'msa');
  mkdirSync(join(msa, 'scripts'), { recursive: true });
  mkdirSync(join(msa, 'node_modules'), { recursive: true });
  mkdirSync(join(msa, 'packages/mindstone-core/dist'), { recursive: true });
  const write = (path, text, mode = 0o644) => {
    writeFileSync(join(msa, path), text);
    chmodSync(join(msa, path), mode);
  };
  write(
    'scripts/start-gateway.sh',
    '#!/usr/bin/env bash\nexec node "$(dirname "$0")/fake-gateway.mjs"\n',
    0o755,
  );
  write(
    'scripts/fake-gateway.mjs',
    [
      "import http from 'node:http';",
      'const server = http.createServer((req, res) => {',
      "  const exit = /^\\/exit\\/(\\d+)$/.exec(req.url ?? '');",
      "  if (req.method === 'POST' && exit) {",
      "    res.end('{}');",
      '    setTimeout(() => process.exit(Number(exit[1])), 50);',
      '    return;',
      '  }',
      "  res.writeHead(req.url === '/health' ? 200 : 404, { 'content-type': 'application/json' });",
      "  res.end('{}');",
      '});',
      "server.listen(Number(process.env.MINDSTONE_AGENT_GATEWAY_PORT), '127.0.0.1');",
      '',
    ].join('\n'),
  );
  write(
    'scripts/stub-openai-server.mjs',
    'console.log(JSON.stringify({ port: Number(process.env.STUB_OPENAI_PORT) }));\nsetInterval(() => {}, 1 << 30);\n',
  );
  write(
    'scripts/init-runtime.sh',
    '#!/usr/bin/env bash\nmkdir -p "$MINDSTONE_AGENT_RUNTIME_DIR/data"\necho "{}" > "$MINDSTONE_AGENT_RUNTIME_DIR/data/config.json"\n',
    0o755,
  );
  write('packages/mindstone-core/dist/package.json', '{ "type": "commonjs" }\n');
  write(
    'packages/mindstone-core/dist/index.js',
    [
      "const path = require('node:path');",
      'exports.upsertIsolatedProvider = () => ({ wrote: true });',
      'exports.runtimePathsFromEnv = () => ({',
      "  dataDir: path.join(process.env.MINDSTONE_AGENT_RUNTIME_DIR, 'data'),",
      '});',
      '',
    ].join('\n'),
  );
  return msa;
}

function portFree(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.on('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => resolve(true));
  });
}

async function waitFor(check, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await sleep(100);
  }
  return false;
}

/** Stops a harness this script started, by its PID, after checking its parent and working folder. */
function stopHarness(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const parent = execFileSync('ps', ['-o', 'ppid=', '-p', String(child.pid)], {
    encoding: 'utf8',
  }).trim();
  let cwd = '';
  try {
    cwd = readlinkSync(`/proc/${child.pid}/cwd`);
  } catch {
    const lsof = execFileSync('lsof', ['-a', '-p', String(child.pid), '-d', 'cwd', '-Fn'], {
      encoding: 'utf8',
    });
    cwd = (lsof.split('\n').find((line) => line.startsWith('n')) ?? '').slice(1);
  }
  if (parent !== String(process.pid) || cwd !== ROOT) {
    console.log(`   not stopping pid ${child.pid}: parent ${parent}, folder ${cwd}`);
    return;
  }
  // SIGTERM: the harness stops what it started and removes its runtime folder.
  child.kill('SIGTERM');
}

/** Runs the two steps against `harness`; answers the steps' results. */
async function scenario(harness, msa) {
  for (const port of Object.values(PORTS)) {
    if (!(await waitFor(() => portFree(port), 15_000))) {
      return { started: false, problem: `port ${port} is in use` };
    }
  }
  const child = spawn(process.execPath, [harness], {
    cwd: ROOT,
    env: {
      ...process.env,
      E2E_MSA_DIR: msa,
      E2E_MSA_SKIP_BUILD: '1',
      E2E_REAL_GATEWAY_PORT: String(PORTS.gateway),
      E2E_REAL_STUB_PORT: String(PORTS.stub),
      E2E_REAL_CONTROL_PORT: String(PORTS.control),
      E2E_REAL_GATEWAY_TOKEN: 'selftest-gateway',
      E2E_REAL_ADMIN_TOKEN: 'selftest-admin',
      E2E_REAL_CONSOLE_PUBLIC_KEY: `ed25519:${Buffer.alloc(32).toString('base64')}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  child.stderr.on('data', (chunk) => (log += chunk));
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  const has = (text) => async () => log.includes(text);
  const health = async () =>
    fetch(`http://127.0.0.1:${PORTS.gateway}/health`)
      .then((r) => r.ok)
      .catch(() => false);
  const exitWith = (code) =>
    fetch(`http://127.0.0.1:${PORTS.gateway}/exit/${code}`, { method: 'POST' }).catch(
      () => undefined,
    );
  try {
    if (!(await waitFor(has('gateway on'), 30_000))) {
      return { started: false, problem: `the harness did not start:\n${log.slice(-1500)}` };
    }
    await exitWith(75);
    const restarted =
      (await waitFor(has('gateway start 2'), 20_000)) &&
      (await waitFor(health, 20_000)) &&
      child.exitCode === null;
    // The harness polls a new gateway's /health every 500 ms; let that poll end first, so the next exit reaches
    // the exit handler and not the start.
    await sleep(1500);
    await exitWith(3);
    const code = await Promise.race([exited, sleep(15_000).then(() => 'still running')]);
    await sleep(500);
    return {
      started: true,
      restarted,
      ended:
        code === 1 && log.includes('the gateway exited (3)') && !log.includes('gateway start 3'),
      code,
      log,
    };
  } finally {
    stopHarness(child);
    await Promise.race([exited, sleep(10_000)]);
    running.delete(child);
  }
}

let problems = 0;
const check = (ok, text) => {
  if (!ok) problems += 1;
  console.log(`${ok ? 'ok' : 'FAIL'} ${text}`);
};
try {
  const msa = standIn();
  console.log('-- the harness as it is');
  const real = await scenario(HARNESS, msa);
  check(real.started, `the harness starts${real.problem ? `: ${real.problem}` : ''}`);
  if (real.started) {
    check(
      real.restarted,
      'an exit with 75 starts the gateway again, and the harness keeps running',
    );
    check(real.ended, `an exit with 3 ends the harness (exit ${real.code}) with no restart`);
  }

  console.log('-- a copy that restarts the gateway on any exit (this step must fail)');
  const source = readFileSync(HARNESS, 'utf8');
  check(source.split(RULE).length === 2, 'the restart rule is found once in the harness');
  const copy = join(scratch, 'real-mindstone-gateway.any-exit.js');
  writeFileSync(copy, source.replace(RULE, ANY_EXIT));
  const mutated = await scenario(copy, msa);
  check(mutated.started, `the copy starts${mutated.problem ? `: ${mutated.problem}` : ''}`);
  if (mutated.started) {
    // For the stated reason: the copy starts a third gateway and keeps running.
    check(
      !mutated.ended && mutated.log.includes('gateway start 3') && mutated.code === 'still running',
      `the copy fails the check: an exit with 3 is restarted (${mutated.code})`,
    );
    const lines = mutated.log.split('\n').filter((line) => line.includes('[e2e real gateway]'));
    console.log(`   the copy's last lines:\n   ${lines.slice(-4).join('\n   ')}`);
  }
} finally {
  for (const child of running) stopHarness(child);
  rmSync(scratch, { recursive: true, force: true });
}
console.log(
  problems ? `\nharness self-test: ${problems} problem(s)` : '\nharness self-test: passed',
);
process.exit(problems ? 1 : 0);
