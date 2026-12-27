const { isEnabled } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { Constants, ViolationTypes, Time } = require('librechat-data-provider');
const denyRequest = require('~/server/middleware/denyRequest');
const { logViolation, getLogStores } = require('~/cache');
const { searchConversation } = require('~/models');

const { USE_REDIS, CONVO_ACCESS_VIOLATION_SCORE: score = 0 } = process.env ?? {};

/**
 * Helper function to get conversationId from different request body structures.
 * @param {Object} body - The request body.
 * @returns {string|undefined} The conversationId.
 */
const getConversationId = (body) => {
  return body.conversationId ?? body.arg?.conversationId;
};

/**
 * The answer to a request for a conversation the user may not use: the conversation-access
 * refusal (logged as a violation when the cache store is available). Chat start gives this
 * same answer for an id whose live generation belongs to someone else, so the two read alike.
 * @param {ServerRequest} req
 * @param {Express.Response} res
 * @param {object | null | undefined} [cache] - the violations store; read when not given
 */
const refuseConvoAccess = async (req, res, cache = getLogStores(ViolationTypes.CONVO_ACCESS)) => {
  const type = ViolationTypes.CONVO_ACCESS;
  const errorMessage = {
    type,
    error: 'User not authorized for this conversation',
  };

  if (cache) {
    await logViolation(req, res, type, errorMessage, score);
  }
  /** An access refusal never saves the caller's message, not even into a conversation of theirs. */
  return await denyRequest(req, res, errorMessage, false);
};

/**
 * Middleware to validate user's authorization for a conversation.
 *
 * This middleware checks if a user has the right to access a specific conversation.
 * If the user doesn't have access, an error is returned. If the conversation doesn't exist,
 * a not found error is returned. If the access is valid, the middleware allows the request to proceed.
 * If the `cache` store is not available, the middleware will skip its logic.
 *
 * @function
 * @param {ServerRequest} req - Express request object containing user information.
 * @param {Express.Response} res - Express response object.
 * @param {function} next - Express next middleware function.
 * @throws {Error} Throws an error if the user doesn't have access to the conversation.
 */
const validateConvoAccess = async (req, res, next) => {
  const namespace = ViolationTypes.CONVO_ACCESS;
  const cache = getLogStores(namespace);

  const conversationId = getConversationId(req.body);

  if (!conversationId || conversationId === Constants.NEW_CONVO) {
    req.resolvedConversation = null;
    return next();
  }

  const userId = req.user?.id ?? req.user?._id ?? '';
  const key = `${isEnabled(USE_REDIS) ? namespace : ''}:${userId}:${conversationId}`;

  try {
    if (cache) {
      const cachedAccess = await cache.get(key);
      // An access marker contains no retention policy. Resolve it once at admission
      // when independent deadlines are active, then reuse the document downstream.
      const needsRetention =
        req.config?.interfaceConfig?.retentionMode === 'all' &&
        req.config.interfaceConfig.generalChatRetention !== undefined;
      if (cachedAccess === 'authorized' && !needsRetention) {
        return next();
      }
    }

    /** One read serves the subagent guard, agent initialization, and the first save via
     *  `req.resolvedConversation`. `messages` is the only unbounded field and no consumer
     *  reads it, so it stays excluded — ownership is not yet known at this point. */
    const conversation = await searchConversation(conversationId, '-messages');

    if (!conversation) {
      req.resolvedConversation = null;
      return next();
    }

    if (conversation.user !== userId) {
      return await refuseConvoAccess(req, res, cache);
    }

    if (cache) {
      /** The marker only short-circuits the next check; the violations store is file-backed
       *  without Redis and its debounced write takes ~100ms, so it must not gate this request. */
      cache.set(key, 'authorized', Time.TEN_MINUTES).catch((error) => {
        logger.warn('[validateConvoAccess] Failed to cache conversation access', error);
      });
    }
    req.resolvedConversation = conversation;
    next();
  } catch (error) {
    console.error('Error validating conversation access:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = validateConvoAccess;
module.exports.refuseConvoAccess = refuseConvoAccess;
