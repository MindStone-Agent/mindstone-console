#!/usr/bin/env node
/**
 * Mutation check for the Agents page's routes through the admin proxy (MindStone-Agent #534). Each mutant
 * breaks one rule in the real code; the test named for that rule must then fail on an assertion. A mutant
 * counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check`);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The api workspace's specs load @librechat/api from
 * packages/api/dist: build it first (`npm run build:api`).
 *
 *   node scripts/mindstone-agents-proxy-mutation.mjs               # every mutant
 *   node scripts/mindstone-agents-proxy-mutation.mjs --only P2,P5  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed". A mutant whose text isn't
 * found exactly once is NOT APPLIED and fails the run too (exit 1): a mutant that can't be applied is a check that
 * can't fail.
 *
 *   node scripts/mindstone-agents-proxy-mutation.mjs --self-test  # shows that: a planted stale anchor fails a run
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = join(ROOT, 'api');
const PROXY = 'api/server/routes/mindstone.js';
const GATEWAY = 'api/server/services/MindStone/gateway.js';
const SPEC = 'server/routes/__tests__/mindstoneAgentsProxy.spec.js';

const ENTRIES = 'the agents entries in the allowlist';
const IF_MATCH = 'ifMatch on the agents routes';
const ROLE = 'the admin role on the agents routes';

/** Each mutant: one exact replacement, and the tests (full names in SPEC) any of which must kill it. */
const MUTANTS = [
  {
    id: 'P1',
    name: 'the list read left out of the allowlist',
    file: PROXY,
    find: "  { method: 'GET', path: /^agents$/ },\n",
    replace: '',
    kills: [`${ENTRIES} each agents route reaches the gateway: GET agents`],
  },
  {
    id: 'P2',
    name: 'the options read left out of the allowlist',
    file: PROXY,
    find: "  { method: 'GET', path: /^agents\\/options$/ },\n",
    replace: '',
    kills: [`${ENTRIES} each agents route reaches the gateway: GET agents/options`],
  },
  {
    id: 'P3',
    name: 'create left out of the allowlist',
    file: PROXY,
    find: "  { method: 'POST', path: /^agents$/ },\n",
    replace: '',
    kills: [`${ENTRIES} each agents route reaches the gateway: POST agents`],
  },
  {
    id: 'P4',
    name: 'a change to one agent left out of the allowlist',
    file: PROXY,
    find: "  { method: 'PATCH', path: AGENT_PATH },\n",
    replace: '',
    kills: [`${ENTRIES} each agents route reaches the gateway: PATCH agents/research_bot`],
  },
  {
    id: 'P5',
    name: 'removing an agent left out of the allowlist',
    file: PROXY,
    find: "  { method: 'DELETE', path: AGENT_PATH },\n",
    replace: '',
    kills: [`${ENTRIES} each agents route reaches the gateway: DELETE agents/research_bot`],
  },
  {
    id: 'P6',
    name: 'an id without the underscore (research_bot refused)',
    file: PROXY,
    find: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;',
    replace: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9-][A-Za-z0-9.-]{0,63}$/;',
    kills: [
      `${ENTRIES} research_bot allowed: PATCH and DELETE reach the gateway for configured-agent ids`,
    ],
  },
  {
    id: 'P7',
    name: 'an id may start with a dot (.x allowed)',
    file: PROXY,
    find: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;',
    replace: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9_.-]{1,64}$/;',
    kills: [
      `${ENTRIES} .x refused: an id starting with a dot, or not an id, never reaches the gateway`,
    ],
  },
  {
    id: 'P8',
    name: 'the id not anchored at its end (agents/<id>/x allowed)',
    file: PROXY,
    find: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;',
    replace: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}/;',
    kills: [`${ENTRIES} no other agents path or method reaches the gateway`],
  },
  {
    id: 'P9',
    name: 'ifMatch dropped on the agents routes',
    file: PROXY,
    find: "    headers['if-match'] = ifMatch;\n",
    replace: "    if (!path.startsWith('agents/')) headers['if-match'] = ifMatch;\n",
    kills: [
      `${IF_MATCH} ifMatch passed: PATCH and DELETE carry the page's etag to the gateway as If-Match`,
    ],
  },
  {
    id: 'P10',
    name: "the caller's own role sent, not admin",
    file: PROXY,
    find: "        method: req.method,\n        identity: { userId, role: 'admin' },\n",
    replace: '        method: req.method,\n        identity: { userId, role: req.user.role },\n',
    kills: [
      `${ROLE} admin role forced: the gateway is told role "admin" and the session user, whatever the browser sends`,
    ],
  },
  {
    id: 'P11',
    name: 'the Admin-role check removed (capabilities alone reach the gateway)',
    file: PROXY,
    find: "  requireMindStoneAdmin({ ok: false, error: 'The MindStone admin pages are for Admins.' }),\n",
    replace: '',
    kills: [
      `${ROLE} admin role forced: anyone not an Admin by role is refused before the gateway, every capability or not`,
    ],
  },
  {
    id: 'P12',
    name: 'signed for another role than the one sent',
    file: GATEWAY,
    find: '    body: bytes,\n    headers,\n    system: system === true,\n  });',
    replace:
      "    body: bytes,\n    headers: { ...headers, 'x-mindstone-user-role': 'user' },\n    system: system === true,\n  });",
    kills: [
      `${ROLE} signed as the proxy signs: each agents request verifies for exactly what the gateway received`,
    ],
  },
  {
    id: 'P13',
    name: 'the id rule made case-insensitive (Agents/<id> allowed)',
    file: PROXY,
    find: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;',
    replace: 'const AGENT_PATH = /^agents\\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/i;',
    kills: [`${ENTRIES} no other agents path or method reaches the gateway`],
  },
];

const args = process.argv.slice(2);
let only;
let plantStale = false;
let selfTest = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--plant-stale') {
    plantStale = true;
  } else if (arg === '--self-test') {
    selfTest = true;
  } else if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-agents-proxy-mutation.mjs [--only <ids>] [--plant-stale] [--self-test] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted
  ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

if (selfTest) {
  // The check can fail: a run that includes a mutant whose text is in no file must exit non-zero, with that mutant
  // NOT APPLIED, while the real mutant beside it is still killed.
  const first = MUTANTS[0];
  const run = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--only', first.id, '--plant-stale'],
    { encoding: 'utf8', env: process.env },
  );
  const out = run.stdout ?? '';
  const ok =
    run.status !== 0 &&
    /\| STALE \| [^|\n]* \| NOT APPLIED \|/.test(out) &&
    new RegExp(`\\| ${first.id} \\| [^|\\n]* \\| KILLED \\|`).test(out);
  console.log(
    ok
      ? `ok self-test: a planted stale anchor fails the run (exit ${run.status}; STALE NOT APPLIED, ${first.id} KILLED)`
      : `FAIL self-test: a planted stale anchor did not fail the run as it must (exit ${run.status})\n${out}`,
  );
  process.exit(ok ? 0 : 1);
}
if (plantStale) {
  // For the self-test: one more mutant, whose text is in no file, beside the first one selected.
  selected.push({
    ...selected[0],
    id: 'STALE',
    name: 'a planted stale anchor (its text is in no file)',
    find: '\u0000a planted stale anchor: this text is in no file\u0000',
    replace: '',
  });
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-agents-proxy-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
}

/** Stops the run at once: every file restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Runs SPEC; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec(names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync('npx', ['jest', SPEC, '--json', `--outputFile=${out}`, '--silent'], {
    cwd: API,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  });
  // A Ctrl-C reaches jest too (the whole process group): stop here rather than read its death as a result.
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, results: {} };
  }
  const suite = report.testResults[0];
  const ran =
    Boolean(suite) &&
    !/Test suite failed to run/.test(suite.message ?? '') &&
    report.numRuntimeErrorTestSuites === 0;
  const results = {};
  for (const name of names) {
    const found = suite?.assertionResults?.find((r) => r.fullName === name);
    results[name] = found
      ? {
          status: found.status,
          assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
        }
      : { status: 'missing', assertion: false };
  }
  return { ran, results };
}

let problems = 0;
const rows = [];

console.log('-- control run (unmutated)');
const controlNames = [...new Set(selected.flatMap((m) => m.kills))];
const control = runSpec(controlNames);
await tick();
for (const name of controlNames) {
  if (!control.ran || control.results[name].status !== 'passed') {
    problems += 1;
    console.log(
      `FAIL control: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
    );
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named test passes on the unmutated code');

for (const mutant of selected) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${mutant.file}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    const { ran, results } = runSpec(mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${SPEC} did not run (crash, not a kill)`);
    }
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    if (killedBy.length) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    writeFileSync(path, original);
    mutated.delete(path);
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
