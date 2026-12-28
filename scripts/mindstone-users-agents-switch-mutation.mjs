#!/usr/bin/env node
/**
 * Mutation check for Users' agents on Settings (console #387, MindStone-Agent #555): the admin proxy's two
 * users-agents rows and its advanced-settings read before a change (api/server/routes/mindstone.js), the signing
 * and the signature refusals it relies on (api/server/services/MindStone/gateway.js), the Settings card
 * (client/src/components/MindStone/UsersAgentsCard.tsx) and its wait for a new gateway process
 * (client/src/components/MindStone/bootWait.ts). Each mutant breaks one guarantee in the real code; a row named for
 * it must then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for JavaScript, `typescript.transpileModule` for TypeScript and TSX);
 * - one of its named rows fails with an assertion (jest's matcher result), in a suite that ran; a suite that failed
 *   to run, or a row that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or SIGTERM, on a
 * thrown error, or on any other exit. The api specs load @librechat/api from packages/api/dist: build it first
 * (`npm run build:api`). The client's rows run from client/.
 *
 *   node scripts/mindstone-users-agents-switch-mutation.mjs                # every mutant
 *   node scripts/mindstone-users-agents-switch-mutation.mjs --only UA-M4,K6   # mutants with these ids (or names containing them)
 *   node scripts/mindstone-users-agents-switch-mutation.mjs --parse-sweep  # each mutant applied, found once and parsed; no rows run
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROXY = 'api/server/routes/mindstone.js';
const GATEWAY = 'api/server/services/MindStone/gateway.js';
const CARD = 'client/src/components/MindStone/UsersAgentsCard.tsx';
const WAIT = 'client/src/components/MindStone/bootWait.ts';

/** The specs, each with the folder jest runs from. */
const SPECS = {
  proxy: { cwd: 'api', path: 'server/routes/__tests__/mindstoneUsersAgents.spec.js' },
  card: { cwd: 'client', path: 'src/components/MindStone/__tests__/UsersAgentsCard.spec.tsx' },
  wait: { cwd: 'client', path: 'src/components/MindStone/__tests__/bootWait.spec.ts' },
};

const READS = 'users-agents reads and changes';
const WHO = "who may change Users' agents";
const R1 = [
  'proxy',
  `${READS} UA-R1 GET reaches the gateway signed, as the Admin, and its answer passes as sent`,
];
const R2 = [
  'proxy',
  `${READS} UA-R2 turning on: the permissions are read first, then the PUT is sent signed over its bytes with If-Match`,
];
const R6 = [
  'proxy',
  `${READS} UA-R6 a request the gateway can't verify reaches the page as 502 with the gateway's sentence and code`,
];
const R8_OTHERS = [
  'proxy',
  `${WHO} UA-R8 a User, a custom role and a read-only Admin are refused before the gateway`,
];
const R8_ADVANCED = [
  'proxy',
  `${WHO} UA-R8 an Admin without advanced settings is refused by the Console, and no PUT is sent`,
];
const R8_READ_FAILS = [
  'proxy',
  `${WHO} UA-R8 a permissions read that fails refuses the change, and no PUT is sent`,
];
const R8_NO_ANSWER = [
  'proxy',
  `${WHO} UA-R8 a permissions read that gets no answer refuses the change, and no PUT is sent`,
];
const R9 = ['proxy', `${WHO} UA-R9 no other users-agents path or method reaches the gateway`];
const C2 = [
  'card',
  'UA-C2 without advanced settings (off or unknown) there is no switch and no limit field; with them, both',
];
const C3 = [
  'card',
  "UA-C3 turning on first lists what changes, the Console's signing key among it, and sends nothing until Confirm",
];
const C4 = [
  'card',
  'UA-C4 turning on: the migration line, the restart, the wait for a new bootId, then the doctor from the new process only',
];
const C5 = [
  'card',
  'UA-C5 each refusal is shown in its own words, with no restart, and the card reads the gateway again',
];
const C6 = [
  'card',
  'UA-C6 turning off: the panel says the data stays on this server, unread; then the PUT, the restart and the same wait',
];
const C7 = [
  'card',
  'UA-C7 the limit form refuses 0, 1001, 2.5, 1e3, -1, empty and text, and sends 1 and 1000',
];
const C8 = [
  'card',
  'UA-C8 a lowered limit removes no agents, and the card shows how many people are over it while on',
];
const C8_REFUSED = [
  'card',
  "UA-C8 a refused limit shows the gateway's sentence as sent, as plain text, and nothing restarts",
];
const C4_ALREADY = [
  'card',
  'UA-C4 a turn the gateway answers as already done restarts nothing and waits for nothing',
];
const C4_NO_BOOT = [
  'card',
  "UA-C4 an answer with no bootId: the restart is asked for, nothing is waited for, the doctor isn't read, and the card offers a reload",
];
const C4_EMPTY_BOOT = [
  'card',
  "UA-C4 an empty bootId counts as none: nothing is waited for and the doctor isn't read",
];
const W1 = ['wait', "UA-W1 a status from the old process doesn't end the wait"];
const W3 = [
  'wait',
  'UA-W3 errors keep it polling: no answer, a signature from before the start, a timeout',
];
const W4 = ['wait', 'UA-W4 the deadline ends it as timeout; a cancel ends it as cancelled'];

/** Each mutant: one exact replacement, and the rows ([spec, full name]) any of which must kill it. */
const MUTANTS = [
  {
    id: 'UA-M1',
    name: 'the GET users-agents row left out of the allowlist',
    file: PROXY,
    find: "  { method: 'GET', path: /^users-agents$/ },\n",
    replace: '',
    kills: [R1],
  },
  {
    id: 'UA-M2',
    name: 'the PUT users-agents row left out of the allowlist',
    file: PROXY,
    find: "  { method: 'PUT', path: /^users-agents$/ },\n",
    replace: '',
    kills: [R2],
  },
  {
    id: 'UA-M3',
    name: 'the PUT row widened to a prefix (users-agents/<anything> allowed)',
    file: PROXY,
    find: "  { method: 'PUT', path: /^users-agents$/ },\n",
    replace: "  { method: 'PUT', path: /^users-agents/ },\n",
    kills: [R9],
  },
  {
    id: 'UA-M4',
    name: 'the advanced-settings read before a change removed',
    file: PROXY,
    find:
      '  const usersAgentsRefused = isUsersAgentsChange(req.method, path)\n' +
      '    ? await usersAgentsAdvancedRefusal(userId)\n' +
      '    : undefined;\n',
    replace: '  const usersAgentsRefused = undefined;\n',
    kills: [R8_ADVANCED],
  },
  {
    id: 'UA-M5',
    name: 'the advanced-settings read fails open when it fails',
    file: PROXY,
    find: '    return { status: 502, body: PERMISSIONS_UNREADABLE };\n',
    replace: '    return undefined;\n',
    kills: [R8_READ_FAILS],
  },
  {
    id: 'UA-M6',
    name: 'a change needs only read:configs',
    file: PROXY,
    find: "  return (req.method === 'GET' ? requireRead : requireManage)(req, res, next);",
    replace: '  return requireRead(req, res, next);',
    kills: [R8_OTHERS],
  },
  {
    id: 'UA-M7',
    name: 'the Admin-role check removed (capabilities alone reach the gateway)',
    file: PROXY,
    find: "  requireMindStoneAdmin({ ok: false, error: 'The MindStone admin pages are for Admins.' }),\n",
    replace: '',
    kills: [R8_OTHERS],
  },
  {
    id: 'UA-M8',
    name: 'the signature header not set on the request to the gateway',
    file: GATEWAY,
    find: '    headers[IDENTITY_SIGNATURE_HEADER] = signature;\n',
    replace: '',
    kills: [R2],
  },
  {
    id: 'UA-M9',
    name: "a refusal of the Console's signature no longer answered as 502 with its words",
    file: GATEWAY,
    find: '  return { status: 502, body: { ok: false, error, code } };',
    replace: '  return undefined;',
    kills: [R6],
  },
  {
    id: 'UA-M10',
    name: 'ifMatch not sent on as If-Match',
    file: PROXY,
    find: "    headers['if-match'] = ifMatch;\n",
    replace: '',
    kills: [R2],
  },
  {
    id: 'UA-M11',
    name: 'the advanced-settings read fails open when it gets no answer',
    file: PROXY,
    find: '    return { status: 502, body: PERMISSIONS_NOT_ANSWERED };\n',
    replace: '    return undefined;\n',
    kills: [R8_NO_ANSWER],
  },
  {
    id: 'K1',
    name: 'the controls shown without advanced settings',
    file: CARD,
    find: '  const canChange = advanced === true;',
    replace: '  const canChange = true;',
    kills: [C2],
  },
  {
    id: 'K2',
    name: 'the change sent without the confirm step',
    file: CARD,
    find: 'onClick={() => setConfirming(target)}',
    replace: 'onClick={() => void change(target)}',
    kills: [C3],
  },
  {
    id: 'K3',
    name: 'the signing-key sentence left out of what turning on changes',
    file: CARD,
    find: "  'com_mindstone_ua_on_signing',\n",
    replace: '',
    kills: [C3],
  },
  {
    id: 'K4',
    name: 'a refusal shown as a generic sentence instead of its own words',
    file: CARD,
    find: "setFailure(reason ? visibleText(reason) : localize('com_mindstone_not_changed'));",
    replace: "setFailure(localize('com_mindstone_not_changed'));",
    kills: [C5],
  },
  {
    id: 'K5',
    name: 'no restart after turning on',
    file: CARD,
    find: "const boot = await restartAndWait(answer, 'on');",
    replace: 'const boot: string | null = null;',
    kills: [C4],
  },
  {
    id: 'K6',
    name: "a doctor's answer from the old process accepted",
    file: CARD,
    find: 'if (answer?.bootId === bootId) {',
    replace: 'if (answer !== undefined) {',
    kills: [C4],
  },
  {
    id: 'K7',
    name: 'no restart after turning off',
    file: CARD,
    find: "        await restartAndWait(answer, 'off');\n",
    replace: '',
    kills: [C6],
  },
  {
    id: 'K8',
    name: 'the data-stays sentence left out of what turning off changes',
    file: CARD,
    find: "  'com_mindstone_ua_off_data',\n",
    replace: '',
    kills: [C6],
  },
  {
    id: 'K9',
    name: "the limit's upper bound 10000",
    file: CARD,
    find: 'const CAP_MAX = 1000;',
    replace: 'const CAP_MAX = 10000;',
    kills: [C7],
  },
  {
    id: 'K10',
    name: 'a decimal limit accepted',
    file: CARD,
    find: 'if (!/^[0-9]{1,4}$/.test(value)) return null;',
    replace: 'if (!/^[0-9.]{1,6}$/.test(value)) return null;',
    kills: [C7],
  },
  {
    id: 'K11',
    name: 'the count of people over the limit not shown',
    file: CARD,
    find: "localize('com_mindstone_ua_over_cap', { 0: String(count) })",
    replace: "localize('com_mindstone_ua_over_cap', { 0: '' })",
    kills: [C8],
  },
  {
    id: 'K12',
    name: 'a refused limit shown as a generic sentence instead of its own words',
    file: CARD,
    find: "        text: reason ? visibleText(reason) : localize('com_mindstone_not_saved'),",
    replace: "        text: localize('com_mindstone_not_saved'),",
    kills: [C8_REFUSED],
  },
  {
    id: 'K13',
    name: 'a turn the gateway answers as already done restarts the gateway anyway',
    file: CARD,
    find: '    if (answer.restartRequired !== true) {',
    replace: '    if (false) {',
    kills: [C4_ALREADY],
  },
  {
    id: 'K14',
    name: 'an answer with no bootId waited on, and the doctor read, as if from the new process',
    file: CARD,
    find: '    if (oldBootId === undefined) {',
    replace: '    if (false) {',
    kills: [C4_NO_BOOT],
  },
  {
    id: 'K15',
    name: 'an empty bootId taken as the old process, so any status ends the wait',
    file: CARD,
    find: "      typeof answer.bootId === 'string' && answer.bootId !== '' ? answer.bootId : undefined;",
    replace: "      typeof answer.bootId === 'string' ? answer.bootId : undefined;",
    kills: [C4_EMPTY_BOOT],
  },
  {
    id: 'W1',
    name: 'the wait ends on any status (the bootId comparison removed)',
    file: WAIT,
    find: ' && bootId !== oldBootId ? bootId : undefined;',
    replace: ' ? bootId : undefined;',
    kills: [W1, C4],
  },
  {
    id: 'W2',
    name: 'the wait stops at the first error',
    file: WAIT,
    find: '      // Not answering, or refusing signatures from before its start: still restarting.\n',
    replace: "      return { outcome: 'timeout' };\n",
    kills: [W3],
  },
  {
    id: 'W3',
    name: 'the wait has no deadline',
    file: WAIT,
    find: "    if (now() >= deadline) return { outcome: 'timeout' };\n",
    replace: '',
    kills: [W4],
  },
];

const args = process.argv.slice(2);
let only;
let parseSweep = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else if (arg === '--parse-sweep') {
    parseSweep = true;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-users-agents-switch-mutation.mjs [--only <ids>] [--parse-sweep] (got ${JSON.stringify(arg)})`,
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
const ids = MUTANTS.map((m) => m.id);
if (new Set(ids).size !== ids.length) {
  console.log('FAIL two mutants share an id');
  process.exit(1);
}

const require = createRequire(import.meta.url);
const ts = require('typescript');
const scratch = mkdtempSync(join(tmpdir(), 'mindstone-users-agents-switch-mutation-'));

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

/** Throws when the file does not parse: `node --check` for JavaScript, the TypeScript parser for .ts and .tsx. */
function checkParses(path) {
  if (path.endsWith('.js') || path.endsWith('.mjs') || path.endsWith('.cjs')) {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    return;
  }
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

/** Runs one spec; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec(key, names) {
  const spec = SPECS[key];
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec.path, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    { cwd: join(ROOT, spec.cwd), encoding: 'utf8', env: { ...process.env, CI: '1' } },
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

/** [spec, names] for a list of rows, one entry per spec. */
function bySpec(rows) {
  const map = new Map();
  for (const [key, name] of rows) map.set(key, [...new Set([...(map.get(key) ?? []), name])]);
  return map;
}

let problems = 0;
const rows = [];

if (parseSweep) {
  console.log('-- parse sweep: each mutant applied, found once and parsed, then restored');
  for (const mutant of selected) {
    const path = join(ROOT, mutant.file);
    const original = readFileSync(path, 'utf8');
    const count = original.split(mutant.find).length - 1;
    let verdict = 'PARSES';
    if (count !== 1) {
      verdict = `FOUND ${count} TIMES`;
    } else {
      mutated.set(path, original);
      writeFileSync(path, original.replace(mutant.find, mutant.replace));
      try {
        checkParses(path);
      } catch (error) {
        verdict = `DOES NOT PARSE: ${error.message.split('\n')[0]}`;
      } finally {
        writeFileSync(path, original);
        mutated.delete(path);
      }
    }
    if (verdict !== 'PARSES') problems += 1;
    console.log(`${verdict === 'PARSES' ? 'ok' : 'FAIL'} ${mutant.id} ${mutant.name}: ${verdict}`);
    rows.push([mutant.id, mutant.name, verdict]);
  }
  rmSync(scratch, { recursive: true, force: true });
  console.log('\n| Mutant | What it changes | Parse sweep |\n|---|---|---|');
  for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
  console.log(
    problems
      ? `\nparse sweep: ${problems} problem(s)`
      : `\nparse sweep: all ${rows.length} mutants found once and parse`,
  );
  process.exit(problems ? 1 : 0);
}

console.log('-- control run (unmutated)');
for (const [key, names] of bySpec(selected.flatMap((m) => m.kills))) {
  const control = runSpec(key, names);
  await tick();
  for (const name of names) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control ${SPECS[key].path}: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named row passes on the unmutated code');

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
    checkParses(path);
    const killedBy = [];
    for (const [key, names] of bySpec(mutant.kills)) {
      const { ran, results } = runSpec(key, names);
      if (!ran) {
        console.log(`   ${mutant.id}: ${SPECS[key].path} did not run (crash, not a kill)`);
        continue;
      }
      for (const name of names) {
        const result = results[name];
        if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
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
