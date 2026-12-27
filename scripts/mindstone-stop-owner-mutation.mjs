#!/usr/bin/env node
/**
 * Mutation check for the generation rule: only a generation's owner (the same user, in the same tenant)
 * can stop it, or learn it exists, on any route that names an existing generation. Every such route
 * reads the generation through one door and answers anyone else's exactly as a missing one; chat start,
 * which creates a generation, answers an id it can't start on with its conversation-access refusal. Each mutant breaks one part in the real code; a test named for it must
 * then fail on an assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file, a TypeScript transpile for a .ts file);
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * The api workspace's specs load @librechat/api from packages/api/dist, so the harness builds it from the
 * unmutated source first, rebuilds it with a packages/api mutant in when an api spec must kill that
 * mutant, and rebuilds it again once the file is restored. A packages/api mutant run against its own spec
 * reads the source and needs no build. Every file is restored after its mutant, and also when the run
 * stops early: on SIGINT (Ctrl-C) or SIGTERM, on a thrown error, or on any other exit.
 *
 *   node scripts/mindstone-stop-owner-mutation.mjs               # every mutant
 *   node scripts/mindstone-stop-owner-mutation.mjs --only O1     # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const RULE = 'packages/api/src/user/generations.ts';
const STEERING = 'packages/api/src/agents/steering/request.ts';
const MIDDLEWARE = 'api/server/middleware/abortMiddleware.js';
const AGENTS = 'api/server/routes/agents/index.js';
const CHAT = 'api/server/routes/agents/chat.js';
const RESUME = 'api/server/controllers/agents/resume.js';
const CHAT_START = 'api/server/controllers/agents/request.js';
const MESSAGES = 'api/server/middleware/messageValidation.js';
const CODE_MOVE = 'packages/api/src/code/http.ts';

const apiSpec = (spec) => ({ cwd: join(ROOT, 'api'), spec });
const ASSISTANTS_SPEC = apiSpec('server/routes/assistants/stopOwner.spec.js');
const DOOR_SPEC = apiSpec('server/routes/agents/__tests__/generationOwner.spec.js');
const ROUTER_SPEC = apiSpec('server/routes/agents/__tests__/chatStartOwner.spec.js');
const CONTEXT_SPEC = apiSpec('server/routes/agents/__tests__/resumeContextOwner.spec.js');
const MESSAGES_SPEC = apiSpec('server/routes/__tests__/messages-get-real-validation.spec.js');
const CODE_MOVE_SPEC = apiSpec('server/routes/__tests__/codeEnvironmentMoveOwner.spec.js');
const CODE_MOVE_ROW =
  "the code-environment move: only the caller's own generation holds it a running generation of another user at the id answers exactly as no generation";
const UNIT_SPEC = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/user/generations.spec.ts',
  args: ['--ci', '--coverage=false'],
};

const ASSISTANTS = 'assistants stop routes: only the generation owner can stop it';
const assistantsRow = (version, row) =>
  `${ASSISTANTS} POST /api/assistants/${version}/chat/abort ${row}`;
const OTHER_USER_ROW =
  "B's stop of A's generation answers as a missing id, stops nothing and leaves A's reply untouched";
const OTHER_TENANT_ROW =
  "a stop from A's user id in another tenant answers as a missing id and stops nothing";
/** A row of generationOwner.spec.js, for another user. */
const doorRow = (row) => `a route naming A's generation, called by another user ${row}`;
const CHAT_START_ROW = (path) =>
  `chat start, POST /api/agents${path} B starting on the id of A's live first turn gets exactly the conversation-access refusal`;
const RESUME_ROW = (row) => `resume through the router ${row}`;
const CONTEXT = "resume context comes only from the caller's own paused generation";
const UNIT = 'abortOwnedGeneration';

/** Whether a file is in packages/api, whose build the api workspace's specs load. */
function inPackagesApi(path) {
  return relative(ROOT, path).startsWith('packages/api/');
}

/** Builds packages/api (the api workspace reads @librechat/api from its dist). */
function buildApi() {
  const build = spawnSync('npm', ['run', 'build:api'], { cwd: ROOT, encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error(`npm run build:api failed: ${(build.stderr || build.stdout).slice(-400)}`);
  }
}

/** Each mutant: one exact replacement, the spec that must kill it, and the tests (full names) any of which must. */
const MUTANTS = [
  // The stop rule itself (packages/api), used by the assistants stop routes and by every door.
  {
    id: 'O1',
    name: 'the owner check is removed from the shared rule',
    file: RULE,
    find: '  if (!isOwnedBy(job.metadata, user)) {',
    replace: '  if (false) {',
    run: ASSISTANTS_SPEC,
    kills: [assistantsRow('v1', OTHER_USER_ROW), assistantsRow('v2', OTHER_USER_ROW)],
  },
  {
    id: 'O2',
    name: 'the assistants stop routes stop by id again, without the owner check',
    file: MIDDLEWARE,
    find: 'await abortOwnedGeneration(conversationId, req.user, GenerationJobManager);',
    replace: 'await GenerationJobManager.abortJob(conversationId);',
    run: ASSISTANTS_SPEC,
    kills: [assistantsRow('v1', OTHER_USER_ROW), assistantsRow('v2', OTHER_USER_ROW)],
  },
  {
    id: 'O3',
    name: 'the tenant part of the shared rule is removed',
    file: RULE,
    find: '  return record.tenantId == null || record.tenantId === user.tenantId;',
    replace: '  return true;',
    run: ASSISTANTS_SPEC,
    kills: [assistantsRow('v1', OTHER_TENANT_ROW), assistantsRow('v2', OTHER_TENANT_ROW)],
  },
  {
    id: 'O9',
    name: 'the stop is no longer fenced to the generation the owner check read',
    file: RULE,
    find: 'return control.abortJob(streamId, { expectedCreatedAt: job.createdAt });',
    replace: 'return control.abortJob(streamId, {} as { expectedCreatedAt: number });',
    run: UNIT_SPEC,
    kills: [
      `${UNIT} with the real job manager does not stop a replacement generation that started after the owner check read the run`,
      `${UNIT} stops the caller's own run, fenced to the epoch it read`,
    ],
  },
  // The door skipped, route by route.
  {
    id: 'D1',
    name: 'GET /chat/stream/:id reads the generation without the door',
    file: AGENTS,
    find: '  const job = await ownedGenerationOrMissing(req, streamId);',
    replace: '  const job = await GenerationJobManager.getJob(streamId);',
    run: DOOR_SPEC,
    kills: [
      doorRow('GET /chat/stream/:id answers as a missing stream and attaches nothing'),
      doorRow('GET /chat/stream/:id with a stale epoch still answers as a missing stream'),
    ],
  },
  {
    id: 'D2',
    name: 'GET /chat/status/:id reads the generation without the door',
    file: AGENTS,
    find: '  let job = await ownedGenerationOrMissing(req, conversationId);',
    replace: '  let job = await GenerationJobManager.getJob(conversationId);',
    run: DOOR_SPEC,
    kills: [doorRow('GET /chat/status/:id answers as no generation and reads none of its content')],
  },
  {
    id: 'D3',
    name: 'POST /chat/abort reads the generation without the door',
    file: AGENTS,
    find: '    let job = jobStreamId ? await ownedGenerationOrMissing(req, jobStreamId) : null;',
    replace: '    let job = jobStreamId ? await GenerationJobManager.getJob(jobStreamId) : null;',
    run: DOOR_SPEC,
    kills: [doorRow('POST /chat/abort answers as a missing job and stops nothing')],
  },
  {
    id: 'D4',
    name: "POST /chat/abort's 'new' placeholder lookup takes a listed run without the door",
    file: AGENTS,
    find: '        const activeJob = await ownedGenerationOrMissing(req, activeJobId);',
    replace: '        const activeJob = await GenerationJobManager.getJob(activeJobId);',
    run: DOOR_SPEC,
    kills: [
      doorRow(
        "POST /chat/abort for the 'new' placeholder never resolves to A's generation or names it",
      ),
    ],
  },
  {
    id: 'D5',
    name: 'POST /chat/steer reads the generation without the door',
    file: STEERING,
    find: "receipt, so this route answers both exactly as it answers a missing run. */\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  if (protocol.value === 2 && typeof clientSteerId === 'string') {",
    replace:
      "receipt, so this route answers both exactly as it answers a missing run. */\n  const job = await GenerationJobManager.getJob(streamId);\n  if (protocol.value === 2 && typeof clientSteerId === 'string') {",
    run: DOOR_SPEC,
    kills: [
      doorRow('POST /chat/steer answers as no active run and queues nothing'),
      doorRow('POST /chat/steer with an interrupt answers as no active run and queues nothing'),
      doorRow('POST /chat/steer/deliver answers as no active run and queues nothing'),
    ],
  },
  {
    id: 'D6',
    name: 'POST /chat/steer/cancel reads the generation without the door',
    file: STEERING,
    find: '  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  let sawReceipt = false;',
    replace:
      '  const job = await GenerationJobManager.getJob(streamId);\n  let sawReceipt = false;',
    run: DOOR_SPEC,
    kills: [
      doorRow("POST /chat/steer/cancel answers as no steer removed and leaves A's steer queued"),
    ],
  },
  {
    id: 'D7',
    name: 'POST /chat/steer/arm reads the generation without the door',
    file: STEERING,
    find: 'the same `armed: false`. */\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);',
    replace:
      'the same `armed: false`. */\n  const job = await GenerationJobManager.getJob(streamId);',
    run: DOOR_SPEC,
    kills: [doorRow("POST /chat/steer/arm answers as not armed and leaves A's steer unarmed")],
  },
  {
    id: 'D8',
    name: 'the resume context is applied from any job (resume reads without the door)',
    file: CHAT,
    find: '      const job = await ownedGenerationOrMissing(req, streamId);',
    replace:
      "      const job = await require('@librechat/api').GenerationJobManager.getJob(streamId);",
    run: CONTEXT_SPEC,
    kills: [
      `${CONTEXT} A conversation exists: no job vs A paused job with an ephemeral custom label`,
      `${CONTEXT} A conversation exists: no job vs A paused job on a private agent`,
      `${CONTEXT} No conversation row (job only): no job vs A paused job on a private agent`,
    ],
  },
  {
    id: 'D9',
    name: 'the resume controller reads the generation without the door (stale scheduled-run stop)',
    file: RESUME,
    find: '  const job = await ownedGenerationOrMissing(req, streamId);',
    replace: '  const job = await GenerationJobManager.getJob(streamId);',
    run: ROUTER_SPEC,
    kills: [
      RESUME_ROW(
        "B's resume of A's stale scheduled run answers as a missing one and stops nothing",
      ),
    ],
  },
  {
    id: 'D10',
    name: 'the messages routes read a live generation without the door',
    file: MESSAGES,
    find: 'ownedGenerationOrMissing({ user }, conversationId)',
    replace: "require('@librechat/api').GenerationJobManager.getJob(conversationId)",
    run: MESSAGES_SPEC,
    kills: [
      "GET /api/messages/:conversationId with real validation middleware a conversation with no saved row whose live generation is someone else's reads as a missing conversation for another user, and reads no messages",
    ],
  },
  {
    id: 'D11',
    name: 'the code-environment move reads the generation without the door',
    file: CODE_MOVE,
    find: 'getOwnedGeneration(conversationId, { id: userId, tenantId }, generations),',
    replace: 'generations.getJob(conversationId),',
    run: CODE_MOVE_SPEC,
    kills: [CODE_MOVE_ROW],
  },
  {
    id: 'D12',
    name: 'the code-environment move reads the generation without the door (real job manager)',
    file: CODE_MOVE,
    find: 'getOwnedGeneration(conversationId, { id: userId, tenantId }, generations),',
    replace: 'generations.getJob(conversationId),',
    run: apiSpec('server/routes/__tests__/codeEnvironmentMoveRealManager.spec.js'),
    kills: [
      'the code-environment move with the real job manager a running generation of another user, same tenant at the id answers exactly as no generation',
    ],
  },
  // A state check moved ahead of the owner check: the epoch answer would tell B a run is there.
  {
    id: 'E1',
    name: "GET /chat/stream/:id checks the epoch of someone else's generation before the door",
    file: AGENTS,
    find: '  const job = await ownedGenerationOrMissing(req, streamId);',
    replace:
      "  const raw = await GenerationJobManager.getJob(streamId);\n  if (raw && expectedGenerationCreatedAt != null && raw.createdAt !== expectedGenerationCreatedAt) {\n    return sendGenerationJson(res, 409, { code: 'GENERATION_REPLACED' }, requestProtocolVersion);\n  }\n  const job = await ownedGenerationOrMissing(req, streamId);",
    run: DOOR_SPEC,
    kills: [doorRow('GET /chat/stream/:id with a stale epoch still answers as a missing stream')],
  },
  {
    id: 'E2',
    name: "POST /chat/steer checks the epoch of someone else's generation before the door",
    file: STEERING,
    find: "receipt, so this route answers both exactly as it answers a missing run. */\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  if (protocol.value === 2 && typeof clientSteerId === 'string') {",
    replace:
      "receipt, so this route answers both exactly as it answers a missing run. */\n  const raw = await GenerationJobManager.getJob(streamId);\n  if (raw && expectedGeneration.value != null && raw.createdAt !== expectedGeneration.value) {\n    return { status: 409, body: { code: 'RUN_REPLACED' } };\n  }\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  if (protocol.value === 2 && typeof clientSteerId === 'string') {",
    run: DOOR_SPEC,
    kills: [doorRow('POST /chat/steer with a stale epoch still answers as no active run')],
  },
  {
    id: 'E3',
    name: "resume checks the epoch of someone else's generation before the door",
    file: RESUME,
    find: '  const job = await ownedGenerationOrMissing(req, streamId);',
    replace:
      "  const raw = await GenerationJobManager.getJob(streamId);\n  if (raw && generationCreatedAt != null && raw.createdAt !== generationCreatedAt) {\n    return sendGenerationJson(res, 409, { code: 'RUN_REPLACED' }, generationProtocolVersion);\n  }\n  const job = await ownedGenerationOrMissing(req, streamId);",
    run: ROUTER_SPEC,
    kills: [RESUME_ROW("B's resume with a stale epoch of A's run still answers as a missing one")],
  },
  // Someone else's generation answered with a refusal of the route's own, not its missing answer.
  {
    id: 'R1',
    name: "POST /chat/abort answers someone else's generation with a refusal of its own",
    file: AGENTS,
    find: '    let job = jobStreamId ? await ownedGenerationOrMissing(req, jobStreamId) : null;',
    replace:
      "    let job = jobStreamId ? await GenerationJobManager.getJob(jobStreamId) : null;\n    if (job && job.metadata?.userId !== userId) {\n      return sendGenerationJson(res, 403, { error: 'Unauthorized' }, requestProtocolVersion);\n    }",
    run: DOOR_SPEC,
    kills: [doorRow('POST /chat/abort answers as a missing job and stops nothing')],
  },
  {
    id: 'R2',
    name: "resume answers someone else's generation with a refusal of its own",
    file: RESUME,
    find: '  const job = await ownedGenerationOrMissing(req, streamId);',
    replace:
      "  const job = await GenerationJobManager.getJob(streamId);\n  if (job && job.metadata?.userId !== userId) {\n    return sendGenerationJson(res, 403, { error: 'Unauthorized' }, generationProtocolVersion);\n  }",
    run: ROUTER_SPEC,
    kills: [
      RESUME_ROW(
        "B's resume of A's stale scheduled run answers as a missing one and stops nothing",
      ),
    ],
  },
  // The resume context check, part by part (the shared rule, read on the resume route).
  {
    id: 'U1',
    name: 'the user part of the rule is removed (resume context)',
    file: RULE,
    find: "  if (typeof user.id !== 'string' || user.id.length === 0 || record.userId !== user.id) {",
    replace: "  if (typeof user.id !== 'string' || user.id.length === 0) {",
    run: CONTEXT_SPEC,
    kills: [
      `${CONTEXT} A conversation exists: no job vs A paused job with an ephemeral custom label`,
      `${CONTEXT} A conversation exists: no job vs A paused job on a private agent`,
      `${CONTEXT} No conversation row (job only): no job vs A paused job on a private agent`,
    ],
  },
  {
    id: 'T1',
    name: 'the tenant part of the rule is removed (resume context)',
    file: RULE,
    find: '  return record.tenantId == null || record.tenantId === user.tenantId;',
    replace: '  return true;',
    run: CONTEXT_SPEC,
    kills: [`${CONTEXT} same user id in another tenant: answered as no job`],
  },
  {
    id: 'E4',
    name: "POST /chat/abort checks the epoch of someone else's generation before the door",
    file: AGENTS,
    find: '    let job = jobStreamId ? await ownedGenerationOrMissing(req, jobStreamId) : null;',
    replace:
      "    const raw = jobStreamId ? await GenerationJobManager.getJob(jobStreamId) : null;\n    if (raw && generationCreatedAt != null && raw.createdAt !== generationCreatedAt) {\n      return sendGenerationJson(res, 409, { code: 'RUN_REPLACED' }, requestProtocolVersion);\n    }\n    let job = jobStreamId ? await ownedGenerationOrMissing(req, jobStreamId) : null;",
    run: DOOR_SPEC,
    kills: [doorRow('POST /chat/abort with a stale epoch still answers as a missing one')],
  },
  {
    id: 'E5',
    name: "POST /chat/steer answers someone else's finished generation before the door",
    file: STEERING,
    find: "receipt, so this route answers both exactly as it answers a missing run. */\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  if (protocol.value === 2 && typeof clientSteerId === 'string') {",
    replace:
      "receipt, so this route answers both exactly as it answers a missing run. */\n  const raw = await GenerationJobManager.getJob(streamId);\n  if (raw && (raw.status === 'complete' || raw.status === 'error' || raw.status === 'aborted')) {\n    capProtocolToJob(protocol, raw);\n    return { status: 404, body: { code: 'NO_ACTIVE_RUN' } };\n  }\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  if (protocol.value === 2 && typeof clientSteerId === 'string') {",
    run: DOOR_SPEC,
    kills: [
      doorRow(
        'POST /chat/steer on a finished v2 generation, from a v2 client, answers as no active run',
      ),
    ],
  },
  {
    id: 'E6',
    name: "POST /chat/steer/cancel checks the epoch of someone else's generation before the door",
    file: STEERING,
    find: '  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  let sawReceipt = false;',
    replace:
      "  const raw = await GenerationJobManager.getJob(streamId);\n  if (raw && expectedGeneration.value != null && raw.createdAt !== expectedGeneration.value) {\n    return { status: 409, body: { code: 'RUN_REPLACED' } };\n  }\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);\n  let sawReceipt = false;",
    run: DOOR_SPEC,
    kills: [doorRow('POST /chat/steer/cancel with a stale epoch still answers as a missing one')],
  },
  {
    id: 'E7',
    name: "POST /chat/steer/arm checks the epoch of someone else's generation before the door",
    file: STEERING,
    find: 'the same `armed: false`. */\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);',
    replace:
      "the same `armed: false`. */\n  const raw = await GenerationJobManager.getJob(streamId);\n  if (raw && expectedGeneration.value != null && raw.createdAt !== expectedGeneration.value) {\n    capProtocolToJob(protocol, raw);\n    return { status: 409, body: { code: 'RUN_REPLACED' } };\n  }\n  const job = await getOwnedGeneration(streamId, user, GenerationJobManager);",
    run: DOOR_SPEC,
    kills: [doorRow('POST /chat/steer/arm with a stale epoch still answers as a missing one')],
  },
  {
    id: 'C2',
    name: "chat start's duplicate path no longer refuses someone else's live generation",
    file: CHAT_START,
    find: '        if (!liveJobBelongsToRequester(liveJob, req.user)) {\n          /** Someone else',
    replace: '        if (false) {\n          /** Someone else',
    run: ROUTER_SPEC,
    kills: [
      `chat start, POST /api/agents/chat a duplicate start, while B's own start at A's live id (v1) holds the claim, gets the same refusal`,
      `chat start, POST /api/agents/chat a duplicate start, while B's own start at A's live id (v2) holds the claim, gets the same refusal`,
    ],
  },
  // Chat start: the store's owner refusal passed through as is.
  {
    id: 'C1',
    name: "chat start passes the store's owner-mismatch error through as is",
    file: CHAT_START,
    find: "        } else if (error?.code === 'GENERATION_OWNER_MISMATCH') {",
    replace: "        } else if (error?.code === 'GENERATION_OWNER_MISMATCH_UNMAPPED') {",
    run: ROUTER_SPEC,
    kills: [CHAT_START_ROW('/chat'), CHAT_START_ROW('/chat/agents')],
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
      `FAIL usage: node scripts/mindstone-stop-owner-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-stop-owner-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  let rebuild = false;
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
      rebuild ||= inPackagesApi(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
  if (rebuild) buildApi();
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

console.log('-- build @librechat/api from the unmutated source');
buildApi();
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
    // The api workspace reads @librechat/api from its build: rebuild it with the mutant in.
    if (inPackagesApi(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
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
    if (inPackagesApi(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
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
