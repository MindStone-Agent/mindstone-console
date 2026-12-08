/**
 * MindStone Console #160: an Admin manages accounts from the Console. Multi-user is an enterprise
 * feature: accounts are made by an Admin, never by self-sign-up.
 *
 * GET    /                      list and search (account data only: never chats, never a password)
 * GET    /audit                 the account changes, newest first
 * POST   /                      create (a typed password, or a temporary one shown once)
 * PATCH  /:id                   edit name, email, username, role
 * POST   /:id/reset-password    a temporary password, shown once; sessions end
 * POST   /:id/disable           sign-in refused, sessions end at once
 * POST   /:id/enable
 * DELETE /:id                   with { confirm: <the account's email> }; LibreChat's full cascade
 *
 * Reads need READ_USERS and writes MANAGE_USERS, under ACCESS_ADMIN. The rules (not yourself, not
 * the last Admin, sessions end, audit without secrets) live in services/MindStone/users.js.
 */
const bcrypt = require('bcryptjs');
const express = require('express');
const { logger, SystemCapabilities, isValidObjectIdString } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { usernameSchema, passwordSchema, MIN_PASSWORD_LENGTH } = require('~/strategies/validators');
const { deleteUserAccount } = require('~/server/controllers/UserController');
const { getAppConfig } = require('~/server/services/Config');
const users = require('~/server/services/MindStone/users');
const db = require('~/models');

const router = express.Router();
const requireRead = requireCapability(SystemCapabilities.READ_USERS);
const requireManage = requireCapability(SystemCapabilities.MANAGE_USERS);

router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

const LIST_FIELDS = 'name email username role disabledAt mustChangePassword createdAt lastLoginAt';
const MAX_LIMIT = 200;
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

/** Validates the account fields an Admin may set. Returns `{ data }` or `{ error }`. */
function readAccountFields(body, { partial }) {
  const data = {};
  const has = (key) => body[key] !== undefined;
  if (has('name') || !partial) {
    if (!isNonEmptyString(body.name) || body.name.trim().length > 80) {
      return { error: 'Give a name of 1 to 80 characters.' };
    }
    data.name = body.name.trim();
  }
  if (has('email') || !partial) {
    const email = users.normalizeEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return { error: 'Give a valid email address.' };
    }
    data.email = email;
  }
  if (has('username') || !partial) {
    if (typeof body.username !== 'string') {
      return { error: 'Give a username.' };
    }
    const parsed = usernameSchema.safeParse(body.username.trim());
    if (!parsed.success) {
      return {
        error: 'A username is 2 to 80 characters, without quotes, slashes or symbols like = ; < >.',
      };
    }
    data.username = parsed.data;
  }
  if (has('role') || !partial) {
    if (!users.ROLES.includes(body.role)) {
      return { error: 'The role is Admin or User.' };
    }
    data.role = body.role;
  }
  return { data };
}

/** 409 when another account already has this email or username. */
async function findConflict({ email, username }, exceptId) {
  const or = [];
  if (email) or.push({ email });
  if (username) or.push({ username });
  if (or.length === 0) return null;
  const filter = { $or: or };
  if (exceptId) filter._id = { $ne: exceptId };
  const [clash] = await db.findUsers(filter, 'email username', { limit: 1 });
  if (!clash) return null;
  return clash.email === email
    ? 'Another account already uses that email.'
    : 'Another account already uses that username.';
}

async function loadTarget(req, res) {
  const { id } = req.params;
  if (!isValidObjectIdString(id)) {
    res.status(400).json({ error: 'Invalid user id.' });
    return null;
  }
  const target = await db.getUserById(id, LIST_FIELDS + ' tenantId');
  if (!target) {
    res.status(404).json({ error: 'No such user.' });
    return null;
  }
  return target;
}

const actorId = (req) => req.user?._id?.toString() ?? req.user?.id;

router.get('/', requireRead, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), MAX_LIMIT);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
    const filter = q
      ? {
          $or: ['name', 'email', 'username'].map((field) => ({
            [field]: { $regex: escapeRegex(q), $options: 'i' },
          })),
        }
      : {};
    const [found, total, enabledAdmins] = await Promise.all([
      db.findUsers(filter, LIST_FIELDS, { limit, offset, sort: { createdAt: -1 } }),
      db.countUsers(filter),
      users.countOtherEnabledAdmins(),
    ]);
    return res.json({ users: found.map(users.toListItem), total, enabledAdmins, limit, offset });
  } catch (error) {
    logger.error('[mindstone-users] list failed', error?.message);
    return res.status(500).json({ error: 'Could not list the users.' });
  }
});

router.get('/audit', requireRead, async (req, res) => {
  try {
    const page = await db.listAuditLogPage(req.user?.tenantId, {
      category: ['user'],
      limit: Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200),
    });
    const entries = page.entries.map((entry) => ({
      id: entry.id,
      action: entry.action,
      at: entry.timestamp,
      actor: entry.actor?.name ?? '',
      target: entry.target?.name ?? '',
      metadata: entry.metadata ?? {},
    }));
    return res.json({ entries });
  } catch (error) {
    logger.error('[mindstone-users] audit list failed', error?.message);
    return res.status(500).json({ error: 'Could not read the account changes.' });
  }
});

router.post('/', requireManage, async (req, res) => {
  const body = req.body ?? {};
  const { data, error } = readAccountFields(body, { partial: false });
  if (error) {
    return res.status(400).json({ error });
  }
  const typed = body.password !== undefined && body.password !== null && body.password !== '';
  if (typed && !passwordSchema.safeParse(body.password).success) {
    return res.status(400).json({
      error: `The password is ${MIN_PASSWORD_LENGTH} to 128 characters, not only spaces.`,
    });
  }
  try {
    const conflict = await findConflict(data);
    if (conflict) {
      return res.status(409).json({ error: conflict });
    }
    const password = typed ? body.password : users.temporaryPassword();
    const actor = users.actorFromRequest(req);
    // The audit entry is written first: an account no audit records is never made.
    await users.auditAccountChange({
      action: 'user.created',
      actor,
      target: { email: data.email },
      metadata: { role: data.role, password: typed ? 'typed' : 'temporary' },
      failClosed: true,
    });
    const created = await db.createUser(
      {
        ...data,
        provider: 'local',
        emailVerified: true,
        password: await bcrypt.hash(password, 10),
        mustChangePassword: !typed,
      },
      undefined,
      true,
      true,
    );
    return res.status(201).json({
      user: users.toListItem(created),
      ...(typed ? {} : { temporaryPassword: password }),
    });
  } catch (error) {
    logger.error('[mindstone-users] create failed', error?.message);
    return res.status(500).json({ error: 'Could not create the user.' });
  }
});

router.patch('/:id', requireManage, async (req, res) => {
  const { data, error } = readAccountFields(req.body ?? {}, { partial: true });
  if (error) {
    return res.status(400).json({ error });
  }
  if (Object.keys(data).length === 0) {
    return res.status(400).json({ error: 'Nothing to change.' });
  }
  try {
    const target = await loadTarget(req, res);
    if (!target) return;
    if (data.role !== undefined && data.role !== target.role) {
      const refused = await users.guardAccountChange({
        actorId: actorId(req),
        target,
        change: 'role',
        nextRole: data.role,
      });
      if (refused) {
        return res.status(refused.status).json({ error: refused.error });
      }
    }
    const conflict = await findConflict({ email: data.email, username: data.username }, target._id);
    if (conflict) {
      return res.status(409).json({ error: conflict });
    }
    const changed = Object.keys(data).filter((key) => data[key] !== target[key]);
    if (changed.length === 0) {
      return res.json({ user: users.toListItem(target) });
    }
    await users.auditAccountChange({
      action: 'user.updated',
      actor: users.actorFromRequest(req),
      target,
      metadata: {
        fields: changed.join(','),
        ...(changed.includes('role') ? { roleFrom: target.role, roleTo: data.role } : {}),
      },
      failClosed: true,
    });
    const updated = await db.updateUser(target._id.toString(), data);
    return res.json({ user: users.toListItem(updated ?? { ...target, ...data }) });
  } catch (error) {
    logger.error('[mindstone-users] edit failed', error?.message);
    return res.status(500).json({ error: 'Could not save the user.' });
  }
});

router.post('/:id/reset-password', requireManage, async (req, res) => {
  try {
    const target = await loadTarget(req, res);
    if (!target) return;
    await users.auditAccountChange({
      action: 'user.password_reset',
      actor: users.actorFromRequest(req),
      target,
      failClosed: true,
    });
    const password = users.temporaryPassword();
    await db.updateUser(target._id.toString(), {
      password: await bcrypt.hash(password, 10),
      mustChangePassword: true,
    });
    await users.revokeSessions(target._id);
    return res.json({ temporaryPassword: password });
  } catch (error) {
    logger.error('[mindstone-users] reset failed', error?.message);
    return res.status(500).json({ error: 'Could not reset the password.' });
  }
});

router.post('/:id/disable', requireManage, async (req, res) => {
  try {
    const target = await loadTarget(req, res);
    if (!target) return;
    if (target.disabledAt) {
      return res.json({ user: users.toListItem(target) });
    }
    const refused = await users.guardAccountChange({
      actorId: actorId(req),
      target,
      change: 'disable',
    });
    if (refused) {
      return res.status(refused.status).json({ error: refused.error });
    }
    await users.auditAccountChange({
      action: 'user.disabled',
      actor: users.actorFromRequest(req),
      target,
      failClosed: true,
    });
    const updated = await db.updateUser(target._id.toString(), { disabledAt: new Date() });
    await users.revokeSessions(target._id);
    return res.json({ user: users.toListItem(updated) });
  } catch (error) {
    logger.error('[mindstone-users] disable failed', error?.message);
    return res.status(500).json({ error: 'Could not disable the user.' });
  }
});

router.post('/:id/enable', requireManage, async (req, res) => {
  try {
    const target = await loadTarget(req, res);
    if (!target) return;
    if (!target.disabledAt) {
      return res.json({ user: users.toListItem(target) });
    }
    await users.auditAccountChange({
      action: 'user.enabled',
      actor: users.actorFromRequest(req),
      target,
      failClosed: true,
    });
    const updated = await db.updateUser(target._id.toString(), { disabledAt: null });
    return res.json({ user: users.toListItem(updated) });
  } catch (error) {
    logger.error('[mindstone-users] enable failed', error?.message);
    return res.status(500).json({ error: 'Could not enable the user.' });
  }
});

router.delete('/:id', requireManage, async (req, res) => {
  try {
    const target = await loadTarget(req, res);
    if (!target) return;
    if (users.normalizeEmail(req.body?.confirm) !== users.normalizeEmail(target.email)) {
      return res.status(400).json({ error: "Type the account's email to confirm." });
    }
    const refused = await users.guardAccountChange({
      actorId: actorId(req),
      target,
      change: 'delete',
    });
    if (refused) {
      return res.status(refused.status).json({ error: refused.error });
    }
    const id = target._id.toString();
    const config = await getAppConfig({ role: target.role, userId: id, tenantId: target.tenantId });
    await deleteUserAccount({
      user: { ...target, _id: target._id, id, email: target.email, role: target.role },
      body: {},
      config,
    });
    await users.auditAccountChange({
      action: 'user.deleted',
      actor: users.actorFromRequest(req),
      target,
    });
    return res.json({ deleted: true });
  } catch (error) {
    logger.error('[mindstone-users] delete failed', error?.message);
    return res.status(500).json({ error: 'Could not delete the user.' });
  }
});

module.exports = router;
