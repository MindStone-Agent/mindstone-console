const uap = require('ua-parser-js');
const { logger } = require('@librechat/data-schemas');
const { ErrorTypes, ViolationTypes } = require('librechat-data-provider');
const {
  isEnabled,
  keyvMongo,
  removePorts,
  createBanStore,
  describeBanStoreError,
} = require('@librechat/api');
const { getLogStores } = require('~/cache');
const { isOAuthNavigation, redirectOAuthFailure } = require('./oauthNavigation');
const denyRequest = require('./denyRequest');
const { findUser } = require('~/models');

/**
 * Each ban is cached only under its own subject's key (`ip:<ip>` or `user:<id>`), and a new
 * namespace drops cache entries written before that, as upstream LibreChat
 * 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349 does. The ban log keeps its raw keys. The cache is a ban
 * store, as the ban log is (console #378): a read that can't reach the store raises an error with
 * only the store error's kind and status. Built on first use.
 */
let banCacheStore;
const getBanCache = () =>
  (banCacheStore ??= createBanStore({ store: keyvMongo, namespace: 'ban-cache-v2', ttl: 0 }));
/**
 * No account has this id. An address with no account reads the account keys under it, so the
 * check does the same reads whether or not the address names an account. No account's ban is
 * written under it, and nothing read under it can ban.
 */
const NO_ACCOUNT_ID = '000000000000000000000000';
const message = 'Your account has been temporarily banned due to violations of our service.';
const AGENT_CHAT_PATH = '/api/agents/chat';
const AGENT_CHAT_POST_CONTROL_ROUTES = new Set(['abort', 'steer']);

/**
 * @returns {string} Cache key for a ban: its subject's kind and id, so an IP's key and an account's
 * key differ (`ban_cache:` in front under Redis)
 */
const getBanCacheKey = (prefix, value, useRedis) => {
  if (!value) {
    return '';
  }
  return useRedis ? `ban_cache:${prefix}:${value}` : `${prefix}:${value}`;
};

/** Returns whether this request starts or resumes an interactive agent chat turn. */
const isInteractiveAgentChatRequest = (req) => {
  if (req.method !== 'POST' || req.baseUrl !== '/api/agents' || req.body == null) {
    return false;
  }

  const pathname = req.originalUrl.split('?')[0].replace(/\/$/, '');
  if (pathname === AGENT_CHAT_PATH) {
    return true;
  }
  if (!pathname.startsWith(`${AGENT_CHAT_PATH}/`)) {
    return false;
  }

  const route = pathname.slice(`${AGENT_CHAT_PATH}/`.length);
  return (
    route.length > 0 &&
    !route.includes('/') &&
    !AGENT_CHAT_POST_CONTROL_ROUTES.has(route.toLowerCase())
  );
};

/**
 * Respond to the request if the user is banned.
 *
 * @async
 * @function
 * @param {Object} req - Express Request object.
 * @param {Object} res - Express Response object.
 *
 * @returns {Promise<Object>} - Returns a Promise which sends a JSON 403, unless this is an interactive browser agent chat request (`denyRequest()`) or an OAuth browser navigation (redirect to the login page).
 */
const banResponse = async (req, res) => {
  /**
   * Console #345: a ban refusal carries no CloudFront cookie, so a cookie set earlier on the
   * response (the sign-in check's CloudFront cookies) is dropped, for an IP ban and an account ban
   * alike.
   */
  res.removeHeader('Set-Cookie');
  if (isOAuthNavigation(req)) {
    return redirectOAuthFailure(res, ErrorTypes.AUTH_BANNED);
  }

  const ua = uap(req.headers['user-agent']);
  if (!ua.browser.name) {
    return res.status(403).json({ message });
  } else if (isInteractiveAgentChatRequest(req)) {
    return await denyRequest(req, res, { type: ViolationTypes.BAN });
  }

  return res.status(403).json({ message });
};

/**
 * Checks if the source IP or user is banned or not.
 *
 * @async
 * @function
 * @param {Object} req - Express request object.
 * @param {Object} res - Express response object.
 * @param {import('express').NextFunction} next - Next middleware function.
 * @param {Object} [options]
 * @param {boolean} [options.readsAddress=true] - false on the sign-in routes, the two-factor step and
 * the Admin session refresh (console #357): only the IP and the signed-in account are checked, not
 * the request's e-mail, so the check does the same work and gives the same answer for every address. Sign-in reads the account's ban once its
 * password matches (`localStrategy.js`), as upstream LibreChat
 * 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349 does.
 *
 * @returns {Promise<function|Object>} - Returns a Promise which when resolved calls next middleware if user or source IP is not banned. Otherwise calls `banResponse()` and sets ban details in `banCache`.
 */
const checkBan = async (req, res, next = () => {}, { readsAddress = true } = {}) => {
  try {
    const { BAN_VIOLATIONS } = process.env ?? {};

    if (!isEnabled(BAN_VIOLATIONS)) {
      return next();
    }

    req.ip = removePorts(req);
    /**
     * The account id is read as a string (console #376): a sign-in strategy or the Admin session
     * refresh can name the account by its ObjectId, and the ban store keys accounts by string.
     */
    const accountId = req.user?.id ?? req.user?._id;
    let userId = accountId != null ? String(accountId) : null;

    /**
     * An e-mail in a request is one string; anything else names no account, and the IP is still
     * checked. With `readsAddress` false there is no e-mail to read.
     */
    const email = readsAddress ? req.body?.email : undefined;
    const byEmail = !userId && typeof email === 'string' && email !== '';
    if (byEmail) {
      const user = await findUser({ email }, '_id');
      userId = user?._id ? user._id.toString() : userId;
    }

    /** The id whose account keys are read: the account's, or NO_ACCOUNT_ID for an address with none. */
    const readId = userId ?? (byEmail ? NO_ACCOUNT_ID : null);

    if (!readId && !req.ip) {
      return next();
    }

    const useRedis = isEnabled(process.env.USE_REDIS);
    const ipKey = getBanCacheKey('ip', req.ip, useRedis);
    const userKey = getBanCacheKey('user', userId, useRedis);
    const readKey = getBanCacheKey('user', readId, useRedis);

    const banCache = getBanCache();
    const [cachedIPBan, cachedReadBan] = await Promise.all([
      ipKey ? banCache.get(ipKey) : undefined,
      readKey ? banCache.get(readKey) : undefined,
    ]);
    const cachedUserBan = userId ? cachedReadBan : undefined;

    if (cachedIPBan || cachedUserBan) {
      req.banned = true;
      return await banResponse(req, res);
    }

    const banLogs = getLogStores(ViolationTypes.BAN);
    const duration = banLogs.opts.ttl;

    if (duration <= 0) {
      return next();
    }

    const [ipBan, readBan] = await Promise.all([
      req.ip ? banLogs.get(req.ip) : undefined,
      readId ? banLogs.get(readId) : undefined,
    ]);
    const userBan = userId ? readBan : undefined;

    const banData = ipBan || userBan;

    if (!banData) {
      return next();
    }

    const expiresAt = Number(banData.expiresAt);
    if (!banData.expiresAt || isNaN(expiresAt)) {
      req.banned = true;
      return await banResponse(req, res);
    }

    const timeLeft = expiresAt - Date.now();

    if (timeLeft <= 0) {
      const cleanups = [];
      if (ipBan) {
        cleanups.push(banLogs.delete(req.ip));
      }
      if (userBan) {
        cleanups.push(banLogs.delete(userId));
      }
      /** Removing an expired ban is a write: the ban store logs a failed delete and goes on. */
      await Promise.all(cleanups);
      return next();
    }

    /**
     * Each ban is cached only under its own key: an account's ban never under the caller's IP, and
     * an IP's ban never under the account (ported from upstream LibreChat
     * 36d52bb4a6266ec273c2fb6dc7aeaa380ca16349).
     */
    const cacheWrites = [];
    for (const [key, ban] of [
      [ipKey, ipBan],
      [userKey, userBan],
    ]) {
      const left = Number(ban?.expiresAt) - Date.now();
      if (key && left > 0) {
        cacheWrites.push(banCache.set(key, ban, left));
      }
    }
    await Promise.all(cacheWrites).catch((err) =>
      logger.warn('[checkBan] Failed to write ban cache:', describeBanStoreError(err)),
    );

    req.banned = true;
    return await banResponse(req, res);
  } catch (error) {
    /** Logged by its kind and status only, so a store error's message stays out of the log. */
    logger.error('Error in checkBan middleware:', describeBanStoreError(error));
    return next(error);
  }
};

/**
 * MindStone-Agent #786: whether checkBan would refuse this account by its user id, read without changing
 * anything (no cache write, no cleanup of an expired ban). The same stores and the same order as
 * checkBan: bans off means nobody is banned, then the ban cache, then the ban log and its expiry. An IP
 * ban isn't an account's, so it isn't read here. The Teams Admin list (services/MindStone/teamsAdmins.js)
 * leaves out anyone this says is banned.
 *
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
const isUserBanned = async (userId) => {
  if (!isEnabled(process.env.BAN_VIOLATIONS)) {
    return false;
  }
  const id = String(userId);
  const userKey = getBanCacheKey('user', id, isEnabled(process.env.USE_REDIS));
  if (userKey && (await getBanCache().get(userKey))) {
    return true;
  }
  const banLogs = getLogStores(ViolationTypes.BAN);
  if (banLogs.opts.ttl <= 0) {
    return false;
  }
  const banData = await banLogs.get(id);
  if (!banData) {
    return false;
  }
  const expiresAt = Number(banData.expiresAt);
  if (!banData.expiresAt || isNaN(expiresAt)) {
    return true;
  }
  return expiresAt - Date.now() > 0;
};

module.exports = checkBan;
module.exports.isUserBanned = isUserBanned;
