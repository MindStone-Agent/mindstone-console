/**
 * MindStone Console: display names for MindStone's models (#53). The gateway
 * lists each agent as the model mindstone/<agentId>; the model menu shows the
 * agent's name instead. Any signed-in user may read the names (everyone picks
 * a model), so this reads only the agents' ids and names from the gateway's
 * admin status, with the Console's own credentials, and returns nothing else.
 * Names are kept for ten seconds; a gateway that can't be read gives no names
 * (the menu then shows the ids), never an error.
 *
 * An agent may also carry a one-line description, shown under its name in the
 * menu. It is returned beside the names, for the agents that have one, from
 * the same read and the same cache. The gateway checks it when it is set: one
 * line of plain text, at most 160 characters. It is checked again here, by the
 * same rule the Settings card applies before it saves, and a description that
 * fails is left out whole, never repaired and shown: the menu then shows the
 * agent's name alone. Names keep their own handling (hidden characters taken
 * out, cut to 80).
 *
 * Who gets which names (#204): the admin status lists every agent, including
 * those the gateway keeps for Admins (`routing.nonOwnerAgents`). An Admin gets
 * them all. Anyone else gets the names and descriptions of the agents in their
 * own model list only: the gateway's `/v1/models` asked with their own user id
 * and role, as the MindStone endpoint asks it for the model menu. The gateway
 * decides who may address which agent; the Console only keeps what it lists.
 * That list is read on each request and never kept, so one user's list can't
 * reach another. A list that can't be read gives no names, never an error.
 * Both reads are signed by the Console (MindStone-Agent #394), with the identity each names.
 *
 * Who answered (#250): anyone else's answer also carries `answeredBy`, the rule for which agent
 * answers their replies, made by `answeredByFor` (packages/api) from the list read for this
 * request. An Admin gets none, and neither does a User whose list couldn't be read.
 *
 * The caller's own agents (console #268): with Users' agents on (MindStone-Agent #391), the
 * gateway's `/v1/models` also lists the caller's own User agents, `mindstone/ua-<id>`, each with
 * its name. Every caller's list is read for them, an Admin's included, and their names are taken
 * from it; their purposes, shown as their descriptions, come from one more read of the gateway's
 * `GET /user/agents` as the caller, only when the list holds one of their agents. Both are made
 * for this request and never kept: the shared names above hold the configured agents only, and
 * their read drops any `ua-` id, so one user's agent can never reach another user's menu.
 */
const express = require('express');
const { answeredByFor } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { isMindStoneAdmin } = require('~/server/services/MindStone/admin');
const {
  gatewayBase,
  gatewayRequest,
  identityRefusal,
  CONSOLE_IDENTITY,
} = require('~/server/services/MindStone/gateway');
const { mindStoneUserLimiter } = require('~/server/middleware/limiters/mindstoneUserLimiter');

const router = express.Router();

/** How long names are kept: an agent renamed on the gateway shows under its new name within this, plus the browser's own wait. */
const CACHE_MS = 10_000;
/** A failed read is remembered too, so a down gateway isn't asked on every request. */
const FAILURE_CACHE_MS = 30_000;
const NAME_MAX = 80;
/** The gateway's limit for an agent's description. */
const DESCRIPTION_MAX = 160;
const NOTHING = { names: {}, descriptions: {} };
let cached = { at: 0, value: null, ttl: CACHE_MS };
/** One gateway read at a time, shared by the requests that arrive while it runs. */
let pending = null;
/** Moves on each clear, so a read started before a clear never fills the cache after it. */
let generation = 0;

/**
 * What a description may not hold, as on the gateway and in the Settings card: control,
 * format and surrogate characters, line and paragraph separators, blank fillers, and a
 * run of five or more combining marks.
 */
const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\u034F\u115F\u1160\u3164\uFFA0\u2800]|\p{M}{5,}/u;

/** Control, bidi and zero-width characters out: a name can't disguise itself in the menu. */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/**
 * The error for a gateway answer that isn't OK: its status, and the code when the gateway refused the Console's
 * signed identity, so the log says which (a clock out of step, a request to send again). The names stay empty either
 * way: this route gives no names rather than an error.
 */
async function gatewayError(what, response) {
  let code = '';
  try {
    code = identityRefusal(response.status, await response.json())?.body.code ?? '';
  } catch {
    code = '';
  }
  return new Error(`gateway ${what} ${response.status}${code ? ` ${code}` : ''}`);
}

/**
 * The titles setup gives an agent before its identity has a name of its own. The gateway sends the
 * identity file's heading as the name with no placeholder flag, so the Console decides: "Default
 * MindStone Agent" is the heading MindStone-Agent's installer writes (scripts/init-runtime.sh), and
 * "MindStone Agent" and "MindStone Agent Identity Pending" are the titles earlier setups used.
 */
const PLACEHOLDER_TITLE = /^(?:default )?mindstone agent(?: identity pending)?$/i;

/** An agent without a name of its own reads as MindStone, not as its id or setup's placeholder. */
function fallbackName(id) {
  return id === 'default' ? 'MindStone' : `MindStone (${id})`;
}

/**
 * The prefix the gateway reserves for User agents (MindStone-Agent index.ts ROUTE_USER_AGENT_ID), in any case: on a
 * case-insensitive disk `UA-abc1` is the folder of User agent `ua-abc1` (mindstone-core hasReservedPrefix). The
 * status lists configured agents only; an id with this prefix there is skipped all the same, so the shared names
 * can never hold a User agent, whatever the gateway sends.
 */
const RESERVED_USER_AGENT_PREFIX = /^ua-/i;
/** A User agent's model in a caller's `/v1/models` list. */
const USER_AGENT_MODEL = /^mindstone\/(ua-[a-z0-9]{1,61})$/;

/** An id the shared names may hold: a configured agent's, never a User agent's. */
function sharedAgentId(id) {
  return (
    typeof id === 'string' && /^[A-Za-z0-9_.-]+$/.test(id) && !RESERVED_USER_AGENT_PREFIX.test(id)
  );
}

/** { "mindstone/<agentId>": name } from the status agents list; anything malformed is skipped. */
function namesFromStatus(body) {
  const agents = body?.system?.agents;
  const names = {};
  if (!Array.isArray(agents)) return names;
  for (const agent of agents) {
    const id = agent?.agentId;
    const title = typeof agent?.name === 'string' ? agent.name.replace(HIDDEN, '').trim() : '';
    if (!sharedAgentId(id)) continue;
    const name = title && !PLACEHOLDER_TITLE.test(title) ? title : fallbackName(id);
    names[`mindstone/${id}`] = name.slice(0, NAME_MAX);
  }
  // Two agents with one name would be two identical rows in the menu: each then says which it is.
  // Done until no two are alike: a name with its id added can meet another agent's own name.
  for (let pass = 0; pass < 3; pass += 1) {
    const counts = new Map();
    for (const name of Object.values(names)) counts.set(name, (counts.get(name) ?? 0) + 1);
    let changed = false;
    for (const [key, name] of Object.entries(names)) {
      if (counts.get(name) > 1) {
        const id = key.slice('mindstone/'.length);
        const room = Math.max(1, NAME_MAX - id.length - 3);
        names[key] = `${name.slice(0, room)} (${id})`.slice(0, NAME_MAX);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return names;
}

/**
 * { "mindstone/<agentId>": description } for the agents that have one that passes the rule:
 * text, one line, nothing hidden, within the gateway's limit once trimmed. One that fails is
 * dropped, not stripped or cut. An agent the names skip is skipped here.
 */
function descriptionsFromStatus(body) {
  const agents = body?.system?.agents;
  const descriptions = {};
  if (!Array.isArray(agents)) return descriptions;
  for (const agent of agents) {
    const id = agent?.agentId;
    if (!sharedAgentId(id)) continue;
    const text = plainDescription(agent.description);
    if (text) descriptions[`mindstone/${id}`] = text;
  }
  return descriptions;
}

/**
 * A description that passes the rule, trimmed: text, one line, nothing hidden, within the gateway's limit.
 * Undefined for one that fails, which is dropped whole, never stripped or cut.
 */
function plainDescription(value) {
  // Checked as it came, before trimming: a line break at either end fails too.
  if (typeof value !== 'string' || NOT_PLAIN.test(value)) return undefined;
  const text = value.trim();
  // Counted in characters, as the gateway counts them: an emoji is one.
  if (!text || [...text].length > DESCRIPTION_MAX) return undefined;
  return text;
}

async function readNames() {
  const base = gatewayBase();
  const token = process.env.MINDSTONE_GATEWAY_TOKEN;
  const adminToken = process.env.MINDSTONE_ADMIN_TOKEN;
  if (!base || !token || !adminToken) return NOTHING;
  const response = await gatewayRequest({
    path: '/admin/status',
    // The Console itself asks, not a user (MindStone-Agent #786: only a `system` call may use this id).
    identity: CONSOLE_IDENTITY,
    system: true,
    admin: true,
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw await gatewayError('status', response);
  const body = await response.json();
  return { names: namesFromStatus(body), descriptions: descriptionsFromStatus(body) };
}

/** The names and descriptions, from the cache or one shared gateway read; never throws. */
function currentNames() {
  if (cached.value && Date.now() - cached.at < cached.ttl) return Promise.resolve(cached.value);
  if (!pending) {
    const started = generation;
    const read = readNames()
      .then((value) => {
        if (started === generation) {
          cached = { at: Date.now(), value, ttl: CACHE_MS };
        }
        return value;
      })
      .catch((error) => {
        logger.warn(
          '[mindstone] could not read agent names for the model menu:',
          error?.message ?? error,
        );
        if (started === generation) {
          cached = { at: Date.now(), value: NOTHING, ttl: FAILURE_CACHE_MS };
        }
        return NOTHING;
      })
      .finally(() => {
        if (pending === read) {
          pending = null;
        }
      });
    pending = read;
  }
  return pending;
}

/**
 * Drops the kept names, and any read still in flight, so the next request reads the gateway
 * again. The admin proxy calls it after a write that can change the agents' names or descriptions,
 * when the gateway accepted it (the rule is `agentWriteChangesNames` in packages/api): a configured
 * agent created, changed or removed (console #250), an approved agent name change (MindStone-Agent
 * #543), and an agents config change (such as a description saved in Settings). A names read right
 * after the write then lists the agent as it now is.
 */
function clearNamesCache() {
  generation += 1;
  cached = { at: 0, value: null, ttl: CACHE_MS };
  pending = null;
}

/** Whether the Console can ask the gateway for a user's own list: its address and service token are set. */
function canReadCallerModels() {
  return Boolean(gatewayBase() && process.env.MINDSTONE_GATEWAY_TOKEN);
}

/** A User agent's name from the caller's own list: hidden characters out, cut to 80. Nothing left is no name. */
function ownAgentName(value) {
  if (typeof value !== 'string') return undefined;
  const name = value.replace(HIDDEN, '').trim().slice(0, NAME_MAX).trim();
  return name || undefined;
}

/**
 * What the gateway lists for this user: its `/v1/models` at the MindStone endpoint's base URL, with the headers
 * the endpoint sends for it. The role header is always sent, empty when the user has none, as the endpoint sends
 * it: the gateway reads a request with no role header as its owner's own client. Gives `ids`, every model id in
 * the list, and `ownNames`, { "mindstone/ua-<id>": name } for the caller's own User agents that the list names
 * (an entry with no name gets none: the menu leaves it out rather than show its id). Made for this request
 * only. Throws when the list can't be read.
 */
async function readCallerModels(user) {
  const base = gatewayBase();
  const userId = user?.id ?? user?._id?.toString?.() ?? '';
  // MINDSTONE_GATEWAY_URL's own /models (the endpoint's model list), as a path from the gateway's root.
  const endpointPath = (process.env.MINDSTONE_GATEWAY_URL ?? '')
    .replace(/\/+$/, '')
    .slice(base.length);
  const response = await gatewayRequest({
    path: `${endpointPath}/models`,
    identity: { userId, role: typeof user?.role === 'string' ? user.role : '' },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw await gatewayError('models', response);
  const body = await response.json();
  if (!Array.isArray(body?.data)) throw new Error('gateway models: no list');
  const ids = new Set();
  const ownNames = {};
  for (const model of body.data) {
    const id = model?.id;
    if (typeof id !== 'string') continue;
    ids.add(id);
    const name = USER_AGENT_MODEL.test(id) ? ownAgentName(model.name) : undefined;
    if (name) ownNames[id] = name;
  }
  return { ids, ownNames };
}

/**
 * The purposes of the caller's own agents that `ownNames` holds, as their descriptions: the gateway's
 * `GET /user/agents` asked as the caller (the session's id and real role, with the admin credential the /user
 * routes take, signed in request scope), as the user agents router asks it. Each purpose is held to the same rule
 * as a configured agent's description, and one that fails is left out. Made for this request only. A read that
 * fails gives no purposes, never an error: the names are still sent. Logged by status and code only.
 */
async function readOwnPurposes(user, ownNames) {
  if (!process.env.MINDSTONE_ADMIN_TOKEN) return {};
  const userId = user?.id ?? user?._id?.toString?.() ?? '';
  try {
    const response = await gatewayRequest({
      path: '/user/agents',
      identity: { userId: String(userId), role: String(user?.role ?? '') },
      admin: true,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw await gatewayError('user agents', response);
    const body = await response.json();
    const purposes = {};
    for (const agent of Array.isArray(body?.agents) ? body.agents : []) {
      const model = typeof agent?.id === 'string' ? `mindstone/${agent.id}` : '';
      if (!Object.hasOwn(ownNames, model)) continue;
      const text = plainDescription(agent.purpose);
      if (text) purposes[model] = text;
    }
    return purposes;
  } catch (error) {
    // The error's own message: a status and a code, or a fetch error's name, never a body or a name.
    logger.warn(
      "[mindstone] could not read the user's own agents for the model menu's descriptions:",
      error?.name === 'TimeoutError' ? 'timeout' : (error?.message ?? error),
    );
    return {};
  }
}

/** Only the entries whose model id is in `ids`. */
function only(map, ids) {
  return Object.fromEntries(Object.entries(map).filter(([model]) => ids.has(model)));
}

/**
 * The names and descriptions this user may see, and who answers their replies; never throws. Every object it
 * gives is new for this request: the shared names are read, never written.
 */
async function namesFor(user) {
  const all = await currentNames();
  const isAdmin = isMindStoneAdmin(user);
  if (!canReadCallerModels()) return isAdmin ? all : NOTHING;
  let listed;
  try {
    listed = await readCallerModels(user);
  } catch (error) {
    logger.warn(
      "[mindstone] could not read the user's model list for the model menu's names:",
      error?.message ?? error,
    );
    // An Admin keeps every configured agent's name, as before their own agents were read.
    return isAdmin ? all : NOTHING;
  }
  const { ids, ownNames } = listed;
  const ownPurposes = Object.keys(ownNames).length > 0 ? await readOwnPurposes(user, ownNames) : {};
  if (isAdmin) {
    return {
      names: { ...all.names, ...ownNames },
      descriptions: { ...all.descriptions, ...ownPurposes },
    };
  }
  const answeredBy = answeredByFor({ isAdmin, ids });
  return {
    names: { ...only(all.names, ids), ...ownNames },
    descriptions: { ...only(all.descriptions, ids), ...ownPurposes },
    answeredBy,
  };
}

// Each signed-in user: at most 10 requests a second across usage, plan and model names (MindStone-Agent #394).
router.get('/', requireJwtAuth, mindStoneUserLimiter, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { names, descriptions, answeredBy } = await namesFor(req.user);
  return res.json(answeredBy ? { names, descriptions, answeredBy } : { names, descriptions });
});

router.namesFromStatus = namesFromStatus;
/** The kept shared names, for the specs: they must never hold a User agent (console #268). */
router.cachedNamesForTest = () => cached.value;
router.descriptionsFromStatus = descriptionsFromStatus;
router.clearNamesCache = clearNamesCache;
/** The specs' name for the same clear. */
router.resetCache = clearNamesCache;

module.exports = router;
