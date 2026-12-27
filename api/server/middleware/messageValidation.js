const { createMessageRequestMiddleware, isPendingActionStale } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { getConvoOwnership } = require('~/models');
const { ownedGenerationOrMissing } = require('~/server/middleware/validate/ownedGeneration');

module.exports = createMessageRequestMiddleware({
  getConvo: getConvoOwnership,
  getOwnedJob: (conversationId, user) => ownedGenerationOrMissing({ user }, conversationId),
  isPendingActionStale,
  logger,
});
