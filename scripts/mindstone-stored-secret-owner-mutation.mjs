#!/usr/bin/env node
/**
 * Mutation check for the stored secret ownership rule in the admin proxy (MindStone-Agent: a stored secret is used
 * only by what stored it). Each mutant breaks one part of the rule in the real code; a test named for it must then
 * fail on an assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file; a .ts file that doesn't compile stops its suite, which is no kill);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The api workspace's specs load @librechat/api from
 * packages/api/dist: build it first (`npm run build:api`); a mutant in packages/api is run against its own spec,
 * which reads the source.
 *
 *   node scripts/mindstone-stored-secret-owner-mutation.mjs               # every mutant
 *   node scripts/mindstone-stored-secret-owner-mutation.mjs --only C1     # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROXY = 'api/server/routes/mindstone.js';
const RULE = 'packages/api/src/mindstone/storedSecretOwner.ts';
const TEXTS = 'packages/api/src/mindstone/localProviderKey.ts';
/** The proxy's spec (the api workspace) and the rule's own spec (packages/api, from its source). */
const ROUTE_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/__tests__/mindstoneStoredSecretOwner.spec.js',
};
const UNIT_SPEC = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/mindstone/storedSecretOwner.spec.ts',
};

const ROUTE = 'a stored secret named through the proxy';

/** Each mutant: one exact replacement, the spec that must kill it, and the tests (full names) any of which must. */
const MUTANTS = [
  {
    id: 'C1',
    name: 'the proxy no longer applies the stored secret ownership rule',
    file: PROXY,
    find: '  if (secretOwnerProblem) {\n    return res.status(400).json({ ok: false, error: secretOwnerProblem });\n  }\n',
    replace: '',
    run: ROUTE_SPEC,
    kills: [
      `${ROUTE} refused before the gateway: POST providers/openai-compatible naming another owner's secret`,
      `${ROUTE} refused before the gateway: POST auth/anthropic naming another owner's secret`,
      `${ROUTE} refused before the gateway: POST mcp/servers/other naming another owner's secret`,
      `${ROUTE} refused before the gateway: PATCH config/tools naming another owner's secret`,
    ],
  },
  {
    id: 'C2',
    name: 'a secret whose name gives another owner is taken',
    file: RULE,
    find: '    if (owner === undefined || owner === named.user) continue;',
    replace: '    if (owner === undefined || owner.length > 0) continue;',
    run: UNIT_SPEC,
    kills: [
      'storedSecretOwnerProblem a local provider or Ollama Cloud registration naming another owner’s secret is refused',
      'storedSecretOwnerProblem an enterprise registration naming another owner’s key or secret header is refused',
    ],
  },
  {
    id: 'C3',
    name: "the fix text drifts from the gateway's (one word)",
    file: TEXTS,
    find: "'register it again: run mindstone config",
    replace: "'register it anew: run mindstone config",
    run: UNIT_SPEC,
    kills: [
      'the stored secret ownership texts and names the rule and the provider key texts are the gateway’s, word for word',
    ],
  },
  {
    id: 'C4',
    name: "a hosted provider's key name (provider-<id>.key) is read as another provider's",
    file: RULE,
    find: '  const hosted = /^provider-([a-z0-9][a-z0-9-]{0,63})\\.key$/.exec(name);',
    replace: '  const hosted = /^provider-([a-z0-9][a-z0-9-]{0,63})\\.keyx$/.exec(name);',
    run: UNIT_SPEC,
    kills: [
      'the stored secret ownership texts and names each name gives the owner the gateway reads from it',
    ],
  },
  {
    id: 'C5',
    name: "an MCP server's fix names another page than the gateway's",
    file: RULE,
    find: "on the Console's MCP servers page and add it again with its token",
    replace: "on the Console's MCP server page and add it again with its token",
    run: UNIT_SPEC,
    kills: [
      'the stored secret ownership texts and names each fix says where the key is entered again, in the gateway’s words',
    ],
  },
  {
    id: 'C6',
    name: "the gateway's 422 (a secret entered for another address) no longer reaches the page",
    file: PROXY,
    find: '    if (response.status >= 500 || !isJson) {',
    replace: '    if (response.status >= 422 || !isJson) {',
    run: ROUTE_SPEC,
    kills: [
      `${ROUTE} the gateway's 422 (a secret entered for another address) reaches the page as it was sent: POST providers/openai-compatible`,
      `${ROUTE} the gateway's 422 (a secret entered for another address) reaches the page as it was sent: POST mcp/servers/docs`,
      `${ROUTE} the gateway's 422 (a secret entered for another address) reaches the page as it was sent: PATCH config/tools`,
    ],
  },
];

const args = process.argv.slice(2);
let only;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-stored-secret-owner-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-stored-secret-owner-mutation-'));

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

/** Runs one spec ({ cwd, spec }); returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec({ cwd, spec }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync('npx', ['jest', spec, '--json', `--outputFile=${out}`, '--silent'], {
    cwd,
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
for (const run of [...new Set(selected.map((m) => m.run))]) {
  const controlNames = [...new Set(selected.filter((m) => m.run === run).flatMap((m) => m.kills))];
  const control = runSpec(run, controlNames);
  await tick();
  for (const name of controlNames) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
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
    if (path.endsWith('.js')) execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    const { ran, results } = runSpec(mutant.run, mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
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
