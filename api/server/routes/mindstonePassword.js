/**
 * MindStone Console #160: POST /api/user/password, a signed-in person changes their own password
 * (and clears a temporary one). Mounted ahead of LibreChat's /api/user router so that file stays as
 * upstream has it.
 */
const express = require('express');
const { requireJwtAuth, loginLimiter } = require('~/server/middleware');
const { changePasswordController } = require('~/server/services/MindStone/changePassword');

const router = express.Router();
router.post('/', requireJwtAuth, loginLimiter, changePasswordController);

module.exports = router;
