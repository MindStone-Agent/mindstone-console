'use strict';
// The gateway's files in the harness's stack mode (run-journey.sh with UAT_INSTALL=stack, MindStone-Agent #171).
//
// Natively the gateway's data dir, transcripts, Pi sessions and log are files on this host, and the journey reads
// them in place. In the stack they live in the gateway container's Docker volumes, so before a step reads them,
// refresh() copies them out with `docker compose cp` (the log with `docker compose logs`) into a host mirror in the
// scratch dir, and the step reads the mirror as it would the native files. The container is only read, except for
// removeInGateway (J12's USER.md restore), which removes one file inside it with `docker compose exec`,
// writeInGateway (J13's IDENTITY.md rename and restore), which rewrites one existing file the same way, and the
// SQLite snapshots below, written to the container's /tmp and removed again.
//
// A live SQLite store in WAL mode (the recall index) can't be copied file by file: a checkpoint between copying the
// database and its -wal would leave an old state. So each SQLite file under the data dir is first snapshotted inside
// the container with SQLite's online backup (node:sqlite), which reads one consistent state, and the mirror gets that
// snapshot (one file, no -wal) in place of the copied file.
//
// Without UAT_INSTALL=stack every function here is a no-op (refresh returns false, hostPath returns its input), so
// the native path is unchanged.
//
// Set by run-journey.sh in stack mode:
//   UAT_STACK_PROJECT               the Compose project (the harness's own, never another one)
//   UAT_STACK_DIR                   the stack's install dir (compose.yml and its env files)
//   UAT_STACK_MIRROR                the host mirror, in the scratch dir
//   UAT_STACK_GATEWAY_DATA_DIR      the gateway's data dir in its container (MINDSTONE_AGENT_DATA_DIR there)
//   UAT_STACK_GATEWAY_SESSIONS_DIR  Pi's session dir in the gateway container (PI_CODING_AGENT_SESSION_DIR there)
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const KEYS = ['UAT_STACK_PROJECT', 'UAT_STACK_DIR', 'UAT_STACK_MIRROR', 'UAT_STACK_GATEWAY_DATA_DIR', 'UAT_STACK_GATEWAY_SESSIONS_DIR'];
/** A copy younger than this is reused: a step often reads the same files several times in a row. */
const MIN_INTERVAL_MS = 500;
const fresh = new Map();

function stack(env = process.env) {
  if (env.UAT_INSTALL !== 'stack') return undefined;
  const missing = KEYS.filter((key) => !env[key]);
  if (missing.length) throw new Error(`stack mode without ${missing.join(', ')} (run through run-journey.sh)`);
  return {
    project: env.UAT_STACK_PROJECT,
    dir: env.UAT_STACK_DIR,
    mirror: env.UAT_STACK_MIRROR,
    dataDir: env.UAT_STACK_GATEWAY_DATA_DIR.replace(/\/+$/, ''),
    sessionsDir: env.UAT_STACK_GATEWAY_SESSIONS_DIR.replace(/\/+$/, ''),
  };
}

/** `docker compose` for the harness's project only (-p and the stack's own compose files, never a default). */
function compose(s, args, input) {
  const files = ['-f', path.join(s.dir, 'compose.yml')];
  // The stack's own local changes, as install-stack.sh and run-journey.sh include them.
  if (fs.existsSync(path.join(s.dir, 'compose.override.yml'))) files.push('-f', path.join(s.dir, 'compose.override.yml'));
  return execFileSync('docker', ['compose', '-p', s.project, '--project-directory', s.dir, ...files, ...args], {
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    ...(input === undefined ? {} : { input }),
    timeout: 120_000,
    maxBuffer: 256 * 1024 * 1024,
  });
}

/** Copies a folder out of the gateway container, replacing the mirror's copy whole (a file removed there goes here too). */
function copyOut(s, from, to) {
  const tmp = `${to}.copy-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    compose(s, ['cp', `gateway:${from}/.`, tmp]);
  } catch (error) {
    fs.rmSync(tmp, { recursive: true, force: true });
    const detail = String(error.stderr || error.message).trim().split('\n').pop();
    throw new Error(`stack mode: couldn't copy ${from} out of the gateway container (${detail})`);
  }
  fs.rmSync(to, { recursive: true, force: true });
  fs.renameSync(tmp, to);
}

// Run in the gateway container: node -e SNAPSHOT <data dir> <out dir>. Each *.sqlite, *.sqlite3 or *.db under the data
// dir, backed up to the same relative path under the out dir, in rollback-journal mode (a single file).
const SNAPSHOT = `
const fs = require('fs'), path = require('path');
const { DatabaseSync, backup } = require('node:sqlite');
const [root, out] = process.argv.slice(1);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const found = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\\.(sqlite3?|db)$/.test(e.name)) found.push(f); } };
walk(root);
(async () => {
  for (const f of found) {
    const dst = path.join(out, path.relative(root, f));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const src = new DatabaseSync(f, { readOnly: true });
    await backup(src, dst);
    src.close();
    const copy = new DatabaseSync(dst);
    copy.exec('PRAGMA journal_mode=DELETE');
    copy.close();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
`;

/** Overlays consistent snapshots of the gateway's SQLite files onto the mirror's data copy (see above). */
function snapshotSqlite(s, dataCopy) {
  const inContainer = `/tmp/uat-sqlite-snapshot-${process.pid}`;
  const local = `${dataCopy}.sqlite-${process.pid}`;
  try {
    compose(s, ['exec', '-T', 'gateway', 'node', '--no-warnings', '-e', SNAPSHOT, s.dataDir, inContainer]);
    fs.rmSync(local, { recursive: true, force: true });
    compose(s, ['cp', `gateway:${inContainer}/.`, local]);
  } catch (error) {
    fs.rmSync(local, { recursive: true, force: true });
    const detail = String(error.stderr || error.message).trim().split('\n').pop();
    throw new Error(`stack mode: couldn't snapshot the gateway's SQLite files (${detail})`);
  } finally {
    try {
      compose(s, ['exec', '-T', 'gateway', 'rm', '-rf', '--', inContainer]);
    } catch {
      // the next refresh writes it afresh; /tmp goes with the container
    }
  }
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else {
        const target = path.join(dataCopy, path.relative(local, file));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(file, target);
        for (const side of ['-wal', '-shm', '-journal']) fs.rmSync(`${target}${side}`, { force: true });
      }
    }
  };
  walk(local);
  fs.rmSync(local, { recursive: true, force: true });
}

/**
 * Brings the mirror up to date: 'data' (the data dir: config, transcripts, records, the recall index), 'sessions'
 * (Pi's session files) or 'log' (the gateway container's log). False when not in stack mode.
 */
function refresh(what) {
  const s = stack();
  if (!s) return false;
  if (Date.now() - (fresh.get(what) ?? 0) < MIN_INTERVAL_MS) return true;
  fs.mkdirSync(s.mirror, { recursive: true, mode: 0o700 });
  if (what === 'data') {
    copyOut(s, s.dataDir, path.join(s.mirror, 'data'));
    snapshotSqlite(s, path.join(s.mirror, 'data'));
  }
  else if (what === 'sessions') copyOut(s, s.sessionsDir, path.join(s.mirror, 'pi-sessions'));
  else if (what === 'log') fs.writeFileSync(path.join(s.mirror, 'gateway.log'), compose(s, ['logs', '--no-color', '--no-log-prefix', 'gateway']));
  else throw new Error(`stack-files: nothing called ${what}`);
  fresh.set(what, Date.now());
  return true;
}

/** A path the gateway recorded (inside its container) as the mirror's copy of it; natively, the path itself. */
function hostPath(file) {
  const s = stack();
  if (!s || typeof file !== 'string') return file;
  if (file === s.sessionsDir || file.startsWith(`${s.sessionsDir}/`)) {
    refresh('sessions');
    return path.join(s.mirror, 'pi-sessions', file.slice(s.sessionsDir.length));
  }
  if (file === s.dataDir || file.startsWith(`${s.dataDir}/`)) {
    refresh('data');
    return path.join(s.mirror, 'data', file.slice(s.dataDir.length));
  }
  return file;
}

/**
 * Removes one file, given relative to the data dir, inside the gateway container (and from the mirror). The caller
 * has already checked the path (J12: a USER.md under agents/). False when not in stack mode.
 */
function removeInGateway(relative) {
  const s = stack();
  if (!s) return false;
  const rel = path.posix.normalize(String(relative).split(path.sep).join('/'));
  if (!rel || rel.startsWith('..') || path.posix.isAbsolute(rel)) throw new Error(`stack-files: refusing to remove ${relative}`);
  compose(s, ['exec', '-T', 'gateway', 'rm', '-f', '--', `${s.dataDir}/${rel}`]);
  fs.rmSync(path.join(s.mirror, 'data', rel), { force: true });
  fresh.delete('data');
  return true;
}

/**
 * Writes one existing file, given relative to the data dir, inside the gateway container (and in the mirror): J13's
 * IDENTITY.md rename and its restore (MindStone-Agent #417; no admin route sets an agent's name). The text goes in
 * on stdin to `sh -c 'cat > "$1"'` run as the container's own user, so the file keeps its owner and mode and the
 * gateway can still write it. The caller has already checked the path. False when not in stack mode.
 */
function writeInGateway(relative, content) {
  const s = stack();
  if (!s) return false;
  const rel = path.posix.normalize(String(relative).split(path.sep).join('/'));
  // normalize turns '' into '.': neither, nor a path that leaves the data dir, names a file to write.
  if (!rel || rel === '.' || rel.startsWith('..') || path.posix.isAbsolute(rel)) throw new Error(`stack-files: refusing to write ${relative}`);
  compose(s, ['exec', '-T', 'gateway', 'sh', '-c', 'cat > "$1"', 'sh', `${s.dataDir}/${rel}`], content);
  const mirrored = path.join(s.mirror, 'data', rel);
  fs.mkdirSync(path.dirname(mirrored), { recursive: true });
  fs.writeFileSync(mirrored, content);
  fresh.delete('data');
  return true;
}

/**
 * `./scripts/mindstone doctor` in the gateway container, as the README has a person run it
 * (`docker compose exec gateway ./scripts/mindstone doctor`): its output and whether it exited 0. The doctor
 * exits non-zero on a failed check, so that is a result here, not an error. Undefined when not in stack mode.
 */
function doctorInGateway() {
  const s = stack();
  if (!s) return undefined;
  try {
    return { ok: true, output: compose(s, ['exec', '-T', 'gateway', './scripts/mindstone', 'doctor']).toString('utf8') };
  } catch (error) {
    if (error.stdout === undefined && error.stderr === undefined) throw error;
    // execFileSync's 120 s limit kills it with a signal: say so, or J2 would only report "no Result: ok".
    const timedOut = error.code === 'ETIMEDOUT' || (error.signal && error.status === null);
    const note = timedOut ? `\n[harness: mindstone doctor did not finish within 120 s and was stopped (${error.signal ?? error.code})]\n` : '';
    return { ok: false, output: `${String(error.stdout ?? '')}${String(error.stderr ?? '')}${note}` };
  }
}

module.exports = { refresh, hostPath, removeInGateway, writeInGateway, doctorInGateway, stackMode: () => Boolean(stack()) };
