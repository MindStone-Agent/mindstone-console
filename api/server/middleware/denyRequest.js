const crypto = require('crypto');
const { sendEvent, resolveDeniedChatConversation } = require('@librechat/api');
const { getResponseSender } = require('librechat-data-provider');
const { sendError } = require('~/server/middleware/error');
const { saveMessage, searchConversation } = require('~/models');

/**
 * Denies a request by sending an error message and optionally saves the user's message.
 *
 * The message (and the error reply) is saved only into a stored conversation the caller owns,
 * verified here; a denial that names any other conversation, or none that is stored, saves nothing.
 *
 * @async
 * @function
 * @param {Object} req - Express request object.
 * @param {Object} req.body - The body of the request.
 * @param {string} [req.body.messageId] - The ID of the message.
 * @param {string} [req.body.conversationId] - The ID of the conversation.
 * @param {string} [req.body.parentMessageId] - The ID of the parent message.
 * @param {string} req.body.text - The text of the message.
 * @param {Object} res - Express response object.
 * @param {string} errorMessage - The error message to be sent.
 * @param {boolean} [persist=true] - Whether this denial can persist into a verified owned conversation.
 * @returns {Promise<Object>} A promise that resolves with the error response.
 * @throws {Error} Throws an error if there's an issue saving the message or sending the error.
 */
const denyRequest = async (req, res, errorMessage, persist = true) => {
  let responseText = errorMessage;
  if (typeof errorMessage === 'object') {
    responseText = JSON.stringify(errorMessage);
  }

  const { messageId, conversationId: _convoId, parentMessageId, text } = req.body;
  const conversationId = _convoId ?? crypto.randomUUID();

  const userMessage = {
    sender: 'User',
    messageId: messageId ?? crypto.randomUUID(),
    parentMessageId,
    conversationId,
    isCreatedByUser: true,
    text,
  };
  sendEvent(res, { message: userMessage, created: true });

  const conversation = await resolveDeniedChatConversation(req, searchConversation, persist);
  const shouldSaveMessage = conversation != null;

  if (shouldSaveMessage) {
    await saveMessage(
      {
        userId: req?.user?.id,
        isTemporary: conversation.isTemporary ?? req.body.isTemporary,
        expiredAt: conversation.expiredAt,
        interfaceConfig: req?.config?.interfaceConfig,
      },
      { ...userMessage, user: req.user.id },
      { context: `api/server/middleware/denyRequest.js - ${responseText}` },
    );
  }

  return await sendError(req, res, {
    sender: getResponseSender(req.body),
    messageId: crypto.randomUUID(),
    conversationId,
    parentMessageId: userMessage.messageId,
    text: responseText,
    shouldSaveMessage,
    user: req.user.id,
  });
};

module.exports = denyRequest;
