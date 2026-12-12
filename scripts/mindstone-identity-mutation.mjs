#!/usr/bin/env node
/**
 * Mutation check for the Console's identity signing (MindStone-Agent #394). Each mutant changes one
 * line of the real code; a named test must then fail on an assertion. A mutant counts as killed only
 * when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses: `node --check` for JavaScript, a build of packages/api for TypeScript (a build that
 *   fails is NOT a kill), the YAML loader for YAML;
 * - it is loaded: the replacement text is in what the killing test runs (the source for
 *   packages/api's own specs, the built dist/ for the api workspace's specs);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and packages/api is rebuilt from the restored source at the end.
 *
 *   node scripts/mindstone-identity-mutation.mjs                 # every mutant
 *   node scripts/mindstone-identity-mutation.mjs --only M5,M11   # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'api';
const PKG = 'packages/api';

const ID_SPEC = 'src/utils/mindstoneIdentity.spec.ts';
const HEADERS_SPEC = 'src/utils/headers.mindstone.spec.ts';
const RUN_SPEC = 'src/agents/__tests__/mindstoneIdentityRun.spec.ts';
const ROUTES_SPEC = 'server/routes/__tests__/mindstoneSigning.spec.js';

/** Each mutant: one exact replacement, and the tests (workspace, file, full name) any of which must kill it. */
const MUTANTS = [
  {
    id: 'M1',
    name: 'never sign (the chat hook)',
    file: `${PKG}/src/utils/mindstoneIdentity.ts`,
    find: '  const out = withoutSignature(headers);\n  if (!forwardsIdentity(out)) {',
    replace: '  const out = withoutSignature(headers);\n  if (true || !forwardsIdentity(out)) {',
    kills: [
      [
        PKG,
        HEADERS_SPEC,
        'resolveModelHeaders signs the MindStone endpoint’s headers a chat call: signed over the model and the values exactly as resolved',
      ],
      [
        PKG,
        RUN_SPEC,
        'one signature per run a self-summary, the chat and a second call all carry the one signature, valid for what was sent',
      ],
    ],
  },
  {
    id: 'M2',
    name: 'sign every map',
    file: `${PKG}/src/utils/mindstoneIdentity.ts`,
    find: '  const out = withoutSignature(headers);\n  if (!forwardsIdentity(out)) {',
    replace: '  const out = withoutSignature(headers);\n  if (false && !forwardsIdentity(out)) {',
    kills: [
      [
        PKG,
        HEADERS_SPEC,
        'resolveModelHeaders signs the MindStone endpoint’s headers another endpoint’s headers are left unsigned',
      ],
      [
        PKG,
        ID_SPEC,
        'the chat hook (signMindStoneIdentity) leaves a map that forwards no identity unsigned',
      ],
    ],
  },
  {
    id: 'M3',
    name: 'sign before tenant substitution',
    file: `${PKG}/src/utils/headers.ts`,
    find: '  return signMindStoneIdentity(resolveTenantPlaceholders(resolved, tenantId), {\n    model: model ?? null,\n  });',
    replace:
      '  return resolveTenantPlaceholders(signMindStoneIdentity(resolved, { model: model ?? null }), tenantId);',
    kills: [
      [
        PKG,
        HEADERS_SPEC,
        'resolveModelHeaders signs the MindStone endpoint’s headers signs after tenant substitution: the signature covers the tenant as sent',
      ],
    ],
  },
  {
    id: 'M4',
    name: 'skip the env deletion',
    file: `${PKG}/src/utils/mindstoneIdentity.ts`,
    find: '  delete env[MINDSTONE_IDENTITY_KEY_ENV];',
    replace: '  void env;',
    kills: [
      [
        PKG,
        HEADERS_SPEC,
        'resolveConfigHeaders a conversation id of ${MINDSTONE_IDENTITY_SIGNING_KEY} stays literal, and the key is gone from process.env',
      ],
      [PKG, ID_SPEC, 'the key is read once and then deleted from the environment'],
    ],
  },
  {
    id: 'M5',
    name: 'target without the query',
    file: `${PKG}/src/utils/mindstoneIdentity.ts`,
    find: '  return `${path}${url.search}`;',
    replace: '  return `${path}`;',
    // The bundler inlines `path`: the mutant is loaded when the target no longer ends in the query.
    distProbe: (dist) => !dist.includes(': url.pathname}${url.search}`;'),
    kills: [
      [
        API,
        ROUTES_SPEC,
        'each route signs what it sends the admin proxy: a read with its query, signed as received (C7)',
      ],
      [
        API,
        ROUTES_SPEC,
        'each route signs what it sends usage, with the report’s filters in the query (C9)',
      ],
    ],
  },
  {
    id: 'M6',
    name: 'hash another body (the bytes re-encoded before signing)',
    file: `${API}/server/services/MindStone/gateway.js`,
    find: '    body: bytes,\n    headers,\n  });',
    replace:
      "    body: bytes && Buffer.from(bytes.toString('latin1'), 'utf8'),\n    headers,\n  });",
    kills: [
      [
        API,
        ROUTES_SPEC,
        'each route signs what it sends the admin proxy: a write, its body digest over the bytes the gateway received (C7)',
      ],
    ],
  },
  {
    id: 'M7',
    name: 'reuse a nonce',
    file: `${PKG}/src/utils/mindstoneIdentity.ts`,
    find: '    nonce: identityNonce(),',
    replace: "    nonce: 'AAAAAAAAAAAAAAAAAAAAAA',",
    distProbe: (dist) => /nonce: ["']A{22}["']/.test(dist),
    kills: [
      [
        API,
        ROUTES_SPEC,
        'each route signs what it sends the nonce differs on every call, even for two identical requests',
      ],
    ],
  },
  {
    id: 'M8',
    name: 'maxRetries raised for the MindStone endpoint',
    file: 'mindstone/librechat.yaml',
    find: '        maxRetries: 0\n',
    replace: '        maxRetries: 2\n',
    kills: [
      [
        PKG,
        RUN_SPEC,
        'the window bound, computed from the configuration the run uses summary limit + timeout x maxRetries + backoff <= 270 s',
      ],
    ],
  },
  {
    id: 'M8b',
    name: 'maxRetries removed (LangChain default)',
    file: 'mindstone/librechat.yaml',
    find: '      addParams:\n        maxRetries: 0\n',
    replace: '',
    kills: [
      [
        PKG,
        RUN_SPEC,
        'the window bound, computed from the configuration the run uses summary limit + timeout x maxRetries + backoff <= 270 s',
      ],
    ],
  },
  {
    id: 'M9a',
    name: 'the limiter removed from usage',
    file: `${API}/server/routes/mindstoneUsage.js`,
    find: 'router.use(mindStoneUserLimiter);',
    replace: '',
    kills: [[API, ROUTES_SPEC, 'the per-user limit usage alone: 10 pass, the 11th is 429']],
  },
  {
    id: 'M9b',
    name: 'the limiter removed from the plan',
    file: `${API}/server/routes/mindstonePlan.js`,
    find: 'router.use(mindStoneUserLimiter);',
    replace: '',
    kills: [[API, ROUTES_SPEC, 'the per-user limit the plan alone: 10 pass, the 11th is 429']],
  },
  {
    id: 'M9c',
    name: 'the limiter removed from model names',
    file: `${API}/server/routes/mindstoneModelNames.js`,
    find: "router.get('/', requireJwtAuth, mindStoneUserLimiter, async (req, res) => {",
    replace: "router.get('/', requireJwtAuth, async (req, res) => {",
    kills: [[API, ROUTES_SPEC, 'the per-user limit model names alone: 10 pass, the 11th is 429']],
  },
  {
    id: 'M9d',
    name: 'the limit raised',
    file: `${API}/server/middleware/limiters/mindstoneUserLimiter.js`,
    find: 'const MINDSTONE_USER_MAX = 10;',
    replace: 'const MINDSTONE_USER_MAX = 1000;',
    kills: [
      [
        API,
        ROUTES_SPEC,
        'the per-user limit the 11th request in a second from one user is 429, across usage, plan and model names',
      ],
    ],
  },
  {
    id: 'M10',
    name: 'a preset signature header kept (the chat hook)',
    file: `${PKG}/src/utils/mindstoneIdentity.ts`,
    find: '    Object.entries(headers).filter(([name]) => name.toLowerCase() !== IDENTITY_SIGNATURE_HEADER),',
    replace: '    Object.entries(headers),',
    kills: [
      [
        PKG,
        HEADERS_SPEC,
        'resolveModelHeaders signs the MindStone endpoint’s headers a signature header set in the config is replaced by the Console’s own',
      ],
      [
        PKG,
        ID_SPEC,
        'the key without a key nothing is signed, and an incoming signature is still dropped',
      ],
    ],
  },
  {
    id: 'M11',
    name: 'the model list not signed',
    file: `${PKG}/src/endpoints/models.ts`,
    find: '    const resolvedHeaders = signMindStoneIdentity(\n      resolveHeaders({',
    replace:
      '    const resolvedHeaders = ((h: Record<string, string>, _o: unknown) => h)(\n      resolveHeaders({',
    kills: [
      [
        PKG,
        'src/endpoints/models.mindstone.spec.ts',
        'the model list is signed for the signed-in user, with no model, and valid for what is sent',
      ],
    ],
  },
  {
    id: 'M12',
    name: 'a route signs without its identity (user id dropped from the signed values)',
    file: `${API}/server/services/MindStone/gateway.js`,
    find: '    body: bytes,\n    headers,\n  });',
    replace:
      "    body: bytes,\n    headers: { ...headers, 'x-mindstone-user-id': 'someone' },\n  });",
    kills: [
      [
        API,
        ROUTES_SPEC,
        'each route signs what it sends the admin proxy: a read with its query, signed as received (C7)',
      ],
    ],
  },
];

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
const selected = wanted
  ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-identity-mutation-'));
const buildApi = () => spawnSync('npm', ['run', 'build:api'], { cwd: ROOT, encoding: 'utf8' });
const DIST = join(ROOT, PKG, 'dist', 'index.cjs');

/** Runs one jest file in its workspace; returns { name -> { status, assertion } } and whether the suite ran. */
function runJest(workspace, file, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  spawnSync('npx', ['jest', file, '--json', `--outputFile=${out}`, '--silent'], {
    cwd: join(ROOT, workspace),
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  });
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

function groupKills(kills) {
  const groups = new Map();
  for (const [workspace, file, name] of kills) {
    const key = `${workspace}\u0000${file}`;
    if (!groups.has(key)) groups.set(key, { workspace, file, names: [] });
    groups.get(key).names.push(name);
  }
  return [...groups.values()];
}

let problems = 0;
const rows = [];

// The control: every named test passes on the unmutated code (with a fresh build for the api workspace).
console.log('-- control run (unmutated)');
if (buildApi().status !== 0) {
  console.log('FAIL the unmutated packages/api does not build');
  process.exit(1);
}
const controlGroups = groupKills(selected.flatMap((m) => m.kills));
for (const group of controlGroups) {
  const { ran, results } = runJest(group.workspace, group.file, group.names);
  for (const name of group.names) {
    if (!ran || results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: ${group.file} "${name}" is ${ran ? results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
}
if (problems) process.exit(1);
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
  const mutated = original.replace(mutant.find, mutant.replace);
  writeFileSync(path, mutated);
  let verdict = 'SURVIVED';
  try {
    // Parse sweep.
    if (mutant.file.endsWith('.js')) {
      execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    } else if (mutant.file.endsWith('.yaml')) {
      const yaml = (await import(join(ROOT, 'node_modules', 'js-yaml', 'index.js'))).default;
      yaml.load(mutated);
    }
    const touchesPkg = mutant.file.startsWith(`${PKG}/src/`);
    const needsDist = mutant.kills.some(([workspace]) => workspace === API);
    if (touchesPkg) {
      // TypeScript: the build is the parse; the api workspace's specs load dist/.
      const built = buildApi();
      if (built.status !== 0) throw new Error('packages/api does not build with the mutant');
      if (needsDist && !(mutant.distProbe && mutant.distProbe(readFileSync(DIST, 'utf8')))) {
        throw new Error(`the mutant is not in ${PKG}/dist, which the api workspace's specs load`);
      }
    }
    const killedBy = [];
    for (const group of groupKills(mutant.kills)) {
      const { ran, results } = runJest(group.workspace, group.file, group.names);
      if (!ran) {
        console.log(`   ${mutant.id}: ${group.file} did not run (crash, not a kill)`);
        continue;
      }
      for (const name of group.names) {
        const result = results[name];
        if (result.status === 'failed' && result.assertion)
          killedBy.push(`${group.file} "${name}"`);
        else if (result.status === 'failed')
          console.log(
            `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
          );
      }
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
  }
  rows.push([mutant.id, mutant.name, verdict]);
}

// Back to the unmutated build.
if (buildApi().status !== 0) {
  problems += 1;
  console.log('FAIL packages/api does not build after restoring the files');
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
