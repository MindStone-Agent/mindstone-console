/**
 * A person's own marks on a memory (MindStone-Agent #188, console #432): the checks both proxies make before they
 * forward the list of memories that came up in a conversation, or a mark ("This helped", "This prevented a
 * mistake") on one of them. The admin proxy (routes/mindstone.js) and the user agents router
 * (routes/mindstoneUserAgents.js) use the same rules:
 * - the conversation is the caller's own Console conversation: another person's and an unknown one get the same 404,
 *   and nothing reaches the gateway;
 * - a mark's body is exactly { memoryId, conversationId, outcome }, checked as the gateway checks it, and the body
 *   sent on is rebuilt from those three checked values only.
 */
const { logger } = require('@librechat/data-schemas');

/** A conversation id as the gateway takes one: one line of 1 to 256 characters. `.` and `..` are never one here. */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const CONVERSATION_ID = /^[^\u0000-\u001F\u007F]{1,256}$/;

/** The one answer for a conversation that isn't the caller's, or doesn't exist: nothing says which. */
const CONVERSATION_NOT_FOUND = Object.freeze({
  ok: false,
  error: 'there is no conversation with that id that this request can use',
  code: 'conversation_not_found',
});

/** The gateway's own sentence for a mark it can't read (MindStone-Agent agent-data-routes.ts FEEDBACK_SHAPE). */
const FEEDBACK_SHAPE =
  'send { "memoryId" (or "chunkId"), "conversationId" (the conversation it came up in), "outcome" ("helped" or "prevented") }';
const MARK_INVALID = Object.freeze({ ok: false, error: FEEDBACK_SHAPE, code: 'invalid' });

/** The answer when the conversation's owner can't be read: nothing is sent. */
const OWNER_UNREADABLE = Object.freeze({
  ok: false,
  error: 'the conversation could not be checked',
});

const MARK_KEYS = ['memoryId', 'conversationId', 'outcome'];
const OUTCOMES = new Set(['helped', 'prevented']);

/** True for a conversation id the Console forwards: the gateway's shape, and never a dot segment. */
function isConversationId(value) {
  return (
    typeof value === 'string' && CONVERSATION_ID.test(value) && value !== '.' && value !== '..'
  );
}

/**
 * A mark's body as it is sent on, or undefined when the body isn't one: a plain object with exactly memoryId,
 * conversationId and outcome; memoryId a string of 1 to 1024 characters once trimmed, with no control character (a
 * local document's free-form id passes); conversationId a conversation id; outcome helped or prevented.
 */
function markBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }
  if (Object.getPrototypeOf(body) !== Object.prototype && Object.getPrototypeOf(body) !== null) {
    return undefined;
  }
  const keys = Object.keys(body);
  if (keys.length !== MARK_KEYS.length || !MARK_KEYS.every((key) => Object.hasOwn(body, key))) {
    return undefined;
  }
  const memoryId = typeof body.memoryId === 'string' ? body.memoryId.trim() : '';
  // eslint-disable-next-line no-control-regex -- the gateway's own rule: no control character in an id
  if (memoryId.length < 1 || memoryId.length > 1024 || /[\u0000-\u001f]/.test(memoryId)) {
    return undefined;
  }
  if (!isConversationId(body.conversationId) || !OUTCOMES.has(body.outcome)) {
    return undefined;
  }
  return { memoryId, conversationId: body.conversationId, outcome: body.outcome };
}

/**
 * Whether the conversation is the user's own, read from the Console's own record (LibreChat's conversation owner),
 * by the user and the conversation id together, so only the caller's own record can match. false for an unknown
 * conversation and for another person's alike. Throws when the record can't be read.
 */
async function ownsConversation(conversationId, userId) {
  // Required here, not at load: the routers load without a database in their specs.
  const { getConvo } = require('~/models');
  const conversation = await getConvo(String(userId), conversationId);
  return Boolean(conversation) && String(conversation.user) === String(userId);
}

/**
 * The refusal for a conversation the caller can't use, or undefined when it is theirs: 404 CONVERSATION_NOT_FOUND,
 * or 500 when the owner can't be read. `where` names the route in the log, never the id or the user.
 */
async function conversationRefusal(conversationId, userId, where) {
  try {
    if (await ownsConversation(conversationId, userId)) {
      return undefined;
    }
  } catch (error) {
    logger.error(
      `[mindstone] ${where}: the conversation's owner could not be read (${error?.name})`,
    );
    return { status: 500, body: OWNER_UNREADABLE };
  }
  return { status: 404, body: CONVERSATION_NOT_FOUND };
}

module.exports = {
  CONVERSATION_ID,
  CONVERSATION_NOT_FOUND,
  FEEDBACK_SHAPE,
  MARK_INVALID,
  OWNER_UNREADABLE,
  conversationRefusal,
  isConversationId,
  markBody,
};
