/**
 * MindStone Console: a User's own agents (console #267), for every signed-in user. The browser calls
 * /api/mindstone/agents; this router forwards to the gateway's /user/agents routes (MindStone-Agent #391),
 * which decide ownership: each user lists, creates, renames, describes and removes only their own agents.
 *
 * The rules, each held here and pinned in __tests__/mindstoneUserAgents.spec.js:
 * - One route table (ROUTES) decides every path: a row's segments, its methods and the gateway path it builds
 *   from checked values. Nothing else from the browser's path reaches the gateway. The agent approvals routes
 *   have no row yet: they come with the page that uses them.
 * - Who is asking is the session's own user id and its real role (a User is sent their role, never "admin"),
 *   signed in request scope by gatewayRequest over exactly what is sent. No browser header, query or body field
 *   decides it. The Console's service token and admin credential go on every call as its transport, as the
 *   gateway's /user routes require; they never come from or go to the browser.
 * - An agent id must pass the gateway's own format check (ROUTE_USER_AGENT_ID). Anything else gets the gateway's
 *   own not-found answer, so a malformed id, an unknown one and another user's look the same.
 * - What isn't forwarded gets the gateway's own answers: its 405 for a method a route doesn't take, its plain
 *   404 for a path no row has.
 * - The memory-mark rows (console #432): the list of memories that came up in a conversation, and a mark on one.
 *   The conversation must be the caller's own (services/MindStone/memoryMarks.js), and a mark's body is checked and
 *   rebuilt from its three values; pinned in __tests__/mindstoneMemoryMarks.spec.js.
 * - If-Match comes only from ?ifMatch= (the browser's request helper can't set headers).
 * - `Cache-Control: private, no-store` on every answer, refusals included; the per-user limiter on every request.
 * - The gateway's 4xx JSON passes through, except a 401 or a refusal of the signed identity: those mean the
 *   Console's own credentials or signing failed, not the user's session, so they become a 502. A signed-identity
 *   refusal keeps the gateway's sentence and code only when both are the gateway's own fixed ones; a 401 with a
 *   code this router doesn't know, or a known code with other text, is the generic 502. A 401 would make
 *   the browser refresh its session and send the request again, a create included. A 5xx is a generic 502,
 *   except 503 no_models and 503 busy, shown as sent. A Console timeout is a 504.
 *
 * Mounted ahead of /api/mindstone (mindstoneMounts.js), whose Admin checks would otherwise take the path.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const {
  gatewayBase,
  gatewayRequest,
  identityRefusal,
} = require('~/server/services/MindStone/gateway');
const { mindStoneUserLimiter } = require('~/server/middleware/limiters/mindstoneUserLimiter');
const {
  MARK_INVALID,
  conversationRefusal,
  isConversationId,
  markBody,
} = require('~/server/services/MindStone/memoryMarks');

const router = express.Router();

/** How long the Console waits for the gateway, unless a row's method says otherwise. */
const TIMEOUT_MS = 15_000;
/** A removal: the gateway waits up to 30 s for the agent's running work before it answers. */
const DELETE_TIMEOUT_MS = 45_000;

/** The gateway's own format check for a User agent id in a route (MindStone-Agent index.ts ROUTE_USER_AGENT_ID). */
const USER_AGENT_ID = /^ua-[a-z0-9]{1,61}$/;

/**
 * The gateway's answer for an agent id this request can't use, byte for byte once sent as JSON
 * (MindStone-Agent index.ts AGENT_UNAVAILABLE_BODY): another user's, an unknown, a removed and a malformed id.
 */
const AGENT_UNAVAILABLE = Object.freeze({
  ok: false,
  error: 'there is no agent with that id that this request can use',
  code: 'agent_unavailable',
});
/** The gateway's answer for a /user path it doesn't have (MindStone-Agent user-api.ts NOT_FOUND). */
const NOT_FOUND = Object.freeze({ ok: false, error: 'not found' });

/** The only 503s whose sentences the browser is shown, as the gateway sent them. */
const SHOWN_503 = new Set(['no_models', 'busy']);

/**
 * The gateway's fixed sentences for a refusal of the signed identity, by code (MindStone-Agent
 * identity-signature.ts REFUSAL_TEXT). Only a refusal that says exactly one of these reaches the browser;
 * anything else, in these codes or any other on a 401, is the generic 502.
 */
const IDENTITY_REFUSAL_TEXT = Object.freeze({
  identity_signature_required:
    'A request that names a user must be signed by the Console. A script using the service token sends no user or role headers.',
  identity_signature_invalid: "The request's identity signature isn't valid.",
  identity_signature_expired:
    "The request's identity signature is outside its time window. Check the Console's and the gateway's clocks, then send it again.",
  identity_signature_replayed: 'This signed request was already used. Send it again.',
  identity_signature_before_restart:
    'The gateway restarted after this request was signed. Send it again.',
  identity_signature_scope: "This identity signature isn't accepted on this route.",
  identity_replay_cache_full:
    "The gateway can't check more signed requests right now. Try again shortly.",
});

const GENERIC_502 = Object.freeze({
  ok: false,
  error: "the MindStone gateway couldn't handle the request",
});

/**
 * The gateway's answer for a conversation id it can't read in a memories path (MindStone-Agent user-api.ts, the
 * conversation-memories row).
 */
const CONVERSATION_INVALID = Object.freeze({
  ok: false,
  error: "a conversation's memories need a conversation id (one line, at most 256 characters)",
  code: 'conversation_invalid',
});

/** An agent id segment in the memory-mark rows (console #432): the gateway's own check. */
const MARK_AGENT_ID = { param: 'agentId', check: (id) => USER_AGENT_ID.test(id) };

/**
 * The route table. Each row: its name; its segments after /api/mindstone/agents (a string is literal, an object
 * a parameter with its check, and the answer when the check fails: the gateway's not-found for an agent id unless
 * the row says otherwise); the methods it takes, each with its options (body: the JSON body is sent;
 * ifMatch: ?ifMatch= is sent as If-Match; mark: the body is a memory mark, checked and rebuilt; timeoutMs); the
 * gateway's 405 text for any other method; and the gateway path, built from the checked parameters. Rows are tried in
 * order, so a literal row comes before a parameter row with as many segments.
 *
 * The two memory-mark rows (console #432) name a conversation (the list's path, the mark's body): it must be the
 * caller's own Console conversation, or the answer is a 404 and nothing is sent.
 */
const ROUTES = [
  {
    name: 'list',
    segments: [],
    methods: { GET: {}, POST: { body: true } },
    notAllowed: 'This route takes GET or POST.',
    gatewayPath: () => '/user/agents',
  },
  {
    name: 'options',
    segments: ['options'],
    methods: { GET: {} },
    notAllowed: 'This route takes GET.',
    gatewayPath: () => '/user/agents/options',
  },
  {
    name: 'agent',
    segments: [{ param: 'agentId', check: (id) => USER_AGENT_ID.test(id) }],
    methods: {
      PATCH: { body: true, ifMatch: true },
      DELETE: { ifMatch: true, timeoutMs: DELETE_TIMEOUT_MS },
    },
    notAllowed: 'This route takes PATCH or DELETE.',
    gatewayPath: ({ agentId }) => `/user/agents/${encodeURIComponent(agentId)}`,
  },
  {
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
      `/user/agents/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(conversationId)}/memories`,
  },
  {
    name: 'memory-feedback',
    segments: [MARK_AGENT_ID, 'memory', 'feedback'],
    methods: { POST: { body: true, mark: true } },
    notAllowed: 'This route takes POST.',
    gatewayPath: ({ agentId }) => `/user/agents/${encodeURIComponent(agentId)}/memory/feedback`,
  },
];

/** Where both entry points mount this router (mindstoneMounts.js). */
const MOUNT = '/api/mindstone/agents';

/**
 * The path after the mount, read as the gateway reads its own path: with the same URL parser (dot segments, raw or
 * encoded, resolved), the mount in its own case, and a trailing slash kept. Express gives this router `/` for
 * `/agents` and `/agents/` alike, matches the mount in any case and resolves no dot segment, so req.path can't be
 * used. undefined when the path isn't under the mount once read that way.
 */
function pathAfterMount(req) {
  let pathname;
  try {
    ({ pathname } = new URL(req.originalUrl, 'http://console.invalid'));
  } catch {
    return undefined;
  }
  if (pathname === MOUNT) {
    return '';
  }
  return pathname.startsWith(`${MOUNT}/`) ? pathname.slice(MOUNT.length) : undefined;
}

/** The path's segments after the mount, each decoded once; undefined for one that doesn't decode. */
function segmentsOf(path) {
  if (path === '') {
    return [];
  }
  return path
    .slice(1)
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return undefined;
      }
    });
}

/**
 * The first row whose segments match (count and literals), with its raw parameter values. A literal must match
 * the segment as sent too, as at the gateway (`option%73` is an id there, not the options row).
 */
function matchRoute(segments, raw) {
  for (const row of ROUTES) {
    if (row.segments.length !== segments.length) {
      continue;
    }
    const params = {};
    const matched = row.segments.every((part, i) => {
      if (typeof part === 'string') {
        return segments[i] === part && raw[i] === part;
      }
      params[part.param] = segments[i];
      return true;
    });
    if (matched) {
      return { row, params };
    }
  }
  return undefined;
}

/**
 * The first parameter that fails its check, or undefined when each passes. A parameter is checked on the segment
 * exactly as the browser sent it, as the gateway checks its raw path (a segment that didn't decode, or that was
 * percent-encoded, never passes). Parameters are checked in path order, so an agent id comes first, as at the gateway.
 */
function failingParam(row, params, raw) {
  return row.segments.find(
    (part, i) =>
      typeof part !== 'string' &&
      !(
        typeof params[part.param] === 'string' &&
        params[part.param] === raw[i] &&
        part.check(params[part.param])
      ),
  );
}

/** One line for the log: the row, the method, the status and the gateway's code, never a body or a user. */
function logLine(row, method, what) {
  return `[mindstone] user agents ${row.name} ${method}: ${what}`;
}

async function relay(req, res) {
  const path = pathAfterMount(req);
  const raw = path ? path.slice(1).split('/') : [];
  // An empty segment (a trailing or a double slash) is no route at the gateway: its path is compared exactly.
  const found =
    path === undefined || raw.includes('') ? undefined : matchRoute(segmentsOf(path), raw);
  if (!found) {
    return res.status(404).json(NOT_FOUND);
  }
  const { row, params } = found;
  const method = req.method;
  const options = Object.hasOwn(row.methods, method) ? row.methods[method] : undefined;
  // The gateway's order: the method first, then the id.
  if (!options) {
    return res.status(405).json({ ok: false, error: row.notAllowed, code: 'method_not_allowed' });
  }
  const failing = failingParam(row, params, raw);
  if (failing) {
    const [status, body] = failing.refusal ?? [404, AGENT_UNAVAILABLE];
    return res.status(status).json(body);
  }
  // A memory mark: exactly { memoryId, conversationId, outcome }, as the gateway checks it; sent as rebuilt.
  const mark = options.mark ? markBody(req.body) : undefined;
  if (options.mark && !mark) {
    return res.status(400).json(MARK_INVALID);
  }
  /** Headers beyond the credentials and identity, which gatewayRequest adds. */
  const headers = {};
  if (options.ifMatch) {
    const ifMatch = req.query?.ifMatch;
    if (ifMatch !== undefined) {
      // A present but malformed etag is refused rather than dropped, so a write never loses its stale-write guard.
      if (typeof ifMatch !== 'string' || ifMatch.length > 100 || !/^"[0-9a-f]+"$/.test(ifMatch)) {
        return res.status(400).json({ ok: false, error: 'ifMatch must be the etag the page read' });
      }
      headers['if-match'] = ifMatch;
    }
  }
  if (
    !gatewayBase() ||
    !process.env.MINDSTONE_GATEWAY_TOKEN ||
    !process.env.MINDSTONE_ADMIN_TOKEN
  ) {
    return res.status(503).json({ ok: false, error: 'the MindStone gateway is not configured' });
  }
  const userId = req.user?.id ?? req.user?._id;
  if (!userId) {
    return res.status(401).json({ ok: false, error: 'no signed-in user' });
  }
  // The conversation a memory-mark row names must be the caller's own: another person's and an unknown one get the
  // same 404, and nothing is sent.
  const conversationId = mark?.conversationId ?? params.conversationId;
  if (conversationId !== undefined) {
    const refusal = await conversationRefusal(conversationId, userId, `user agents ${row.name}`);
    if (refusal) {
      return res.status(refusal.status).json(refusal.body);
    }
  }
  try {
    const response = await gatewayRequest({
      path: row.gatewayPath(params),
      method,
      // The session's own user and its real role: the gateway's owner key comes from the user id.
      identity: { userId: String(userId), role: String(req.user?.role ?? '') },
      admin: true,
      headers,
      ...(options.body
        ? { contentType: 'application/json', body: JSON.stringify(mark ?? req.body ?? {}) }
        : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
    });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (json === null || typeof json !== 'object' || Array.isArray(json)) {
      logger.warn(logLine(row, method, `the gateway answered ${response.status} without JSON`));
      return res.status(502).json(GENERIC_502);
    }
    const refusal = identityRefusal(response.status, json);
    if (refusal) {
      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === json.error;
      logger.error(
        logLine(
          row,
          method,
          `the gateway refused the signed identity (${refusal.body.code}${fixed ? '' : ', not its usual sentence'})`,
        ),
      );
      return fixed
        ? res.status(refusal.status).json(refusal.body)
        : res.status(502).json(GENERIC_502);
    }
    if (response.status === 401) {
      if (json.code !== undefined) {
        // A code this router doesn't know: nothing of it reaches the browser.
        logger.error(
          logLine(row, method, 'the gateway answered 401 with a code the Console does not know'),
        );
        return res.status(502).json(GENERIC_502);
      }
      // Passed through, the browser would refresh its session and send the request again.
      logger.error(logLine(row, method, "the gateway refused the Console's credentials (401)"));
      return res.status(502).json({
        ok: false,
        error: "the MindStone gateway refused the Console's credentials",
      });
    }
    if (response.status === 503 && SHOWN_503.has(json.code) && typeof json.error === 'string') {
      return res.status(503).json({
        ok: false,
        error: json.error,
        code: json.code,
        ...(typeof json.field === 'string' ? { field: json.field } : {}),
      });
    }
    if (response.status >= 500) {
      logger.warn(
        logLine(
          row,
          method,
          `the gateway answered ${response.status}${typeof json.code === 'string' ? ` (${json.code})` : ''}`,
        ),
      );
      return res.status(502).json(GENERIC_502);
    }
    return res.status(response.status).json(json);
  } catch (error) {
    // Logged by the error's name only: a fetch error's message can quote a URL or a header.
    if (error?.name === 'TimeoutError') {
      logger.warn(logLine(row, method, 'the gateway did not answer in time'));
      return res.status(504).json({
        ok: false,
        error: "the MindStone gateway didn't answer in time; it may still finish",
        code: 'gateway_timeout',
      });
    }
    logger.warn(logLine(row, method, `the gateway could not be reached (${error?.name})`));
    return res.status(502).json({ ok: false, error: "the MindStone gateway didn't answer" });
  }
}

router.use((_req, res, next) => {
  // Every answer, the sign-in and limiter refusals included: each user's agents are their own.
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(requireJwtAuth);
// Each signed-in user: at most 10 requests a second, shared with usage, plan and model names.
router.use(mindStoneUserLimiter);
router.use((req, res) => relay(req, res));

module.exports = router;
module.exports.ROUTES = ROUTES;
module.exports.TIMEOUT_MS = TIMEOUT_MS;
module.exports.USER_AGENT_ID = USER_AGENT_ID;
module.exports.AGENT_UNAVAILABLE = AGENT_UNAVAILABLE;
