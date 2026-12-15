#!/usr/bin/env node
/**
 * Mutation check for a provider's key source in the admin proxy (a local provider's key comes only from a
 * stored secret or its own MINDSTONE_LOCAL_<ID>_API_KEY; Ollama Cloud's only from a stored secret,
 * OLLAMA_API_KEY or MINDSTONE_OLLAMA_CLOUD_API_KEY). Each mutant breaks one part of the rule in the real
 * code; a test named for it must then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file; a .ts file that doesn't compile stops its suite, which is no kill);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The api workspace's specs load @librechat/api from
 * packages/api/dist: build it first (`npm run build:api`).
 *
 *   node scripts/mindstone-local-provider-keys-mutation.mjs               # every mutant
 *   node scripts/mindstone-local-provider-keys-mutation.mjs --only K1     # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROXY = 'api/server/routes/mindstone.js';
const RULE = 'packages/api/src/mindstone/localProviderKey.ts';
/** The proxy's spec (the api workspace) and the rule's own spec (packages/api, from its source). */
const ROUTE_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/__tests__/mindstoneLocalProviderKeys.spec.js',
};
const UNIT_SPEC = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/mindstone/localProviderKey.spec.ts',
};

const ROUTE = 'a local provider registration through the proxy';
const UNIT = 'localProviderKeySourceProblem';

/** Each mutant: one exact replacement, the spec that must kill it, and the tests (full names) any of which must. */
const MUTANTS = [
  {
    id: 'K1',
    name: "the proxy no longer checks a registration's env",
    file: PROXY,
    find: '  if (keySourceProblem) {\n    return res.status(400).json({ ok: false, error: keySourceProblem });\n  }\n',
    replace: '',
    run: ROUTE_SPEC,
    kills: [
      `${ROUTE} refused before the gateway: ollama with any env but its own`,
      `${ROUTE} refused before the gateway: lmstudio with any env but its own`,
      `${ROUTE} refused before the gateway: openai-compatible with any env but its own`,
      `${ROUTE} refused before the gateway: ollama-cloud with any env but its two variables`,
    ],
  },
  {
    id: 'K2',
    name: "any MINDSTONE_LOCAL_ variable is taken, not only the provider's own",
    file: RULE,
    find: '  if (env === own) {',
    replace: '  if (/^MINDSTONE_LOCAL_[A-Z0-9_]+_API_KEY$/.test(String(env))) {',
    run: UNIT_SPEC,
    kills: [
      `${UNIT} ollama: only its own variable is taken`,
      `${UNIT} lmstudio: only its own variable is taken`,
      `${UNIT} openai-compatible: only its own variable is taken`,
    ],
  },
  {
    id: 'K3',
    name: 'a preset that is neither local nor Ollama Cloud takes any env',
    file: RULE,
    find: "  if (providerId === undefined) {\n    return `env isn't taken",
    replace:
      "  if (providerId === undefined) {\n    return undefined;\n    return `env isn't taken",
    run: UNIT_SPEC,
    kills: [`${UNIT} a preset that is neither local nor Ollama Cloud takes no env`],
  },
  {
    id: 'K4',
    name: 'Ollama Cloud takes any env again (passed through to the gateway unchecked)',
    file: RULE,
    find: "  if (preset === 'ollama-cloud') {\n",
    replace: "  if (preset === 'ollama-cloud') {\n    return undefined;\n",
    run: UNIT_SPEC,
    kills: [`${UNIT} ollama-cloud: only OLLAMA_API_KEY or MINDSTONE_OLLAMA_CLOUD_API_KEY is taken`],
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
      `FAIL usage: node scripts/mindstone-local-provider-keys-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-local-provider-keys-mutation-'));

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
