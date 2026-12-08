/**
 * MindStone Console: the signed-in person's Theme and Mode (console #154), kept on their user record
 * (personalization.theme and personalization.themeMode) so the choice follows them to any browser.
 *
 * GET returns what's saved (each value, or null when they've never chosen). PUT saves either or both;
 * an unknown value is a 400, and nothing is saved. A person only ever reads and writes their own.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const THEMES = ['aviator', 'classic', 'high-contrast', 'brand'];
const MODES = ['light', 'dark', 'system'];

const shape = (user) => ({
  theme: THEMES.includes(user?.personalization?.theme) ? user.personalization.theme : null,
  mode: MODES.includes(user?.personalization?.themeMode) ? user.personalization.themeMode : null,
});

router.get('/', requireJwtAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const user = await db.getUserById(req.user.id, 'personalization');
    if (!user) {
      return res.status(404).json({ error: 'no such user' });
    }
    return res.json(shape(user));
  } catch (error) {
    logger.error('[mindstone-appearance] read failed', error);
    return res.status(500).json({ error: 'could not read your theme' });
  }
});

router.put('/', requireJwtAuth, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const body = req.body ?? {};
  const update = {};
  if (body.theme !== undefined) {
    if (!THEMES.includes(body.theme)) {
      return res.status(400).json({ error: `theme must be one of: ${THEMES.join(', ')}` });
    }
    update.theme = body.theme;
  }
  if (body.mode !== undefined) {
    if (!MODES.includes(body.mode)) {
      return res.status(400).json({ error: `mode must be one of: ${MODES.join(', ')}` });
    }
    update.themeMode = body.mode;
  }
  if (Object.keys(update).length === 0) {
    return res.status(400).json({ error: 'send theme, mode, or both' });
  }
  try {
    // Only these two fields: updateUser would also clear expiresAt on an unverified account.
    const user = await db.updateUserAppearance(req.user.id, update);
    if (!user) {
      return res.status(404).json({ error: 'no such user' });
    }
    return res.json(shape(user));
  } catch (error) {
    logger.error('[mindstone-appearance] save failed', error);
    return res.status(500).json({ error: 'could not save your theme' });
  }
});

module.exports = router;
