const { GenerationJobManager, getOwnedGeneration } = require('@librechat/api');

/**
 * The one door for every route that names an existing generation by its id (stop, interrupt,
 * arm, resume, stream, status, messages). It reads the generation for the signed-in user and
 * returns it only when that user owns it, in the same tenant; anyone else's comes back as
 * `undefined`, exactly as a missing one. Call it first, before any state check, and answer
 * `undefined` with the route's own missing-id answer.
 *
 * @param {import('express').Request} req
 * @param {string} streamId
 * @returns {Promise<object | undefined>}
 */
function ownedGenerationOrMissing(req, streamId) {
  return getOwnedGeneration(streamId, req.user, GenerationJobManager);
}

module.exports = { ownedGenerationOrMissing };
