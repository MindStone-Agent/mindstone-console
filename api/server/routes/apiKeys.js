const express = require('express');
const { generateCheckAccess, createApiKeyHandlers } = require('@librechat/api');
const { PermissionTypes, Permissions } = require('librechat-data-provider');
const {
  getAgentApiKeyById,
  createAgentApiKey,
  deleteAgentApiKey,
  listAgentApiKeys,
  getRoleByName,
} = require('~/models');
const { requireJwtAuth } = require('~/server/middleware');
const accountIsBanned = require('~/cache/accountBan');

const router = express.Router();

/**
 * MindStone Console #316: a banned account makes no agent API key. It is answered as the sign-in
 * check answers an account it can't find, and no key is created.
 */
const refuseBannedAccount = async (req, res, next) => {
  try {
    if (await accountIsBanned(req.user?.id ?? req.user?._id)) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    return next();
  } catch (error) {
    return next(error);
  }
};

const handlers = createApiKeyHandlers({
  createAgentApiKey,
  listAgentApiKeys,
  deleteAgentApiKey,
  getAgentApiKeyById,
});

const checkRemoteAgentsUse = generateCheckAccess({
  permissionType: PermissionTypes.REMOTE_AGENTS,
  permissions: [Permissions.USE],
  getRoleByName,
});

router.post('/', requireJwtAuth, refuseBannedAccount, checkRemoteAgentsUse, handlers.createApiKey);

router.get('/', requireJwtAuth, checkRemoteAgentsUse, handlers.listApiKeys);

router.get('/:id', requireJwtAuth, checkRemoteAgentsUse, handlers.getApiKey);

router.delete('/:id', requireJwtAuth, checkRemoteAgentsUse, handlers.deleteApiKey);

module.exports = router;
