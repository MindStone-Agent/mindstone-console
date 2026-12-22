#!/usr/bin/env node
/**
 * Mutation check for a chat whose agent left the model list (console #263): the rule for which models a MindStone
 * chat may send (packages/data-provider/src/mindstone.ts), the chat keeping its own agent's model
 * (client/src/utils/buildDefaultConvo.ts), the api sending that model (packages/api/src/agents/validation.ts), the
 * gateway's agent_unavailable refusal turned into the reply (packages/api/src/mindstone/unavailable.ts and its wiring in
 * packages/api/src/endpoints/custom/initialize.ts), the reply label for a model the names don't hold
 * (client/src/hooks/Endpoint/useMindStoneModelNames.ts) and a search result's hover (SearchMessage.tsx).
 *
 * Each mutant breaks one guarantee in the real code, and its named tests must then fail on an assertion. A mutant
 * counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - every file it changes parses (`typescript.transpileModule`);
 * - one of its named tests fails, on an assertion:
 *   - jest: a matcher result in the test's failure, in a suite that ran;
 *   - the browser spec (e2e/specs/mindstone/removed-agent.spec.ts), each test run alone (`--grep`) so one failure
 *     never skips another: a failed `expect` whose stack passes through that test's own lines, with the spec's
 *     setup (beforeAll) passed, so a crash or a setup failure is no kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * A browser mutant rebuilds the package it changes (`npm run build:client` or `npm run build:api`) before the spec
 * runs, and again after its file is restored. Every file is restored after its mutant, and also when the run stops
 * early (SIGINT, SIGTERM, a thrown error, any exit); a package left built from a mutant is named with its rebuild.
 *
 * The browser layer runs Playwright with e2e/playwright.config.mindstone.ts and this process's environment (its ports:
 * E2E_BASE_URL and E2E_MINDSTONE_GATEWAY_PORT). Each run needs an empty database: with MONGO_URI set, each run gets
 * its own database name (the given name plus a suffix); without it, the in-memory server gives each run its own.
 * Build the tree first (`npm run frontend`).
 *
 *   node scripts/mindstone-removed-agent-mutation.mjs                # every mutant
 *   node scripts/mindstone-removed-agent-mutation.mjs --only J1,B2   # mutants with these ids (or names containing them)
 *   node scripts/mindstone-removed-agent-mutation.mjs --jest-only    # the jest layer alone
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

const CLIENT = 'client';
const PKG = 'packages/api';
const PROVIDER = 'packages/data-provider';

const RULE = 'packages/data-provider/src/mindstone.ts';
const BUILD_CONVO = 'client/src/utils/buildDefaultConvo.ts';
const VALIDATION = 'packages/api/src/agents/validation.ts';
const UNAVAILABLE = 'packages/api/src/mindstone/unavailable.ts';
const INITIALIZE = 'packages/api/src/endpoints/custom/initialize.ts';
const NAMES_HOOK = 'client/src/hooks/Endpoint/useMindStoneModelNames.ts';
const SEARCH_MESSAGE = 'client/src/components/Chat/Messages/SearchMessage.tsx';

const RULE_SPEC = 'specs/mindstone.spec.ts';
const CONVO_SPEC = 'src/utils/__tests__/buildDefaultConvo.removedAgent.spec.ts';
const VALIDATION_SPEC = 'src/agents/validation.spec.ts';
const UNAVAILABLE_SPEC = 'src/mindstone/unavailable.spec.ts';
const WIRING_SPEC = 'src/mindstone/unavailableWiring.spec.ts';
const HOOK_SPEC = 'src/hooks/Endpoint/__tests__/useMindStoneAgentName.spec.tsx';
const SEARCH_SPEC = 'src/components/Chat/Messages/__tests__/SearchMessage.agentName.spec.tsx';
const MESSAGE_SPEC = 'src/components/Chat/Messages/ui/__tests__/MessageRender.agentName.spec.tsx';
const ROW_SPEC = 'src/components/Conversations/__tests__/Convo.agentName.spec.tsx';
const ICON_SPEC =
  'src/components/Conversations/__tests__/ConversationEndpointIcon.agentName.spec.tsx';
const BROWSER_SPEC = 'e2e/specs/mindstone/removed-agent.spec.ts';

const rule = (name) => [PROVIDER, RULE_SPEC, `isMindStoneAgentModel (console #263) ${name}`];
const convo = (name) => [
  CLIENT,
  CONVO_SPEC,
  `buildDefaultConvo: a MindStone chat names its own agent (console #263) ${name}`,
];
const api = (name) => [
  PKG,
  VALIDATION_SPEC,
  `validateAgentModel a MindStone agent no longer in the list (console #263) ${name}`,
];
const unavailable = (name) => [
  PKG,
  UNAVAILABLE_SPEC,
  `wrapMindStoneUnavailableAgentFetch (console #263) ${name}`,
];
const wiring = (name) => [
  PKG,
  WIRING_SPEC,
  `the MindStone endpoint and the gateway's agent_unavailable refusal (console #263) ${name}`,
];
const hook = (name) => [
  CLIENT,
  HOOK_SPEC,
  `a model the names do not hold reads as the sender (console #263) ${name}`,
];
const search = (name) => [CLIENT, SEARCH_SPEC, `a MindStone reply in search results ${name}`];
/** A test in one of the four places that label a reply, by its full name. */
const site = (file, name) => [CLIENT, file, name];
/** A browser test, by the start of its title. */
const browser = (prefix) => ['browser', BROWSER_SPEC, prefix];

const KEEP_IF = '  if (availableModels.includes(model) || keepsOwnModel) {\n';
const API_IF =
  '  if (isMindStoneAgentModel(endpoint, model)) {\n    return { isValid: true };\n  }\n';
const WIRED =
  '          wrapMindStoneUnavailableAgentFetch(options.configOptions.fetch ?? globalThis.fetch),\n';
const LABEL = '  const name = names?.[model];\n';

/** Each mutant: the guarantee it removes (its name), its edits, the tests that must catch it. */
const MUTANTS = [
  {
    id: 'J1',
    name: "a chat's own removed agent model is not kept",
    edits: [
      { file: BUILD_CONVO, find: KEEP_IF, replace: '  if (availableModels.includes(model)) {\n' },
    ],
    kills: [
      convo("a chat's own removed agent is kept, not the list's first model"),
      convo("a User agent's ua- id is kept the same way"),
    ],
  },
  {
    id: 'J2',
    name: 'a model remembered from an earlier chat is kept too',
    edits: [
      {
        file: BUILD_CONVO,
        find: '  const keepsOwnModel = isMindStoneAgentModel(endpoint, lastConversationSetup?.model);\n',
        replace: '  const keepsOwnModel = isMindStoneAgentModel(endpoint, model);\n',
      },
    ],
    kills: [
      convo(
        'a model remembered from an earlier chat is not kept: a new chat takes the first model',
      ),
    ],
  },
  {
    id: 'J3',
    name: 'the rule holds on any endpoint',
    edits: [{ file: RULE, find: '    endpoint === MINDSTONE_ENDPOINT_NAME &&\n', replace: '' }],
    kills: [rule('only on the MindStone endpoint')],
  },
  {
    id: 'J4',
    name: "the gateway's title and summary models count as a chat's agent",
    edits: [
      {
        file: RULE,
        find: '    AGENT_MODEL.test(model) &&\n    !GATEWAY_OWN_MODELS.has(model)\n',
        replace: '    AGENT_MODEL.test(model)\n',
      },
    ],
    kills: [rule("the gateway's own title and summary models are never a chat's model")],
  },
  {
    id: 'J5',
    name: "a User agent's ua- id is left out of the rule",
    edits: [
      {
        file: RULE,
        find: '    !GATEWAY_OWN_MODELS.has(model)\n',
        replace: "    !GATEWAY_OWN_MODELS.has(model) &&\n    !model.startsWith('mindstone/ua-')\n",
      },
    ],
    kills: [rule("a User agent's ua- id, as configured agents are")],
  },
  {
    id: 'J6',
    name: 'the rule takes more than a whole mindstone/<id>',
    edits: [
      {
        file: RULE,
        find: 'const AGENT_MODEL = /^mindstone\\/[A-Za-z0-9_.-]+$/;\n',
        replace: 'const AGENT_MODEL = /^mindstone\\/[A-Za-z0-9_.-]+/;\n',
      },
    ],
    kills: [rule("only a whole mindstone/<id> by the gateway's id rule")],
  },
  {
    id: 'J7',
    name: 'the api refuses an unlisted MindStone agent id',
    edits: [{ file: VALIDATION, find: API_IF, replace: '' }],
    kills: [
      api("a removed agent's mindstone/<id> is sent to the gateway, with no violation logged"),
      api("a User agent's mindstone/ua-<id> is sent the same way"),
    ],
  },
  {
    id: 'J8',
    name: "the api's MindStone exception logs a violation",
    edits: [
      {
        file: VALIDATION,
        find: API_IF,
        replace:
          '  if (isMindStoneAgentModel(endpoint, model)) {\n    await logViolation(req, res, ViolationTypes.ILLEGAL_MODEL_REQUEST, { type: ViolationTypes.ILLEGAL_MODEL_REQUEST }, 1);\n    return { isValid: true };\n  }\n',
      },
    ],
    kills: [
      api("a removed agent's mindstone/<id> is sent to the gateway, with no violation logged"),
    ],
  },
  {
    id: 'J9',
    name: 'the api sends any mindstone/ model',
    edits: [
      {
        file: VALIDATION,
        find: '  if (isMindStoneAgentModel(endpoint, model)) {\n',
        replace: "  if (model.startsWith('mindstone/')) {\n",
      },
    ],
    kills: [
      api("the gateway's title and summary models stay refused when unlisted"),
      api('another endpoint, or a model that is not mindstone/<id>, stays refused'),
    ],
  },
  {
    id: 'J10',
    name: "the gateway's agent_unavailable code is not recognized",
    edits: [
      {
        file: UNAVAILABLE,
        find: "export const MINDSTONE_AGENT_UNAVAILABLE_CODE = 'agent_unavailable';\n",
        replace: "export const MINDSTONE_AGENT_UNAVAILABLE_CODE = 'agent_not_found';\n",
      },
    ],
    kills: [
      unavailable('a streamed chat refused with agent_unavailable becomes the reply, as a stream'),
      unavailable('a chat not streamed gets the reply as a chat completion'),
    ],
  },
  {
    id: 'J11',
    name: 'any 404 is turned into the reply',
    edits: [
      {
        file: UNAVAILABLE,
        find: '    if (code !== MINDSTONE_AGENT_UNAVAILABLE_CODE) {\n      return response;\n    }\n',
        replace: '',
      },
    ],
    kills: [unavailable('any other 404 is passed on as it came')],
  },
  {
    id: 'J12',
    name: 'a refusal on another path is turned into the reply',
    edits: [
      {
        file: UNAVAILABLE,
        find: "    if (!path.endsWith('/chat/completions') || !type.includes('application/json')) {\n",
        replace: "    if (!type.includes('application/json')) {\n",
      },
    ],
    kills: [
      unavailable('the same refusal on another path, or an answer that is not 404, is passed on'),
    ],
  },
  {
    id: 'J13',
    name: 'a streamed chat gets its reply not streamed',
    edits: [
      {
        file: UNAVAILABLE,
        find: '    return { model: body?.model, stream: body?.stream === true };\n',
        replace: '    return { model: body?.model, stream: false };\n',
      },
    ],
    kills: [
      unavailable('a streamed chat refused with agent_unavailable becomes the reply, as a stream'),
      wiring('the same for a streamed chat'),
    ],
  },
  {
    id: 'J14',
    name: 'the reply repeats any id it was sent',
    edits: [
      {
        file: UNAVAILABLE,
        find: 'const AGENT_ID = /^mindstone\\/([A-Za-z0-9_.-]{1,64})$/;\n',
        replace: 'const AGENT_ID = /^mindstone\\/(.+)$/;\n',
      },
    ],
    kills: [unavailable('the text names only an id by the gateway rule, else no id at all')],
  },
  {
    id: 'J15',
    name: "the MindStone endpoint's fetch doesn't turn the refusal into the reply",
    edits: [
      {
        file: INITIALIZE,
        find: WIRED,
        replace: '          options.configOptions.fetch ?? globalThis.fetch,\n',
      },
    ],
    kills: [
      wiring('a chat the gateway refuses is answered with the sentence, not a provider failure'),
      wiring('the same for a streamed chat'),
    ],
  },
  {
    id: 'J16',
    name: "a model the names don't hold is labeled with the default agent's name",
    edits: [
      {
        file: NAMES_HOOK,
        find: LABEL,
        replace: "  const name = names?.[model] ?? names?.['mindstone/default'];\n",
      },
    ],
    kills: [
      hook(
        "a removed agent's replies, its earlier ones and the refusal, read as the sender for a User",
      ),
      hook(
        "the default agent's name is never given to a model the names don't hold, even from a server that still sends answeredBy",
      ),
      hook("a User agent's ua- id the names don't hold reads as the sender"),
    ],
  },
  {
    id: 'J17',
    name: 'a MindStone search reply shows its id on hover',
    edits: [
      {
        file: SEARCH_MESSAGE,
        find: '    agentName || message?.endpoint === MINDSTONE_ENDPOINT\n',
        replace: '    agentName\n',
      },
    ],
    kills: [
      search(
        "a reply on an agent the names don't hold reads as the sender, never default's name (console #263)",
      ),
    ],
  },
  {
    id: 'J18',
    name: 'the label relabels through answeredBy again',
    edits: [
      {
        file: NAMES_HOOK,
        find:
          '  names: Record<string, string> | undefined,\n' +
          '): AgentDisplayName | undefined {\n' +
          '  if (endpoint !== MINDSTONE_ENDPOINT || !model) return undefined;\n' +
          '  const name = names?.[model];\n',
        replace:
          '  names: Record<string, string> | undefined,\n' +
          '  answeredBy?: { otherwise: string; listed: string[] },\n' +
          '): AgentDisplayName | undefined {\n' +
          '  if (endpoint !== MINDSTONE_ENDPOINT || !model) return undefined;\n' +
          '  const answering =\n' +
          '    names?.[model] === undefined && answeredBy && !answeredBy.listed.includes(model)\n' +
          '      ? answeredBy.otherwise\n' +
          '      : model;\n' +
          '  const name = names?.[answering];\n',
      },
      {
        file: NAMES_HOOK,
        find: '  return useMemo(() => mindStoneAgentName(endpoint, model, names), [endpoint, model, names]);\n',
        replace:
          '  const answeredBy = (info as { answeredBy?: { otherwise: string; listed: string[] } } | undefined)\n' +
          '    ?.answeredBy;\n' +
          '  return useMemo(\n' +
          '    () => mindStoneAgentName(endpoint, model, names, answeredBy),\n' +
          '    [endpoint, model, names, answeredBy],\n' +
          '  );\n',
      },
    ],
    kills: [
      hook(
        "a removed agent's replies, its earlier ones and the refusal, read as the sender for a User",
      ),
      site(
        MESSAGE_SPEC,
        "the reply sender label for a MindStone agent a reply on an agent the names don't hold reads as the sender, never default's name (console #263)",
      ),
      site(
        ROW_SPEC,
        "a MindStone conversation's row names its agent for screen readers a conversation on an agent the names don't hold is never described with default's name (console #263)",
      ),
      site(
        SEARCH_SPEC,
        "a MindStone reply in search results a reply on an agent the names don't hold reads as the sender, never default's name (console #263)",
      ),
      site(
        ICON_SPEC,
        "the conversation list icon for a MindStone conversation never names default in the tooltip for an agent the names don't hold (console #263)",
      ),
    ],
    killsAll: true,
  },
  {
    id: 'B1',
    name: "browser: a chat's own removed agent model is not kept (the silent switch)",
    build: 'build:client',
    edits: [
      { file: BUILD_CONVO, find: KEEP_IF, replace: '  if (availableModels.includes(model)) {\n' },
    ],
    kills: [
      browser('T1:'),
      browser('T2:'),
      browser('T4:'),
      browser('T5:'),
      browser('T6 and T7:'),
      browser('T9:'),
    ],
    killsAll: true,
  },
  {
    id: 'B2',
    name: 'browser: the api refuses an unlisted MindStone agent id',
    build: 'build:api',
    edits: [{ file: VALIDATION, find: API_IF, replace: '' }],
    kills: [browser('T1:'), browser('T3:'), browser('T8:'), browser('T9:'), browser('T10:')],
    killsAll: true,
  },
  {
    id: 'B3',
    name: "browser: the gateway's agent_unavailable refusal is shown as a provider failure",
    build: 'build:api',
    edits: [
      {
        file: INITIALIZE,
        find: WIRED,
        replace: '          options.configOptions.fetch ?? globalThis.fetch,\n',
      },
    ],
    kills: [browser('T9:'), browser('T10:')],
    killsAll: true,
  },
  {
    id: 'B4',
    name: "browser: a model the names don't hold is labeled with the default agent's name",
    build: 'build:client',
    edits: [
      {
        file: NAMES_HOOK,
        find: LABEL,
        replace: "  const name = names?.[model] ?? names?.['mindstone/default'];\n",
      },
    ],
    kills: [browser('T1:'), browser('T11:'), browser('T4:'), browser('T6 and T7:')],
    killsAll: true,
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
      `FAIL usage: node scripts/mindstone-removed-agent-mutation.mjs [--only <ids>] [--jest-only] (got ${JSON.stringify(arg)})`,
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
).filter((m) => !jestOnly || !m.build);
if (selected.length === 0) {
  console.log(
    `FAIL no mutant matches --only ${JSON.stringify(only)}${jestOnly ? ' --jest-only' : ''}`,
  );
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-removed-agent-mutation-'));
/** Each mutated file not yet restored, with its original text. */
const mutated = new Map();
/** A package built from a mutant and not yet rebuilt from the restored source. */
let dirtyBuild;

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
/** Restores the files when the run ends; names a package still built from a mutant, since no rebuild follows. */
function restoreAll() {
  restoreFiles();
  if (dirtyBuild) {
    console.log(`NOTE ${dirtyBuild} was built from a mutant: run npm run ${dirtyBuild}`);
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

let runCount = 0;
/** The Playwright run's environment: the caller's, with a database of its own when MONGO_URI is set. */
function browserEnv() {
  runCount += 1;
  const env = { ...process.env };
  if (env.MONGO_URI) {
    const url = new URL(env.MONGO_URI);
    const base = url.pathname.replace(/^\//, '') || 'e2e';
    url.pathname = `/${base}-m${process.pid}-${runCount}`;
    env.MONGO_URI = url.toString();
    env.E2E_USE_MEMORY_MONGO = 'false';
  }
  return env;
}

/** A regular expression that matches this text exactly, for `--grep`. */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Runs one browser test alone (`--grep` on its title's start), so a failure in one never skips another. Returns
 * whether it ran past the spec's setup and { status, assertion }: a failed `expect` whose stack passes through the
 * test's own lines. A setup (beforeAll) failure fails the test at the setup's lines: that is not a run.
 */
function runBrowserTest(prefix) {
  const out = join(scratch, `pw-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    [
      'playwright',
      'test',
      '--config=e2e/playwright.config.mindstone.ts',
      '--reporter=json',
      `--grep=${literal(prefix)}`,
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...browserEnv(), PLAYWRIGHT_JSON_OUTPUT_NAME: out, FORCE_COLOR: '0', NO_COLOR: '1' },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, result: { status: 'missing', assertion: false } };
  }
  const specs = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) specs.push(spec);
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  const matching = specs.filter((spec) => spec.title.startsWith(prefix));
  if (matching.length !== 1) {
    return { ran: false, result: { status: `matched ${matching.length} tests`, assertion: false } };
  }
  const [spec] = matching;
  // The test's own lines: from its line to the next test's, in the spec file as it is now.
  const source = readFileSync(join(ROOT, BROWSER_SPEC), 'utf8').split('\n');
  let end = source.length;
  for (let line = spec.line; line < source.length; line += 1) {
    if (/^test\(/.test(source[line])) {
      end = line;
      break;
    }
  }
  const linesOf = (error) =>
    [...String(error.stack ?? '').matchAll(/removed-agent\.spec\.ts:(\d+):\d+/g)].map((m) =>
      Number(m[1]),
    );
  const result = spec.tests?.[0]?.results?.at(-1);
  // Playwright's report gives each error's message in `errors` and the first one's stack in `error`; colour codes
  // are taken out so the matcher's name can be read.
  // eslint-disable-next-line no-control-regex -- taking the escape sequences out is the point
  const plain = (text) => String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '');
  const errors = (result?.errors ?? []).map((error, index) => ({
    message: plain(error.message),
    stack: plain(
      error.stack ?? (index === 0 ? (result?.error?.stack ?? result?.error?.message) : ''),
    ),
  }));
  const setupFailed = errors.some((error) => {
    const lines = linesOf(error);
    return lines.length > 0 && lines.every((line) => line < spec.line || line > end);
  });
  const assertion = errors.some(
    (error) =>
      /expect\(/.test(String(error.message ?? '')) &&
      linesOf(error).some((line) => line >= spec.line && line <= end),
  );
  return {
    ran: !setupFailed && result?.status !== 'skipped',
    result: {
      status: result?.status ?? 'missing',
      assertion,
      error: errors[0]
        ? `${String(errors[0].message ?? '').split('\n')[0]} @ ${linesOf(errors[0]).join(',')} (own ${spec.line}-${end})`
        : undefined,
    },
  };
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
  for (const name of browserNames) {
    const { ran, result } = runBrowserTest(name);
    rows.push(['browser', BROWSER_SPEC, name, ran, result]);
  }
  return rows;
}

function build(script) {
  const run = spawnSync('npm', ['run', script], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  if (run.status !== 0) throw new Error(`npm run ${script} failed (exit ${run.status})`);
}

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
      `FAIL control ${kind} ${file} "${name}": ${ran ? result?.status : 'suite did not run'}`,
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
  if (mutant.build) {
    dirtyBuild = mutant.build;
    build(mutant.build);
  }
  const rows = runKills(mutant.kills);
  // The rebuild below follows at once, so nothing is noted here.
  restoreFiles();
  if (mutant.build) {
    build(mutant.build);
    dirtyBuild = undefined;
  }
  const kills = rows.filter(
    ([, , , ran, result]) => ran && result?.status === 'failed' && result.assertion,
  );
  const isKilled = mutant.killsAll ? kills.length === rows.length : kills.length > 0;
  if (isKilled) {
    killed += 1;
    console.log(
      `KILLED ${mutant.id} ${mutant.name} (${kills.length}/${rows.length}: ${kills.map(([, , n]) => n).join(' | ')})`,
    );
  } else {
    survivors.push(mutant);
    console.log(`SURVIVED ${mutant.id} ${mutant.name}`);
    for (const [kind, file, name, ran, result] of rows) {
      console.log(
        `  ${kind} ${file} "${name}": ${ran ? `${result?.status}${result?.assertion ? ' (assertion)' : ''}${result?.error ? `: ${result.error}` : ''}` : 'suite did not run'}`,
      );
    }
  }
}
rmSync(scratch, { recursive: true, force: true });
console.log(
  `\n${killed}/${selected.length} killed${survivors.length ? `; survivors: ${survivors.map((m) => `${m.id} ${m.name}`).join(', ')}` : ''}`,
);
process.exit(survivors.length ? 1 : 0);
