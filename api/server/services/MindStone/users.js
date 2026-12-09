/**
 * MindStone Console #160: the rules an Admin's account changes follow, in one place, so every route
 * (and the create-user CLI) uses the same ones.
 *
 * - An Admin can never disable, delete or remove the Admin role from their own account.
 * - The last enabled Admin can never be disabled, deleted or made a User.
 * - A temporary password is random, shown once, and must be changed at the next sign-in.
 * - Disabling, resetting and deleting end every session the account has.
 * - Every change is written to the audit log with who did it; no password ever is.
 */
const crypto = require('node:crypto');
const { SystemRoles } = require('librechat-data-provider');
const { logger } = require('@librechat/data-schemas');
const { MIN_PASSWORD_LENGTH } = require('~/strategies/validators');
const db = require('~/models');

/** The roles the Users page offers. */
const ROLES = [SystemRoles.ADMIN, SystemRoles.USER];

/**
 * A random temporary password from the URL-safe alphabet: 18 characters (about 108 bits), or the
 * install's MIN_PASSWORD_LENGTH when that is longer, so sign-in's own rule always accepts it.
 */
function temporaryPassword() {
  const length = Math.min(Math.max(18, MIN_PASSWORD_LENGTH), 128);
  return crypto
    .randomBytes(Math.ceil((length * 3) / 4) + 1)
    .toString('base64url')
    .slice(0, length);
}

const normalizeEmail = (email) =>
  String(email ?? '')
    .trim()
    .toLowerCase();

/** Enabled Admins, other than `exceptId` when given. */
async function countOtherEnabledAdmins(exceptId) {
  const filter = { role: SystemRoles.ADMIN, disabledAt: null };
  if (exceptId) {
    filter._id = { $ne: exceptId };
  }
  return db.countUsers(filter);
}

/**
 * Whether `actor` may make `change` to `target`. Returns null when allowed, or `{ status, error }`.
 * change: 'role' (with `nextRole`), 'disable' or 'delete'.
 */
async function guardAccountChange({ actorId, target, change, nextRole }) {
  const targetId = target._id?.toString() ?? target.id;
  const self = actorId != null && String(actorId) === String(targetId);
  const losesAdmin =
    target.role === SystemRoles.ADMIN &&
    !target.disabledAt &&
    (change === 'disable' ||
      change === 'delete' ||
      (change === 'role' && nextRole !== SystemRoles.ADMIN));
  if (!losesAdmin && !(self && change !== 'role')) {
    return null;
  }
  if (self) {
    if (change === 'disable') return { status: 403, error: "You can't disable your own account." };
    if (change === 'delete') return { status: 403, error: "You can't delete your own account." };
    return { status: 403, error: "You can't remove your own Admin role." };
  }
  if ((await countOtherEnabledAdmins(targetId)) === 0) {
    const verb = change === 'role' ? 'make the last Admin a User' : `${change} the last Admin`;
    return { status: 409, error: `You can't ${verb}. Make another account an Admin first.` };
  }
  return null;
}

/**
 * Runs `fn` alone among the changes that can take away an Admin (disable, delete, a role change). The
 * last-Admin check reads, then the change writes, so two of them at once could each see the other
 * Admin and leave none; one at a time, each sees the other's result. One lock per Console process,
 * which is how the Console runs.
 */
let adminChangeQueue = Promise.resolve();
function withAdminChangeLock(fn) {
  const run = adminChangeQueue.then(fn, fn);
  adminChangeQueue = run.catch(() => undefined);
  return run;
}

const accountQueues = new Map();

/**
 * MindStone Console #164: runs `fn` after any earlier call for the same account, so stopping an
 * account's work and enabling it never overlap: a stop can't reach work the person starts after an
 * Enable. Per Console process, like withAdminChangeLock.
 */
function withAccountLock(accountId, fn) {
  const key = String(accountId);
  const previous = accountQueues.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const tail = run.catch(() => undefined);
  accountQueues.set(key, tail);
  tail.then(() => {
    if (accountQueues.get(key) === tail) accountQueues.delete(key);
  });
  return run;
}

/** Ends every session and refresh token the account has. */
async function revokeSessions(userId) {
  await db.deleteAllUserSessions({ userId: String(userId) });
}

/** The account as the Users page shows it. Account data only: never a password or a token. */
function toListItem(user) {
  return {
    id: user._id?.toString() ?? user.id,
    name: user.name ?? '',
    email: user.email ?? '',
    username: user.username ?? '',
    /** The real role: an account can hold a custom role an Admin made under Roles. */
    role: user.role || SystemRoles.USER,
    status: user.disabledAt ? 'disabled' : 'active',
    /** How the account signs in: 'local', or a single sign-on provider (openid, ldap, ...). */
    provider: user.provider || 'local',
    mustChangePassword: Boolean(user.mustChangePassword),
    createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
    lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt).toISOString() : null,
  };
}

/**
 * Writes one audit entry for an account change. `actor` is the signed-in Admin (or a system actor for
 * the CLI). `metadata` must never hold a password; only field names and roles go in.
 */
async function auditAccountChange({
  action,
  actor,
  target,
  metadata,
  outcome,
  failClosed = false,
}) {
  const entry = {
    action,
    actor,
    target: {
      type: 'user',
      id: String(target._id ?? target.id),
      name: target.email ?? target.name ?? '',
    },
    ...(metadata ? { metadata } : {}),
    ...(outcome ? { outcome } : {}),
    ...(actor?.tenantId ? { tenantId: actor.tenantId } : {}),
  };
  try {
    return await db.recordAuditEntry(entry, { failClosed });
  } catch (error) {
    if (failClosed) {
      throw error;
    }
    logger.error('[mindstone-users] audit write failed', error?.message);
    return null;
  }
}

/** The audit actor for a signed-in Admin making the change. */
function actorFromRequest(req) {
  return {
    type: 'user',
    id: String(req.user?._id ?? req.user?.id),
    name: req.user?.email ?? req.user?.name ?? 'Admin',
    ...(req.user?.tenantId ? { tenantId: req.user.tenantId } : {}),
  };
}

module.exports = {
  ROLES,
  temporaryPassword,
  normalizeEmail,
  guardAccountChange,
  countOtherEnabledAdmins,
  withAdminChangeLock,
  withAccountLock,
  revokeSessions,
  toListItem,
  auditAccountChange,
  actorFromRequest,
};
