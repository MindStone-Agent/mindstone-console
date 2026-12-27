/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectProblem"] }] */
/**
 * Static check: only a generation's owner can stop it, or learn it exists, on any route that names
 * an existing generation. It is a check that fails on a new read through the job manager's methods
 * or the stream module's exports:
 *
 * 1. Its vocabulary is derived from the job manager's own sources: every method of
 *    `GenerationJobManager`, its job stores, the event transport and the steering and approval
 *    lifecycles whose first parameter is an id. Any call of one of those methods (or bracket,
 *    `Reflect`, destructured or re-bound access to them) on the job manager, a job store or the
 *    event transport, anywhere in `api/` and `packages/api/src` outside tests, must go through the
 *    door (`ownedGenerationOrMissing` / `getOwnedGeneration` / `abortOwnedGeneration`) or be listed
 *    in `api/test/generationReadAllowlist.js` with the same count and its reason.
 * 2. Every runtime name exported from `packages/api/src/stream/` is classified: it takes no id from
 *    a caller, or it is a by-id entry point whose call sites outside the directory are counted. The
 *    exports are read with the TypeScript parser, from `.ts` and `.js` files at any depth: exported
 *    declarations (`const`, `let`, `var`, `function`, `class`, `enum`, `namespace`), export lists,
 *    default exports, and renamed or namespace re-exports. CommonJS `module.exports` and `exports.x`
 *    aren't read.
 * 3. Every route registered in the route files below is classified (door, create, fixed, or names
 *    no generation, with a reason), in the registration forms it can read; each door handler opens
 *    the door before it touches the job manager by id; chat start keeps its fixed answer.
 * 4. Every route file that reaches the job manager is one of those route files.
 *
 * Limit: a dependency passed in as a function (for example `getJobStatus`, wired into schedules) and
 * reused by a new caller is not a new read this check sees.
 *
 * The checker is run against edited sources first, to show it fails on the forms below.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const ALLOWLIST = require('../../../../test/generationReadAllowlist');

const ROOT = path.join(__dirname, '../../../../..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Files that are not shipped code: tests, mocks, builds, dependencies. */
const NOT_CODE =
  /(^|\/)(node_modules|dist|coverage|__tests__|__mocks__|__test-utils__|test|tests|specs?|e2e)(\/|$)|\.(spec|test)\.[jt]sx?$|\.d\.ts$/;
const SCANNED_ROOTS = ['api', 'packages/api/src'];

/** The job manager's own sources: their methods whose first parameter is an id are the vocabulary. */
const BY_ID_SOURCES = [
  'packages/api/src/stream/GenerationJobManager.ts',
  'packages/api/src/stream/interfaces/IJobStore.ts',
  'packages/api/src/stream/SteeringLifecycle.ts',
  'packages/api/src/stream/ApprovalLifecycle.ts',
];
const BY_ID_SIGNATURE =
  /^\s*(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*([A-Za-z_]\w*)\s*\??\s*\(\s*(streamId|conversationId|jobId|runId|id)\s*[:?,)]/gm;
/** Names a file gives the job manager, a job store or the event transport, by their types. */
const HANDLE_TYPE =
  /\b(?:this\.)?([A-Za-z_]\w*)\s*\??\s*:\s*(?:typeof\s+GenerationJobManager\b|[\w.<>, |]*\b(?:GenerationJobManagerClass|GenerationReader|OwnedGenerationControl|CodeEnvironmentGenerationDeps|IJobStore\w*|IEventTransport)\b)/g;
/** Names a file gives them by value: an alias, a property set to it, or a stream-services result. */
const HANDLE_VALUE = [
  /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:await\s+)?GenerationJobManager(?:\s*\.\s*getJobStore\s*\(\s*\))?\s*[;\n]/g,
  /\b([A-Za-z_]\w*)\s*:\s*GenerationJobManager\b\s*[,}\n]/g,
  /\{[^{}]*\b(eventTransport|jobStore)\b[^{}]*\}\s*=\s*(?:await\s+)?createStreamServices\s*\(/g,
];
const NOT_A_METHOD = ['constructor', 'if', 'for', 'while', 'switch', 'catch', 'function'];

/** Blanks comments, keeping line breaks and string contents, so a comment never hides a call. */
function stripComments(text) {
  let out = '';
  for (let i = 0, quote = null; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += text[++i] ?? '';
        continue;
      }
      if (c === quote) {
        quote = null;
      }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        i++;
      }
      out += '\n';
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      i++;
      out += '  ';
      continue;
    }
    out += c;
  }
  return out;
}

/** The by-id method names, read from the job manager's own sources. */
function byIdMethodNames(sources) {
  const names = new Set();
  for (const file of BY_ID_SOURCES) {
    for (const match of (sources[file] ?? '').matchAll(BY_ID_SIGNATURE)) {
      names.add(match[1]);
    }
  }
  for (const word of NOT_A_METHOD) {
    names.delete(word);
  }
  return names;
}

/** The patterns for one file: its handles on the job manager, with every by-id method name. */
function byIdPatterns(names, code) {
  const handles = new Set(['GenerationJobManager']);
  for (const match of code.matchAll(HANDLE_TYPE)) {
    handles.add(match[1]);
  }
  for (const pattern of HANDLE_VALUE) {
    for (const match of code.matchAll(pattern)) {
      handles.add(match[1]);
    }
  }
  const H = `(?:${[...handles].join('|')})`;
  const N = `(?:${[...names].join('|')})`;
  const PART = `(?:\\s*\\??\\.\\s*(?:steering|approvals|getJobStore\\s*\\(\\s*\\)))*`;
  return [
    new RegExp(`\\b${H}${PART}\\s*\\??\\.\\s*${N}\\s*(?:\\?\\.\\s*)?\\(`, 'g'),
    new RegExp(`\\b${H}${PART}\\s*(?:\\?\\.\\s*)?\\[`, 'g'),
    new RegExp(`\\bReflect\\s*\\.\\s*\\w+\\s*\\(\\s*${H}\\b`, 'g'),
    new RegExp(`\\{[^{}]*\\b${N}\\b[^{}]*\\}\\s*=\\s*(?:await\\s+)?${H}\\b`, 'g'),
    new RegExp(`\\b${N}\\s*\\.\\s*(?:call|apply|bind)\\s*\\(`, 'g'),
  ];
}

/**
 * The runtime names `packages/api/src/stream/` exports. Each takes no id from a caller (`none`, with
 * why), or is a by-id entry point (`byId`, with why) whose references outside the directory are
 * counted (`sites`), so a new caller fails until it is reviewed.
 */
const NO_ID = 'takes no generation id from a caller';
const STREAM_EXPORTS = {
  hasPersistableAbortContent: { none: `content filter; ${NO_ID}` },
  filterPersistableAbortContent: { none: `content filter; ${NO_ID}` },
  PENDING_ACTION_EXPIRED_CODE: { none: 'a constant' },
  PendingActionExpiredError: { none: 'an error class' },
  pausePersistenceActionId: { none: `derives a key from an action id; ${NO_ID}` },
  ApprovalLifecycle: {
    byId: 'reached through GenerationJobManager.approvals, which the vocabulary scans',
    sites: 0,
  },
  DEFAULT_CHECKPOINT_TTL_SECONDS: { none: 'a constant' },
  checkpointOwnerNamespacePrefix: { none: `derives a namespace from a user id; ${NO_ID}` },
  createCheckpointNamespace: { none: `derives a namespace from a user id; ${NO_ID}` },
  isCleanupSafeCheckpointNamespace: { none: `a namespace predicate; ${NO_ID}` },
  checkpointNamespaceBelongsToOwner: { none: `a namespace owner predicate; ${NO_ID}` },
  createStreamServices: {
    byId: 'builds a job store and event transport; the names a file gives its results are scanned as handles',
    sites: 2,
  },
  getGenerationElapsedMs: { none: `reads a job the caller already holds; ${NO_ID}` },
  TERMINAL_PUBLICATION_RECONNECT_ERROR: { none: 'a constant' },
  GENERATION_RECOVERY_FAILED_ERROR: { none: 'a constant' },
  GenerationJobManager: {
    byId: 'the job manager itself; every by-id method on it is scanned',
    sites: null,
  },
  GenerationJobManagerClass: {
    byId: "the job manager's class: its instances are typed GenerationJobManagerClass and scanned as handles",
    sites: 5,
  },
  InMemoryEventTransport: {
    byId: 'an event transport; its instances are typed IEventTransport and scanned as handles',
    sites: 2,
  },
  PARKED_STEERS_TTL_MS: { none: 'a constant' },
  InMemoryJobStore: {
    byId: 'a job store; its instances are typed IJobStore and scanned as handles',
    sites: 0,
  },
  RedisEventTransport: {
    byId: 'an event transport; its instances are typed IEventTransport and scanned as handles',
    sites: 2,
  },
  RedisJobStore: {
    byId: 'a job store; its instances are typed IJobStore and scanned as handles',
    sites: 0,
  },
  toWireRunSteps: { none: `a payload formatter; ${NO_ID}` },
  PAUSE_PERSISTENCE_TIMEOUT_MS: { none: 'a constant' },
  PAUSE_PERSISTENCE_TIMEOUT_ERROR: { none: 'a constant' },
  PROVIDER_DRAIN_TIMEOUT_MS: { none: 'a constant' },
  JobCreationSupersededError: { none: 'an error class' },
  GenerationOwnerMismatchError: { none: 'an error class' },
  JobPredecessorMismatchError: { none: 'an error class' },
  isPendingActionExpired: { none: `a predicate on an action the caller holds; ${NO_ID}` },
  isPendingActionStale: { none: `a predicate on an action the caller holds; ${NO_ID}` },
  STEER_QUEUE_MAX_DEPTH: { none: 'a constant' },
  STEER_ENQUEUE_NOT_RUNNING: { none: 'a constant' },
  STEER_ENQUEUE_QUEUE_FULL: { none: 'a constant' },
  STEER_ENQUEUE_RECEIPT_FULL: { none: 'a constant' },
  JobStatusTransitionDeadlineError: { none: 'an error class' },
  isStopConfirmed: { none: `a predicate on an abort result; ${NO_ID}` },
  GenerationPublicationFencedError: { none: 'an error class' },
  registerChunkPublicationCapability: {
    none: `registers a transport capability at startup; ${NO_ID}`,
  },
  emitChunkWithReceipt: { byId: 'emits a chunk to a stream id on a transport', sites: 0 },
  emitObservedChunk: {
    byId: "emits a chunk to a stream id on a transport: the subagent activity stream's own task",
    sites: 2,
  },
  MAX_COALESCED_EVENTS: { none: 'a constant' },
  MAX_COALESCED_BYTES: { none: 'a constant' },
  resolveCoalesceWindowMs: { none: `a timing setting; ${NO_ID}` },
  REDIS_EVENT_REORDER_TIMEOUT_MS: { none: 'a constant' },
  REDIS_ABORT_ACK_TIMEOUT_MS: { none: 'a constant' },
  REDIS_ABORT_TERMINAL_GRACE_MS: { none: 'a constant' },
  REDIS_REPLACEMENT_HANDOFF_MAX_WAIT_MS: { none: 'a constant' },
  JOB_STORE_V2_REQUIRED_METHODS: { none: 'a constant' },
  getMissingJobStoreV2Methods: { none: `a store capability probe; ${NO_ID}` },
  assertJobStoreV2: { none: `a store capability assertion; ${NO_ID}` },
  sanitizeJobMetadata: { none: `a metadata filter; ${NO_ID}` },
  waitForGenerationPersistence: {
    byId: "waits on a generation by id through a reader it is given: conversation delete and account deletion, on the caller's own owner-filtered jobs",
    sites: 4,
  },
  toPendingSteer: { none: `a steer formatter; ${NO_ID}` },
  synthesizeAppliedSteerEvents: { none: `builds events from content the caller holds; ${NO_ID}` },
  SteeringLifecycle: {
    byId: 'reached through GenerationJobManager.steering, which the vocabulary scans',
    sites: 0,
  },
  RecoveredSteerPayloadMismatchError: { none: 'an error class' },
  canonicalRecoveryFileIds: { none: `a file id formatter; ${NO_ID}` },
  buildRecoveredSteerPayload: { none: `builds a steer payload; ${NO_ID}` },
  isRecoveredSteerPayload: { none: `a payload predicate; ${NO_ID}` },
  recoveredSteerPayloadMatches: { none: `a payload comparison; ${NO_ID}` },
};
const STREAM_MODULE_FILE = /^packages\/api\/src\/stream\/.+\.[cm]?[jt]s$/;

/**
 * The runtime names a stream file exports, read with the TypeScript parser: exported declarations,
 * local export lists, default exports, and renamed or namespace re-exports. A plain re-export of a
 * name (`export { x } from './y'`, `export * from './y'`) is the source file's export, read there.
 */
function streamExportsOf(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const has = (node, kind) => node.modifiers?.some((modifier) => modifier.kind === kind) ?? false;
  const names = [];
  for (const statement of source.statements) {
    if (
      has(statement, ts.SyntaxKind.ExportKeyword) &&
      !has(statement, ts.SyntaxKind.DeclareKeyword)
    ) {
      if (has(statement, ts.SyntaxKind.DefaultKeyword)) {
        names.push('default');
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          names.push(declaration.name.getText(source));
        }
      } else if (
        ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement) ||
        ts.isImportEqualsDeclaration(statement)
      ) {
        if (statement.name) {
          names.push(statement.name.text);
        }
      }
    }
    if (ts.isExportAssignment(statement)) {
      names.push('default');
    }
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.exportClause) {
      if (ts.isNamespaceExport(statement.exportClause)) {
        names.push(statement.exportClause.name.text);
      } else {
        for (const element of statement.exportClause.elements) {
          if (
            !element.isTypeOnly &&
            (statement.moduleSpecifier == null || element.propertyName != null)
          ) {
            names.push(element.name.text);
          }
        }
      }
    }
  }
  return names;
}

const API_DOOR = /\bownedGenerationOrMissing\(/;
const PACKAGE_DOOR = /\b(getOwnedGeneration|abortOwnedGeneration)\(/;
/** A by-id touch of the job manager: a read, a subscription, a stop, a steering or approval call. */
const DIRECT_TOUCH =
  /\b(GenerationJobManager|generations)\s*\.\s*(getJob|getResumeState|subscribe|subscribeWithResume|abortJob|getJobStore|updateMetadata|expireApproval|steering\s*\.\s*\w+|approvals\s*\.\s*\w+)\s*\(/;
/** A read of the generation itself inside a door handler. */
const DIRECT_READ =
  /\b(GenerationJobManager|generations)\s*\.\s*(getJob|getJobStore\(\)\s*\??\.\s*getJob)\s*\(|\{[^}]*\bgetJob\b[^}]*\}\s*=\s*GenerationJobManager/;

/** Files whose route registrations must all be classified. */
const ROUTE_FILES = [
  'api/server/routes/agents/index.js',
  'api/server/routes/agents/chat.js',
  'api/server/routes/assistants/chatV1.js',
  'api/server/routes/assistants/chatV2.js',
  'api/server/routes/code-environments.js',
  'api/server/routes/convos.js',
];

const CONVOS = 'api/server/routes/convos.js';
const OWN_CONVOS = "the caller's own saved conversations, read by user id; no generation is read";

const NO_JOB_REGISTRY = 'the code-environment registry; no generation is read';

/**
 * Every route registered in ROUTE_FILES, by `file METHOD path`. `door` entries name the handler the
 * door must open; `create` is chat start; `none` gives why the route names no existing generation.
 */
const ROUTES = {
  'api/server/routes/agents/index.js GET /chat/stream/:streamId': { door: 'agents-stream' },
  'api/server/routes/agents/index.js GET /chat/status/:conversationId': { door: 'agents-status' },
  'api/server/routes/agents/index.js POST /chat/abort': { door: 'agents-abort' },
  'api/server/routes/agents/index.js POST /chat/steer': { door: 'steer' },
  'api/server/routes/agents/index.js POST /chat/steer/deliver': { door: 'steer' },
  'api/server/routes/agents/index.js POST /chat/steer/cancel': { door: 'steer-cancel' },
  'api/server/routes/agents/index.js POST /chat/steer/arm': { door: 'steer-arm' },
  'api/server/routes/agents/index.js GET /chat/active': {
    none: "lists the caller's own active ids by the caller's user id; names no id",
  },
  'api/server/routes/agents/index.js POST /chat/queued-turns': {
    none: 'a conversation queue; no generation job is read',
  },
  'api/server/routes/agents/index.js GET /chat/queued-turns': {
    none: 'a conversation queue; no generation job is read',
  },
  'api/server/routes/agents/index.js DELETE /chat/queued-turns/:queuedTurnId': {
    none: 'a conversation queue; no generation job is read',
  },
  'api/server/routes/agents/chat.js POST /resume': { door: ['resume-context', 'resume'] },
  'api/server/routes/agents/chat.js POST /': { create: 'chat-start' },
  'api/server/routes/agents/chat.js POST /:endpoint': { create: 'chat-start' },
  'api/server/routes/assistants/chatV1.js POST /abort': { door: 'assistants-abort' },
  'api/server/routes/assistants/chatV2.js POST /abort': { door: 'assistants-abort' },
  'api/server/routes/assistants/chatV1.js POST /': {
    none: 'assistants chat runs on the assistants API, with no generation job',
  },
  'api/server/routes/assistants/chatV2.js POST /': {
    none: 'assistants chat runs on the assistants API, with no generation job',
  },
  'api/server/routes/code-environments.js GET /': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js POST /pairings': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js POST /': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js GET /:environmentId/status': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js PATCH /:environmentId/settings': {
    none: NO_JOB_REGISTRY,
  },
  'api/server/routes/code-environments.js DELETE /:environmentId': { none: NO_JOB_REGISTRY },
  'api/server/routes/code-environments.js PATCH /conversations/:conversationId/decision': {
    door: 'code-move',
  },
  [`${CONVOS} GET /`]: { none: OWN_CONVOS },
  /** A subagent task id is a generation id: both gate on the caller's own threads first. */
  [`${CONVOS} GET /:parentConversationId/subagents/:threadId/tasks/:taskId/activity`]: {
    fixed: 'subagent-activity',
  },
  [`${CONVOS} POST /:parentConversationId/subagents/:threadId/control`]: {
    fixed: 'subagent-control',
  },
  [`${CONVOS} GET /:parentConversationId/subagents`]: { none: OWN_CONVOS },
  [`${CONVOS} GET /:parentConversationId/subagents/:threadId`]: { none: OWN_CONVOS },
  [`${CONVOS} GET /:conversationId`]: { none: OWN_CONVOS },
  [`${CONVOS} GET /gen_title/:conversationId`]: {
    none: 'a title cache keyed by the caller; no generation is read',
  },
  [`${CONVOS} DELETE /`]: { fixed: 'conversation-delete' },
  [`${CONVOS} DELETE /all`]: { fixed: 'conversation-delete' },
  [`${CONVOS} POST /archive`]: { none: OWN_CONVOS },
  [`${CONVOS} POST /archive/all`]: { none: OWN_CONVOS },
  [`${CONVOS} POST /pin`]: { none: OWN_CONVOS },
  [`${CONVOS} POST /update`]: { none: OWN_CONVOS },
  [`${CONVOS} POST /import`]: { none: OWN_CONVOS },
  [`${CONVOS} POST /fork`]: { none: OWN_CONVOS },
  [`${CONVOS} POST /duplicate`]: { none: OWN_CONVOS },
};

/**
 * Where each door opens: the handler's source, from `start` to the next top-level declaration.
 * `reReadsAfterDoor` marks a handler whose later reads are the owner's own run, epoch-fenced,
 * after the door has let it through (each such read is also on the allowlist).
 */
const HANDLERS = {
  'agents-stream': {
    file: 'api/server/routes/agents/index.js',
    start: "router.get('/chat/stream/:streamId'",
  },
  'agents-status': {
    file: 'api/server/routes/agents/index.js',
    start: "router.get('/chat/status/:conversationId'",
  },
  'agents-abort': { file: 'api/server/routes/agents/index.js', start: "router.post('/chat/abort'" },
  steer: {
    file: 'packages/api/src/agents/steering/request.ts',
    start: 'async function handleSteerRequestInternal(',
    door: PACKAGE_DOOR,
  },
  'steer-cancel': {
    file: 'packages/api/src/agents/steering/request.ts',
    start: 'async function handleSteerCancelInternal(',
    door: PACKAGE_DOOR,
  },
  'steer-arm': {
    file: 'packages/api/src/agents/steering/request.ts',
    start: 'async function handleSteerArmInternal(',
    door: PACKAGE_DOOR,
  },
  'resume-context': {
    file: 'api/server/routes/agents/chat.js',
    start: 'const restoreResumeContext = async',
  },
  resume: {
    file: 'api/server/controllers/agents/resume.js',
    start: 'const ResumeAgentController = async',
    reReadsAfterDoor: true,
  },
  'assistants-abort': {
    file: 'api/server/middleware/abortMiddleware.js',
    start: 'async function abortMessage(',
    door: PACKAGE_DOOR,
  },
  'code-move': {
    file: 'packages/api/src/code/http.ts',
    start: 'async function moveConversationDecision(',
    door: PACKAGE_DOOR,
  },
  /** Not a route file: the messages routes read a generation only through this middleware. */
  messages: {
    file: 'api/server/middleware/messageValidation.js',
    start: 'module.exports = createMessageRequestMiddleware(',
  },
};

/** Chat start's fixed answer for an id it can't start on, and conversation delete's owner filter. */
const FIXED = {
  'chat-start': {
    file: 'api/server/controllers/agents/request.js',
    must: [
      /error\?\.code === 'GENERATION_OWNER_MISMATCH'\) \{[\s\S]{0,600}?await refuseConvoAccess\(req, res\);/,
    ],
  },
  'conversation-delete': {
    file: 'api/server/routes/convos.js',
    must: [/job == null \|\| job\.metadata\?\.userId !== userId/, /jobTenantId !== tenantId/],
  },
  /** The activity stream subscribes only after the caller's own threads and the task lease match. */
  'subagent-activity': {
    file: 'packages/api/src/agents/subagentActivity.ts',
    must: [
      /getSubagentThreadForParent\([\s\S]*?lease\?\.taskId === taskId[\s\S]*?if \(!authorized\) \{\s*notFound\(res\);[\s\S]*?stream\.subscribe\(threadId, taskId/,
    ],
  },
  /** Control reads the task message user-scoped, after the caller's own threads, before the control. */
  'subagent-control': {
    file: 'packages/api/src/agents/control.ts',
    must: [
      /getSubagentThreadForParent\([\s\S]*?parentConversationId !== parentConversationId[\s\S]*?messageId: `\$\{body\.taskId\}:user`[\s\S]*?deps\.store\.controlTask\(scopeId, body\.taskId/,
    ],
  },
};

/** A route file reaches the job manager when it names it or hands it to a handler factory. */
const REACHES_JOB_MANAGER = /\bGenerationJobManager\b|\bgenerations\s*:\s*GenerationJobManager\b/;

/** The scan of one source text for one vocabulary, kept so repeated checks of a file are quick. */
const scanned = new Map();

/** Every by-id call in a file, keyed by the trimmed source line where it starts, with its count. */
function readsIn(text, names) {
  const key = `${[...names].join(',')}\u0000${text}`;
  if (!scanned.has(key)) {
    scanned.set(key, scanReads(text, names));
  }
  return scanned.get(key);
}

function scanReads(text, names) {
  const code = stripComments(text);
  const lines = text.split('\n');
  const starts = [0];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '\n') {
      starts.push(i + 1);
    }
  }
  const lineOf = (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return lo;
  };
  const hit = new Set();
  for (const pattern of byIdPatterns(names, code)) {
    for (const match of code.matchAll(pattern)) {
      hit.add(lineOf(match.index));
    }
  }
  const reads = new Map();
  for (const n of hit) {
    const key = lines[n].trim();
    reads.set(key, (reads.get(key) ?? 0) + 1);
  }
  return reads;
}

/** The source of one handler: from its start to the next top-level declaration. */
function sliceHandler(text, start) {
  const from = text.indexOf(start);
  if (from < 0) {
    return null;
  }
  const rest = text.slice(from + start.length);
  const end = rest.search(/\n(router\.|export |async function |function |const [A-Za-z]+ = )/);
  return start + (end < 0 ? rest : rest.slice(0, end));
}

/** Every route a file registers, in the forms it can read; any other form is reported as such. */
function routesIn(file, text) {
  const found = [];
  const pattern = /\brouter\s*\.\s*(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]+)\2/g;
  let match;
  while ((match = pattern.exec(text)) != null) {
    found.push(`${file} ${match[1].toUpperCase()} ${match[3]}`);
  }
  if (/\brouter\s*\.\s*route\s*\(/.test(text)) {
    found.push(`${file} router.route() (unsupported registration form)`);
  }
  const registrations = (text.match(/\brouter\s*\.\s*(get|post|put|patch|delete|all)\s*\(/g) ?? [])
    .length;
  const named = found.filter((route) => !route.endsWith('(unsupported registration form)')).length;
  if (registrations !== named) {
    found.push(`${file} a registration without a literal path (unsupported registration form)`);
  }
  return found;
}

/** Returns every rule the sources break; an empty list means the door holds. */
function checkDoor(sources, allowlist = ALLOWLIST) {
  const problems = [];

  /** 1. Every by-id call is behind the door or listed. */
  const names = byIdMethodNames(sources);
  const listedDirs = allowlist.filter((entry) => entry.dir != null).map((entry) => entry.dir);
  const listed = new Map();
  for (const entry of allowlist.filter((item) => item.file != null)) {
    if (typeof entry.reason !== 'string' || entry.reason.length < 20) {
      problems.push(`allowlist entry for ${entry.file} has no reason`);
    }
    const reads = listed.get(entry.file) ?? new Map();
    for (const [line, count] of Object.entries(entry.reads)) {
      reads.set(line, (reads.get(line) ?? 0) + count);
    }
    listed.set(entry.file, reads);
  }
  for (const [file, text] of Object.entries(sources)) {
    if (NOT_CODE.test(file) || listedDirs.some((dir) => file.startsWith(dir))) {
      continue;
    }
    const found = readsIn(text, names);
    const allowed = listed.get(file) ?? new Map();
    for (const [line, count] of found) {
      const allowedCount = allowed.get(line) ?? 0;
      if (count > allowedCount) {
        problems.push(`unlisted generation call in ${file}: ${line}`);
      }
    }
    for (const [line, count] of allowed) {
      if ((found.get(line) ?? 0) < count) {
        problems.push(`allowlist entry no longer matches ${file}: ${line}`);
      }
    }
  }
  for (const file of listed.keys()) {
    if (sources[file] == null) {
      problems.push(`allowlist names a file that is not scanned: ${file}`);
    }
  }

  /** 2. Every runtime export of the stream module is classified; by-id ones keep their callers. */
  const exported = new Set();
  for (const [file, text] of Object.entries(sources)) {
    if (!STREAM_MODULE_FILE.test(file) || NOT_CODE.test(file)) {
      continue;
    }
    for (const name of streamExportsOf(file, text)) {
      exported.add(name);
    }
  }
  for (const name of exported) {
    if (STREAM_EXPORTS[name] == null) {
      problems.push(`unclassified stream export: ${name}`);
    }
  }
  for (const [name, entry] of Object.entries(STREAM_EXPORTS)) {
    if (!exported.has(name)) {
      problems.push(`classified stream export no longer exported: ${name}`);
      continue;
    }
    if (entry.byId == null || entry.sites == null) {
      continue;
    }
    const reference = new RegExp(`\\b${name}\\b`, 'g');
    let sites = 0;
    for (const [file, text] of Object.entries(sources)) {
      if (NOT_CODE.test(file) || file.startsWith('packages/api/src/stream/')) {
        continue;
      }
      sites += (stripComments(text).match(reference) ?? []).length;
    }
    if (sites !== entry.sites) {
      problems.push(
        `stream export ${name} has ${sites} references outside stream/, not ${entry.sites}`,
      );
    }
  }

  /** 3. Every route is classified; every door opens first; chat start keeps its answer. */
  const registered = ROUTE_FILES.flatMap((file) => routesIn(file, sources[file] ?? ''));
  for (const route of registered) {
    if (ROUTES[route] == null) {
      problems.push(`unclassified route: ${route}`);
    }
  }
  for (const route of Object.keys(ROUTES)) {
    if (!registered.includes(route)) {
      problems.push(`classified route no longer registered: ${route}`);
    }
  }
  const doors = new Set(
    Object.values(ROUTES)
      .flatMap((entry) => (entry.door == null ? [] : [].concat(entry.door)))
      .concat('messages'),
  );
  for (const name of doors) {
    const handler = HANDLERS[name];
    const body = handler && sliceHandler(sources[handler.file] ?? '', handler.start);
    if (!body) {
      problems.push(`${name}: handler not found`);
      continue;
    }
    const door = (handler.door ?? API_DOOR).exec(body);
    const touch = DIRECT_TOUCH.exec(body);
    if (!door) {
      problems.push(`${name}: never opens the door`);
      continue;
    }
    if (touch && touch.index < door.index) {
      problems.push(`${name}: touches the job manager by id before the door (${touch[0]})`);
    }
    if (!handler.reReadsAfterDoor && DIRECT_READ.test(body)) {
      problems.push(`${name}: reads a generation without the door`);
    }
  }
  const fixedRules = new Set(
    Object.values(ROUTES).flatMap((entry) => [entry.create, entry.fixed].filter(Boolean)),
  );
  for (const name of fixedRules) {
    const rule = FIXED[name];
    for (const must of rule.must) {
      if (!must.test(sources[rule.file] ?? '')) {
        problems.push(`${name}: fixed answer missing (${must})`);
      }
    }
  }

  /** 4. Every route file that reaches the job manager is a classified route file. */
  for (const [file, text] of Object.entries(sources)) {
    if (!file.startsWith('api/server/routes/') || NOT_CODE.test(file)) {
      continue;
    }
    if (REACHES_JOB_MANAGER.test(text) && !ROUTE_FILES.includes(file)) {
      problems.push(`route file reaches the job manager but is not classified: ${file}`);
    }
  }
  return problems;
}

function codeFiles(dir, out = []) {
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (NOT_CODE.test(rel)) {
      continue;
    }
    if (entry.isDirectory()) {
      codeFiles(rel, out);
    } else if (/\.(js|ts|mjs|cjs)$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

const realSources = () => {
  const files = new Set([
    ...SCANNED_ROOTS.flatMap((dir) => codeFiles(dir)),
    ...ROUTE_FILES,
    ...Object.values(HANDLERS).map((handler) => handler.file),
    ...Object.values(FIXED).map((rule) => rule.file),
  ]);
  return Object.fromEntries([...files].map((file) => [file, read(file)]));
};

describe('the generation door (static)', () => {
  const base = realSources();

  it('holds across api/ and packages/api/src', () => {
    expect(checkDoor(base)).toEqual([]);
  });

  it('scans the whole tree, including the stores and the door', () => {
    const files = Object.keys(base);
    expect(files.length).toBeGreaterThan(500);
    expect(files).toEqual(
      expect.arrayContaining([
        'packages/api/src/stream/GenerationJobManager.ts',
        'packages/api/src/code/http.ts',
        'api/server/services/Agents/triggers.js',
      ]),
    );
  });

  describe('the checker fails', () => {
    const IDX = 'api/server/routes/agents/index.js';
    const peek =
      'async (req, res) => {\n  const job = await GenerationJobManager.getJob(req.params.streamId);\n  res.json({ exists: job != null });\n});\n';
    const expectProblem = (sources, pattern) =>
      expect(checkDoor(sources)).toEqual(expect.arrayContaining([expect.stringMatching(pattern)]));
    const edited = (file, edit) => {
      const broken = edit(base[file]);
      expect(broken).not.toBe(base[file]);
      return { ...base, [file]: broken };
    };

    it.each([
      [
        'router.get',
        (t) => `${t}\nrouter.get('/chat/peek/:streamId', ${peek}`,
        /unclassified route: .* GET \/chat\/peek/,
      ],
      [
        'router.route().get',
        (t) => `${t}\nrouter.route('/chat/peek/:streamId').get(${peek}`,
        /router\.route\(\) \(unsupported registration form\)/,
      ],
      [
        'a double-quoted path',
        (t) => `${t}\nrouter.get("/chat/peek/:streamId", ${peek}`,
        /unclassified route: .* GET \/chat\/peek/,
      ],
      [
        'a template path',
        (t) => `${t}\nrouter.get(\`/chat/peek/:streamId\`, ${peek}`,
        /unclassified route: .* GET \/chat\/peek/,
      ],
      [
        'router.all',
        (t) => `${t}\nrouter.all('/chat/peek/:streamId', ${peek}`,
        /unclassified route: .* ALL \/chat\/peek/,
      ],
      [
        'a path held in a variable',
        (t) => `${t}\nconst PEEK = '/chat/peek/:streamId';\nrouter.get(PEEK, ${peek}`,
        /a registration without a literal path/,
      ],
    ])('on a new route registered with %s', (_form, edit, pattern) => {
      const sources = edited(IDX, edit);
      expectProblem(sources, pattern);
      expectProblem(sources, /^unlisted generation call in api\/server\/routes\/agents\/index\.js/);
    });

    it('on a re-read through getJobStore().getJob after the door', () => {
      expectProblem(
        edited(IDX, (t) =>
          t.replace(
            '  const job = await ownedGenerationOrMissing(req, streamId);',
            '  const job = await ownedGenerationOrMissing(req, streamId);\n  const raw = await GenerationJobManager.getJobStore().getJob(streamId);\n  if (raw && !job) return res.status(403).end();',
          ),
        ),
        /^unlisted generation call in .*index\.js: const raw = await GenerationJobManager\.getJobStore\(\)\.getJob/,
      );
    });

    it('on a re-read through a destructured getJob after the door', () => {
      const sources = edited(IDX, (t) =>
        t.replace(
          '  const job = await ownedGenerationOrMissing(req, streamId);',
          '  const job = await ownedGenerationOrMissing(req, streamId);\n  const { getJob } = GenerationJobManager;\n  if ((await getJob.call(GenerationJobManager, streamId)) && !job) return res.status(403).end();',
        ),
      );
      expectProblem(
        sources,
        /^unlisted generation call in .*index\.js: const \{ getJob \} = GenerationJobManager;/,
      );
      expectProblem(sources, /^unlisted generation call in .*index\.js: if \(\(await getJob\.call/);
    });

    it('on a direct read in a helper outside any handler (the jobless status answer)', () => {
      expectProblem(
        edited(IDX, (t) =>
          t.replace(
            'async function sendJoblessStatus(req, res, conversationId) {',
            'async function sendJoblessStatus(req, res, conversationId) {\n  if (await GenerationJobManager.getJob(conversationId)) return res.status(403).end();',
          ),
        ),
        /^unlisted generation call in .*index\.js: if \(await GenerationJobManager\.getJob\(conversationId\)\)/,
      );
    });

    it('on a read in a file no route list names (a new service)', () => {
      const file = 'api/server/services/Peek/peek.js';
      expectProblem(
        { ...base, [file]: 'module.exports = (id) => GenerationJobManager.getJob(id);\n' },
        /^unlisted generation call in api\/server\/services\/Peek\/peek\.js/,
      );
    });

    it('on a route file that reaches the job manager outside the route lists', () => {
      const file = 'api/server/routes/peek.js';
      expectProblem(
        {
          ...base,
          [file]:
            "const { GenerationJobManager, createPeekHandlers } = require('@librechat/api');\nconst handlers = createPeekHandlers({ generations: GenerationJobManager });\n",
        },
        /^route file reaches the job manager but is not classified: api\/server\/routes\/peek\.js/,
      );
    });

    it('when a steering handler skips the door', () => {
      expectProblem(
        edited('packages/api/src/agents/steering/request.ts', (t) =>
          t.replace(
            /(async function handleSteerArmInternal\([\s\S]*?)await getOwnedGeneration\(streamId, user, GenerationJobManager\)/,
            '$1await GenerationJobManager.getJob(streamId)',
          ),
        ),
        /^steer-arm: never opens the door/,
      );
    });

    it('when the code-environment move reads the generation directly', () => {
      expectProblem(
        edited('packages/api/src/code/http.ts', (t) =>
          t.replace(
            'getOwnedGeneration(conversationId, { id: userId, tenantId }, generations),',
            'generations.getJob(conversationId),',
          ),
        ),
        /^code-move: never opens the door|^unlisted generation call in packages\/api\/src\/code\/http\.ts/,
      );
    });

    it("when chat start passes the store's owner refusal through", () => {
      expectProblem(
        edited('api/server/controllers/agents/request.js', (t) =>
          t.replace('await refuseConvoAccess(req, res);', 'throw error;'),
        ),
        /^chat-start: fixed answer missing/,
      );
    });

    it('when an allowlisted read is added again, or an entry goes stale', () => {
      const file = 'api/server/services/Agents/triggers.js';
      expectProblem(
        edited(file, (t) => `${t}\nconst extra = (id) => GenerationJobManager.getJob(id);\n`),
        /^unlisted generation call in api\/server\/services\/Agents\/triggers\.js/,
      );
      expectProblem(
        edited(file, (t) =>
          t.replace(
            'getGenerationJob: (conversationId) => GenerationJobManager.getJob(conversationId),',
            'getGenerationJob: () => null,',
          ),
        ),
        /^allowlist entry no longer matches api\/server\/services\/Agents\/triggers\.js/,
      );
    });

    it('when an allowlist entry has no reason', () => {
      const [first, ...rest] = ALLOWLIST.filter((entry) => entry.file != null);
      expect(
        checkDoor(base, [
          ...ALLOWLIST.filter((e) => e.dir != null),
          { ...first, reason: '' },
          ...rest,
        ]),
      ).toEqual([`allowlist entry for ${first.file} has no reason`]);
    });
  });

  /** The forms a vocabulary of a few method names missed: each must now fail the check. */
  describe('the checker fails on each by-id form', () => {
    const expectProblem = (sources, pattern) =>
      expect(checkDoor(sources)).toEqual(expect.arrayContaining([expect.stringMatching(pattern)]));
    const SVC = 'api/server/services/Peek/peek.js';
    const svc = (body) => ({
      ...base,
      [SVC]: `const { GenerationJobManager } = require('@librechat/api');\n${body}\n`,
    });
    const CONVOS_FILE = 'api/server/routes/convos.js';
    const MESSAGES_FILE = 'api/server/routes/messages.js';
    const forms = {
      'hasJob (existence)': svc('module.exports = (id) => GenerationJobManager.hasJob(id);'),
      getJobStatus: svc('module.exports = (id) => GenerationJobManager.getJobStatus(id);'),
      'getStreamInfo (content)': svc(
        'module.exports = (id) => GenerationJobManager.getStreamInfo(id);',
      ),
      wasSyncSent: svc('module.exports = (id) => GenerationJobManager.wasSyncSent(id);'),
      'steering.getReceipt': svc(
        'module.exports = (id, c) => GenerationJobManager.steering.getReceipt(id, c);',
      ),
      'getJobStore().hasJob': svc(
        'module.exports = (id) => GenerationJobManager.getJobStore().hasJob(id);',
      ),
      'getJobStore().getSteerReceipt': svc(
        'module.exports = (id, c) => GenerationJobManager.getJobStore().getSteerReceipt(id, c);',
      ),
      'updateMetadata (act)': svc(
        'module.exports = (id) => GenerationJobManager.updateMetadata(id, { x: 1 });',
      ),
      'completeJob (act)': svc('module.exports = (id) => GenerationJobManager.completeJob(id);'),
      'emitError (act)': svc("module.exports = (id) => GenerationJobManager.emitError(id, 'x');"),
      'getJobStore().deleteJob (act)': svc(
        'module.exports = (id) => GenerationJobManager.getJobStore().deleteJob(id);',
      ),
      'requestPreempt (act)': svc(
        'module.exports = (id) => GenerationJobManager.requestPreempt(id);',
      ),
      'steering.cancel (act)': svc(
        "module.exports = (id) => GenerationJobManager.steering.cancel(id, 's');",
      ),
      'optional call getJob?.()': svc(
        'module.exports = (id) => GenerationJobManager.getJob?.(id);',
      ),
      'store bracket access': svc(
        "module.exports = (id) => GenerationJobManager.getJobStore()['getJob'](id);",
      ),
      'other receiver bracket': svc(
        "const m = GenerationJobManager;\nmodule.exports = (id) => m['getJob'](id);",
      ),
      'Reflect.apply': svc(
        'module.exports = (id) => Reflect.apply(GenerationJobManager.getJob, GenerationJobManager, [id]);',
      ),
      'Reflect.get': svc(
        "module.exports = (id) => Reflect.get(GenerationJobManager, 'getJob').call(GenerationJobManager, id);",
      ),
      'newline before paren': svc('module.exports = (id) => GenerationJobManager.getJob\n  (id);'),
      'multi-line destructure': svc(
        'const {\n  getJob,\n} = GenerationJobManager;\nmodule.exports = (id) => getJob.call(GenerationJobManager, id);',
      ),
      'block comment prefix': svc(
        'module.exports = async (id) => {\n  /* peek */ const job = await GenerationJobManager.getJob(id);\n  return job != null;\n};',
      ),
      'leading * continuation': svc(
        'module.exports = async (id, n) => n\n  * (await GenerationJobManager.getJob(id)).createdAt;',
      ),
      'event transport subscribe': svc(
        "const { createStreamServices } = require('@librechat/api');\nconst { eventTransport } = createStreamServices();\nmodule.exports = (id, on) => eventTransport.subscribe(id, { onChunk: on });",
      ),
      'route in convos.js with hasJob': {
        ...base,
        [CONVOS_FILE]: `${base[CONVOS_FILE]}\nrouter.get('/:conversationId/live', async (req, res) => res.json({ live: await GenerationJobManager.hasJob(req.params.conversationId) }));\n`,
      },
      'route in convos.js with getStreamInfo': {
        ...base,
        [CONVOS_FILE]: `${base[CONVOS_FILE]}\nrouter.get('/:conversationId/live', async (req, res) => res.json(await GenerationJobManager.getStreamInfo(req.params.conversationId)));\n`,
      },
      'route in messages.js through a service': {
        ...base,
        [SVC]:
          "const { GenerationJobManager } = require('@librechat/api');\nmodule.exports = (id) => GenerationJobManager.getStreamInfo(id);\n",
        [MESSAGES_FILE]: `${base[MESSAGES_FILE]}\nrouter.get('/:conversationId/peek', async (req, res) => res.json(await require('~/server/services/Peek/peek')(req.params.conversationId)));\n`,
      },
      'new wrapper inside the stream/ directory': {
        ...base,
        'packages/api/src/stream/peek.ts':
          "import { GenerationJobManager } from './GenerationJobManager';\nexport const peekGeneration = (id: string) => GenerationJobManager.getJob(id);\n",
        [SVC]:
          "const { peekGeneration } = require('@librechat/api');\nmodule.exports = (id) => peekGeneration(id);\n",
      },
    };

    it('covers the 27 forms', () => {
      expect(Object.keys(forms)).toHaveLength(27);
    });

    it.each(Object.keys(forms))('%s', (name) => {
      expect(checkDoor(forms[name])).not.toEqual([]);
    });

    it('a new caller of a counted stream export', () => {
      expectProblem(
        svc(
          "const { waitForGenerationPersistence } = require('@librechat/api');\nmodule.exports = (id, at, read) => waitForGenerationPersistence(id, at, read);",
        ),
        /^stream export waitForGenerationPersistence has 6 references outside stream\/, not 4/,
      );
    });

    it('a new convos route that reads a generation, unclassified', () => {
      const sources = {
        ...base,
        [CONVOS_FILE]: `${base[CONVOS_FILE]}\nrouter.get('/:conversationId/live', async (req, res) => res.json({ live: await GenerationJobManager.hasJob(req.params.conversationId) }));\n`,
      };
      expectProblem(
        sources,
        /^unclassified route: api\/server\/routes\/convos\.js GET \/:conversationId\/live/,
      );
      expectProblem(sources, /^unlisted generation call in api\/server\/routes\/convos\.js/);
    });

    it('a new stream export, until it is classified', () => {
      expectProblem(
        forms['new wrapper inside the stream/ directory'],
        /^unclassified stream export: peekGeneration/,
      );
    });
  });

  /** The stream module's exports, in every form the parser reads: each new one fails until classified. */
  describe('the checker fails on a stream export it has not classified', () => {
    const GJM = "import { GenerationJobManager } from './GenerationJobManager';\n";
    const ELAPSED = 'packages/api/src/stream/elapsed.ts';
    const INDEX = 'packages/api/src/stream/index.ts';
    const exportProblems = (extra) =>
      checkDoor({ ...base, ...extra }).filter((problem) => /stream export/.test(problem));

    it.each([
      [
        'export default function',
        {
          'packages/api/src/stream/peek2.ts': `${GJM}export default function (id: string) { return GenerationJobManager.getJob(id); }\n`,
        },
        'default',
      ],
      [
        'a local export list, export { x }',
        {
          'packages/api/src/stream/peek3.ts': `${GJM}const peekGen = (id: string) => GenerationJobManager.getJob(id);\nexport { peekGen };\n`,
        },
        'peekGen',
      ],
      [
        'export var',
        {
          'packages/api/src/stream/peek4.ts': `${GJM}export var peekVar = (id: string) => GenerationJobManager.getJob(id);\n`,
        },
        'peekVar',
      ],
      [
        'a file three levels deep',
        {
          'packages/api/src/stream/internal/deep/peek5.ts':
            "import { GenerationJobManager } from '../../GenerationJobManager';\nexport const peekDeep = (id: string) => GenerationJobManager.getJob(id);\n",
        },
        'peekDeep',
      ],
      [
        'a .js file',
        {
          'packages/api/src/stream/peek6.js':
            "const { GenerationJobManager } = require('./GenerationJobManager');\nexport const peekJs = (id) => GenerationJobManager.getJob(id);\n",
        },
        'peekJs',
      ],
      [
        'a renamed re-export, export { x as y } from',
        {
          [INDEX]: `${base[INDEX]}\nexport { GenerationJobManager as Jobs } from './GenerationJobManager';\n`,
        },
        'Jobs',
      ],
      [
        'export const, added to an existing file',
        { [ELAPSED]: `${base[ELAPSED]}\nexport const peekAt = 1;\n` },
        'peekAt',
      ],
    ])('%s', (_form, extra, name) => {
      expect(exportProblems(extra)).toEqual([`unclassified stream export: ${name}`]);
    });

    it('an export removed, or renamed', () => {
      expect(
        exportProblems({
          [ELAPSED]: base[ELAPSED].replace(
            /^export (const|function) getGenerationElapsedMs/m,
            '$1 getGenerationElapsedMs',
          ),
        }),
      ).toEqual(['classified stream export no longer exported: getGenerationElapsedMs']);
      expect(
        exportProblems({
          [ELAPSED]: base[ELAPSED].replace(/\bgetGenerationElapsedMs\b/g, 'getElapsed'),
        }),
      ).toEqual([
        'unclassified stream export: getElapsed',
        'classified stream export no longer exported: getGenerationElapsedMs',
      ]);
    });

    it('pins the class the job manager exports in list form', () => {
      expect(STREAM_EXPORTS.GenerationJobManagerClass).toEqual(
        expect.objectContaining({ sites: 5 }),
      );
      expect(Object.keys(STREAM_EXPORTS)).toHaveLength(61);
    });
  });
});
