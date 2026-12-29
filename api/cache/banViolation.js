const { logger } = require('@librechat/data-schemas');
const { ViolationTypes } = require('librechat-data-provider');
const { isEnabled, math, removePorts, describeBanStoreError } = require('@librechat/api');
const { deleteAllUserSessions } = require('~/models');
const { queueTeamsLinkRevoke } = require('~/server/services/MindStone/teamsLinkRevokes');
const getLogStores = require('./getLogStores');

const { BAN_VIOLATIONS, BAN_INTERVAL } = process.env ?? {};
const interval = math(BAN_INTERVAL, 20);

/**
 * Bans a user based on violation criteria.
 *
 * If the user's violation count is a multiple of the BAN_INTERVAL, the user will be banned.
 * The duration of the ban is determined by the BAN_DURATION environment variable.
 * If BAN_DURATION is not set or invalid, the user will not be banned.
 * Sessions will be deleted and the refreshToken cookie will be cleared even with
 * an invalid or nill duration, which is a "soft" ban; the user can remain active until
 * access token expiry.
 *
 * @async
 * @param {Object} req - Express request object containing user information.
 * @param {Object} res - Express response object.
 * @param {Object} errorMessage - Object containing user violation details.
 * @param {string} errorMessage.type - Type of the violation.
 * @param {string} errorMessage.user_id - ID of the user who committed the violation.
 * @param {number} errorMessage.violation_count - Number of violations committed by the user.
 *
 * @returns {Promise<'written' | 'failed' | undefined>} When a ban is decided: `'written'` once the
 * account's ban record is written, `'failed'` when it couldn't be (the failure is logged, and the request
 * goes on as before). Otherwise (bans off, no threshold crossed, a soft ban) nothing. Callers that don't
 * read it (logViolation) are unchanged; config/ban-user.js reads it.
 */
const banViolation = async (req, res, errorMessage) => {
  if (!isEnabled(BAN_VIOLATIONS)) {
    return;
  }
  if (!errorMessage) {
    return;
  }

  const { type, user_id, prev_count, violation_count } = errorMessage;

  const prevThreshold = Math.floor(prev_count / interval);
  const currentThreshold = Math.floor(violation_count / interval);

  if (prevThreshold >= currentThreshold) {
    return;
  }

  await deleteAllUserSessions({ userId: user_id });

  /** Clear OpenID session tokens if present */
  if (req.session?.openidTokens) {
    delete req.session.openidTokens;
  }

  res.clearCookie('refreshToken');
  res.clearCookie('openid_access_token');
  res.clearCookie('openid_id_token');
  res.clearCookie('openid_user_id');
  res.clearCookie('token_provider');

  const banLogs = getLogStores(ViolationTypes.BAN);
  const duration = errorMessage.duration || banLogs.opts.ttl;
  if (duration <= 0) {
    return;
  }

  req.ip = removePorts(req);
  logger.info(
    `[BAN] Banning user ${user_id} ${req.ip ? `@ ${req.ip} ` : ''}for ${
      duration / 1000 / 60
    } minutes`,
  );

  /**
   * Console #378: the ban store raises its errors so that ban reads refuse. A ban write that fails
   * is logged by its kind and status, and the request goes on as it did before.
   */
  const writeBan = (key, record) =>
    banLogs
      .set(key, record)
      .then(() => true)
      .catch((error) => {
        logger.warn('[BAN] Failed to write a ban:', describeBanStoreError(error));
        return false;
      });

  const expiresAt = Date.now() + duration;
  const accountWritten = await writeBan(user_id, { type, violation_count, duration, expiresAt });
  if (req.ip) {
    await writeBan(req.ip, { type, user_id, violation_count, duration, expiresAt });
  }

  /**
   * MindStone-Agent #491: the account's Teams link ends with the ban, the way Disable ends it. The revoke
   * is queued, so a gateway that can't be reached now gets it on a later pass, until it confirms or the
   * ban ends. This request waits for the queue's write only, never for the gateway, and is never failed
   * by it.
   */
  try {
    await queueTeamsLinkRevoke({
      userId: user_id,
      reason: 'ban',
      role: req.user?.role,
      endsAt: expiresAt,
    });
  } catch (error) {
    logger.error('[BAN] The Teams link revoke was not queued:', describeBanStoreError(error));
  }

  errorMessage.ban = true;
  errorMessage.ban_duration = duration;

  // MindStone-Agent #786: a banned account leaves the Teams Admin list now, not at the next 60 s push.
  // Through the signal, not the sender itself, which loads the ban check (a load cycle).
  require('~/server/services/MindStone/adminChangeSignal').adminChanged();

  return accountWritten ? 'written' : 'failed';
};

module.exports = banViolation;
/**
 * The violation count that crosses one ban threshold: BAN_INTERVAL as this module reads it (20 when unset or
 * not an arithmetic expression `math` accepts).
 * config/ban-user.js reports this many violations, so its ban is decided for any configured interval.
 */
module.exports.banInterval = interval;
