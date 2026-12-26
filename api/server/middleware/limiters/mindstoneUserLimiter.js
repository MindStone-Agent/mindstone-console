/**
 * MindStone Console: a per-user limit on the routes any signed-in user can use to reach the MindStone
 * gateway (usage, plan and model names, MindStone-Agent #394; a User's own agents, console #267). Each
 * signed request the gateway accepts is held for a short time so it can't be used twice, and this keeps
 * one user's share of that small: at most 10 requests a second per user, counted across those routes,
 * with 429 past it. The Admin pages' proxy is not limited here.
 */
const rateLimit = require('express-rate-limit');
const { limiterCache } = require('@librechat/api');

/** Requests a second, per signed-in user. */
const MINDSTONE_USER_MAX = 10;
const MINDSTONE_USER_WINDOW_MS = 1000;

const userKey = (req) => String(req.user?.id ?? req.user?._id ?? '');

const mindStoneUserLimiter = rateLimit({
  windowMs: MINDSTONE_USER_WINDOW_MS,
  limit: MINDSTONE_USER_MAX,
  // Only after sign-in: requireJwtAuth runs first and refuses anyone else.
  skip: (req) => userKey(req) === '',
  keyGenerator: userKey,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) =>
    res.status(429).json({
      ok: false,
      error: 'Too many requests to MindStone. Try again in a moment.',
      code: 'rate_limited',
    }),
  store: limiterCache('mindstone_user_limiter'),
});

module.exports = { mindStoneUserLimiter, MINDSTONE_USER_MAX, MINDSTONE_USER_WINDOW_MS };
