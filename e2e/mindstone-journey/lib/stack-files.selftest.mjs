// Offline self-test of writeInGateway (lib/stack-files.js), J13 N7's stack-mode write of IDENTITY.md
// (MindStone-Agent #417), against a fake `docker` on PATH that records its arguments and its stdin. No Docker runs.
// It requires that
// - natively (no UAT_INSTALL=stack) it writes nothing and returns false, so the caller writes the host file;
// - in stack mode it runs `docker compose exec -T gateway sh -c 'cat > "$1"' sh <data dir>/<path>` for the harness's
//   own project and compose files only, with the text on stdin exactly as given (quotes, "$", backticks, a newline
//   and non-ASCII are not interpreted by any shell), and writes the same text to the host mirror;
// - a path that leaves the data dir, or names none ('', '.', 'agents/..'), is refused before docker runs;
// - a check that can't run (a missing file, an unexpected throw) is a named FAIL, and the temp dir is always removed;
// - a failed `docker compose exec` throws, so the caller never falls back to writing the host file and reporting
//   a rename that didn't happen.
// Run by run-journey.sh with X5.
//
//   node stack-files.selftest.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

let failures = 0;
let checks = 0;
function check(ok, what) {
  checks += 1;
  if (ok) console.log(`ok   ${what}`);
  else {
    failures += 1;
    console.log(`FAIL ${what}`);
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-files-selftest-'));
const bin = path.join(root, 'bin');
const stackDir = path.join(root, 'stack');
const mirror = path.join(root, 'mirror');
const record = path.join(root, 'record');
fs.mkdirSync(bin);
fs.mkdirSync(stackDir);
fs.mkdirSync(mirror);
fs.writeFileSync(path.join(stackDir, 'compose.yml'), 'services: {}\n');
// The fake docker: one argument per line, then stdin as given. FAKE_DOCKER_EXIT makes it fail.
fs.writeFileSync(
  path.join(bin, 'docker'),
  `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${record}.args"\ncat > "${record}.stdin"\nexit "\${FAKE_DOCKER_EXIT:-0}"\n`,
  { mode: 0o755 },
);

const stackEnv = {
  UAT_INSTALL: 'stack',
  UAT_STACK_PROJECT: 'uat-selftest',
  UAT_STACK_DIR: stackDir,
  UAT_STACK_MIRROR: mirror,
  UAT_STACK_GATEWAY_DATA_DIR: '/data/',
  UAT_STACK_GATEWAY_SESSIONS_DIR: '/sessions',
};
const saved = { ...process.env };
function withEnv(env, fn) {
  for (const key of Object.keys(stackEnv)) delete process.env[key];
  Object.assign(process.env, env, { PATH: `${bin}${path.delimiter}${saved.PATH}` });
  try {
    return fn();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}
const reset = () => {
  for (const f of [`${record}.args`, `${record}.stdin`]) fs.rmSync(f, { force: true });
};
const args = () =>
  fs.existsSync(`${record}.args`)
    ? fs.readFileSync(`${record}.args`, 'utf8').split('\n').slice(0, -1)
    : null;

const { writeInGateway } = require('./stack-files.js');
const text = '# Journey Agent "q" $HOME `id` \'x\'\nNorth Basin Locks, Ünïcödé 🇺🇸\n';

/** A file's text, or null when it isn't there (so a missing file is a named FAIL, not a crash). */
const readOrNull = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

try {
  // Natively: nothing runs.
  reset();
  check(
    withEnv({}, () => writeInGateway('agents/default/IDENTITY.md', text)) === false &&
      args() === null,
    'natively it returns false and runs no docker, so the caller writes the host file',
  );

  // Stack mode: the exact command, the exact text, the mirror.
  reset();
  const wrote = withEnv(stackEnv, () => writeInGateway('agents/default/IDENTITY.md', text));
  const a = args() ?? [];
  check(wrote === true, 'in stack mode it returns true');
  check(
    JSON.stringify(a.slice(0, 7)) ===
      JSON.stringify([
        'compose',
        '-p',
        'uat-selftest',
        '--project-directory',
        stackDir,
        '-f',
        path.join(stackDir, 'compose.yml'),
      ]),
    "it runs docker compose for the harness's own project and compose file only",
  );
  check(
    JSON.stringify(a.slice(7)) ===
      JSON.stringify([
        'exec',
        '-T',
        'gateway',
        'sh',
        '-c',
        'cat > "$1"',
        'sh',
        '/data/agents/default/IDENTITY.md',
      ]),
    'it runs cat in the gateway container (no TTY), the path as an argument under the data dir, never in the script',
  );
  check(
    fs.existsSync(`${record}.stdin`) && fs.readFileSync(`${record}.stdin`, 'utf8') === text,
    'the text reaches the container on stdin exactly as given (quotes, $, backticks, non-ASCII, the newline)',
  );
  check(
    readOrNull(path.join(mirror, 'data', 'agents', 'default', 'IDENTITY.md')) === text,
    'the host mirror holds the same text, so the next read sees the rename',
  );

  // A compose.override.yml is included, as run-journey.sh includes it.
  reset();
  fs.writeFileSync(path.join(stackDir, 'compose.override.yml'), 'services: {}\n');
  withEnv(stackEnv, () => writeInGateway('agents/default/IDENTITY.md', text));
  check(
    (args() ?? []).includes(path.join(stackDir, 'compose.override.yml')),
    "the stack's own compose.override.yml is included",
  );
  fs.rmSync(path.join(stackDir, 'compose.override.yml'));

  // Paths that leave the data dir.
  for (const bad of ['../config.json', '/etc/passwd', 'agents/../../x', '', '.', 'agents/..']) {
    reset();
    let threw = false;
    try {
      withEnv(stackEnv, () => writeInGateway(bad, text));
    } catch {
      threw = true;
    }
    check(threw && args() === null, `"${bad}" is refused before docker runs`);
  }

  // A failed exec throws.
  reset();
  let threw = false;
  try {
    withEnv({ ...stackEnv, FAKE_DOCKER_EXIT: '1' }, () =>
      writeInGateway('agents/default/IDENTITY.md', text),
    );
  } catch {
    threw = true;
  }
  check(
    threw,
    'a failed docker compose exec throws, so the caller never writes the host file instead',
  );
} catch (error) {
  // Anything unexpected is a named failure, never an uncaught crash with no summary.
  check(
    false,
    `the self-test ran to its end (it threw: ${error instanceof Error ? error.message : String(error)})`,
  );
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(
  `stack files self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`,
);
process.exit(failures ? 1 : 0);
