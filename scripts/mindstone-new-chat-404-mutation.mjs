#!/usr/bin/env node
/**
 * Mutation check for a new chat whose first turn ends before its reply stream opens (console #282): the stream
 * answers 404, and client/src/hooks/SSE/useResumableSSE.ts must read the saved messages with a fetch of its own,
 * look up that turn's own conversation (by `currentStreamId`, never a list or "the newest"), show it and move to its
 * address, or go back to a new chat when the turn saved no conversation.
 *
 * Each mutant puts back one thing the change took out, and its named tests must then fail on an assertion. A mutant
 * counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - every file it changes parses (`typescript.transpileModule`);
 * - its named tests fail, each on an assertion (`killsAll`):
 *   - jest: a matcher result in the test's failure, in a suite that ran;
 *   - the browser spec (e2e/specs/mindstone-real/fast-turn.spec.ts, against the real gateway): a failed `expect`
 *     whose stack passes through the spec outside its `beforeAll`, so a setup failure is no kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * The browser tests of one run go in one Playwright run (`--grep`). A mutant with a browser test rebuilds the client
 * (`npm run build:client`) before its run, and again after its file is restored. Every file is restored after its
 * mutant, and also when the run stops early (SIGINT, SIGTERM, a thrown error, any exit); a client left built from a
 * mutant is named.
 *
 * The browser layer runs Playwright with e2e/playwright.config.mindstone-real.ts and this process's environment:
 * E2E_MSA_DIR (a built MindStone-Agent checkout), MINDSTONE_SMOKE_PORT_BASE. Build the tree first
 * (`npm run frontend`).
 *
 *   node scripts/mindstone-new-chat-404-mutation.mjs                # every mutant
 *   node scripts/mindstone-new-chat-404-mutation.mjs --only M1      # mutants with these ids (or names containing them)
 *   node scripts/mindstone-new-chat-404-mutation.mjs --jest-only    # the jest layer alone (M6)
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
const HOOK = 'client/src/hooks/SSE/useResumableSSE.ts';
const HOOK_SPEC = 'src/hooks/SSE/__tests__/useResumableSSE.spec.ts';
const BROWSER_SPEC = 'e2e/specs/mindstone-real/fast-turn.spec.ts';
const BROWSER_FILE = 'fast-turn';

const NEW_CHAT_404 =
  'useResumableSSE a new chat whose stream answers 404 because its turn already ended (console #282)';
const hook = (name) => [CLIENT, HOOK_SPEC, `${NEW_CHAT_404} ${name}`];
/** A browser test, by the start of its title. */
const browser = (prefix) => ['browser', BROWSER_SPEC, prefix];

/** The hook's text from `start` up to and including `end`, as it is now: one mutant replaces all of it. */
function between(start, end) {
  const text = readFileSync(join(ROOT, HOOK), 'utf8');
  const from = text.indexOf(start);
  const to = from < 0 ? -1 : text.indexOf(end, from);
  if (from < 0 || to < 0) {
    console.log(
      `FAIL the text from ${JSON.stringify(start)} to ${JSON.stringify(end)} is not in ${HOOK}`,
    );
    process.exit(1);
  }
  return text.slice(from, to + end.length);
}

/** Today's behavior on #284's head: the read has no fetch of its own, and a fresh new chat is pruned. */
const TODAY_EDITS = [
  {
    file: HOOK,
    find:
      "                // A new chat's key has no reader yet (the page is still on /c/new), so it has no\n" +
      '                // fetch function of its own: without this one the read rejects and nothing is shown.\n' +
      '                queryFn: () => dataService.getMessagesByConvoId(convoId),\n',
    replace: '',
  },
  {
    file: HOOK,
    find: between(
      '          let newChatMissing = false;\n',
      '            setMessages(persistedMessages);\n          }\n',
    ),
    replace:
      '          if (\n' +
      '            !createdStreamIdsRef.current.has(currentStreamId) &&\n' +
      '            optimisticStreamIdsRef.current.has(currentStreamId)\n' +
      '          ) {\n' +
      '            if (isResume) {\n' +
      '              invalidateConversationLists(queryClient);\n' +
      '              queryClient.invalidateQueries({ queryKey: [QueryKeys.pinnedConversations] });\n' +
      '            } else {\n' +
      '              removeConvoFromAllQueries(queryClient, currentStreamId);\n' +
      '            }\n' +
      '          }\n',
  },
];
/** A recency lookup: the newest conversation in the list cache other than this turn's own. */
const NEWEST_EDITS = [
  {
    file: HOOK,
    find: '            const newChatId = currentStreamId;\n',
    replace:
      '            const newChatId = ((): string => {\n' +
      '              for (const [, data] of queryClient.getQueriesData([QueryKeys.allConversations])) {\n' +
      '                const pages =\n' +
      '                  (data as { pages?: Array<{ conversations?: Array<{ conversationId?: string }> }> })\n' +
      '                    ?.pages ?? [];\n' +
      '                for (const page of pages) {\n' +
      '                  for (const convo of page.conversations ?? []) {\n' +
      '                    if (convo.conversationId && convo.conversationId !== currentStreamId) {\n' +
      '                      return convo.conversationId;\n' +
      '                    }\n' +
      '                  }\n' +
      '                }\n' +
      '              }\n' +
      '              return currentStreamId;\n' +
      '            })();\n',
  },
];
/** Not found as before: the optimistic chat is pruned, and the page stays where it is. */
const NOT_FOUND_EDITS = [
  {
    file: HOOK,
    find: between(
      '                if (!isAddedRequest && stillOnThisNewChat()) {\n' +
        '                  // The optimistic turn is kept under the new-chat key too',
      '                  });\n                }\n',
    ),
    replace: '',
  },
];

/** Each mutant: what it puts back (its name), its edits, the tests that must catch it. */
const MUTANTS = [
  {
    id: 'M1',
    name: "today's behavior: the read has no fetch of its own, and the new chat is pruned and never shown",
    build: 'build:client',
    edits: TODAY_EDITS,
    kills: [
      hook(
        "reads the saved messages with a fetch of its own, shows them and moves to the chat's address",
      ),
      browser('F1:'),
    ],
    killsAll: true,
  },
  {
    id: 'M2',
    name: "the lookup picks the newest other conversation in the list instead of this turn's own",
    build: 'build:client',
    edits: NEWEST_EDITS,
    kills: [browser('F3:')],
    killsAll: true,
  },
  {
    id: 'M3',
    name: 'not found stays put: the optimistic chat is pruned and the page does not go back to a new chat',
    build: 'build:client',
    edits: NOT_FOUND_EDITS,
    kills: [hook('goes back to a new chat when the turn saved no conversation'), browser('N1:')],
    killsAll: true,
  },
  {
    id: 'M4',
    name: 'the found chat is adopted (and the router moved) without the check that the page is still on it',
    build: 'build:client',
    edits: [
      {
        file: HOOK,
        find:
          '                if (!isAddedRequest && stillOnThisNewChat()) {\n' +
          '                  setConversation?.((current) => {\n',
        replace:
          '                if (!isAddedRequest) {\n                  setConversation?.((current) => {\n',
      },
    ],
    kills: [
      hook(
        'keeps the saved reply but neither adopts the chat nor moves when the page left it during the lookup',
      ),
      browser('A3:'),
    ],
    killsAll: true,
  },
  {
    id: 'M5',
    name: "the router isn't moved to the found chat's address",
    build: 'build:client',
    edits: [
      {
        file: HOOK,
        find: '                  navigate(`/c/${newChatId}${window.location.search}`, { replace: true });\n',
        replace: '',
      },
    ],
    kills: [
      hook(
        "reads the saved messages with a fetch of its own, shows them and moves to the chat's address",
      ),
      browser('F1:'),
    ],
    killsAll: true,
  },
  {
    id: 'M6',
    name: "the page's own address is compared raw, ignoring the router's base path",
    edits: [
      {
        file: HOOK,
        find: '              const path = getRouterRelativePathname();\n',
        replace: '              const path = window.location.pathname;\n',
      },
    ],
    kills: [
      hook(
        "under a base path (a Console served from /sub/) moves the router to the chat's address when the chat is found",
      ),
      hook(
        'under a base path (a Console served from /sub/) goes back to a new chat when the turn saved no conversation',
      ),
    ],
    killsAll: true,
  },
  {
    id: 'M7',
    name: 'a failed lookup still sets the read messages over the blank reply',
    build: 'build:client',
    edits: [
      {
        file: HOOK,
        find: '          if (persistedMessages && !isAddedRequest && !newChatMissing && !newChatUnsettled) {\n',
        replace: '          if (persistedMessages && !isAddedRequest && !newChatMissing) {\n',
      },
    ],
    kills: [
      hook('leaves the reply blank when the lookup fails on the network (nothing is set over it)'),
      browser('I1:'),
    ],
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
      `FAIL usage: node scripts/mindstone-new-chat-404-mutation.mjs [--only <ids>] [--jest-only] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-new-chat-404-mutation-'));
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
      BROWSER_FILE,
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
    [...String(text ?? '').matchAll(/fast-turn\.spec\.ts:(\d+):\d+/g)].map((m) => Number(m[1]));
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
