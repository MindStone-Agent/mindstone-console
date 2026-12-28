#!/usr/bin/env node
/**
 * Mutation check for links that prefill a message and wait for Send: a link's `prompt` (or `q`) only fills the
 * message box, whatever `submit` or the host's `interface.autoSubmitFromUrl` says
 * (client/src/hooks/Input/useQueryParams.ts), and a link's settings carry no `promptPrefix`
 * (`LINK_INSTRUCTION_FIELDS` in client/src/utils/createChatSearchParams.ts). Setup's Start a chat sends its first
 * hello once, from navigation state only (client/src/hooks/Input/useSetupHello.ts).
 *
 * Each mutant puts back one thing the change took out, and its named tests must then fail on an assertion. A mutant
 * counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - every file it changes parses (`typescript.transpileModule`);
 * - its named tests fail, each on an assertion (`killsAll`):
 *   - jest: a matcher result in the test's failure, in a suite that ran;
 *   - the browser spec (e2e/specs/mindstone-real/links-prefill.spec.ts, against the real gateway): a failed
 *     `expect` whose stack passes through the spec outside its `beforeAll`, so a setup failure is no kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * The browser tests of one run go in one Playwright run (`--grep`). The spec doesn't run serially, so a failed test
 * starts a new worker and the next test still runs. A browser mutant rebuilds the client (`npm run build:client`)
 * before its run, and again after its file is restored. Every file is restored after its mutant, and also when the
 * run stops early (SIGINT, SIGTERM, a thrown error, any exit); a client left built from a mutant is named.
 *
 * The browser layer runs Playwright with e2e/playwright.config.mindstone-real.ts and this process's environment:
 * E2E_MSA_DIR (a built MindStone-Agent checkout), MINDSTONE_SMOKE_PORT_BASE. Build the tree first
 * (`npm run frontend`).
 *
 *   node scripts/mindstone-links-prefill-mutation.mjs                # every mutant
 *   node scripts/mindstone-links-prefill-mutation.mjs --only M1      # mutants with these ids (or names containing them)
 *   node scripts/mindstone-links-prefill-mutation.mjs --jest-only    # the jest layer alone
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
const HOOK = 'client/src/hooks/Input/useQueryParams.ts';
const SETTINGS = 'client/src/utils/createChatSearchParams.ts';
const HELLO_HOOK = 'client/src/hooks/Input/useSetupHello.ts';
const HELLO_STATE = 'client/src/components/MindStone/setupHello.ts';
const HELLO_READY = 'client/src/components/MindStone/setupChatReady.ts';
const SETUP_VIEW = 'client/src/components/MindStone/OnboardingView.tsx';

const HOOK_SPEC = 'src/hooks/Input/useQueryParams.spec.ts';
const SETTINGS_SPEC = 'src/utils/createChatSearchParams.spec.ts';
const HELLO_SPEC = 'src/hooks/Input/useSetupHello.spec.tsx';
const READY_SPEC = 'src/components/MindStone/__tests__/setupChatReady.spec.ts';
const BROWSER_SPEC = 'e2e/specs/mindstone-real/links-prefill.spec.ts';

const PREFILL =
  'useQueryParams a link fills the message box and waits for Send, whatever autoSubmitFromUrl says';
const hook = (name) => [CLIENT, HOOK_SPEC, `${PREFILL} ${name}`];
const settings = (name) => [
  CLIENT,
  SETTINGS_SPEC,
  `processValidSettings: a link's settings ${name}`,
];
const ONCE =
  "useSetupHello: setup's Start a chat sends its first hello once, from navigation state only";
const hello = (name) => [CLIENT, HELLO_SPEC, `${ONCE} ${name}`];
/** A row of the ready check's spec. */
const ready = (name) => [
  CLIENT,
  READY_SPEC,
  `setupChatReady: every list the chat route waits for is loaded ${name}`,
];
/** The `it.each` address rows, by address. */
const address = (path) => hello(`an address with no navigation state never sends: ${path}`);
/** A browser test, by the start of its title. */
const browser = (prefix) => ['browser', BROWSER_SPEC, prefix];

const FILL =
  '      // Fill the message box only: the person sends it\n' +
  '      if (decodedPrompt) {\n' +
  "        methods.setValue('text', decodedPrompt, { shouldValidate: true });\n" +
  '        textAreaRef.current.focus();\n' +
  '        textAreaRef.current.setSelectionRange(decodedPrompt.length, decodedPrompt.length);\n';
/** The send put back as upstream had it: `submit=true`, unless the host's setting is `false`. */
const SEND =
  FILL +
  "        if (\n          searchParams.get('submit')?.toLowerCase() === 'true' &&\n" +
  '          startupConfig.interface?.autoSubmitFromUrl !== false\n        ) {\n' +
  '          methods.handleSubmit((data) => {\n' +
  '            if (data.text?.trim()) {\n              submitMessage(data);\n            }\n          })();\n' +
  '        }\n';
const SEND_EDITS = [
  {
    file: HOOK,
    find: "import { useAuthContext, useAgentsMap, useDefaultConvo } from '~/hooks';\n",
    replace:
      "import { useAuthContext, useAgentsMap, useDefaultConvo, useSubmitMessage } from '~/hooks';\n",
  },
  {
    file: HOOK,
    find: '  const availableTools = useRecoilValue(store.availableTools);\n',
    replace:
      '  const availableTools = useRecoilValue(store.availableTools);\n' +
      '  const { submitMessage } = useSubmitMessage();\n',
  },
  { file: HOOK, find: FILL, replace: SEND },
];
const PREFIX_EDITS = [
  {
    file: SETTINGS,
    find: "export const LINK_INSTRUCTION_FIELDS: readonly string[] = ['promptPrefix', 'instructions'];\n",
    replace: "export const LINK_INSTRUCTION_FIELDS: readonly string[] = ['instructions'];\n",
  },
];

/** The hello read from the address as well: `prompt` or `q` with `submit` true, in any case, sends it. */
const URL_HELLO_EDITS = [
  {
    file: HELLO_HOOK,
    find: '    state: location.state as unknown,\n',
    replace:
      '    state: ([...new URLSearchParams(location.search)].some(\n' +
      "      ([key, value]) => key.toLowerCase() === 'submit' && value.toLowerCase() === 'true',\n" +
      '    ) &&\n' +
      "    (new URLSearchParams(location.search).has('prompt') ||\n" +
      "      new URLSearchParams(location.search).has('q'))\n" +
      '      ? { mindstoneSetupHello: true }\n' +
      '      : location.state) as unknown,\n',
  },
  {
    file: HELLO_HOOK,
    find: "    const hello = latest.current.localize('com_mindstone_onb_first_message');\n",
    replace:
      '    const fromAddress = new URLSearchParams(window.location.search);\n' +
      '    const hello =\n' +
      "      fromAddress.get('prompt') ||\n" +
      "      fromAddress.get('q') ||\n" +
      "      latest.current.localize('com_mindstone_onb_first_message');\n",
  },
];
const TAKE_CLEAR =
  '  if (\n' +
  "    typeof entry === 'object' &&\n" +
  '    entry !== null &&\n' +
  '    holdsSetupHello((entry as { usr?: unknown }).usr)\n' +
  '  ) {\n' +
  "    window.history.replaceState({ ...entry, usr: null }, '');\n" +
  '  }\n';
const SEND_CALL =
  '    methods.handleSubmit((data) => {\n      latest.current.submit(data);\n    })();\n';
/** The flag cleared only once the hello is sent, from the entry current then, as the old address path cleaned up. */
const CLEAR_AFTER_EDITS = [
  { file: HELLO_STATE, find: TAKE_CLEAR, replace: '' },
  {
    file: HELLO_HOOK,
    find: SEND_CALL,
    replace:
      SEND_CALL + "    window.history.replaceState({ ...window.history.state, usr: null }, '');\n",
  },
];
/** A chat not ready at the take keeps the hello and sends it once the chat form mounts. */
const HOLD_EDITS = [
  {
    file: HELLO_STATE,
    find: "  return 'prefill';\n}\n",
    replace: "  toSend = true;\n  return 'send';\n}\n",
  },
  {
    file: HELLO_HOOK,
    find:
      '    if (renders.current >= 2 && setupHelloToSend()) {\n' +
      '      consumeSetupHello();\n' +
      '      prefill();\n' +
      '    }\n',
    replace: '',
  },
];
/** The chat counts as ready whatever is loaded. */
const ALWAYS_READY_EDITS = [
  {
    file: HELLO_READY,
    find: 'export function setupChatReady(queryClient: QueryClient): boolean {\n',
    replace:
      'export function setupChatReady(queryClient: QueryClient): boolean {\n' +
      '  if (queryClient) return true;\n',
  },
];
/** The once guard keyed on the address, not the history entry. */
const GUARD_ON_PATH_EDITS = [
  {
    file: HELLO_STATE,
    find: '  if (!holdsSetupHello(state) || takenFrom === entryKey) {\n',
    replace: '  if (!holdsSetupHello(state) || takenFrom === pathname) {\n',
  },
  { file: HELLO_STATE, find: '  takenFrom = entryKey;\n', replace: '  takenFrom = pathname;\n' },
];
/** Setup's Start a chat leaves the chat page's own conversation as it was. */
const NO_CLEAR_CHAT_EDITS = [{ file: SETUP_VIEW, find: '    clearChat();\n', replace: '' }];
/** The models query's placeholder (`initial`) counts as loaded. */
const PLACEHOLDER_EDITS = [
  {
    file: HELLO_READY,
    find: '  if (!startupConfig || !endpoints || !models || models.initial != null || userRole == null) {\n',
    replace: '  if (!startupConfig || !endpoints || !models || userRole == null) {\n',
  },
];
/** The flag isn't required: every chat route on a new chat takes a hello. */
const ANY_STATE_EDITS = [
  {
    file: HELLO_STATE,
    find: '  if (!holdsSetupHello(state) || takenFrom === entryKey) {\n',
    replace: '  if (takenFrom === entryKey) {\n',
  },
];
/** The flag never taken off the history entry. */
const NO_CLEAR_EDITS = [{ file: HELLO_STATE, find: TAKE_CLEAR, replace: '' }];

/** Each mutant: what it puts back (its name), its edits, the tests that must catch it. */
const MUTANTS = [
  {
    id: 'M1',
    name: 'auto-submit restored: a link with submit=true sends, unless the host setting is false',
    edits: SEND_EDITS,
    kills: [
      hook('submit=true with no settings: the box is filled and nothing is sent'),
      hook(
        'submit=true with settings: the settings are applied, the box is filled and nothing is sent',
      ),
      hook('submit=true with settings that never apply: nothing is sent, past the old 3 s wait'),
    ],
    killsAll: true,
  },
  {
    id: 'M2',
    name: "promptPrefix kept in a link's settings",
    edits: PREFIX_EDITS,
    kills: [
      settings('leave out promptPrefix and keep the other settings'),
      settings('leave out promptPrefix when it is the only setting'),
    ],
    killsAll: true,
  },
  {
    id: 'B1',
    name: 'browser: auto-submit restored, with the host setting true',
    build: 'build:client',
    edits: SEND_EDITS,
    kills: [
      browser('L1:'),
      browser('L2:'),
      browser('L3:'),
      browser('L4:'),
      browser('L5:'),
      browser('U1:'),
      browser('U2:'),
    ],
    killsAll: true,
  },
  {
    id: 'B2',
    name: "browser: promptPrefix kept in a link's settings",
    build: 'build:client',
    edits: PREFIX_EDITS,
    kills: [browser('L6:'), browser('L7:')],
    killsAll: true,
  },
  {
    id: 'M3',
    name: 'setup hello read from the address: prompt or q with submit true, in any case, sends',
    edits: URL_HELLO_EDITS,
    kills: [
      address('/c/new?prompt=Hello&submit=true'),
      address('/c/new?prompt=Hello&SUBMIT=TRUE'),
      address('/c/new?prompt=Hello&Submit=True&submit=1'),
      address('/c/new?prompt=Hello&submit=true&submit=true'),
      address('/c/new?q=Hello&submit=true'),
      address('/c/new?prompt=A&prompt=Hello&submit=true'),
      address('/c/new?%70rompt=Hello&%73ubmit=%74rue'),
      address('/c/new?mindstoneSetupHello=true&prompt=Hello&submit=true'),
    ],
    killsAll: true,
  },
  {
    id: 'M4',
    name: 'setup hello flag cleared only once the hello is sent',
    edits: CLEAR_AFTER_EDITS,
    kills: [hello('takes the flag off the history entry it arrived on, before the hello is sent')],
    killsAll: true,
  },
  {
    id: 'M5',
    name: 'setup hello flag never taken off the history entry',
    edits: NO_CLEAR_EDITS,
    kills: [
      hello('takes the flag off the history entry it arrived on, before the hello is sent'),
      hello('keeps the address and the entry key when it takes the flag off'),
    ],
    killsAll: true,
  },
  {
    id: 'M6',
    name: 'setup hello taken again from the same history entry (the once guard dropped)',
    edits: [
      {
        file: HELLO_STATE,
        find: '  if (!holdsSetupHello(state) || takenFrom === entryKey) {\n',
        replace: '  if (!holdsSetupHello(state)) {\n',
      },
    ],
    kills: [
      hello('sends exactly once when mounted twice with the same state (StrictMode)'),
      hello(
        'one history entry gives the hello once: the chat route mounted on it again sends nothing',
      ),
    ],
    killsAll: true,
  },
  {
    id: 'M7',
    name: 'setup hello not used up by the send',
    edits: [
      {
        file: HELLO_STATE,
        find: '  const was = toSend;\n  toSend = false;\n',
        replace: '  const was = toSend;\n',
      },
    ],
    kills: [
      hello('sends exactly once when mounted twice with the same state (StrictMode)'),
      hello('after the send, the chat form mounted again on the same new chat sends nothing'),
    ],
    killsAll: true,
  },
  {
    id: 'M8',
    name: 'setup hello sent by every chat pane',
    edits: [
      {
        file: HELLO_HOOK,
        find: '    if (index !== 0 || !consumeSetupHello()) {\n',
        replace: '    if (!consumeSetupHello()) {\n',
      },
    ],
    kills: [hello('only the primary chat pane sends it')],
    killsAll: true,
  },
  {
    id: 'M10',
    name: "setup hello sent for any state that holds the key, not only setup's flag",
    edits: [
      {
        file: HELLO_STATE,
        find: '  (state as Record<string, unknown>)[SETUP_HELLO_STATE] === true;\n',
        replace: '  Boolean((state as Record<string, unknown>)[SETUP_HELLO_STATE]);\n',
      },
    ],
    kills: [hello("a state that isn't setup's flag is left alone and sends nothing")],
    killsAll: true,
  },
  {
    id: 'M11',
    name: 'setup hello sent on every new chat, with or without the flag',
    edits: [
      {
        file: HELLO_STATE,
        find: '  if (!holdsSetupHello(state) || takenFrom === entryKey) {\n',
        replace: '  if (takenFrom === entryKey) {\n',
      },
    ],
    kills: [
      hello(
        'a page opened again without the state (a reload, Back or Forward after the take) sends nothing',
      ),
    ],
    killsAll: true,
  },
  {
    id: 'M15',
    name: 'setup hello kept when the chat is not ready at the take, and sent later',
    edits: HOLD_EDITS,
    kills: [
      hello(
        'not ready at the take: the hello goes into the message box through the address, and nothing is sent',
      ),
    ],
    killsAll: true,
  },
  {
    id: 'M16',
    name: 'setup hello once guard keyed on the address, not the history entry',
    edits: GUARD_ON_PATH_EDITS,
    kills: [hello('two Start a chats in one page (two history entries) each send once')],
    killsAll: true,
  },
  {
    id: 'M17',
    name: 'the chat counts as ready whatever is loaded',
    edits: ALWAYS_READY_EDITS,
    kills: [ready('is not ready without models'), ready('is not ready without startupConfig')],
    killsAll: true,
  },
  {
    id: 'M18',
    name: "the models query's placeholder counts as loaded",
    edits: PLACEHOLDER_EDITS,
    kills: [ready("is not ready while the models are still the query's placeholder (initial)")],
    killsAll: true,
  },
  {
    id: 'B3',
    name: 'browser: setup hello read from the address',
    build: 'build:client',
    edits: URL_HELLO_EDITS,
    kills: [browser('U1:')],
    killsAll: true,
  },
  {
    id: 'B9',
    name: 'browser: setup hello kept when the chat is not ready at the take, and sent later',
    build: 'build:client',
    edits: HOLD_EDITS,
    kills: [browser('S6:')],
    killsAll: true,
  },
  {
    id: 'B6',
    name: 'browser: setup hello taken on every new chat, with or without the flag',
    build: 'build:client',
    edits: ANY_STATE_EDITS,
    kills: [browser('L1:'), browser('L3:')],
    killsAll: true,
  },
  {
    id: 'B12',
    name: "browser: setup's Start a chat leaves the chat page's own conversation as it was",
    build: 'build:client',
    edits: NO_CLEAR_CHAT_EDITS,
    kills: [browser('S13:')],
    killsAll: true,
  },
  {
    id: 'B13',
    name: "browser: setup's Start a chat goes on after setup has closed",
    build: 'build:client',
    edits: [
      {
        file: SETUP_VIEW,
        find: '    if (!onSetup.current || currentLocation.current !== clickedAt) return;\n',
        replace: '    if (currentLocation.current !== clickedAt) return;\n',
      },
    ],
    kills: [browser('S12:'), browser('S12b:'), browser('S12c:')],
    killsAll: true,
  },
  {
    id: 'B14',
    name: "browser: setup's Start a chat goes on after the person went to another address",
    build: 'build:client',
    edits: [
      {
        file: SETUP_VIEW,
        find: '    if (!onSetup.current || currentLocation.current !== clickedAt) return;\n',
        replace: '    if (!onSetup.current) return;\n',
      },
    ],
    kills: [browser('S12d:')],
    killsAll: true,
  },
  // No browser mutants for the flag left on the history entry or cleared only after the send: in a browser, the
  // new chat's own navigation (`navigate(path, { replace: true })` in client/src/hooks/useNewConvo.ts) replaces
  // setup's entry with empty state about 20 ms after the push, before the next entry is pushed, so these can't be
  // told apart from the product there. The jest mutants M4 and M5 cover the same change.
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
      `FAIL usage: node scripts/mindstone-links-prefill-mutation.mjs [--only <ids>] [--jest-only] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-links-prefill-mutation-'));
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

/** A regular expression that matches this text exactly, for `--grep`. */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The spec's `beforeAll` lines (1-based, inclusive), from the spec file as it is now. */
function setupLines() {
  const source = readFileSync(join(ROOT, BROWSER_SPEC), 'utf8').split('\n');
  const start = source.findIndex((line) => line.startsWith('test.beforeAll('));
  if (start < 0) return [0, -1];
  const end = source.findIndex((line, index) => index > start && line.startsWith('});'));
  return [start + 1, end + 1];
}

/**
 * Runs the named browser tests in one Playwright run. Returns, per title prefix, whether it ran past the spec's
 * setup and { status, assertion }: a failed `expect` whose stack passes through the spec outside its `beforeAll`.
 */
function runBrowserTests(prefixes) {
  const out = join(scratch, `pw-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const grep = prefixes.map(literal).join('|');
  const run = spawnSync(
    'npx',
    [
      'playwright',
      'test',
      '--config=e2e/playwright.config.mindstone-real.ts',
      '--reporter=json',
      `--grep=${grep}`,
      'links-prefill',
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        E2E_MSA_SKIP_BUILD: '1',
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
  const [setupStart, setupEnd] = setupLines();
  const linesOf = (text) =>
    [...String(text ?? '').matchAll(/links-prefill\.spec\.ts:(\d+):\d+/g)].map((m) => Number(m[1]));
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
    const inSetup = (line) => line >= setupStart && line <= setupEnd;
    const setupFailed = errors.some((error) => {
      const lines = linesOf(error.stack);
      return lines.length > 0 && lines.every(inSetup);
    });
    const assertion = errors.some(
      (error) =>
        /expect\(/.test(error.message) && linesOf(error.stack).some((line) => !inSetup(line)),
    );
    byPrefix.set(prefix, {
      ran: !setupFailed && result?.status !== 'skipped' && result !== undefined,
      result: {
        status: result?.status ?? 'missing',
        assertion,
        error: errors[0]
          ? `${errors[0].message.split('\n')[0]} @ ${linesOf(errors[0].stack).join(',')}`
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
