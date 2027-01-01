/**
 * MindStone Console: server-side proxy to the MindStone-Agent gateway's admin
 * API (MindStone-Agent #38, P2). The browser calls /api/mindstone/admin/*; this
 * route checks the LibreChat session and capabilities, then calls the gateway
 * with the service token and the separate admin credential (neither ever
 * reaches the browser) and the signed-in user's id, with role "admin". The
 * browser passes an If-Match etag as ?ifMatch=, since the Console's request
 * helper can't set headers.
 *
 * Capabilities: like LibreChat's other admin routers, access:admin alone isn't
 * enough. Reading the gateway config needs read:configs; changing it needs
 * manage:configs; both platform-level, since there is one gateway for every
 * tenant.
 *
 * Role (#391, C-1): every route here also needs the Admin role. The gateway is
 * told role "admin", so a custom role an Admin gave access:admin to must not
 * reach it; both the capabilities and the role must pass.
 */
const express = require('express');
const mongoSanitize = require('express-mongo-sanitize');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { requireMindStoneAdmin } = require('~/server/services/MindStone/admin');
const { requireMayDecideApprovals } = require('~/server/services/MindStone/approvalDeciders');
const {
  gatewayBase,
  gatewayRequest,
  identityRefusal,
} = require('~/server/services/MindStone/gateway');
const {
  agentWriteChangesNames,
  localProviderKeySourceProblem,
  storedSecretOwnerProblem,
} = require('@librechat/api');
const {
  MARK_INVALID,
  conversationRefusal,
  markBody,
} = require('~/server/services/MindStone/memoryMarks');
const { clearNamesCache } = require('./mindstoneModelNames');
const { HOST_ONLY_KEYS } = require('./hostOnlyKeys');

const router = express.Router();

const requireRead = requireCapability(SystemCapabilities.READ_CONFIGS, { platformOnly: true });
const requireManage = requireCapability(SystemCapabilities.MANAGE_CONFIGS, { platformOnly: true });
/**
 * MindStone-Agent #786: deciding an approval (any POST under approvals/) also needs mayDecideApprovals,
 * the one function the Teams Admin list uses too (services/MindStone/approvalDeciders.js), so a Teams card
 * decides for exactly the people this route does.
 */
const requireApprovalDecider = requireMayDecideApprovals({
  ok: false,
  error: 'Deciding approvals is for Admins who can manage the configuration.',
});
function requireDeciderForDecisions(req, res, next) {
  const segments = req.params.path;
  const path = Array.isArray(segments) ? segments.join('/') : (segments ?? '');
  if (req.method === 'POST' && path.startsWith('approvals/')) {
    return requireApprovalDecider(req, res, next);
  }
  next();
}

router.use(
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  // The gateway is told "admin" below: only an Admin by role reaches it (#391).
  requireMindStoneAdmin({ ok: false, error: 'The MindStone admin pages are for Admins.' }),
);

/** A learned memory's id, as the gateway checks it: e.g. 20261205T140233123Z-1a2b3c4d. */
const LEARNED_ID = /^\d{8}T\d{9}Z-[0-9a-f]{8}$/;
const LEARNED_UNDO_PATH = /^memory\/learned\/\d{8}T\d{9}Z-[0-9a-f]{8}\/undo$/;
/**
 * A memory's id as the gateway's GET /admin/memory/weights takes it (MindStone-Agent #188), in the shapes
 * the gateway gives out: a memory file, learned memory or journal (`memory:`, `learned:` or `journal:` and
 * its path from the data folder, ending .md), or a transcript chunk's source
 * (`transcript:<base64url file name>.jsonl:<entry id>`); either with an optional chunk ordinal (`#<n>`).
 * A path's segments are letters, digits, dot, dash and underscore and never start with a dot; they are
 * separated by `/`, or by `\` (a native Windows install, a gateway run directly on Windows, gives ids with
 * backslashes; the Docker stack runs the gateway in a Linux container and gives forward slashes). Refused
 * here, before the gateway: `..` and any dot-prefixed segment, an absolute or drive path (`/x`, `\x`, `C:\x`),
 * control characters, and anything else, a local document's free-form id included. A memory folder outside
 * the data folder (ids holding `../`) is not supported by the history view. The gateway's own resolver does
 * the real containment check.
 */
const WEIGHTS_MEMORY_ID =
  /^(?:(?:memory|learned|journal):(?:[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}[\\/]){0,8}[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\.md|transcript:[A-Za-z0-9_-]{1,400}\.jsonl:[A-Za-z0-9-]{1,64})(?:#\d{1,6})?$/;
/**
 * One configured agent on the Agents page (MindStone-Agent #534), by its config id: the ids a turn can
 * address, letters, digits, underscore, dash and dot, never starting with a dot, at most 64 characters
 * (`research_bot` passes; `.x`, `..` and an encoded slash don't). The gateway checks the id is a
 * configured agent.
 */
const AGENT_PATH = /^agents\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;
/**
 * The memories that came up in one conversation (console #432): its id one line of 1 to 256 characters, as the
 * gateway takes it, and never `.` or `..` (resolved as path segments on the way to the gateway).
 */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const MEMORIES_PATH = /^conversations\/(?!\.\.?\/)[^/\u0000-\u001F\u007F]{1,256}\/memories$/;

/** The gateway admin endpoints the Console may reach, and nothing else. */
const ALLOWED = [
  { method: 'GET', path: /^status$/ },
  { method: 'GET', path: /^config$/ },
  { method: 'PATCH', path: /^config\/[A-Za-z]+$/ },
  { method: 'POST', path: /^secrets\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ },
  { method: 'GET', path: /^permissions$/ },
  { method: 'GET', path: /^models$/ },
  { method: 'POST', path: /^providers\/[a-z][a-z-]{0,39}$/ },
  // Enterprise model endpoints (MindStone-Agent #126): register, test, remove.
  { method: 'POST', path: /^providers\/enterprise\/[a-z][a-z-]{0,39}$/ },
  { method: 'POST', path: /^providers\/[a-z0-9][a-z0-9-]{0,59}\/test$/ },
  { method: 'DELETE', path: /^providers\/enterprise-[a-z]{1,20}$/ },
  // Hosted-provider API keys (MindStone-Agent #98): list, link a stored secret, remove.
  { method: 'GET', path: /^auth$/ },
  { method: 'POST', path: /^auth\/[a-z0-9-]{1,40}$/ },
  { method: 'DELETE', path: /^auth\/[a-z0-9-]{1,40}$/ },
  { method: 'POST', path: /^permissions\/advanced$/ },
  // MCP servers and the tools allowed on each: list, add or change, discover, allow, remove.
  { method: 'GET', path: /^mcp$/ },
  { method: 'POST', path: /^mcp\/servers\/[a-z0-9][a-z0-9-]{0,31}$/ },
  { method: 'DELETE', path: /^mcp\/servers\/[a-z0-9][a-z0-9-]{0,31}$/ },
  {
    method: 'POST',
    path: /^mcp\/servers\/[a-z0-9][a-z0-9-]{0,31}\/(discover|tools|tools\/remove)$/,
  },
  { method: 'POST', path: /^restart$/ },
  // Release checks (MindStone-Agent #322): this install's version and the newest release; check now.
  { method: 'GET', path: /^updates$/ },
  { method: 'POST', path: /^updates\/check$/ },
  // An admin's update from the Console (MindStone-Agent #322 part C): ask the host updater for the newer
  // release, and withdraw a request it hasn't picked up. The gateway decides who may (advanced settings).
  { method: 'POST', path: /^updates\/apply$/ },
  { method: 'DELETE', path: /^updates\/request$/ },
  // The usage price table (MindStone-Agent #323): read and saved whole, unmasked, by an admin, with the
  // table's own etag as ifMatch.
  { method: 'GET', path: /^usage\/prices$/ },
  { method: 'PUT', path: /^usage\/prices$/ },
  { method: 'GET', path: /^doctor$/ },
  // Shell tools for the agent (MindStone-Agent: off, in the sandbox, or on the server): read, and set with
  // the advanced-settings permission, which the gateway checks and audits.
  { method: 'GET', path: /^tools\/shell$/ },
  { method: 'PUT', path: /^tools\/shell$/ },
  // Users' agents (MindStone-Agent #555): whether each person may create their own agents, and how many. Read it,
  // and switch it or change the limit. A change is sent only once the gateway's advanced-settings permission reads
  // as on (usersAgentsAdvancedRefusal below); the gateway checks it again, with the Console's signature, and
  // audits the change.
  { method: 'GET', path: /^users-agents$/ },
  { method: 'PUT', path: /^users-agents$/ },
  // Microsoft Teams (MindStone-Agent #405): the connector's own check, a token request to the tenant's Entra
  // endpoint with the saved app id and secret. The gateway decides who may (advanced settings) and audits it.
  { method: 'POST', path: /^connectors\/teams\/test$/ },
  // Teams links (MindStone-Agent #491): who is linked to a Teams account, and the Admin's revoke of one account's
  // link (a Console account id: 24 lower-case hex). Never a message.
  { method: 'GET', path: /^teams\/links$/ },
  { method: 'DELETE', path: /^teams\/links\/[0-9a-f]{24}$/ },
  { method: 'GET', path: /^logs$/ },
  { method: 'GET', path: /^approvals$/ },
  { method: 'GET', path: /^approvals\/[0-9a-f-]{8,36}$/ },
  { method: 'POST', path: /^approvals\/[0-9a-f-]{8,36}\/(approve|reject)$/ },
  { method: 'GET', path: /^secrets$/ },
  { method: 'DELETE', path: /^secrets\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ },
  { method: 'GET', path: /^skills$/ },
  { method: 'GET', path: /^skills\/[a-z0-9][a-z0-9-]{0,63}$/ },
  { method: 'POST', path: /^skills\/drafts$/ },
  { method: 'DELETE', path: /^skills\/drafts\/[a-z0-9][a-z0-9-]{0,63}$/ },
  // Uninstall (#117): one skill id, the same shape GET takes. "drafts" alone is refused here: it is
  // the folder the drafts live in, not a skill.
  { method: 'DELETE', path: /^skills\/(?!drafts$)[a-z0-9][a-z0-9-]{0,63}$/ },
  { method: 'POST', path: /^skills\/[a-z0-9][a-z0-9-]{0,63}\/install$/ },
  // Disable and enable an installed skill (MindStone-Agent #287). The gateway decides who may: enable
  // needs advanced settings, disable doesn't.
  { method: 'POST', path: /^skills\/[a-z0-9][a-z0-9-]{0,63}\/(disable|enable)$/ },
  // The upgraded install's skills note (MindStone-Agent #462): read it, turn the chosen built-ins back to the
  // default (off), or keep them. The gateway checks the list again and audits each skill.
  { method: 'GET', path: /^skill-defaults$/ },
  // Two segments as they arrived, so an encoded slash (`skill-defaults%2Ftrim`) can't make up the path.
  { method: 'POST', path: /^skill-defaults\/(trim|keep)$/, segments: 2 },
  { method: 'POST', path: /^onboarding\/complete$/ },
  { method: 'POST', path: /^memory\/check$/ },
  { method: 'POST', path: /^memory\/pull$/ },
  // What the agent learned from the owner's chats, and undoing one (MindStone-Agent #317). The id is
  // the gateway's own learned-memory id, exactly: its UTC creation time to the millisecond and 8
  // lowercase hex digits (mindstone-core memory/learning.ts LEARNED_MEMORY_ID).
  { method: 'GET', path: /^memory\/learned$/ },
  // One memory's experiential weighting, read only (MindStone-Agent #188): its ranker fields and latest weight
  // changes. The id goes as ?id=, checked against WEIGHTS_MEMORY_ID below; the gateway applies its owner rule.
  { method: 'GET', path: /^memory\/weights$/ },
  // The memories that came up in one of the Admin's own conversations, and the Admin's own mark on one ("This
  // helped", "This prevented a mistake"; MindStone-Agent #188, console #432). Segments as they arrived, so an encoded
  // slash can't make up either path; the conversation must be the Admin's own (memoryMarkRefusal below).
  { method: 'GET', path: MEMORIES_PATH, segments: 3 },
  { method: 'POST', path: /^memory\/feedback$/, segments: 2 },
  // Four segments as they arrived, so an encoded slash (`<id>%2Fundo`) can't make up the path.
  { method: 'POST', path: LEARNED_UNDO_PATH, segments: 4 },
  { method: 'GET', path: /^personas$/ },
  // The Agents page (MindStone-Agent #534): the configured agents, the New agent form's choices, and a new
  // agent; then a change to one agent (its talk switch and pairs included) or its removal, each with the
  // agent's own etag as ifMatch. The gateway checks every field, the etag and the advanced-settings rule.
  { method: 'GET', path: /^agents$/ },
  { method: 'GET', path: /^agents\/options$/ },
  { method: 'POST', path: /^agents$/ },
  { method: 'PATCH', path: AGENT_PATH },
  { method: 'DELETE', path: AGENT_PATH },
  // What the agent knows about the owner, its USER.md (MindStone-Agent #140).
  { method: 'GET', path: /^user$/ },
  { method: 'PATCH', path: /^user$/ },
  // The persona builder (MindStone-Agent #125): personas, workflows, the
  // global KB list, and a persona's private knowledge bases.
  { method: 'POST', path: /^personas$/ },
  { method: 'GET', path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/ },
  { method: 'PATCH', path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/ },
  { method: 'GET', path: /^workflows$/ },
  { method: 'POST', path: /^workflows$/ },
  { method: 'GET', path: /^workflows\/[a-z0-9][a-z0-9-]{0,39}$/ },
  { method: 'PATCH', path: /^workflows\/[a-z0-9][a-z0-9-]{0,39}$/ },
  { method: 'GET', path: /^knowledgebases$/ },
  { method: 'GET', path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases$/ },
  { method: 'POST', path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases$/ },
  {
    method: 'GET',
    path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases\/[a-z0-9][a-z0-9-]{0,39}\/sources$/,
  },
  {
    method: 'POST',
    path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases\/[a-z0-9][a-z0-9-]{0,39}\/sources$/,
  },
  // Remove one uploaded document (#279). The id is the gateway's own, in its exact shape.
  {
    method: 'DELETE',
    path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases\/[a-z0-9][a-z0-9-]{0,39}\/sources\/doc-[0-9a-z]{9}-[0-9a-f]{12}$/,
  },
  {
    method: 'POST',
    path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases\/[a-z0-9][a-z0-9-]{0,39}\/ingest$/,
  },
  // The agent's own documents, the Documents page (#279): one shared knowledge base, whose id is the
  // word "documents" and nothing else. List, add one, remove one by the gateway's own id.
  { method: 'GET', path: /^knowledgebases\/documents\/sources$/ },
  { method: 'POST', path: /^knowledgebases\/documents\/sources$/ },
  {
    method: 'DELETE',
    path: /^knowledgebases\/documents\/sources\/doc-[0-9a-z]{9}-[0-9a-f]{12}$/,
  },
  // Try again after a give-up (MindStone-Agent #158): clears a KB's re-embed state.
  // A shared KB's id is its folder's name, any name the list shows (MindStone-Agent #166):
  // one segment (checked decoded, so an encoded / is refused), never a dot folder.
  { method: 'POST', path: /^knowledgebases\/[^/.][^/]{0,1023}\/reembed$/ },
  {
    method: 'POST',
    path: /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases\/[a-z0-9][a-z0-9-]{0,39}\/reembed$/,
  },
];

/**
 * How long the gateway gets to answer. Each limit sits past the gateway's own
 * (embed check 20 s, model download 15 min), so its "took too long" answer
 * reaches the page instead of a generic 502.
 */
const TIMEOUT_MS = 15_000;
// The memory check may load its model first (MindStone-Agent #140: the gateway's check takes up to 50 s);
// 55 s stays under a front proxy's usual 60 s.
// The Teams test waits on Microsoft Entra (the connector gives that request 30 s), so it gets 35 s.
const ROUTE_TIMEOUT_MS = {
  'memory/check': 55_000,
  'memory/pull': 16 * 60_000,
  'connectors/teams/test': 35_000,
};
/**
 * A private KB's ingest fetches its URL sources one after another (at most
 * 10, 20 s each on the gateway), so it gets four minutes (#125).
 */
const INGEST_PATH = /^personas\/[A-Za-z0-9._-]+\/knowledgebases\/[a-z0-9-]+\/ingest$/;
const INGEST_TIMEOUT_MS = 4 * 60_000;
/** Approving a proposed private KB ingests it before answering (#125), so it gets an ingest's wait. */
const APPROVE_PATH = /^approvals\/[A-Za-z0-9-]+\/approve$/;
/**
 * A model download answers only when it ends, up to 15 minutes on the gateway
 * (MindStone-Agent #145). Once the gateway accepts it, the browser gets the
 * headers and a newline this often, so neither the browser (Firefox gives up
 * after 5 minutes with nothing) nor a proxy in between stops waiting.
 */
const LONG_WAIT = { paths: new Set(['memory/pull']), heartbeatMs: 10_000 };

/**
 * A knowledge-base document is uploaded as JSON (#279): POST .../sources with the file's text in the
 * body. One request may be as large as the gateway accepts, its limits.maxRequestBytes (12582912):
 * keep the two numbers the same. Every other route keeps the app-wide JSON limit.
 *
 * Uploads are not counted or queued here. One accepted upload can hold about four times its size in
 * memory while it is handled (the bytes as they arrive, the parsed text, and the JSON sent on to the
 * gateway), and only an admin with the manage capability can send one: the body is read after that
 * check.
 */
const KB_DOCUMENT_BODY_BYTES = 12 * 1024 * 1024;
/** The POST paths that take a body that large, as the allowlist spells them. One line adds another. */
const KB_DOCUMENT_UPLOAD_PATHS = [
  /^personas\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}\/knowledgebases\/[a-z0-9][a-z0-9-]{0,39}\/sources$/,
  /^knowledgebases\/documents\/sources$/,
];
/** Where this router is mounted (server/index.js): the app-wide parser sees the whole path. */
const ADMIN_MOUNT = '/api/mindstone/admin/';
const parseKbDocument = express.json({ limit: KB_DOCUMENT_BODY_BYTES });

/** True for a POST to one of KB_DOCUMENT_UPLOAD_PATHS; `path` is the part after /admin/. */
function isKbDocumentUpload(method, path) {
  return method === 'POST' && KB_DOCUMENT_UPLOAD_PATHS.some((pattern) => pattern.test(path));
}

/**
 * A skill draft with files (MindStone-Agent #403): POST skills/drafts carries the skill's files as
 * base64 in its JSON body, up to the gateway's SKILL_FILES_LIMITS.maxRequestBytes (12 MiB, 8 MiB of
 * files as base64 plus the fields): keep the two numbers the same. The Console only carries the body:
 * it never writes the files anywhere and never reads their paths, and the gateway checks every file.
 */
const SKILL_DRAFT_BODY_BYTES = 12 * 1024 * 1024;
const SKILL_DRAFT_PATH = /^skills\/drafts$/;
/** How long a refused upload's remaining bytes are read and dropped (so the 413 reaches the sender) before the connection is closed. */
const SKILL_DRAFT_DISCARD_MS = 2000;

function isSkillDraftUpload(method, path) {
  return method === 'POST' && SKILL_DRAFT_PATH.test(path);
}

/**
 * Wraps the app-wide JSON parser so it leaves a document upload and a skill draft alone. The app-wide
 * parser runs before anyone is signed in; those bodies are read here instead, by readKbDocument and
 * readSkillDraft, after the session and capability checks. Only the exact path is left alone: an
 * encoded or differently cased spelling of it gets the app-wide parser and its limit.
 */
function exceptKbDocumentUpload(parser) {
  return (req, res, next) => {
    if (req.path.startsWith(ADMIN_MOUNT)) {
      const path = req.path.slice(ADMIN_MOUNT.length);
      if (isKbDocumentUpload(req.method, path) || isSkillDraftUpload(req.method, path)) {
        return next();
      }
    }
    return parser(req, res, next);
  };
}

/** The rest of a refused upload is read and dropped, never kept, then the connection goes. */
function discardRest(req) {
  const timer = setTimeout(() => req.destroy(), SKILL_DRAFT_DISCARD_MS);
  timer.unref?.();
  req.once('end', () => clearTimeout(timer));
  req.resume();
}

/**
 * Reads a skill draft's body as it streams in, counting bytes: past SKILL_DRAFT_BODY_BYTES (declared or
 * read) it stops keeping them, answers 413 request_too_large and drops the rest, so no more than the
 * limit plus one chunk is ever held. A sender that goes away before the end (aborted, or closed before
 * the end) leaves nothing behind: the bytes are dropped and nothing is sent to the gateway. Either way
 * this reader's listeners are removed. The whole body is parsed as JSON only once it has all arrived;
 * keys that start with $ or hold a dot are dropped, as the app-wide sanitizer does.
 */
function readSkillDraft(req, res, next) {
  const segments = req.params.path;
  const path = Array.isArray(segments) ? segments.join('/') : (segments ?? '');
  if (!isSkillDraftUpload(req.method, path) || req.body !== undefined) {
    return next();
  }
  // How much this request's read held at most, and how it ended: on its own res.locals, so the tests
  // can check the cap. Nothing else reads it, and no request shares it.
  const reads = { maxHeld: 0, outcome: null };
  res.locals.skillDraftRead = reads;
  const tooLarge = () => {
    reads.outcome = 'too_large';
    discardRest(req);
    return res.status(413).json({
      ok: false,
      error:
        'This skill is too large to send: a draft with files is at most 12 MiB as JSON (its files at most 8 MiB).',
      code: 'request_too_large',
    });
  };
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > SKILL_DRAFT_BODY_BYTES) {
    return tooLarge();
  }
  let chunks = [];
  let held = 0;
  let done = false;
  const release = () => {
    done = true;
    chunks = [];
    held = 0;
    req.removeListener('data', onData);
    req.removeListener('end', onEnd);
    req.removeListener('aborted', onGone);
    req.removeListener('close', onClose);
    req.removeListener('error', onGone);
  };
  function onData(chunk) {
    if (done) {
      return;
    }
    held += chunk.length;
    reads.maxHeld = Math.max(reads.maxHeld, held);
    if (held > SKILL_DRAFT_BODY_BYTES) {
      release();
      tooLarge();
      return;
    }
    chunks.push(chunk);
  }
  function onGone() {
    if (done) {
      return;
    }
    // Nobody is waiting for an answer, and nothing goes to the gateway.
    release();
    reads.outcome = 'gone';
  }
  function onClose() {
    if (!req.complete) {
      onGone();
    }
  }
  function onEnd() {
    if (done) {
      return;
    }
    const raw = Buffer.concat(chunks, held);
    release();
    let body;
    try {
      const text = raw.toString('utf-8');
      body = text.trim().length > 0 ? JSON.parse(text.replace(/^\uFEFF/, '')) : {};
    } catch {
      // Fixed words only: a parse error can quote the body.
      reads.outcome = 'invalid_json';
      return res
        .status(400)
        .json({ ok: false, error: 'the request body is not valid JSON', code: 'invalid_json' });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      reads.outcome = 'invalid_json';
      return res
        .status(400)
        .json({ ok: false, error: 'the request body must be a JSON object', code: 'invalid_json' });
    }
    try {
      req.body = mongoSanitize.sanitize(body);
    } catch {
      reads.outcome = 'invalid_json';
      return res
        .status(400)
        .json({ ok: false, error: 'The request body could not be read.', code: 'bad_request' });
    }
    reads.outcome = 'read';
    return next();
  }
  req.on('data', onData);
  req.on('end', onEnd);
  req.on('aborted', onGone);
  req.on('close', onClose);
  req.on('error', onGone);
  return undefined;
}

/**
 * Reads a document upload's body, up to KB_DOCUMENT_BODY_BYTES; a body already read is left as it is.
 * The app-wide sanitizer (server/index.js) ran before this, when there was no body yet, so the body
 * gets the same pass here: keys that start with $ or hold a dot are dropped. Values are never
 * changed, so a document's title and text arrive as they were sent.
 */
function readKbDocument(req, res, next) {
  const segments = req.params.path;
  const path = Array.isArray(segments) ? segments.join('/') : (segments ?? '');
  if (!isKbDocumentUpload(req.method, path)) {
    return next();
  }
  return parseKbDocument(req, res, (error) => {
    if (!error) {
      if (req.body) {
        try {
          req.body = mongoSanitize.sanitize(req.body);
        } catch {
          // The sanitizer walks the body by recursion and runs out of stack on one nested thousands
          // of levels deep. A throw here is outside Express's error handling, so it is answered here.
          return res.status(400).json({
            ok: false,
            error: 'The request body could not be read.',
            code: 'bad_request',
          });
        }
      }
      return next();
    }
    // Fixed words only: a parse error can quote the body.
    if (error.type === 'entity.too.large') {
      // A file under the document limit can still be over this one: quotes, backslashes, line ends
      // and control characters each take more than one byte as JSON.
      return res.status(413).json({
        ok: false,
        error:
          'This file is too large to send in one request. Files with many special characters take more room.',
        code: 'request_too_large',
      });
    }
    return res
      .status(400)
      .json({ ok: false, error: 'the request body is not valid JSON', code: 'invalid_json' });
  });
}

/** The answers to a Users' agents change the Console refuses itself, before the change is sent. */
const USERS_AGENTS_NEEDS_ADVANCED = {
  ok: false,
  code: 'advanced',
  error:
    "Turning Users' agents on or off, or changing their limit, needs the advanced-settings permission.",
};
const PERMISSIONS_NOT_ANSWERED = { ok: false, error: "the MindStone gateway didn't answer" };
const PERMISSIONS_UNREADABLE = {
  ok: false,
  error: "the MindStone gateway couldn't handle the request",
};

/** True for a change to Users' agents (on, off or the limit); `path` is the part after /admin/. */
function isUsersAgentsChange(method, path) {
  return method === 'PUT' && path === 'users-agents';
}

/**
 * Before a Users' agents change is sent, the gateway's advanced-settings permission is read (signed, as the same
 * Admin). Answers undefined only when it reads as on; otherwise the answer for the browser, and nothing more is
 * sent. A read that fails, or isn't the gateway's JSON, refuses the change too. The gateway checks the permission
 * again under its own lock, so a grant that ends in between still comes back as the gateway's 403.
 */
async function usersAgentsAdvancedRefusal(userId) {
  let response;
  let text;
  try {
    response = await gatewayRequest({
      path: '/admin/permissions',
      identity: { userId, role: 'admin' },
      admin: true,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    logger.error("[mindstone] reading the permissions before a Users' agents change failed", error);
    return { status: 502, body: PERMISSIONS_NOT_ANSWERED };
  }
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = undefined;
  }
  const refusal = identityRefusal(response.status, answer);
  if (refusal) {
    logger.error(
      `[mindstone] the gateway refused the Console's signed identity on the permissions read (${refusal.body.code})`,
    );
    return refusal;
  }
  if (response.status !== 200 || answer === null || typeof answer !== 'object') {
    logger.error(`[mindstone] the permissions read answered ${response.status}`);
    return { status: 502, body: PERMISSIONS_UNREADABLE };
  }
  if (answer.permissions?.advancedSettings === true) {
    return undefined;
  }
  return { status: 403, body: USERS_AGENTS_NEEDS_ADVANCED };
}

/** Reads need read:configs, writes need manage:configs. */
function requireForMethod(req, res, next) {
  return (req.method === 'GET' ? requireRead : requireManage)(req, res, next);
}

/**
 * Files the agent hands the user (MindStone-Agent #219): GET /api/mindstone/files/<id>/<name>, the link
 * the gateway writes into a reply. Signed-in admins only for now (access:admin and read:configs, as for
 * reading the gateway config). The bytes come from the gateway's GET /admin/files/<id> and go to the
 * browser as a download, never shown inline: the type only from the allow-list below, always an
 * attachment, nosniff, a sandbox CSP, no caching. The name in the path is decoration; the id decides.
 * The types are the gateway's list (MindStone-Agent file-store.ts SERVED_TYPES) and octet-stream, matched
 * exactly; a text type here (csv, txt, md, json) is saved, never rendered or run, because of the
 * attachment and nosniff.
 */
const FILE_ID = /^[0-9a-f]{32}$/;
const FILE_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'text/csv',
  'text/plain',
  'text/markdown',
  // A tool's generated data, such as a scenario file (MindStone-Agent #426).
  'application/json',
  'application/zip',
  'application/octet-stream',
]);
/** The gateway's own Content-Disposition, only in the exact shape it writes. */
const FILE_DISPOSITION =
  /^attachment; filename="[\x20-\x21\x23-\x5b\x5d-\x7e]{1,200}"; filename\*=UTF-8''[A-Za-z0-9%._~-]{1,1200}$/;
/** The gateway's answer must start within this; after that, the body may take as long as it keeps moving. */
const FILE_TIMEOUT_MS = 60_000;
/** A download that sends nothing for this long is stopped. */
const FILE_IDLE_MS = 60_000;

/** Waits for a backed-up response to drain or close, removing both listeners either way. */
function drainOrClose(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.removeListener('drain', done);
      res.removeListener('close', done);
      resolve();
    };
    res.once('drain', done);
    res.once('close', done);
  });
}

router.get(['/files/:id', '/files/:id/:name'], requireRead, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = req.params.id;
  if (!FILE_ID.test(id)) {
    return res.status(404).json({ ok: false, error: 'no such file, or it has expired' });
  }
  const base = gatewayBase();
  const token = process.env.MINDSTONE_GATEWAY_TOKEN;
  const adminToken = process.env.MINDSTONE_ADMIN_TOKEN;
  if (!base || !token || !adminToken) {
    return res.status(503).json({
      ok: false,
      error:
        'MINDSTONE_GATEWAY_URL, MINDSTONE_GATEWAY_TOKEN and MINDSTONE_ADMIN_TOKEN must be set on the Console server',
    });
  }
  const userId = req.user?.id ?? req.user?._id;
  if (!userId) {
    return res.status(401).json({ ok: false, error: 'no signed-in user' });
  }
  const browserGone = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) {
      browserGone.abort();
    }
  });
  // The headers have FILE_TIMEOUT_MS; the body then has FILE_IDLE_MS between chunks, so a large file
  // to a slow browser isn't cut off as long as it keeps moving.
  const gatewayStop = new AbortController();
  const headersTimer = setTimeout(() => gatewayStop.abort(), FILE_TIMEOUT_MS);
  let response;
  try {
    response = await gatewayRequest({
      path: `/admin/files/${id}`,
      identity: { userId, role: 'admin' },
      admin: true,
      signal: AbortSignal.any([gatewayStop.signal, browserGone.signal]),
    });
    clearTimeout(headersTimer);
  } catch (error) {
    clearTimeout(headersTimer);
    logger.error('[mindstone] file download from the gateway failed', error);
    if (browserGone.signal.aborted) {
      return;
    }
    return res.status(502).json({ ok: false, error: "the MindStone gateway didn't answer" });
  }
  if (response.status === 404) {
    await response.body?.cancel?.().catch(() => undefined);
    return res.status(404).json({ ok: false, error: 'no such file, or it has expired' });
  }
  if (response.status !== 200 || !response.body) {
    // A refusal of the Console's signed identity is small JSON: the page gets the gateway's own words.
    let refusal;
    if (response.status !== 200 && /json/i.test(response.headers.get('content-type') ?? '')) {
      try {
        refusal = identityRefusal(response.status, JSON.parse(await response.text()));
      } catch {
        refusal = undefined;
      }
    }
    if (refusal) {
      logger.error(
        `[mindstone] the gateway refused the Console's signed identity on a file download (${refusal.body.code})`,
      );
      return res.status(refusal.status).json(refusal.body);
    }
    await response.body?.cancel?.().catch(() => undefined);
    logger.error(`[mindstone] the gateway answered ${response.status} to a file download`);
    return res
      .status(502)
      .json({ ok: false, error: "the MindStone gateway couldn't serve the file" });
  }
  const type = response.headers.get('content-type') ?? '';
  const disposition = response.headers.get('content-disposition') ?? '';
  const length = response.headers.get('content-length') ?? '';
  res.status(200);
  res.set('Content-Type', FILE_TYPES.has(type) ? type : 'application/octet-stream');
  res.set('Content-Disposition', FILE_DISPOSITION.test(disposition) ? disposition : 'attachment');
  if (/^\d{1,12}$/.test(length)) {
    res.set('Content-Length', length);
  }
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "sandbox; default-src 'none'");
  let idle = setTimeout(() => gatewayStop.abort(), FILE_IDLE_MS);
  try {
    for await (const chunk of response.body) {
      clearTimeout(idle);
      idle = setTimeout(() => gatewayStop.abort(), FILE_IDLE_MS);
      if (!res.write(chunk)) {
        await drainOrClose(res);
      }
      if (browserGone.signal.aborted) {
        break;
      }
    }
    res.end();
  } catch (error) {
    logger.error('[mindstone] file download was cut off', error);
    res.destroy();
  } finally {
    clearTimeout(idle);
  }
});

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * What a PATCH of the channels section may not carry (MindStone-Agent #415 review): a host-only setting
 * (hostOnlyKeys.js) given a value other than the token file the Console's own card stores for that connector, a
 * prototype key, or an array where a section or the channels object belongs. null (clearing a host value) passes.
 * The gateway refuses the same settings: this is a second layer. Names the setting, never its value.
 */
function channelsPatchProblem(path, body) {
  if (path !== 'config/channels' || body === undefined || body === null) {
    return undefined;
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    return 'channels must be an object';
  }
  for (const [channel, section] of Object.entries(body)) {
    if (PROTOTYPE_KEYS.has(channel)) {
      return `channels.${channel} is not allowed`;
    }
    if (section === null) {
      continue;
    }
    if (typeof section !== 'object' || Array.isArray(section)) {
      return `channels.${channel} must be an object`;
    }
    const files = Object.hasOwn(HOST_ONLY_KEYS.consoleTokenFiles, channel)
      ? HOST_ONLY_KEYS.consoleTokenFiles[channel]
      : {};
    for (const [key, value] of Object.entries(section)) {
      if (PROTOTYPE_KEYS.has(key)) {
        return `channels.${channel}.${key} is not allowed`;
      }
      if (value === null) {
        continue;
      }
      const hostOnly =
        HOST_ONLY_KEYS.settingKeys.includes(key) ||
        HOST_ONLY_KEYS.suffixes.some((suffix) => key.endsWith(suffix));
      if (hostOnly && !(Object.hasOwn(files, key) && files[key] === value)) {
        return `channels.${channel}.${key} is set on the gateway host`;
      }
    }
  }
  return undefined;
}

/** True for the two memory-mark paths (console #432); `path` is the part after /admin/. */
function isMemoryMarkPath(method, path) {
  return (
    (method === 'GET' && MEMORIES_PATH.test(path)) ||
    (method === 'POST' && path === 'memory/feedback')
  );
}

/**
 * The memory-mark checks (console #432), made before anything is sent: the conversation named (the list's path
 * segment, or the mark's conversationId) must be the Admin's own Console conversation, and a mark's body must be
 * exactly { memoryId, conversationId, outcome } in the gateway's shapes. Answers { refusal } for the browser, or
 * { body } with the mark as it is sent (rebuilt from the checked values only), or {} for any other path.
 */
async function memoryMarkCheck(method, path, segments, body, userId) {
  if (method === 'GET' && MEMORIES_PATH.test(path)) {
    const refusal = await conversationRefusal(segments[1], userId, 'memories in a conversation');
    return refusal ? { refusal } : {};
  }
  if (method === 'POST' && path === 'memory/feedback') {
    const mark = markBody(body);
    if (!mark) {
      return { refusal: { status: 400, body: MARK_INVALID } };
    }
    const refusal = await conversationRefusal(mark.conversationId, userId, 'a memory mark');
    return refusal ? { refusal } : { body: mark };
  }
  return {};
}

// Express 5 path syntax: a named wildcard, whose value is an array of segments.
router.all(
  '/admin/*path',
  requireForMethod,
  requireDeciderForDecisions,
  readKbDocument,
  readSkillDraft,
  async (req, res) => {
    // Nothing here may be cached: the config is masked, but it is still the config.
    res.set('Cache-Control', 'no-store');
    const segments = req.params.path;
    const path = Array.isArray(segments) ? segments.join('/') : (segments ?? '');
    const segmentCount = Array.isArray(segments) ? segments.length : path.split('/').length;
    const allowed = ALLOWED.some(
      (rule) =>
        rule.method === req.method &&
        rule.path.test(path) &&
        (rule.segments === undefined || rule.segments === segmentCount),
    );
    if (!allowed) {
      return res.status(404).json({ ok: false, error: 'unknown MindStone admin endpoint' });
    }
    if (isMemoryMarkPath(req.method, path)) {
      // A conversation's memories and their titles are the Admin's own: never kept by a shared cache.
      res.set('Cache-Control', 'private, no-store');
    }
    if (req.method === 'PATCH') {
      const problem = channelsPatchProblem(path, req.body);
      if (problem) {
        return res.status(422).json({ ok: false, error: problem });
      }
    }
    // A local provider's key comes only from a stored secret or its own MINDSTONE_LOCAL_<ID>_API_KEY; Ollama
    // Cloud's only from a stored secret, OLLAMA_API_KEY or MINDSTONE_OLLAMA_CLOUD_API_KEY.
    const keySourceProblem = localProviderKeySourceProblem(req.method, path, req.body);
    if (keySourceProblem) {
      return res.status(400).json({ ok: false, error: keySourceProblem });
    }
    // A stored secret is used only by what stored it (the stored secret ownership rule): a key, token or secret
    // header named by a secret whose name gives another owner is refused before the gateway is asked.
    const secretOwnerProblem = storedSecretOwnerProblem(req.method, path, req.body);
    if (secretOwnerProblem) {
      return res.status(400).json({ ok: false, error: secretOwnerProblem });
    }
    const base = gatewayBase();
    const token = process.env.MINDSTONE_GATEWAY_TOKEN;
    const adminToken = process.env.MINDSTONE_ADMIN_TOKEN;
    if (!base || !token || !adminToken) {
      return res.status(503).json({
        ok: false,
        error:
          'MINDSTONE_GATEWAY_URL, MINDSTONE_GATEWAY_TOKEN and MINDSTONE_ADMIN_TOKEN must be set on the Console server',
      });
    }
    const userId = req.user?.id ?? req.user?._id;
    if (!userId) {
      return res.status(401).json({ ok: false, error: 'no signed-in user' });
    }
    const markCheck = await memoryMarkCheck(req.method, path, segments, req.body, userId);
    if (markCheck.refusal) {
      return res.status(markCheck.refusal.status).json(markCheck.refusal.body);
    }
    /** Headers beyond the credentials and identity, which gatewayRequest adds. */
    const headers = {};
    const ifMatch = req.query?.ifMatch;
    if (ifMatch !== undefined) {
      // A present but malformed etag is refused rather than dropped, so a save
      // never silently loses its stale-write guard.
      if (typeof ifMatch !== 'string' || ifMatch.length > 100 || !/^"[0-9a-f]+"$/.test(ifMatch)) {
        return res
          .status(400)
          .json({ ok: false, error: 'ifMatch must be the etag the settings page read' });
      }
      headers['if-match'] = ifMatch;
    }
    // Three queries reach the gateway, each on one path only: all=1 on the
    // approvals list (decided actions too), lines on the log tail and source on
    // one skill; nothing else from the browser's query string does.
    let query = path === 'approvals' && req.query?.all === '1' ? '?all=1' : '';
    if (
      req.method === 'GET' &&
      /^skills\/[a-z0-9-]+$/.test(path) &&
      req.query?.source !== undefined
    ) {
      const source = req.query.source;
      if (source !== 'installed' && source !== 'draft' && source !== 'builtin') {
        return res
          .status(400)
          .json({ ok: false, error: 'source must be installed, draft or builtin' });
      }
      query = `?source=${source}`;
    }
    // lines: digits only here; the gateway checks the 1 to 500 range.
    if (path === 'logs' && req.query?.lines !== undefined) {
      const lines = req.query.lines;
      if (typeof lines !== 'string' || !/^[0-9]{1,3}$/.test(lines)) {
        return res
          .status(400)
          .json({ ok: false, error: 'lines must be a whole number from 1 to 500' });
      }
      query = `?lines=${lines}`;
    }
    // The learned-memory list's paging: limit as digits (the gateway checks 1 to 100) and before as a
    // learned-memory id, and only on that list.
    if (path === 'memory/learned') {
      const params = [];
      const { limit, before } = req.query ?? {};
      if (limit !== undefined) {
        if (typeof limit !== 'string' || !/^[0-9]{1,3}$/.test(limit)) {
          return res
            .status(400)
            .json({ ok: false, error: 'limit must be a whole number from 1 to 100' });
        }
        params.push(`limit=${limit}`);
      }
      if (before !== undefined) {
        if (typeof before !== 'string' || !LEARNED_ID.test(before)) {
          return res.status(400).json({ ok: false, error: 'before must be a learned memory id' });
        }
        params.push(`before=${before}`);
      }
      query = params.length > 0 ? `?${params.join('&')}` : '';
    }
    // A memory's weights (#188): exactly one id, in a shape the gateway gives out; nothing else is passed on.
    if (path === 'memory/weights') {
      const id = req.query?.id;
      if (typeof id !== 'string' || id.length > 1024 || !WEIGHTS_MEMORY_ID.test(id)) {
        return res.status(400).json({ ok: false, error: "id must be a memory's id" });
      }
      query = `?id=${encodeURIComponent(id)}`;
    }
    // Users' agents: a change is refused here, before it is sent, unless advanced settings read as on.
    const usersAgentsRefused = isUsersAgentsChange(req.method, path)
      ? await usersAgentsAdvancedRefusal(userId)
      : undefined;
    if (usersAgentsRefused) {
      return res.status(usersAgentsRefused.status).json(usersAgentsRefused.body);
    }
    const longWait = LONG_WAIT.paths.has(path);
    // A browser that leaves a download stops it on the gateway, which frees its
    // one download slot at once (#145).
    const browserGone = new AbortController();
    if (longWait) {
      res.on('close', () => {
        if (!res.writableEnded) {
          browserGone.abort();
        }
      });
    }
    /** An error answer; once the headers have gone, its JSON ends the 200. */
    const fail = (status, body) =>
      res.headersSent ? res.end(JSON.stringify(body)) : res.status(status).json(body);
    let heartbeat;
    try {
      // Each segment encoded again, as it arrived decoded: a KB folder name may hold a space, # or ? (MindStone-Agent #166).
      const upstreamPath = Array.isArray(segments)
        ? segments.map((segment) => encodeURIComponent(segment)).join('/')
        : path;
      // gatewayRequest never follows a redirect: fetch would carry the admin credential (and the body,
      // which can hold a secret) to wherever it points.
      const response = await gatewayRequest({
        path: `/admin/${upstreamPath}`,
        query,
        method: req.method,
        identity: { userId, role: 'admin' },
        admin: true,
        contentType: 'application/json',
        headers,
        // A memory mark goes as rebuilt from its checked values; every other body as the page sent it.
        body: req.method === 'GET' ? undefined : JSON.stringify(markCheck.body ?? req.body ?? {}),
        signal: AbortSignal.any([
          AbortSignal.timeout(
            ROUTE_TIMEOUT_MS[path] ??
              (INGEST_PATH.test(path) || APPROVE_PATH.test(path) ? INGEST_TIMEOUT_MS : TIMEOUT_MS),
          ),
          browserGone.signal,
        ]),
      });
      if (longWait && response.status === 200) {
        // Accepted: a refusal (403, 409) came as its own status, before this.
        res.status(200);
        res.type('application/json');
        res.flushHeaders();
        heartbeat = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            return;
          }
          res.write('\n');
          // Compression holds a small write back until it is flushed.
          res.flush?.();
        }, LONG_WAIT.heartbeatMs);
      }
      const text = await response.text();
      let refusal;
      try {
        refusal = identityRefusal(response.status, JSON.parse(text));
      } catch {
        refusal = undefined;
      }
      if (refusal) {
        // The gateway refused the Console's signed identity (a clock out of step, or a request to send again).
        logger.error(
          `[mindstone] the gateway refused the Console's signed identity (${refusal.body.code})`,
        );
        return fail(refusal.status, refusal.body);
      }
      if (response.status === 401) {
        // The gateway refused the Console's own credentials. Passing 401 through
        // would read as an expired session in the browser and log the admin out.
        logger.error('[mindstone] the gateway refused the Console credentials (401)');
        return fail(502, {
          ok: false,
          error:
            "the MindStone gateway refused the Console's credentials; check MINDSTONE_GATEWAY_TOKEN and MINDSTONE_ADMIN_TOKEN",
        });
      }
      // Only the gateway's own JSON answers pass through. A 5xx, or a body that
      // isn't JSON (a proxy's HTML error page), can carry host paths or other
      // internals, so it is logged here and the browser gets a generic 502.
      let isJson = true;
      try {
        JSON.parse(text);
      } catch {
        isJson = false;
      }
      // One exception: undoing a learned memory answers 503 when nothing was undone (the memory index
      // couldn't be updated, or the config couldn't be read), and the page shows why. Only a string
      // error, bounded, goes on; anything else is the generic 502 below.
      if (response.status === 503 && isJson && LEARNED_UNDO_PATH.test(path)) {
        const error = JSON.parse(text)?.error;
        if (typeof error === 'string' && error.length <= 300) {
          return fail(503, { ok: false, error });
        }
      }
      if (response.status >= 500 || !isJson) {
        logger.error(
          `[mindstone] the gateway answered ${response.status}${isJson ? '' : ' with a body that is not JSON'}`,
        );
        return fail(502, { ok: false, error: "the MindStone gateway couldn't handle the request" });
      }
      // An agent created, changed or removed (console #250), an approved agent name change
      // (MindStone-Agent #543) or an agents config change (such as a description saved in Settings): the
      // model names' kept answer is dropped before the page hears back, so the names it reads next are
      // the gateway's own.
      let answer;
      try {
        answer = JSON.parse(text);
      } catch {
        answer = undefined;
      }
      if (
        agentWriteChangesNames({ method: req.method, path, status: response.status, body: answer })
      ) {
        clearNamesCache();
      }
      if (res.headersSent) {
        return res.end(text);
      }
      const etag = response.headers.get('etag');
      if (etag) {
        res.set('ETag', etag);
      }
      res.status(response.status);
      res.type('application/json');
      return res.send(text);
    } catch (error) {
      // Logged here, never sent: a fetch error can quote a header value (the
      // tokens) or a URL with credentials.
      logger.error('[mindstone] gateway request failed', error);
      if (browserGone.signal.aborted) {
        // Nobody is waiting for an answer.
        return;
      }
      // The Console stopped waiting: the gateway may still be working on it (a
      // long ingest), which isn't the same as a gateway that is down (#125).
      if (error?.name === 'TimeoutError') {
        return fail(504, {
          ok: false,
          error: "the MindStone gateway didn't answer in time; it may still finish",
          code: 'gateway_timeout',
        });
      }
      return fail(502, { ok: false, error: "the MindStone gateway didn't answer" });
    } finally {
      clearInterval(heartbeat);
    }
  },
);

module.exports = router;
module.exports.channelsPatchProblem = channelsPatchProblem;
module.exports.LONG_WAIT = LONG_WAIT;
module.exports.exceptKbDocumentUpload = exceptKbDocumentUpload;
module.exports.KB_DOCUMENT_BODY_BYTES = KB_DOCUMENT_BODY_BYTES;
module.exports.SKILL_DRAFT_BODY_BYTES = SKILL_DRAFT_BODY_BYTES;
module.exports.readSkillDraft = readSkillDraft;
