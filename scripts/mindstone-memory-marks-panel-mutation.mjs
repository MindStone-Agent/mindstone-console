#!/usr/bin/env node
/**
 * Mutation check for "Memories in this chat" (console #432): the panel (client/src/components/MindStone/MemoryMarks.tsx),
 * its routes and answers (client/src/components/MindStone/memoryMarks.ts), where the chat mounts it
 * (client/src/components/Chat/ChatView.tsx) and the history line of a mark (MemoryWeights.tsx). Each mutant breaks one
 * rule in the real code; the test named for that rule must then fail on an assertion. A mutant counts as killed only
 * when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`typescript.transpileModule` reports no syntax error);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite that failed
 *   to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or SIGTERM, on a
 * thrown error, or on any other exit. jest runs from client/.
 *
 *   node scripts/mindstone-memory-marks-panel-mutation.mjs                # every mutant
 *   node scripts/mindstone-memory-marks-panel-mutation.mjs --only PM4,PM6 # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed". A mutant whose text isn't
 * found exactly once is NOT APPLIED and fails the run too (exit 1): a mutant that can't be applied is a check that
 * can't fail.
 *
 *   node scripts/mindstone-memory-marks-panel-mutation.mjs --self-test  # shows that: a planted stale anchor fails a run
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(ROOT, 'client');
const PANEL = 'client/src/components/MindStone/MemoryMarks.tsx';
const HELPER = 'client/src/components/MindStone/memoryMarks.ts';
const WEIGHTS = 'client/src/components/MindStone/MemoryWeights.tsx';
const CHAT = 'client/src/components/Chat/ChatView.tsx';
const PANEL_SPEC = 'src/components/MindStone/__tests__/MemoryMarks.spec.tsx';
const LABELS_SPEC = 'src/components/MindStone/__tests__/MemoryWeights.labels.spec.tsx';
const CHAT_SPEC = 'src/components/Chat/__tests__/ChatView.subagent.spec.tsx';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const P = 'the memories panel';
const H = 'a mark from the chat in the history line';
const T = {
  C1: `${P} C1 route choice: a User agent's own route for its owner, the Admin pages' for an Admin on MindStone's agents, and nothing for a User there`,
  C2: `${P} C2 list: each title, how and when it came up, in the order given, a title-less memory named as such, and never an id; nothing when the list is empty or the read fails`,
  C3: `${P} C3 This helped: the mark sends exactly the memory, the conversation and helped, and an Admin sees the times-used count from the answer`,
  C4: `${P} C4 This prevented a mistake: the mark sends prevented, and an Admin sees the prevented count from the answer`,
  C5: `${P} C5 already counted: a capped answer says so and keeps the count line, and another click still sends`,
  C7: `${P} C7 sending: both of the row's buttons are disabled, and a second click sends nothing until the answer comes`,
  C8: `${P} C8 the cap line is shown whenever the panel is open`,
  C10: `${P} C10 read timing: after the messages load and again when a reply finishes, never while one streams; another conversation's list is never shown`,
  C11: `${P} C11 no panel and no read on a new or pending conversation, and none on a shared link: the share page never loads the chat view or the panel`,
  C12: `${P} C12 a User's mark on their own agent shows the count it moved, for each outcome, as an Admin's does`,
  C14: `${P} C14 from a mark's answer only whether it counted and its one count reach the page: no other weight, and no memory id`,
  C15: `${P} C15 a mark refused for permission (403) says so plainly, with no hint to try again`,
  H1: `${H} H1 owner and owner_helped: "Your mark: times used +1 (This helped)", never "Your settings"`,
  H3: `${H} H3 an owner change with no reason (a settings change) or another reason still reads Your settings, and a mark's reason is named only on an owner change`,
  CHAT_C11: `ChatView child-thread execution identity C11 the memories panel is mounted for an open conversation with its agent, and never on a read-only subagent thread or the landing page`,
  CHAT_C16: `ChatView child-thread execution identity C16 exactly one plan card and one memories panel, the open conversation’s, through re-renders and moves between conversations, with no duplicate key`,
};

/** Each mutant: one exact replacement, the spec it runs, and the tests (full names) any of which must kill it. */
const MUTANTS = [
  {
    id: 'PM1',
    name: "a User agent's model sent to the Admin pages' route (for an Admin)",
    file: HELPER,
    spec: PANEL_SPEC,
    find: '  if (own) {\n',
    replace: '  if (own && !input.isAdmin) {\n',
    kills: [T.C1],
  },
  {
    id: 'PM2',
    name: 'the panel shown for a User on the default agent',
    file: HELPER,
    spec: PANEL_SPEC,
    find: '  if (input.isAdmin) {\n',
    replace: '  if (true) {\n',
    kills: [T.C1],
  },
  {
    id: 'PM3',
    name: 'the outcome swapped on the prevented button',
    file: PANEL,
    spec: PANEL_SPEC,
    find: '            onClick={() => onMark(outcome)}\n',
    replace: "            onClick={() => onMark(outcome === 'prevented' ? 'helped' : outcome)}\n",
    kills: [T.C4],
  },
  {
    id: 'PM4',
    name: 'a capped answer shown as counted',
    file: PANEL,
    spec: PANEL_SPEC,
    find: "      if (result.result === 'capped') {\n",
    replace: '      if (false) {\n',
    kills: [T.C5],
  },
  {
    id: 'PM5',
    name: 'the count read from the wrong field',
    file: HELPER,
    spec: PANEL_SPEC,
    find: "    value = outcome === 'helped' ? weights.hits : weights.prevented;\n",
    replace: "    value = outcome === 'helped' ? weights.prevented : weights.hits;\n",
    kills: [T.C3],
  },
  {
    id: 'PM6',
    name: 'the stale guard removed (the last conversation’s list shown)',
    file: PANEL,
    spec: PANEL_SPEC,
    find: '  if (!route || !listed || listed.id !== conversationId || listed.items.length === 0) {\n',
    replace: '  if (!route || !listed || listed.items.length === 0) {\n',
    kills: [T.C10],
  },
  {
    id: 'PM7',
    name: 'a second click while a mark is on its way sends again',
    file: PANEL,
    spec: PANEL_SPEC,
    find: '    if (!route || sending.current.has(memoryId)) return;\n',
    replace: '    if (!route) return;\n',
    kills: [T.C7],
  },
  {
    id: 'PM8',
    name: 'the cap line removed',
    file: PANEL,
    spec: PANEL_SPEC,
    find: "            {localize('com_mindstone_marks_cap')}\n",
    replace: '            {null}\n',
    kills: [T.C8],
  },
  {
    id: 'PM9',
    name: 'the owner_helped label removed',
    file: WEIGHTS,
    spec: LABELS_SPEC,
    find: "  owner_helped: 'com_mindstone_weights_reason_owner_helped',\n",
    replace: '',
    kills: [T.H1],
  },
  {
    id: 'PM10',
    name: 'the owner-mark source label used for every owner change',
    file: WEIGHTS,
    spec: LABELS_SPEC,
    find: "  const ownerMark = change.source === 'owner' && OWNER_MARK_REASONS.has(reason ?? '');\n",
    replace: "  const ownerMark = change.source === 'owner';\n",
    kills: [T.H3],
  },
  {
    id: 'PM17',
    name: 'the User path hides the count',
    file: PANEL,
    spec: PANEL_SPEC,
    find: '      if (result.count !== undefined) {\n',
    replace: "      if (route.kind === 'admin' && result.count !== undefined) {\n",
    kills: [T.C12],
  },
  {
    id: 'PM12',
    name: "the row's buttons not marked disabled while sending",
    file: PANEL,
    spec: PANEL_SPEC,
    find: '            aria-disabled={row.sending ? true : undefined}\n',
    replace: '            aria-disabled={undefined}\n',
    kills: [T.C7],
  },
  {
    id: 'PM13',
    name: "the memory's id shown beside its title",
    file: PANEL,
    spec: PANEL_SPEC,
    find: '        {title}\n',
    replace: '        {title} {item.memoryId}\n',
    kills: [T.C2, T.C14],
  },
  {
    id: 'PM14',
    name: 'the panel mounted on a read-only subagent thread',
    file: CHAT,
    spec: CHAT_SPEC,
    find: '                        {!isLandingPage && !isSubagentThreadReadOnly && (\n                          <MindStoneMemoryMarks\n',
    replace:
      '                        {!isLandingPage && (\n                          <MindStoneMemoryMarks\n',
    kills: [T.CHAT_C11],
  },
  {
    id: 'PM15',
    name: 'a new conversation given a route (the panel asks for "new")',
    file: HELPER,
    spec: PANEL_SPEC,
    find: '  if (!id || !isMindStoneAgentModel(input.endpoint, input.model)) {\n',
    replace: '  if (!isMindStoneAgentModel(input.endpoint, input.model)) {\n',
    kills: [T.C11],
  },
  {
    id: 'PM16',
    name: 'a mark refused for permission shown as a failure to try again',
    file: HELPER,
    spec: PANEL_SPEC,
    find: "  if (response?.status === 403) {\n    return 'forbidden';\n  }\n",
    replace: '',
    kills: [T.C15],
  },
  {
    id: 'PM18',
    name: "the panel given the plan card's key (the last conversation's card left behind)",
    file: CHAT,
    spec: CHAT_SPEC,
    find: '                            key={`memory-marks-${conversationId ?? \'none\'}`}\n',
    replace: "                            key={conversationId ?? 'none'}\n",
    kills: [T.CHAT_C16],
  },
];

const args = process.argv.slice(2);
let only;
let plantStale = false;
let selfTest = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--plant-stale') {
    plantStale = true;
  } else if (arg === '--self-test') {
    selfTest = true;
  } else if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-memory-marks-panel-mutation.mjs [--only <ids>] [--plant-stale] [--self-test] (got ${JSON.stringify(arg)})`,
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

if (selfTest) {
  // The check can fail: a run that includes a mutant whose text is in no file must exit non-zero, with that mutant
  // NOT APPLIED, while the real mutant beside it is still killed.
  const first = MUTANTS[0];
  const run = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--only', first.id, '--plant-stale'],
    { encoding: 'utf8', env: process.env },
  );
  const out = run.stdout ?? '';
  const ok =
    run.status !== 0 &&
    /\| STALE \| [^|\n]* \| NOT APPLIED \|/.test(out) &&
    new RegExp(`\\| ${first.id} \\| [^|\\n]* \\| KILLED \\|`).test(out);
  console.log(
    ok
      ? `ok self-test: a planted stale anchor fails the run (exit ${run.status}; STALE NOT APPLIED, ${first.id} KILLED)`
      : `FAIL self-test: a planted stale anchor did not fail the run as it must (exit ${run.status})\n${out}`,
  );
  process.exit(ok ? 0 : 1);
}
if (plantStale) {
  // For the self-test: one more mutant, whose text is in no file, beside the first one selected.
  selected.push({
    ...selected[0],
    id: 'STALE',
    name: 'a planted stale anchor (its text is in no file)',
    find: '\u0000a planted stale anchor: this text is in no file\u0000',
    replace: '',
  });
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-memory-marks-panel-mutation-'));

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

/** Throws when the file does not parse as TypeScript/TSX. */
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

/** Runs one client spec; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec(spec, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd: CLIENT,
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
/** spec -> every test named by the selected mutants that use it. */
const controlBySpec = new Map();
for (const mutant of selected) {
  const names = controlBySpec.get(mutant.spec) ?? [];
  controlBySpec.set(mutant.spec, [...new Set([...names, ...mutant.kills])]);
}
for (const [spec, names] of controlBySpec) {
  const control = runSpec(spec, names);
  await tick();
  for (const name of names) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control ${spec}: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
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
    rows.push([mutant.id, mutant.name, 'NOT APPLIED', 'no']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  let loaded = 'no';
  try {
    checkParses(path);
    const { ran, results } = runSpec(mutant.spec, mutant.kills);
    loaded = ran ? 'yes' : 'no';
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.spec} did not run (crash, not a kill)`);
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
  rows.push([mutant.id, mutant.name, verdict, loaded]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result | Suite loaded |\n|---|---|---|---|');
for (const [id, name, verdict, loaded] of rows) {
  console.log(`| ${id} | ${name} | ${verdict} | ${loaded} |`);
}
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
