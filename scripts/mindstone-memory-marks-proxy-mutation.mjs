#!/usr/bin/env node
/**
 * Mutation check for a person's own marks on a memory through the Console (console #432): the memory-mark rows of
 * the Admin pages' proxy (routes/mindstone.js) and the user agents router (routes/mindstoneUserAgents.js), and their
 * shared checks (services/MindStone/memoryMarks.js). Each mutant breaks one guarantee in the real code; the test
 * named for that guarantee must then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check`);
 * - the spec loads and runs with it (a suite that failed to run is NOT a kill, and the table says so);
 * - one of its named tests fails with an assertion (jest's matcher result); a test that died on an error is
 *   NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The api workspace's specs load @librechat/api from
 * packages/api/dist: build it first (`npm run build:api`).
 *
 *   node scripts/mindstone-memory-marks-proxy-mutation.mjs                # every mutant
 *   node scripts/mindstone-memory-marks-proxy-mutation.mjs --only MM4,MM7 # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed". A mutant whose text isn't
 * found exactly once is NOT APPLIED and fails the run too (exit 1): a mutant that can't be applied is a check that
 * can't fail.
 *
 *   node scripts/mindstone-memory-marks-proxy-mutation.mjs --self-test  # shows that: a planted stale anchor fails a run
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = join(ROOT, 'api');
const PROXY = 'api/server/routes/mindstone.js';
const ROUTER = 'api/server/routes/mindstoneUserAgents.js';
const CHECKS = 'api/server/services/MindStone/memoryMarks.js';
const SPEC = 'server/routes/__tests__/mindstoneMemoryMarks.spec.js';

const ADMIN = 'the admin proxy';
const USER = 'the user agents router';
const OWNER = 'whose conversation';
const ELSE = 'what else is forwarded';

const T = {
  MA1: `${ADMIN} MA1 Admin list forwarded: GET conversations/<id>/memories reaches the gateway once, with no query, and its answer passes through`,
  MA2: `${ADMIN} MA2 Admin mark forwarded: helped and prevented reach POST memory/feedback with exactly the three values, rebuilt; applied and capped pass through`,
  MA4: `${ADMIN} MA4 Admin role and capabilities: anyone not an Admin by role is refused on both, and a read-only Admin lists but cannot mark`,
  MA5: `${ADMIN} MA5 Admin path rules: dot ids, encoded slashes, control characters, a long id, extra segments and other methods are 404, and nothing is sent`,
  MA6: `${ADMIN} MA6 Admin body rules: a mark that is not exactly memoryId, conversationId and outcome is the gateway 400 invalid, and nothing is sent`,
  MU1: `${USER} MU1 User list forwarded: the agent's list reaches the gateway's own path for it, for a User and for an Admin on their own agent`,
  MU2: `${USER} MU2 User mark forwarded: helped and prevented reach the gateway with exactly the three values, rebuilt`,
  MU3: `${USER} MU3 User identity: the session id and real role, never admin for a User, signed for exactly what the gateway received`,
  MU4: `${USER} MU4 User methods: any other method on either route gets the gateway's own 405, and nothing is sent`,
  MU5: `${USER} MU5 User ids: a malformed agent id gets the gateway's not-found bytes, a malformed or percent-encoded conversation id its 400, and nothing is sent`,
  MU6: `${USER} MU6 User body rules: a mark that is not exactly memoryId, conversationId and outcome is the gateway 400 invalid, and nothing is sent`,
  OWN1: `${OWNER} OWN1 admin proxy: another person's conversation and an unknown one get the same 404, on the list and the mark, and nothing is sent`,
  OWN2: `${OWNER} OWN2 user router: on one's own agent, another User's conversation and an unknown one get the same 404, on the list and the mark, and nothing is sent`,
  NX1: `${ELSE} NX1 nothing else new: no other memory or conversation path is forwarded by either proxy`,
  CC1: `${ELSE} CC1 Cache-Control: private, no-store on the list and mark answers of both proxies, these routes' own refusals included`,
};

const USER_LIST_ROW = `  {
    name: 'conversation-memories',
    segments: [
      MARK_AGENT_ID,
      'conversations',
      { param: 'conversationId', check: isConversationId, refusal: [400, CONVERSATION_INVALID] },
      'memories',
    ],
    methods: { GET: {} },
    notAllowed: 'This route takes GET.',
    gatewayPath: ({ agentId, conversationId }) =>
      \`/user/agents/\${encodeURIComponent(agentId)}/conversations/\${encodeURIComponent(conversationId)}/memories\`,
  },
`;
const USER_MARK_ROW = `  {
    name: 'memory-feedback',
    segments: [MARK_AGENT_ID, 'memory', 'feedback'],
    methods: { POST: { body: true, mark: true } },
    notAllowed: 'This route takes POST.',
    gatewayPath: ({ agentId }) => \`/user/agents/\${encodeURIComponent(agentId)}/memory/feedback\`,
  },
`;
const USER_WEIGHTS_ROW = `  {
    name: 'memory-weights',
    segments: [MARK_AGENT_ID, 'memory', 'weights'],
    methods: { GET: {} },
    notAllowed: 'This route takes GET.',
    gatewayPath: ({ agentId }) => \`/user/agents/\${encodeURIComponent(agentId)}/memory/weights\`,
  },
`;

/** Each mutant: the guarantee it breaks, one exact replacement, and the tests (full names in SPEC) any of which must kill it. */
const MUTANTS = [
  {
    id: 'MM1',
    name: 'the admin list row removed',
    file: PROXY,
    find: "  { method: 'GET', path: MEMORIES_PATH, segments: 3 },\n",
    replace: '',
    kills: [T.MA1],
  },
  {
    id: 'MM2',
    name: 'the admin mark row removed',
    file: PROXY,
    find: "  { method: 'POST', path: /^memory\\/feedback$/, segments: 2 },\n",
    replace: '',
    kills: [T.MA2],
  },
  {
    id: 'MM3',
    name: "the admin list row's segment count removed (an encoded slash can make up the path)",
    file: PROXY,
    find: "  { method: 'GET', path: MEMORIES_PATH, segments: 3 },\n",
    replace: "  { method: 'GET', path: MEMORIES_PATH },\n",
    kills: [T.MA5],
  },
  {
    id: 'MM4',
    name: 'the admin mark body forwarded as received',
    file: PROXY,
    find: 'JSON.stringify(markCheck.body ?? req.body ?? {})',
    replace: 'JSON.stringify(req.body ?? {})',
    kills: [T.MA2],
  },
  {
    id: 'MM5',
    name: 'the outcome check dropped',
    file: CHECKS,
    find: '  if (!isConversationId(body.conversationId) || !OUTCOMES.has(body.outcome)) {\n',
    replace: '  if (!isConversationId(body.conversationId)) {\n',
    kills: [T.MA6, T.MU6],
  },
  {
    id: 'MM6',
    name: 'the memoryId check dropped',
    file: CHECKS,
    find: '  if (memoryId.length < 1 || memoryId.length > 1024 || /[\\u0000-\\u001f]/.test(memoryId)) {\n',
    replace: '  if (false) {\n',
    kills: [T.MA6, T.MU6],
  },
  {
    id: 'MM7',
    name: 'ownership skipped on the admin list',
    file: PROXY,
    find: "    const refusal = await conversationRefusal(segments[1], userId, 'memories in a conversation');\n",
    replace: '    const refusal = undefined;\n',
    kills: [T.OWN1],
  },
  {
    id: 'MM8',
    name: 'ownership skipped on the admin mark',
    file: PROXY,
    find: "    const refusal = await conversationRefusal(mark.conversationId, userId, 'a memory mark');\n",
    replace: '    const refusal = undefined;\n',
    kills: [T.OWN1],
  },
  {
    id: 'MM9',
    name: 'an unknown conversation treated as owned',
    file: CHECKS,
    find: '  return Boolean(conversation) && String(conversation.user) === String(userId);\n',
    replace: '  return !conversation || String(conversation.user) === String(userId);\n',
    kills: [T.OWN1, T.OWN2],
  },
  {
    id: 'MM10',
    name: 'the user list row removed',
    file: ROUTER,
    find: USER_LIST_ROW,
    replace: '',
    kills: [T.MU1],
  },
  {
    id: 'MM11',
    name: 'the user mark row removed',
    file: ROUTER,
    find: USER_MARK_ROW,
    replace: '',
    kills: [T.MU2],
  },
  {
    id: 'MM12',
    name: 'the user mark row takes GET',
    file: ROUTER,
    find: '    methods: { POST: { body: true, mark: true } },\n',
    replace: '    methods: { GET: {}, POST: { body: true, mark: true } },\n',
    kills: [T.MU4],
  },
  {
    id: 'MM13',
    name: "the user rows' agent id check dropped",
    file: ROUTER,
    find: "const MARK_AGENT_ID = { param: 'agentId', check: (id) => USER_AGENT_ID.test(id) };",
    replace: "const MARK_AGENT_ID = { param: 'agentId', check: () => true };",
    kills: [T.MU5],
  },
  {
    id: 'MM14',
    name: 'ownership skipped on the user list',
    file: ROUTER,
    find: '  const conversationId = mark?.conversationId ?? params.conversationId;\n',
    replace: '  const conversationId = mark?.conversationId;\n',
    kills: [T.OWN2],
  },
  {
    id: 'MM15',
    name: 'ownership skipped on the user mark',
    file: ROUTER,
    find: '  const conversationId = mark?.conversationId ?? params.conversationId;\n',
    replace: '  const conversationId = params.conversationId;\n',
    kills: [T.OWN2],
  },
  {
    id: 'MM16',
    name: 'the user rows sent as role admin',
    file: ROUTER,
    find: "role: String(req.user?.role ?? '')",
    replace: "role: 'admin'",
    kills: [T.MU3],
  },
  {
    id: 'MM17',
    name: 'the admin mark allowed with read:configs',
    file: PROXY,
    find: "  return (req.method === 'GET' ? requireRead : requireManage)(req, res, next);",
    replace:
      "  return (req.method === 'GET' || req.path.endsWith('/memory/feedback') ? requireRead : requireManage)(req, res, next);",
    kills: [T.MA4],
  },
  {
    id: 'MM18',
    name: 'a user row added for memory/weights',
    file: ROUTER,
    find: USER_LIST_ROW,
    replace: USER_WEIGHTS_ROW + USER_LIST_ROW,
    kills: [T.NX1],
  },
  {
    id: 'MM19',
    name: 'Cache-Control private, no-store dropped on the admin list',
    file: PROXY,
    find: "    (method === 'GET' && MEMORIES_PATH.test(path)) ||\n",
    replace: '    false ||\n',
    kills: [T.CC1],
  },
  {
    id: 'MM20',
    name: 'the user mark body forwarded as received',
    file: ROUTER,
    find: 'JSON.stringify(mark ?? req.body ?? {})',
    replace: 'JSON.stringify(req.body ?? {})',
    kills: [T.MU2],
  },
  {
    id: 'MM21',
    name: "the user list's conversation id check dropped (a 257-character id read as a conversation)",
    file: ROUTER,
    find: "{ param: 'conversationId', check: isConversationId, refusal: [400, CONVERSATION_INVALID] }",
    replace: "{ param: 'conversationId', check: () => true, refusal: [400, CONVERSATION_INVALID] }",
    kills: [T.MU5],
  },
  {
    id: 'MM22',
    name: "the owner lookup asked with the user and the conversation swapped (no one's own conversation is found)",
    file: CHECKS,
    find: '  const conversation = await getConvo(String(userId), conversationId);\n',
    replace: '  const conversation = await getConvo(conversationId, String(userId));\n',
    kills: [T.MA1, T.MU1],
  },
  {
    id: 'MM23',
    name: 'the owner lookup made on the conversation id in lower case (another case read as one’s own)',
    file: CHECKS,
    find: '  const conversation = await getConvo(String(userId), conversationId);\n',
    replace:
      '  const conversation = await getConvo(String(userId), conversationId.toLowerCase());\n',
    kills: [T.OWN1, T.OWN2],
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
      `FAIL usage: node scripts/mindstone-memory-marks-proxy-mutation.mjs [--only <ids>] [--plant-stale] [--self-test] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-memory-marks-mutation-'));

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

/** Runs one spec file; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec(spec, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync('npx', ['jest', spec, '--json', `--outputFile=${out}`, '--silent'], {
    cwd: API,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  });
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
const controlNames = [...new Set(selected.flatMap((m) => m.kills))];
const control = runSpec(SPEC, controlNames);
await tick();
for (const name of controlNames) {
  if (!control.ran || control.results[name].status !== 'passed') {
    problems += 1;
    console.log(
      `FAIL control: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
    );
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
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    const { ran, results } = runSpec(SPEC, mutant.kills);
    loaded = ran ? 'yes' : 'no';
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${SPEC} did not run (crash, not a kill)`);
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
