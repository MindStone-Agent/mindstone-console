#!/usr/bin/env node
/**
 * Mutation check for the stop rule: only a generation's owner (the same user, in the same tenant) may
 * stop it, on every stop route, and a stop for anyone else's generation gets the same answer as a stop
 * for one that doesn't exist. Each mutant breaks one part in the real code; a test named for it must
 * then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file, a TypeScript transpile for a .ts file);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * The api workspace's specs load @librechat/api from packages/api/dist, so the harness builds it from the
 * unmutated source first, rebuilds it with a packages/api mutant in when an api spec must kill that
 * mutant, and rebuilds it again once the file is restored. A packages/api mutant run against its own spec
 * reads the source and needs no build. Every file is restored after its mutant, and also when the run
 * stops early: on SIGINT (Ctrl-C) or SIGTERM, on a thrown error, or on any other exit.
 *
 *   node scripts/mindstone-stop-owner-mutation.mjs               # every mutant
 *   node scripts/mindstone-stop-owner-mutation.mjs --only O1     # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const RULE = 'packages/api/src/user/generations.ts';
const MIDDLEWARE = 'api/server/middleware/abortMiddleware.js';
const AGENTS = 'api/server/routes/agents/index.js';
const RESUME = 'api/server/controllers/agents/resume.js';

const ASSISTANTS_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/assistants/stopOwner.spec.js',
};
const AGENTS_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/routes/agents/__tests__/abort.spec.js',
};
const RESUME_SPEC = {
  cwd: join(ROOT, 'api'),
  spec: 'server/controllers/agents/__tests__/resume.spec.js',
};
const UNIT_SPEC = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/user/generations.spec.ts',
  args: ['--ci', '--coverage=false'],
};

const ASSISTANTS = 'assistants stop routes: only the generation owner can stop it';
const assistantsRow = (version, row) =>
  `${ASSISTANTS} POST /api/assistants/${version}/chat/abort ${row}`;
const OTHER_USER_ROW =
  "B's stop of A's generation answers as a missing id, stops nothing and leaves A's reply untouched";
const OTHER_TENANT_ROW =
  "a stop from A's user id in another tenant answers as a missing id and stops nothing";
const AGENTS_AUTH = 'Agent Abort Endpoint POST /chat/abort Authorization';
const STALE_RUN =
  'ResumeAgentController (POST /agents/chat/resume) scheduled occurrence lifecycle only the owner stops a stale scheduled run';
const UNIT = 'abortOwnedGeneration';

/** Whether a file is in packages/api, whose build the api workspace's specs load. */
function inPackagesApi(path) {
  return relative(ROOT, path).startsWith('packages/api/');
}

/** Builds packages/api (the api workspace reads @librechat/api from its dist). */
function buildApi() {
  const build = spawnSync('npm', ['run', 'build:api'], { cwd: ROOT, encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error(`npm run build:api failed: ${(build.stderr || build.stdout).slice(-400)}`);
  }
}

/** Each mutant: one exact replacement, the spec that must kill it, and the tests (full names) any of which must. */
const MUTANTS = [
  {
    id: 'O1',
    name: 'the owner check is removed from the stop rule the assistants stop routes use',
    file: RULE,
    find: '    !job ||\n    job.metadata?.userId !== user.id ||\n    (tenantId != null && tenantId !== user.tenantId)\n',
    replace: '    !job\n',
    run: ASSISTANTS_SPEC,
    kills: [assistantsRow('v1', OTHER_USER_ROW), assistantsRow('v2', OTHER_USER_ROW)],
  },
  {
    id: 'O2',
    name: 'the assistants stop routes stop by id again, without the owner check',
    file: MIDDLEWARE,
    find: 'await abortOwnedGeneration(conversationId, req.user, GenerationJobManager);',
    replace: 'await GenerationJobManager.abortJob(conversationId);',
    run: ASSISTANTS_SPEC,
    kills: [assistantsRow('v1', OTHER_USER_ROW), assistantsRow('v2', OTHER_USER_ROW)],
  },
  {
    id: 'O3',
    name: 'the tenant part of the stop rule is removed',
    file: RULE,
    find: '    (tenantId != null && tenantId !== user.tenantId)\n',
    replace: '    false\n',
    run: ASSISTANTS_SPEC,
    kills: [assistantsRow('v1', OTHER_TENANT_ROW), assistantsRow('v2', OTHER_TENANT_ROW)],
  },
  {
    id: 'O4',
    name: 'the owner check is removed from the agents stop route',
    file: AGENTS,
    find: '      if (job.metadata?.userId !== userId) {\n        logger.warn(',
    replace: '      if (false) {\n        logger.warn(',
    run: AGENTS_SPEC,
    kills: [
      `${AGENTS_AUTH} a stop for another user's generation answers exactly as a missing id, and stops and returns nothing`,
    ],
  },
  {
    id: 'O5',
    name: "the agents stop route answers another user's generation with its old 403 again",
    file: AGENTS,
    find: 'by user ${userId}`,\n        );\n        return sendAbortJobNotFound(res, jobStreamId, requestProtocolVersion);',
    replace:
      "by user ${userId}`,\n        );\n        return sendGenerationJson(res, 403, { error: 'Unauthorized' }, requestProtocolVersion);",
    run: AGENTS_SPEC,
    kills: [
      `${AGENTS_AUTH} a stop for another user's generation answers exactly as a missing id, and stops and returns nothing`,
    ],
  },
  {
    id: 'O6',
    name: "the agents stop route answers another tenant's generation with its old 403 again",
    file: AGENTS,
    find: '      if (hasTenantMismatch(job, req.user)) {\n        return sendAbortJobNotFound(res, jobStreamId, requestProtocolVersion);',
    replace:
      "      if (hasTenantMismatch(job, req.user)) {\n        return sendGenerationJson(res, 403, { error: 'Unauthorized' }, requestProtocolVersion);",
    run: AGENTS_SPEC,
    kills: [
      `${AGENTS_AUTH} a stop for the same user id's generation in another tenant answers exactly as a missing id, and stops and returns nothing`,
    ],
  },
  {
    id: 'O7',
    name: "the owner check is removed before resume's stop of a stale scheduled run",
    file: RESUME,
    find: '  if (job.metadata?.userId !== userId) {\n    return sendNoPausedGeneration(res, generationProtocolVersion);',
    replace: '  if (false) {\n    return sendNoPausedGeneration(res, generationProtocolVersion);',
    run: RESUME_SPEC,
    kills: [
      `${STALE_RUN} a resume of another user's stale scheduled run answers exactly as a missing id and stops nothing`,
    ],
  },
  {
    id: 'O8',
    name: "resume answers another user's generation with its old 403 again",
    file: RESUME,
    find: '  if (job.metadata?.userId !== userId) {\n    return sendNoPausedGeneration(res, generationProtocolVersion);',
    replace:
      "  if (job.metadata?.userId !== userId) {\n    return sendGenerationJson(res, 403, { error: 'Unauthorized' }, generationProtocolVersion);",
    run: RESUME_SPEC,
    kills: [
      `${STALE_RUN} a resume of another user's stale scheduled run answers exactly as a missing id and stops nothing`,
    ],
  },
  {
    id: 'O9',
    name: 'the stop is no longer fenced to the generation the owner check read',
    file: RULE,
    find: 'return control.abortJob(streamId, { expectedCreatedAt: job.createdAt });',
    replace: 'return control.abortJob(streamId, {} as { expectedCreatedAt: number });',
    run: UNIT_SPEC,
    kills: [
      `${UNIT} with the real job manager does not stop a replacement generation that started after the owner check read the run`,
      `${UNIT} stops the caller's own run, fenced to the epoch it read`,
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
      `FAIL usage: node scripts/mindstone-stop-owner-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-stop-owner-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  let rebuild = false;
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
      rebuild ||= inPackagesApi(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
  if (rebuild) buildApi();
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

/** Throws when a .ts or .tsx file does not parse as TypeScript. */
function checkParses(path) {
  const result = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length) {
    throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  }
}

/** Runs one spec ({ cwd, spec, args }); returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec({ cwd, spec, args = [] }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, ...args, '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
  );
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

console.log('-- build @librechat/api from the unmutated source');
buildApi();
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
    if (/\.tsx?$/.test(path)) checkParses(path);
    // The api workspace reads @librechat/api from its build: rebuild it with the mutant in.
    if (inPackagesApi(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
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
    if (inPackagesApi(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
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
