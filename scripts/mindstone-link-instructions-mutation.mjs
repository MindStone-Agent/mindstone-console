#!/usr/bin/env node
/**
 * Mutation check for console #381, a chat link sets no run instructions on any endpoint:
 * - a link's settings leave out `promptPrefix` and `instructions` (`LINK_INSTRUCTION_FIELDS` in
 *   client/src/utils/createChatSearchParams.ts), for every endpoint;
 * - the Assistants v1 and v2 chat controllers take no `instructions` from the request, neither its own field
 *   nor the copy in its endpoint options, so the run keeps the assistant's own, and the conversation they send
 *   back carries none
 *   (api/server/controllers/assistants/chatV1.js, chatV2.js);
 * - the agents endpoint leaves a request's `instructions` out of its model parameters
 *   (api/server/services/Endpoints/agents/build.js);
 * - the Assistants preset editor shows no field for a preset's run instructions
 *   (client/src/components/Endpoints/Settings/Assistants.tsx).
 *
 * Each mutant breaks one guarantee (its name), and its named tests must then fail on an assertion. A mutant
 * counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - every file it changes parses (`typescript.transpileModule`);
 * - every one of its named tests fails, each on an assertion:
 *   - jest: a matcher result in the test's failure, in a suite that ran;
 *   - the browser spec (e2e/specs/mock/link-instructions.spec.ts, under the mock config): a failed `expect`
 *     whose stack passes through the spec;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * A mutant with browser tests rebuilds the client (`npm run build:client`) before its run, and again after its
 * file is restored. Every file is restored after its mutant, and also when the run stops early (SIGINT, SIGTERM,
 * a thrown error, any exit); a client left built from a mutant is named.
 *
 * The browser layer runs Playwright with e2e/playwright.config.mock.ts, Chromium only, and this process's
 * environment (the config's `E2E_*_PORT` variables, `E2E_BASE_URL`). Build the tree first (`npm run frontend`).
 * The mock config runs Assistants v2, so the v1 controller's mutants are killed by jest alone.
 *
 *   node scripts/mindstone-link-instructions-mutation.mjs                # every mutant
 *   node scripts/mindstone-link-instructions-mutation.mjs --only M1      # mutants with these ids (or names containing them)
 *   node scripts/mindstone-link-instructions-mutation.mjs --jest-only    # the jest tests alone
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const SETTINGS = 'client/src/utils/createChatSearchParams.ts';
const CHAT_V1 = 'api/server/controllers/assistants/chatV1.js';
const CHAT_V2 = 'api/server/controllers/assistants/chatV2.js';
const AGENTS_BUILD = 'api/server/services/Endpoints/agents/build.js';
const PRESET_EDITOR = 'client/src/components/Endpoints/Settings/Assistants.tsx';

const SETTINGS_SPEC = 'src/utils/createChatSearchParams.spec.ts';
const CHAT_SPEC = 'server/controllers/assistants/chat.linkInstructions.spec.js';
const BUILD_SPEC = 'server/services/Endpoints/agents/build.spec.js';
const PRESET_EDITOR_SPEC = 'src/components/Endpoints/Settings/__tests__/Assistants.spec.tsx';
const BROWSER_SPEC = 'e2e/specs/mock/link-instructions.spec.ts';

const RULE = 'processValidSettings: a link sets no run instructions';
const settings = (name) => ['client', SETTINGS_SPEC, `${RULE} ${name}`];
const PREFIX_RULE = "processValidSettings: a link's settings";
const prefixSettings = (name) => ['client', SETTINGS_SPEC, `${PREFIX_RULE} ${name}`];
const chat = (version, name) => [
  'api',
  CHAT_SPEC,
  `Assistants chat ${version}: a request sets no run instructions ${name}`,
];
const RUN_ROW = "starts the run with the assistant's own instructions, not the request's";
const CONVERSATION_ROW = 'sends back a conversation that carries no instructions from the request';
const build = (endpoint) => [
  'api',
  BUILD_SPEC,
  "agents buildOptions: a request sets no run instructions leaves a request's instructions out of the " +
    `model parameters on ${endpoint}`,
];
const presetEditor = (endpoint, mode) => [
  'client',
  PRESET_EDITOR_SPEC,
  `Assistants preset settings on ${endpoint}: a preset sets no run instructions ` +
    `shows no instructions field, even for a preset that has instructions (${mode})`,
];
/** A browser test, by the start of its title. */
const browser = (prefix) => ['browser', BROWSER_SPEC, prefix];

const LIST =
  "export const LINK_INSTRUCTION_FIELDS: readonly string[] = ['promptPrefix', 'instructions'];\n";
const PRESET_EDITOR_NOTE =
  "        {/* No field for a preset's run instructions: a request sets none, so the run keeps the\n" +
  "            assistant's own (#381). */}\n";
const DESTRUCTURE = '    promptPrefix,\n    assistant_id,\n    endpointOption,\n';
const RUN_BODY = '      promptPrefix,\n      endpointOption,\n      clientTimestamp,\n';
/** The request's `instructions` read and passed to the run, as before. */
const takesInstructions = (file) => [
  {
    file,
    find: DESTRUCTURE,
    replace: '    promptPrefix,\n    assistant_id,\n    instructions,\n    endpointOption,\n',
  },
  {
    file,
    find: RUN_BODY,
    replace:
      '      promptPrefix,\n      instructions,\n      endpointOption,\n      clientTimestamp,\n',
  },
];
/** The copy of the request's `instructions` in its endpoint options (`modelOptions`) passed to the run. */
const takesOptionsInstructions = (file) => [
  {
    file,
    find: RUN_BODY,
    replace:
      '      promptPrefix,\n      instructions: endpointOption?.modelOptions?.instructions,\n      endpointOption,\n      clientTimestamp,\n',
  },
];

/** Each mutant: the guarantee it breaks (its name), its edits, the tests that must catch it. */
const MUTANTS = [
  {
    id: 'M1',
    name: "a link's settings leave out instructions",
    edits: [{ file: SETTINGS, find: LIST, replace: LIST.replace(", 'instructions'", '') }],
    kills: [
      settings('names every link setting as either run instructions or a setting a link keeps'),
      settings('the run instruction fields are promptPrefix and instructions'),
      settings(
        'leaves out instructions on its own and with every other setting, on every endpoint',
      ),
      settings(
        'leaves out both instruction fields from an Assistants link and keeps its other settings',
      ),
      browser('R1:'),
      browser('R2:'),
    ],
  },
  {
    id: 'M2',
    name: "a link's settings leave out promptPrefix",
    edits: [{ file: SETTINGS, find: LIST, replace: LIST.replace("'promptPrefix', ", '') }],
    kills: [
      settings('names every link setting as either run instructions or a setting a link keeps'),
      settings('the run instruction fields are promptPrefix and instructions'),
      settings(
        'leaves out promptPrefix on its own and with every other setting, on every endpoint',
      ),
      settings(
        'leaves out both instruction fields from an Assistants link and keeps its other settings',
      ),
      prefixSettings('leave out promptPrefix and keep the other settings'),
      prefixSettings('leave out promptPrefix when it is the only setting'),
      browser('R1:'),
    ],
  },
  {
    id: 'M3',
    name: "the Assistants v2 run keeps the assistant's own instructions, whatever the request says",
    edits: takesInstructions(CHAT_V2),
    kills: [chat('v2', RUN_ROW), browser('R2:'), browser('R3:')],
  },
  {
    id: 'M4',
    name: "the Assistants v1 run keeps the assistant's own instructions, whatever the request says",
    edits: takesInstructions(CHAT_V1),
    kills: [chat('v1', RUN_ROW)],
  },
  {
    id: 'M5',
    name: 'the Assistants v2 conversation sent back carries no instructions from the request',
    edits: [
      {
        file: CHAT_V2,
        find: '        promptPrefix: promptPrefix,\n        assistant_id,\n',
        replace:
          '        promptPrefix: promptPrefix,\n        instructions: req.body.instructions,\n        assistant_id,\n',
      },
    ],
    kills: [chat('v2', CONVERSATION_ROW), browser('R2:'), browser('R3:')],
  },
  {
    id: 'M6',
    name: "the agents endpoint's model parameters leave out a request's instructions",
    edits: [{ file: AGENTS_BUILD, find: '    instructions: _requestInstructions,\n', replace: '' }],
    kills: [
      build('the agents endpoint'),
      build('the agents endpoint with an ephemeral agent'),
      build('a custom endpoint'),
    ],
  },
  {
    id: 'M7',
    name: "the Assistants v1 run keeps the assistant's own instructions, whatever the request's options say",
    edits: takesOptionsInstructions(CHAT_V1),
    kills: [chat('v1', RUN_ROW)],
  },
  {
    id: 'M8',
    name: "the Assistants v2 run keeps the assistant's own instructions, whatever the request's options say",
    edits: takesOptionsInstructions(CHAT_V2),
    kills: [chat('v2', RUN_ROW), browser('R2:'), browser('R3:')],
  },
  {
    id: 'M9',
    name: 'the Assistants v1 conversation sent back carries no instructions from the request',
    edits: [
      {
        file: CHAT_V1,
        find: '        promptPrefix: promptPrefix,\n        assistant_id,\n',
        replace:
          '        promptPrefix: promptPrefix,\n        instructions: req.body.instructions,\n        assistant_id,\n',
      },
    ],
    kills: [chat('v1', CONVERSATION_ROW)],
  },
  {
    id: 'M10',
    name: "the Assistants preset editor shows no field for a preset's run instructions",
    edits: [
      {
        file: PRESET_EDITOR,
        find: PRESET_EDITOR_NOTE,
        replace:
          '        <div className="grid w-full items-center gap-2">\n' +
          '          <Label htmlFor="instructions">Override Instructions</Label>\n' +
          '          <TextareaAutosize\n' +
          '            id="instructions"\n' +
          '            disabled={readonly}\n' +
          "            value={(conversation.instructions as string | null | undefined) ?? ''}\n" +
          "            onChange={(e) => setOption('instructions')(e.target.value)}\n" +
          '          />\n' +
          '        </div>\n',
      },
    ],
    kills: [
      presetEditor('assistants', 'editable'),
      presetEditor('assistants', 'read-only'),
      presetEditor('azureAssistants', 'editable'),
      presetEditor('azureAssistants', 'read-only'),
    ],
  },
];

const args = process.argv.slice(2);
let only;
let jestOnly = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else if (arg === '--jest-only') {
    jestOnly = true;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-link-instructions-mutation.mjs [--only <ids>] [--jest-only] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = (
  wanted ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w))) : MUTANTS
).map((m) => ({
  ...m,
  kills: jestOnly ? m.kills.filter(([kind]) => kind !== 'browser') : m.kills,
}));
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}
for (const mutant of selected) {
  if (mutant.kills.length === 0) {
    console.log(`FAIL ${mutant.id} ${mutant.name}: no named test to run`);
    process.exit(1);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-link-instructions-mutation-'));
/** Each mutated file not yet restored, with its original text. */
const mutated = new Map();
/** True while the client is built from a mutant and not yet rebuilt from the restored source. */
let dirtyBuild = false;

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreFiles() {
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
/** Restores the files when the run ends; names a client still built from a mutant, since no rebuild follows. */
function restoreAll() {
  restoreFiles();
  if (dirtyBuild) {
    console.log('NOTE the client was built from a mutant: run npm run build:client');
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

function checkParses(path) {
  const result = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      allowJs: true,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length) throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
}

/** Runs jest specs of one workspace; returns, per file, whether its suite ran and { name -> { status, assertion } }. */
function runJest(workspace, files, namesByFile) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', ...files, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    { cwd: join(ROOT, workspace), encoding: 'utf8', env: { ...process.env, CI: '1' } },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return new Map(files.map((file) => [file, { ran: false, results: {} }]));
  }
  const byFile = new Map();
  for (const file of files) {
    const suite = report.testResults.find((r) => r.name.endsWith(file));
    const ran =
      Boolean(suite) &&
      !/Test suite failed to run/.test(suite.message ?? '') &&
      (suite.assertionResults ?? []).length > 0;
    const results = {};
    for (const name of namesByFile.get(file) ?? []) {
      const found = suite?.assertionResults?.find((r) => r.fullName === name);
      results[name] = found
        ? {
            status: found.status,
            assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
          }
        : { status: 'missing', assertion: false };
    }
    byFile.set(file, { ran, results });
  }
  return byFile;
}

/** A regular expression that matches this text exactly, for `--grep`. */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Runs the named browser tests in one Playwright run. Returns, per title prefix, whether it ran and
 * { status, assertion }: a failed `expect` whose stack passes through the spec.
 */
function runBrowserTests(prefixes) {
  const out = join(scratch, `pw-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const grep = prefixes.map(literal).join('|');
  const run = spawnSync(
    'npx',
    [
      'playwright',
      'test',
      '--config=e2e/playwright.config.mock.ts',
      '--project=chromium',
      '--reporter=json',
      `--grep=${grep}`,
      'link-instructions',
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PLAYWRIGHT_JSON_OUTPUT_NAME: out,
        FORCE_COLOR: '0',
        NO_COLOR: '1',
      },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return new Map(
      prefixes.map((p) => [p, { ran: false, result: { status: 'no report', assertion: false } }]),
    );
  }
  const specs = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) specs.push(spec);
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  const inSpec = (text) => /link-instructions\.spec\.ts:\d+:\d+/.test(String(text ?? ''));
  // eslint-disable-next-line no-control-regex -- taking the escape sequences out is the point
  const plain = (text) => String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '');
  const byPrefix = new Map();
  for (const prefix of prefixes) {
    const matching = specs.filter((spec) => spec.title.startsWith(prefix));
    if (matching.length !== 1) {
      byPrefix.set(prefix, {
        ran: false,
        result: { status: `matched ${matching.length} tests`, assertion: false },
      });
      continue;
    }
    const result = matching[0].tests?.[0]?.results?.at(-1);
    const errors = (result?.errors ?? []).map((error, index) => ({
      message: plain(error.message),
      stack: plain(
        error.stack ?? (index === 0 ? (result?.error?.stack ?? result?.error?.message) : ''),
      ),
    }));
    const assertion = errors.some((error) => /expect\(/.test(error.message) && inSpec(error.stack));
    byPrefix.set(prefix, {
      ran: result?.status !== 'skipped' && result !== undefined,
      result: {
        status: result?.status ?? 'missing',
        assertion,
        error: errors.length
          ? errors.map((error) => error.message.split('\n')[0]).join(' | ')
          : undefined,
      },
    });
  }
  return byPrefix;
}

/** Runs every named test; returns [kind, file, name, ran, result] rows. */
function runKills(kills) {
  const rows = [];
  const browserNames = kills.filter(([kind]) => kind === 'browser').map(([, , name]) => name);
  const byWorkspace = new Map();
  for (const [workspace, file, name] of kills.filter(([kind]) => kind !== 'browser')) {
    if (!byWorkspace.has(workspace)) byWorkspace.set(workspace, new Map());
    const files = byWorkspace.get(workspace);
    if (!files.has(file)) files.set(file, []);
    files.get(file).push(name);
  }
  for (const [workspace, files] of byWorkspace) {
    const results = runJest(workspace, [...files.keys()], files);
    for (const [file, names] of files) {
      const { ran, results: byName } = results.get(file);
      for (const name of names) rows.push([workspace, file, name, ran, byName[name]]);
    }
  }
  if (browserNames.length) {
    const results = runBrowserTests(browserNames);
    for (const name of browserNames) {
      const { ran, result } = results.get(name);
      rows.push(['browser', BROWSER_SPEC, name, ran, result]);
    }
  }
  return rows;
}

function buildClient() {
  const run = spawnSync('npm', ['run', 'build:client'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  if (run.status !== 0) throw new Error(`npm run build:client failed (exit ${run.status})`);
}

const needsBuild = (mutant) =>
  mutant.kills.some(([kind]) => kind === 'browser') &&
  mutant.edits.some(({ file }) => file.startsWith('client/'));

// Control: every named test passes on the unmutated code.
const allKills = [];
const seen = new Set();
for (const mutant of selected) {
  for (const kill of mutant.kills) {
    const key = kill.join('\u0000');
    if (!seen.has(key)) {
      seen.add(key);
      allKills.push(kill);
    }
  }
}
console.log(`control: ${allKills.length} named tests on the unmutated code`);
let controlFailed = false;
for (const [kind, file, name, ran, result] of runKills(allKills)) {
  if (!ran || result?.status !== 'passed') {
    controlFailed = true;
    console.log(
      `FAIL control ${kind} ${file} "${name}": ${ran ? result?.status : 'suite did not run'}${result?.error ? `: ${result.error}` : ''}`,
    );
  }
}
if (controlFailed) {
  console.log('FAIL the control run failed: no mutant was tried');
  process.exit(1);
}
console.log('control: all named tests pass');

const survivors = [];
let killed = 0;
for (const mutant of selected) {
  for (const edit of mutant.edits) {
    const path = join(ROOT, edit.file);
    const text = readFileSync(path, 'utf8');
    const count = text.split(edit.find).length - 1;
    if (count !== 1) {
      console.log(
        `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${edit.file} (stale mutant)`,
      );
      restoreAll();
      process.exit(1);
    }
    if (!mutated.has(path)) mutated.set(path, text);
    writeFileSync(path, text.replace(edit.find, edit.replace));
  }
  for (const path of mutated.keys()) checkParses(path);
  const rebuild = needsBuild(mutant);
  if (rebuild) {
    dirtyBuild = true;
    buildClient();
  }
  const rows = runKills(mutant.kills);
  // The rebuild below follows at once, so nothing is noted here.
  restoreFiles();
  if (rebuild) {
    buildClient();
    dirtyBuild = false;
  }
  const kills = rows.filter(
    ([, , , ran, result]) => ran && result?.status === 'failed' && result.assertion,
  );
  if (kills.length === rows.length) {
    killed += 1;
    console.log(
      `KILLED ${mutant.id} ${mutant.name} (${kills.length}/${rows.length}: ${kills.map(([, , n]) => n).join(' | ')})`,
    );
  } else {
    survivors.push(mutant);
    console.log(
      `SURVIVED ${mutant.id} ${mutant.name} (${kills.length}/${rows.length} named tests failed)`,
    );
  }
  for (const [kind, file, name, ran, result] of rows) {
    console.log(
      `  ${kind} ${file} "${name}": ${ran ? `${result?.status}${result?.assertion ? ' (assertion)' : ''}${result?.error ? `: ${result.error}` : ''}` : 'suite did not run'}`,
    );
  }
}
rmSync(scratch, { recursive: true, force: true });
console.log(
  `\n${killed}/${selected.length} killed${survivors.length ? `; survivors: ${survivors.map((m) => `${m.id} ${m.name}`).join(', ')}` : ''}`,
);
process.exit(survivors.length ? 1 : 0);
