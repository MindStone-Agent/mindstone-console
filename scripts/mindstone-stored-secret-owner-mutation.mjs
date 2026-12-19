#!/usr/bin/env node
/**
 * Mutation check for the stored secret ownership rule in the admin proxy (MindStone-Agent: a stored secret is used
 * only by what stored it), and for the gateway's sentence on every Console path that stores or deletes a secret
 * (POST and DELETE secrets/<name>): an Admin sees the gateway's own words for a refusal, such as its 409 for a name
 * that differs from another stored secret's only in case, never a generic text in their place. Each mutant breaks
 * one part in the real code; a test named for it must then fail on an assertion. A mutant counts as killed only
 * when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file, a TypeScript transpile for a .ts or .tsx file);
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
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');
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

/** A client spec under client/src/components/MindStone/__tests__, run from client/ without coverage. */
const clientSpec = (name) => ({
  cwd: join(ROOT, 'client'),
  spec: `src/components/MindStone/__tests__/${name}`,
  args: ['--ci', '--coverage=false'],
});
const SETTINGS_SPEC = clientSpec('SettingsView.save.spec.tsx');
const SECRETS_SPEC = clientSpec('SecretsView.spec.tsx');
const MCP_SPEC = clientSpec('McpView.spec.tsx');
const HOSTED_SPEC = clientSpec('HostedProviderKeys.spec.tsx');
const ENTERPRISE_SPEC = clientSpec('EnterpriseEndpoints.spec.tsx');
const ONBOARDING_SPEC = clientSpec('OnboardingView.setup.spec.tsx');
const TEAMS_SPEC = clientSpec('TeamsConnector.spec.tsx');
const WEB_SPEC = clientSpec('WebTools.spec.tsx');
const MS = 'client/src/components/MindStone';

const ROUTE = 'a stored secret named through the proxy';
/** A store's refusal as the caller sees it with the gateway's words dropped: its status only. */
const BODY_DROPPED = '.catch((e) => { throw { response: { status: e?.response?.status } }; })';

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
  {
    id: 'C7',
    name: "the gateway's 409 on a stored secret's name is replaced by the proxy's generic 502",
    file: PROXY,
    find: '    if (response.status >= 500 || !isJson) {',
    replace: '    if (response.status >= 500 || response.status === 409 || !isJson) {',
    run: ROUTE_SPEC,
    kills: [
      `${ROUTE} the gateway's 409 on a stored secret's name reaches the page as it was sent: POST secrets/<name> (name_folded)`,
      `${ROUTE} the gateway's 409 on a stored secret's name reaches the page as it was sent: DELETE secrets/<name> (name_folded)`,
      `${ROUTE} the gateway's 409 on a stored secret's name reaches the page as it was sent: POST secrets/<name> (folder_unlisted)`,
      `${ROUTE} the gateway's 409 on a stored secret's name reaches the page as it was sent: DELETE secrets/<name> (folder_unlisted)`,
    ],
  },
  // Each Console path that stores or deletes a secret: the caller shows a generic text instead of the gateway's
  // sentence. Where the path has its own message, the message drops the gateway's words; where the message is
  // shared with other requests, the path's own request loses them (its status stays, so the rest is unchanged).
  {
    id: 'S1',
    name: "Settings: a refused secret store shows a generic text, not the gateway's sentence",
    file: `${MS}/SettingsView.tsx`,
    find: "      setSecretResult(errorBody(error).error ?? localize('com_mindstone_secret_not_stored'));",
    replace: "      setSecretResult(localize('com_mindstone_secret_not_stored'));",
    run: SETTINGS_SPEC,
    kills: [
      "MindStone settings: storing a secret shows the gateway's sentence when it refuses to store a secret (409)",
    ],
  },
  {
    id: 'S2',
    name: "Stored secrets: a refused delete shows a generic text, not the gateway's sentence",
    file: `${MS}/SecretsView.tsx`,
    find: "      setMessage({ ok: false, text: errorText(error) ?? localize('com_mindstone_not_changed') });",
    replace: "      setMessage({ ok: false, text: localize('com_mindstone_not_changed') });",
    run: SECRETS_SPEC,
    kills: [
      "the stored secrets page shows the gateway's sentence when it refuses to delete a secret (409)",
    ],
  },
  {
    id: 'S3',
    name: "MCP servers: a refused token store shows a generic text, not the gateway's sentence",
    file: `${MS}/McpView.tsx`,
    find: '        await request.post(`${BASE}/secrets/${encodeURIComponent(secret)}`, { value: typed });\n',
    replace: `        await request.post(\`\${BASE}/secrets/\${encodeURIComponent(secret)}\`, { value: typed })${BODY_DROPPED};\n`,
    run: MCP_SPEC,
    kills: [
      "the MCP servers page shows the gateway's sentence when it refuses to store the token (409)",
    ],
  },
  {
    id: 'S4',
    name: "MCP servers: a refused take-back of the token shows only the kept note, not the gateway's sentence",
    file: `${MS}/McpView.tsx`,
    find: '              keptBecause = errorText(removeError);\n',
    replace: '              void removeError;\n',
    run: MCP_SPEC,
    kills: [
      "the MCP servers page shows the gateway's sentence when it refuses to take the token back (409)",
    ],
  },
  {
    id: 'S5',
    name: "Hosted providers: a refused key store shows a generic text, not the gateway's sentence",
    file: `${MS}/HostedProviderKeys.tsx`,
    find: "        setMessage({ ok: false, text: errorText(error) ?? localize('com_mindstone_not_saved') });",
    replace: "        setMessage({ ok: false, text: localize('com_mindstone_not_saved') });",
    run: HOSTED_SPEC,
    kills: [
      "the hosted-provider section shows the gateway's sentence when it refuses to store the key (409)",
    ],
  },
  {
    id: 'S6',
    name: "Hosted providers: a refused delete of a key whose link was refused shows only the note, not the gateway's sentence",
    file: `${MS}/HostedProviderKeys.tsx`,
    find: '          leftBecause = errorText(cleanupError);\n',
    replace: '',
    run: HOSTED_SPEC,
    kills: [
      "the hosted-provider section shows the gateway's sentence when it refuses to delete a key whose link was refused (409)",
    ],
  },
  {
    id: 'S7',
    name: "Hosted providers: a refused delete of a removed key's secret shows only the note, not the gateway's sentence",
    file: `${MS}/HostedProviderKeys.tsx`,
    find: '        secretLeftBecause = errorText(error);\n',
    replace: '',
    run: HOSTED_SPEC,
    kills: [
      "the hosted-provider section shows the gateway's sentence when it refuses to delete a removed key's secret (409)",
    ],
  },
  {
    id: 'S8',
    name: "Enterprise endpoints: a refused key store shows a generic text, not the gateway's sentence",
    file: `${MS}/EnterpriseEndpointForm.tsx`,
    find: '          value: secret.value,\n        });\n',
    replace: `          value: secret.value,\n        })${BODY_DROPPED};\n`,
    run: ENTERPRISE_SPEC,
    kills: [
      "the Providers page shows the gateway's sentence when it refuses to store the key (409), and registers nothing",
      "guided setup, a key the gateway refuses to store shows the gateway's sentence (409) and stays on the provider step",
    ],
  },
  {
    id: 'S9',
    name: "Onboarding provider step: a refused key store shows a generic text, not the gateway's sentence",
    file: `${MS}/OnboardingView.tsx`,
    find: '          await request.post(`${BASE}/secrets/${encodeURIComponent(secret)}`, { value: keyValue });\n',
    replace: `          await request.post(\`\${BASE}/secrets/\${encodeURIComponent(secret)}\`, { value: keyValue })${BODY_DROPPED};\n`,
    run: ONBOARDING_SPEC,
    kills: [
      "provider step shows the gateway's sentence when it refuses to store the key (409), and connects nothing",
    ],
  },
  {
    id: 'S10',
    name: "Onboarding connectors step: a refused token store shows a generic text, not the gateway's sentence",
    file: `${MS}/OnboardingView.tsx`,
    find: '        await request.post(`${BASE}/secrets/${encodeURIComponent(name)}`, { value });\n',
    replace: `        await request.post(\`\${BASE}/secrets/\${encodeURIComponent(name)}\`, { value })${BODY_DROPPED};\n`,
    run: ONBOARDING_SPEC,
    kills: [
      "connectors step shows the gateway's sentence when it refuses to store the token (409), and saves nothing more",
    ],
  },
  {
    id: 'S11',
    name: "Teams: a refused client secret store shows a generic text, not the gateway's sentence",
    file: `${MS}/TeamsConnector.tsx`,
    find: '          secretRefused = true;\n          throw error;\n',
    replace:
      '          secretRefused = true;\n          throw { response: { status: statusOf(error) } };\n',
    run: TEAMS_SPEC,
    kills: [
      "saved settings shows the gateway's sentence when it refuses to store the secret (409), and saves no settings",
    ],
  },
  {
    id: 'S12',
    name: "Web search: a refused Brave key store shows a generic text, not the gateway's sentence",
    file: `${MS}/WebTools.tsx`,
    find: '            value: typed,\n          });\n',
    replace: `            value: typed,\n          })${BODY_DROPPED};\n`,
    run: WEB_SPEC,
    kills: [
      "shows the gateway's sentence when it refuses to store the Brave key (409), and changes no settings",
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
