#!/usr/bin/env node
/**
 * Mutation check for a finished turn that is never sent again (console #288):
 * - client/src/hooks/SSE/useResumableSSE.ts clears a finished turn's submission (a normal finish, an error, a 404),
 *   and a chat view that mounts again on a submission it started re-attaches to its stream instead of re-sending;
 *   M-reopen turns every one of those clears and the re-attach off at once, and the reopen row (R1 to R5) must
 *   catch the resend;
 * - the retry ceiling reads a new chat's saved reply back (the port of upstream LibreChat 582662635, #18531);
 * - api/server/controllers/agents/request.js answers a first message whose conversation is already saved as
 *   settled, refuses the start (503) when either of its lookups fails, and gives chat start's access refusal when
 *   the derived conversation is another user's (but not when it is the caller's own).
 *
 * Each mutant puts back one thing the change took out (or removes one clear that was already there), and its named
 * tests must then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - each of its texts is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - every file it changes parses (`typescript.transpileModule`);
 * - its named tests fail, each on an assertion (`killsAll`):
 *   - jest: a matcher result in the test's failure, in a suite that ran;
 *   - the browser spec (e2e/specs/mindstone-real/no-resend.spec.ts, against the real gateway, with the Console the
 *     spec starts): a failed `expect` whose stack passes through the spec outside its `beforeAll`;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * A client mutant rebuilds the client (`npm run build:client`) before its run and again after its file is restored;
 * a server mutant needs no build (the spec starts the Console from source). Every file is restored after its mutant,
 * and also when the run stops early (SIGINT, SIGTERM, a thrown error, any exit); a client left built from a mutant
 * is named.
 *
 * The browser layer runs Playwright with e2e/playwright.config.mindstone-remount.ts and this process's environment:
 * E2E_MSA_DIR (a built MindStone-Agent checkout), MINDSTONE_SMOKE_PORT_BASE. Build the tree first
 * (`npm run frontend`).
 *
 *   node scripts/mindstone-no-resend-mutation.mjs                # every mutant
 *   node scripts/mindstone-no-resend-mutation.mjs --only M1      # mutants with these ids (or names containing them)
 *   node scripts/mindstone-no-resend-mutation.mjs --jest-only    # the server mutants only (no client build)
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

const HOOK = 'client/src/hooks/SSE/useResumableSSE.ts';
const ABORT = 'client/src/hooks/Chat/abort.ts';
const CONTROLLER = 'api/server/controllers/agents/request.js';
const HOOK_SPEC = 'src/hooks/SSE/__tests__/useResumableSSE.spec.ts';
const CONTROLLER_SPEC = 'server/controllers/agents/__tests__/request.resumeMetadata.spec.js';
const BROWSER_SPEC = 'e2e/specs/mindstone-real/no-resend.spec.ts';
const BROWSER_FILE = 'no-resend';

const NOT_SENT_AGAIN =
  'useResumableSSE a finished turn is not sent again when the chat view mounts again (console #288)';
const ALREADY_STARTED =
  'ResumableAgentController resume metadata a first message that was already started (console #288)';
const hook = (name) => ['client', HOOK_SPEC, `${NOT_SENT_AGAIN} ${name}`];
const READ_BACK =
  "useResumableSSE the retry ceiling reads a new chat's saved reply back (upstream LibreChat #18531)";
const ceiling = (name) => ['client', HOOK_SPEC, `${READ_BACK} ${name}`];
const controller = (name) => ['api', CONTROLLER_SPEC, `${ALREADY_STARTED} ${name}`];
/** A browser test, by the start of its title. */
const browser = (prefix) => ['browser', BROWSER_SPEC, prefix];

/** A file's text from `start` up to and including `end`, as it is now: one edit replaces all of it. */
function between(file, start, end) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  const from = text.indexOf(start);
  const to = from < 0 ? -1 : text.indexOf(end, from);
  if (from < 0 || to < 0) {
    console.log(
      `FAIL the text from ${JSON.stringify(start)} to ${JSON.stringify(end)} is not in ${file}`,
    );
    process.exit(1);
  }
  return text.slice(from, to + end.length);
}
const FINAL_CLEAR = {
  file: HOOK,
  find:
    '            // The turn is over: a later mount of the chat view must not send it again.\n' +
    '            clearFinishedSubmission();\n',
  replace: '',
};
const ERROR_CLEAR = {
  file: HOOK,
  find:
    '          // The turn ended in an error: a later mount of the chat view must not send it again.\n' +
    '          clearFinishedSubmission();\n',
  replace: '',
};
const NOT_FOUND_CLEAR = {
  file: HOOK,
  find:
    '          // The job is gone: a later mount of the chat view must not send this turn again.\n' +
    '          clearFinishedSubmission();\n',
  replace: '',
};

/**
 * The re-attach a chat view does when it mounts again on a submission it started. It is a second defense: with it
 * in place, a remount sends nothing even when a clear is missing. So each clear's mutant also turns it off, and its
 * browser row then shows that clear alone keeps the message from being sent again. M6 turns it off alone.
 */
const REATTACH_OFF = {
  file: HOOK,
  find: '        const recordedStart = recordedStarts.get(submission);\n',
  replace: '        const recordedStart = undefined as RecordedStart | undefined;\n',
};

/** The first-message check's two lookup catches, each rewritten to read a failure as "nothing there". */
const SAVED_CATCH_NOT_SAVED = {
  file: CONTROLLER,
  find: between(
    CONTROLLER,
    '    } catch (err) {\n      logger.error(\n' +
      "        '[ResumableAgentController] Could not check whether this first message was already started",
    '        generationProtocolVersion,\n      );\n    }\n',
  ),
  replace: '    } catch {\n      savedConversation = null;\n    }\n',
};
const HOLDER_CATCH_NOT_HELD = {
  file: CONTROLLER,
  find: between(
    CONTROLLER,
    '      } catch (err) {\n        logger.error(\n' +
      "          '[ResumableAgentController] Could not check who holds this first message conversation",
    '          generationProtocolVersion,\n        );\n      }\n',
  ),
  replace: '      } catch {\n        holder = null;\n      }\n',
};

/** Each mutant: what it puts back (its name), its edits, the tests that must catch it. */
const MUTANTS = [
  {
    id: 'M1',
    name: 'a normal finish (FINAL) keeps the submission (re-attach off)',
    build: 'build:client',
    edits: [FINAL_CLEAR, REATTACH_OFF],
    kills: [
      hook('clears the submission when the turn finishes (FINAL)'),
      browser('B1:'),
      browser('B2:'),
      browser('E1:'),
    ],
    killsAll: true,
  },
  {
    id: 'M2',
    name: 'a turn that ends in a server-sent error keeps the submission (re-attach off)',
    build: 'build:client',
    edits: [ERROR_CLEAR, REATTACH_OFF],
    kills: [hook('clears the submission when the turn ends in an error'), browser('E2:')],
    killsAll: true,
  },
  {
    id: 'M3',
    name: 'a stream that answers 404 keeps the submission (re-attach off)',
    build: 'build:client',
    edits: [NOT_FOUND_CLEAR, REATTACH_OFF],
    kills: [
      hook('clears the submission when the stream answers 404 (the job is gone)'),
      browser('N4:'),
    ],
    killsAll: true,
  },
  {
    id: 'M4',
    name: 'Stop keeps the submission (the abort clear and the aborted final clear both removed, re-attach off)',
    build: 'build:client',
    edits: [
      FINAL_CLEAR,
      REATTACH_OFF,
      {
        file: ABORT,
        find: '        clearAllSubmissions();\n',
        replace: '',
      },
    ],
    kills: [browser('ST1:')],
    killsAll: true,
  },
  {
    id: 'M5',
    name: 'the retry ceiling keeps the submission (re-attach off)',
    build: 'build:client',
    edits: [
      REATTACH_OFF,
      {
        file: HOOK,
        find:
          '          });\n          setSubmission(null);\n          setStreamId(null);\n' +
          '          optimisticStreamIdsRef.current.delete(currentStreamId);\n' +
          '          createdStreamIdsRef.current.delete(currentStreamId);\n' +
          '          reconnectAttemptRef.current = 0;\n        }\n      };\n',
        replace:
          '          });\n          setStreamId(null);\n' +
          '          optimisticStreamIdsRef.current.delete(currentStreamId);\n' +
          '          createdStreamIdsRef.current.delete(currentStreamId);\n' +
          '          reconnectAttemptRef.current = 0;\n        }\n      };\n',
      },
    ],
    kills: [
      ceiling(
        "after the retry ceiling, reads back a new chat's saved reply with a fetch of its own and keeps the chat",
      ),
      browser('C1:'),
    ],
    killsAll: true,
  },
  {
    id: 'M6',
    name: 'a chat view that mounts again on a submission it started sends it again',
    build: 'build:client',
    edits: [REATTACH_OFF],
    kills: [
      hook(
        're-attaches to its own stream, and sends nothing, when the view mounts again on a submission it started',
      ),
      browser('B3:'),
    ],
    killsAll: true,
  },
  {
    id: 'M7',
    name: "the retry ceiling's read-back reverted (no fetch of its own, the new chat pruned, no messages set)",
    build: 'build:client',
    edits: [
      {
        file: HOOK,
        find:
          '              /** A conversation whose `created` frame never arrived has no query of its own to read through. */\n' +
          '              queryFn: () => dataService.getMessagesByConvoId(recoveryConvoId),\n',
        replace: '',
      },
      {
        file: HOOK,
        find: between(
          HOOK,
          '            /** A run that ended with no frame to say so, in a conversation the pane created\n',
          '          if (persistedMessages) {\n            setMessages(persistedMessages);\n          }\n',
        ),
        replace:
          '            removeConvoFromAllQueries(queryClient, currentStreamId);\n          }\n',
      },
    ],
    kills: [
      ceiling(
        "after the retry ceiling, reads back a new chat's saved reply with a fetch of its own and keeps the chat",
      ),
      browser('C1:'),
    ],
    killsAll: true,
  },
  {
    id: 'M10',
    name: "a first message's finished turn leaves its messages under the new-chat key",
    build: 'build:client',
    edits: [
      {
        file: HOOK,
        find: '              queryClient.setQueryData<TMessage[]>([QueryKeys.messages, Constants.NEW_CONVO], []);\n            }\n            return;\n',
        replace: '            }\n            return;\n',
      },
    ],
    kills: [
      hook(
        "empties the new-chat key when a first message's turn finishes, so a later new chat starts empty",
      ),
      browser('B1:'),
    ],
    killsAll: true,
  },
  {
    id: 'M-reopen',
    name: 'a finished turn is resent when its chat view mounts again (no submission is cleared, re-attach off)',
    build: 'build:client',
    edits: [
      {
        file: HOOK,
        find:
          '    setSubmission((current) => (current === owned ? null : current));\n' +
          '  }, [setSubmission]);\n',
        replace: '    void owned;\n  }, [setSubmission]);\n',
      },
      REATTACH_OFF,
    ],
    kills: [browser('R1:'), browser('R2:'), browser('R3:'), browser('R4:'), browser('R5:')],
    killsAll: true,
  },
  {
    id: 'M8',
    name: 'the server check removed: a re-sent first message after a restart starts a second turn',
    edits: [
      {
        file: CONTROLLER,
        find: '  if (isDerivedNewConversation) {\n',
        replace: '  if (isDerivedNewConversation && process.env.C288_NEVER === "1") {\n',
      },
    ],
    kills: [
      controller(
        'answers a re-sent first message whose conversation is saved and has no job as settled, and starts nothing',
      ),
      browser('A1:'),
    ],
    killsAll: true,
  },
  {
    id: 'M11',
    name: "the saved-conversation lookup unscoped: another user's conversation under the derived id is settled",
    edits: [
      {
        file: CONTROLLER,
        find: '      savedConversation = await getConvo(userId, conversationId);\n',
        replace:
          "      savedConversation = await searchConversation(conversationId, 'conversationId user');\n",
      },
    ],
    kills: [
      controller(
        'refuses a first message whose derived conversation belongs to another user, and starts nothing',
      ),
      browser('D2:'),
    ],
    killsAll: true,
  },
  {
    id: 'M9',
    name: 'a failed lookup (saved or holder) is read as "not saved", so the start goes ahead',
    // Both catches go: the holder lookup reads the same collection, so it would refuse the same failure.
    edits: [SAVED_CATCH_NOT_SAVED, HOLDER_CATCH_NOT_HELD],
    kills: [
      controller(
        'refuses the start with 503 when the saved-conversation lookup fails, and never reads it as not saved',
      ),
      browser('D1:'),
    ],
    killsAll: true,
  },
  // M12 and M13 each take one catch only. The browser's failpoint fails both lookups, so no browser row can tell
  // them apart: each is killed by the jest row that fails its own lookup alone.
  {
    id: 'M12',
    name: 'a failed holder lookup is read as "held by no one", so the start goes ahead',
    edits: [HOLDER_CATCH_NOT_HELD],
    kills: [
      controller(
        'refuses the start with 503 when the holder lookup fails, and never reads it as held by no one',
      ),
    ],
    killsAll: true,
  },
  {
    id: 'M13',
    name: 'a failed saved-conversation lookup is read as "not saved" (the holder lookup still refuses)',
    edits: [SAVED_CATCH_NOT_SAVED],
    kills: [
      controller(
        'refuses the start with 503 when the saved-conversation lookup fails, and never reads it as not saved',
      ),
    ],
    killsAll: true,
  },
  {
    id: 'M14',
    name: "the holder check refuses the caller's own conversation (a copy saved between the two lookups)",
    edits: [
      {
        file: CONTROLLER,
        find: '      if (holder != null && holder.user !== userId) {\n',
        replace: '      if (holder != null) {\n',
      },
    ],
    kills: [
      controller(
        "starts a first message whose derived conversation the holder lookup finds as the caller's own",
      ),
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
      `FAIL usage: node scripts/mindstone-no-resend-mutation.mjs [--only <ids>] [--jest-only] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-no-resend-mutation-'));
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
      '--config=e2e/playwright.config.mindstone-remount.ts',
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
    [...String(text ?? '').matchAll(/no-resend\.spec\.ts:(\d+):\d+/g)].map((m) => Number(m[1]));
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
