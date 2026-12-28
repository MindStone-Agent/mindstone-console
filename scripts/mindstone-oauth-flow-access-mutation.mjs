#!/usr/bin/env node
/**
 * Mutation check for console #342: an MCP OAuth flow's status and tokens are readable only by the
 * account that started the flow, and a flow whose user part is `system` is readable by no account.
 * Each mutant breaks the flow access check in `api/server/routes/mcp.js`; every row named for it
 * must then fail on an assertion.
 * A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check`), both in the parse sweep before any row runs and again when applied;
 * - every one of its named rows fails with an assertion (jest's matcher result), in a suite that
 *   ran; a suite that failed to run, or a row that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first).
 * The script also checks its own count: it holds EXPECTED_MUTANTS mutants, and it reports success
 * only when the number killed equals the number selected.
 * Rows are named by their id (the text before the colon in the row's title).
 * The api workspace's specs load @librechat/api from packages/api/dist: build it first
 * (`npm run build:api`). No mutant here touches packages/api.
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT or SIGTERM,
 * on a thrown error, or on exit.
 *
 *   node scripts/mindstone-oauth-flow-access-mutation.mjs                # every mutant
 *   node scripts/mindstone-oauth-flow-access-mutation.mjs --only M342-a  # mutants with these ids
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MCP_ROUTES = 'api/server/routes/mcp.js';
const SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/__tests__/mcp.oauthFlowAccess.spec.js',
};
const EXPECTED_MUTANTS = 2;

const PORTED_RULE = [
  "  if (!parsed || parsed.userId === 'system') {",
  '    return false;',
  '  }',
  '  if (parsed.tenantId && parsed.tenantId !== getTenantId()) {',
  '    return false;',
  '  }',
  '  return parsed.userId === userId;',
].join('\n');

/** The check as it was before #342: a `system` user part was readable by any signed-in account. */
const SYSTEM_CLAUSE_RULE = [
  '  if (!parsed) {',
  '    return false;',
  '  }',
  '  if (parsed.tenantId && parsed.tenantId !== getTenantId()) {',
  '    return false;',
  '  }',
  "  return parsed.userId === userId || parsed.userId === 'system';",
].join('\n');

const MUTANTS = [
  {
    id: 'M342-a',
    name: 'the flow access check grants a `system` flow to any signed-in account again',
    file: MCP_ROUTES,
    find: PORTED_RULE,
    replace: SYSTEM_CLAUSE_RULE,
    run: SPEC,
    kills: ['R3', 'R4'],
  },
  {
    id: 'M342-b',
    name: "the flow access check drops the owner check (any account reads another's flow)",
    file: MCP_ROUTES,
    find: '  return parsed.userId === userId;\n};',
    replace: '  return true;\n};',
    run: SPEC,
    kills: ['R1'],
  },
];

if (MUTANTS.length !== EXPECTED_MUTANTS) {
  console.log(`FAIL the script holds ${MUTANTS.length} mutants, not ${EXPECTED_MUTANTS}`);
  process.exit(1);
}

const only = process.argv.includes('--only')
  ? (process.argv[process.argv.indexOf('--only') + 1] ?? '')
  : undefined;
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted ? MUTANTS.filter((m) => wanted.includes(m.id)) : MUTANTS;
if (selected.length === 0 || (wanted && selected.length !== new Set(wanted).size)) {
  console.log(`FAIL --only ${JSON.stringify(only)} names an id that is not a mutant here`);
  process.exit(1);
}

if (!existsSync(join(ROOT, 'packages/api/dist'))) {
  console.log('FAIL packages/api/dist is missing: run npm run build:api first');
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-oauth-flow-access-mutation-'));
const mutated = new Map();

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

function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Applies a mutant, or returns why it can't be applied. The caller restores the file. */
function apply(mutant) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    return { path, error: `its text is found ${count} times in ${mutant.file}` };
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  return { path, original };
}

function restore(path) {
  const original = mutated.get(path);
  if (original !== undefined) {
    writeFileSync(path, original);
    mutated.delete(path);
  }
}

const parses = (path) => execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });

/** A row is named by its id (its title up to the colon), or by its whole title. */
const matches = (result, name) => result.title === name || result.title.startsWith(`${name}:`);

function runSpec({ cwd, spec }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync('npx', ['jest', spec, '--json', `--outputFile=${out}`, '--silent'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  });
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
    const found = (suite?.assertionResults ?? []).filter((r) => matches(r, name));
    results[name] =
      found.length === 1
        ? {
            status: found[0].status,
            assertion: (found[0].failureDetails ?? []).some((d) => d && d.matcherResult),
          }
        : { status: found.length ? 'ambiguous' : 'missing', assertion: false };
  }
  return { ran, results };
}

let problems = 0;
const rows = [];

console.log('-- parse sweep: each mutant applies once and parses');
for (const mutant of selected) {
  const applied = apply(mutant);
  try {
    if (applied.error) throw new Error(applied.error);
    parses(applied.path);
  } catch (error) {
    problems += 1;
    console.log(`FAIL sweep ${mutant.id}: ${error.message.split('\n')[0]}`);
  } finally {
    restore(applied.path);
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log(`ok sweep: ${selected.length} mutant(s) apply once and parse`);

console.log('-- control run (unmutated)');
const controlNames = [...new Set(selected.flatMap((m) => m.kills))];
const control = runSpec(SPEC, controlNames);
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
console.log('ok control: every named row passes on the unmutated code');

let killed = 0;
for (const mutant of selected) {
  const applied = apply(mutant);
  if (applied.error) {
    problems += 1;
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${applied.error}`);
    rows.push([mutant.id, mutant.name, 'NOT APPLIED', '']);
    continue;
  }
  let verdict = 'SURVIVED';
  let by = '';
  try {
    parses(applied.path);
    const { ran, results } = runSpec(mutant.run, mutant.kills);
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
    }
    const killedBy = [];
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(name);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
      else console.log(`   ${mutant.id}: "${name}" is ${result.status} under the mutant`);
    }
    by = killedBy.join(', ');
    if (ran && killedBy.length === mutant.kills.length) {
      verdict = 'KILLED';
      killed += 1;
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${by}`);
    } else {
      problems += 1;
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: survived (${killedBy.length} of ${mutant.kills.length} named rows failed)`,
      );
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    restore(applied.path);
  }
  rows.push([mutant.id, mutant.name, verdict, by]);
}

if (killed !== selected.length || rows.length !== selected.length) {
  problems += 1;
  console.log(`FAIL count: ${killed} killed of ${selected.length} selected (${rows.length} run)`);
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result | Killed by |\n|---|---|---|---|');
for (const [id, name, verdict, by] of rows) console.log(`| ${id} | ${name} | ${verdict} | ${by} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${killed} of ${selected.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
