/**
 * MindStone Console #160: an Admin manages accounts from the Console. Multi-user is an enterprise
 * feature: accounts are made by an Admin, never by self-sign-up.
 *
 * GET    /                      list and search (account data only: never chats, never a password)
 * GET    /audit                 the account changes, newest first
 * POST   /                      create (a typed password, or a temporary one shown once)
 * PATCH  /:id                   edit name, email, username, role
 * POST   /:id/reset-password    a temporary password, shown once; sessions end
 * POST   /:id/disable           sign-in refused, sessions end, running work stops (#164)
 * POST   /:id/stop-work         a disabled account only: end sessions and stop running work again
 * POST   /:id/enable
 * DELETE /:id                   with { confirm: <the account's email> }; LibreChat's full cascade
 *
 * Reads need READ_USERS and writes MANAGE_USERS, under ACCESS_ADMIN. The rules (not yourself, not
 * the last Admin, sessions end, audit without secrets) live in services/MindStone/users.js.
 */
const bcrypt = require('bcryptjs');
const express = require('express');
const {
  logger,
  getTenantId,
  SystemCapabilities,
  isValidObjectIdString,
} = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireMindStoneAdmin } = require('~/server/services/MindStone/admin');
const { SystemRoles } = require('librechat-data-provider');
const { refreshTeamsLinkRole, revokeTeamsLink } = require('~/server/services/MindStone/teamsLinks');
const { requestTeamsAdminsPush } = require('~/server/services/MindStone/teamsAdmins');
const { PASSWORD_HASH_ROUNDS } = require('~/server/services/MindStone/passwordHash');
const { requireJwtAuth } = require('~/server/middleware');
const { usernameSchema, passwordSchema, MIN_PASSWORD_LENGTH } = require('~/strategies/validators');
const {
  deleteUserAccount,
  stopAccountWork,
  resumeAccountSchedules,
} = require('~/server/controllers/UserController');
const { getAppConfig } = require('~/server/services/Config');
const users = require('~/server/services/MindStone/users');
const db = require('~/models');

const router = express.Router();
const requireRead = requireCapability(SystemCapabilities.READ_USERS);
const requireManage = requireCapability(SystemCapabilities.MANAGE_USERS);

router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN));
/**
 * Admins only, by role as well as capability. Making an account an Admin, or resetting an Admin's
 * password, is an Admin's power; a role an Admin granted the Users capabilities to must not reach it.
 */
router.use(requireMindStoneAdmin({ error: 'The Users page is for Admins.' }));
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

const LIST_FIELDS =
  'name email username role provider disabledAt mustChangePassword createdAt lastLoginAt';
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
    // The audit log pages by sequence number: older entries have a lower one.
    const cursor = /^\d+$/.test(String(req.query.cursor ?? ''))
      ? Number(req.query.cursor)
      : undefined;
    const page = await db.listAuditLogPage(req.user?.tenantId, {
      category: ['user'],
      limit: Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    const entries = page.entries.map((entry) => ({
      id: entry.id,
      action: entry.action,
      at: entry.timestamp,
      actor: entry.actor?.name ?? '',
      target: entry.target?.name ?? '',
      outcome: entry.outcome,
      metadata: entry.metadata ?? {},
    }));
    return res.json({ entries, nextCursor: page.nextCursor ?? null });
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
    // The starting balance comes from the tenant's config, as registration reads it, not the Admin's.
    const tenantId = getTenantId();
    const appConfig = await getAppConfig(tenantId ? { tenantId } : {});
    let created;
    try {
      created = await db.createUser(
        {
          ...data,
          provider: 'local',
          emailVerified: true,
          password: await bcrypt.hash(password, PASSWORD_HASH_ROUNDS),
          // A typed password must be changed too, so an Admin never keeps a way into the account.
          mustChangePassword: true,
          credentialsChangedAt: new Date(),
        },
        appConfig?.balance,
        true,
        true,
      );
    } catch (error) {
      if (error?.code === 11000) {
        return res
          .status(409)
          .json({ error: 'Another account already uses that email or username.' });
      }
      throw error;
    }
    try {
      await users.auditAccountChange({
        action: 'user.created',
        actor: users.actorFromRequest(req),
        target: created,
        metadata: { role: data.role, password: typed ? 'set by Admin' : 'temporary' },
        failClosed: true,
      });
    } catch (error) {
      // An account the audit log can't record is not kept.
      await db.deleteUserById(created._id.toString()).catch(() => undefined);
      throw error;
    }
    return res.status(201).json({
      user: users.toListItem(created),
      ...(typed ? {} : { temporaryPassword: password }),
    });
  } catch (error) {
    logger.error('[mindstone-users] create failed', error?.message);
    return res.status(500).json({ error: 'Could not create the user.' });
  }
});

const TEAMS_LINK_ROLE_UNCONFIRMED =
  "The role changed, but its Teams link couldn't be updated. Revoke it on the Users page.";

/**
 * After a role change is saved: the account's Teams link takes the new role. The link's role picks its
 * default agent (an Admin's is the shared agent), and it gates approval cards in Teams too
 * (MindStone-Agent #786): a sender decides one only while their link's role is admin and they are on the
 * Console's Admin list. So a move away from Admin must be confirmed: the refresh (a 200; any
 * other answer is judged by which gateway gave it, teamsLinks.js confirmedByGateway), or else
 * the link revoked, as the Admin. Returns false only when neither was
 * confirmed for a move away from Admin. Either way the Admin list is pushed right after.
 */
async function teamsLinkFollowsRole(req, target, role) {
  const targetId = target._id.toString();
  // Neither call throws today; one that did would count as unconfirmed, never as done.
  const confirmed = (call) =>
    Promise.resolve()
      .then(call)
      .catch(() => false);
  try {
    if (await confirmed(() => refreshTeamsLinkRole({ targetId, role }))) return true;
    if (target.role !== SystemRoles.ADMIN || role === SystemRoles.ADMIN) {
      // Toward Admin, or between other roles: a link left at its old role can only refuse a card, never
      // allow one, so the change stands (the default agent catches up on the person's next request).
      logger.warn(
        '[mindstone-users] the Teams link role refresh after a role change was not confirmed',
      );
      return true;
    }
    if (
      await confirmed(() =>
        revokeTeamsLink({ targetId, targetRole: role, admin: revokingAdmin(req) }),
      )
    ) {
      logger.warn(
        '[mindstone-users] the Teams link role refresh after a move away from Admin was not confirmed, so the link was revoked',
      );
      return true;
    }
    logger.error(
      '[mindstone-users] after a move away from Admin, neither the Teams link role refresh nor its revoke was confirmed',
    );
    return false;
  } finally {
    requestTeamsAdminsPush();
  }
}

router.patch('/:id', requireManage, (req, res) =>
  users.withAdminChangeLock(async () => {
    try {
      const target = await loadTarget(req, res);
      if (!target) return;
      const body = { ...(req.body ?? {}) };
      // The current role sent back unchanged is no change (it may be a custom role this page can't set).
      if (body.role !== undefined && body.role === target.role) {
        delete body.role;
      }
      const { data, error } = readAccountFields(body, { partial: true });
      if (error) {
        return res.status(400).json({ error });
      }
      if (Object.keys(data).length === 0) {
        return res.json({ user: users.toListItem(target) });
      }
      if (data.role !== undefined) {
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
      const conflict = await findConflict(
        { email: data.email, username: data.username },
        target._id,
      );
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
      const item = users.toListItem(updated ?? { ...target, ...data });
      if (data.role !== undefined && !(await teamsLinkFollowsRole(req, target, data.role))) {
        // The role change itself is saved; the Admin list the gateway checks drops the person at the
        // next push in any case.
        return res
          .status(502)
          .json({ error: TEAMS_LINK_ROLE_UNCONFIRMED, code: 'teams_link_unconfirmed', user: item });
      }
      return res.json({ user: item });
    } catch (error) {
      logger.error('[mindstone-users] edit failed', error?.message);
      return res.status(500).json({ error: 'Could not save the user.' });
    }
  }),
);

router.post('/:id/reset-password', requireManage, async (req, res) => {
  try {
    const target = await loadTarget(req, res);
    if (!target) return;
    // An account that signs in through single sign-on keeps its password with that provider. A
    // local password would get around its sign-in rules (MFA, offboarding).
    if ((target.provider || 'local') !== 'local') {
      return res.status(409).json({
        error: `This account signs in with ${target.provider}, so its password is set there, not here.`,
      });
    }
    await users.auditAccountChange({
      action: 'user.password_reset',
      actor: users.actorFromRequest(req),
      target,
      failClosed: true,
    });
    const password = users.temporaryPassword();
    await db.updateUser(target._id.toString(), {
      password: await bcrypt.hash(password, PASSWORD_HASH_ROUNDS),
      mustChangePassword: true,
      credentialsChangedAt: new Date(),
    });
    // MindStone-Agent #786: an account waiting to change its password can't decide approvals, in the
    // Console or in Teams, until it does. Sent once the change is saved, whatever happens next.
    requestTeamsAdminsPush();
    await users.revokeSessions(target._id);
    return res.json({ temporaryPassword: password });
  } catch (error) {
    logger.error('[mindstone-users] reset failed', error?.message);
    return res.status(500).json({ error: 'Could not reset the password.' });
  }
});

/**
 * #164: ends a disabled account's sessions and stops what it has running, the way deletion does.
 * Each part runs even if the other fails. Returns whether both were confirmed. Call it inside
 * users.withAccountLock, after checking the account is still disabled.
 */
/** The Admin making the change, as the gateway's Teams revoke is told (MindStone-Agent #491). */
function revokingAdmin(req) {
  return { id: String(req.user?._id ?? req.user?.id), role: String(req.user?.role ?? '') };
}

async function cutOff(target, admin) {
  let confirmed = true;
  // MindStone-Agent #491: the account's Teams link, if it has one, stops routing on the next message.
  if (
    !(await revokeTeamsLink({ targetId: target._id.toString(), targetRole: target.role, admin }))
  ) {
    logger.error('[mindstone-users] could not confirm the Teams link was removed');
    confirmed = false;
  }
  try {
    await users.revokeSessions(target._id);
  } catch (error) {
    logger.error('[mindstone-users] could not end every session', error?.message);
    confirmed = false;
  }
  try {
    await stopAccountWork({ userId: target._id.toString(), tenantId: target.tenantId });
  } catch (error) {
    logger.error('[mindstone-users] could not confirm running work stopped', error);
    confirmed = false;
  }
  return confirmed;
}

const TEAMS_REVOKE_UNCONFIRMED =
  "The account's Teams link couldn't be removed, so nothing was deleted. Try again; the server log has the details.";

const CUT_OFF_UNCONFIRMED =
  "The account is disabled, but ending its sessions, removing its Teams link and stopping what it had running couldn't all be confirmed. Use Stop running work on the account to try again; the server log has the details.";

router.post('/:id/disable', requireManage, async (req, res) => {
  try {
    const found = await loadTarget(req, res);
    if (!found) return;
    // #164: the whole Disable runs in this account's turn, so an Enable can't land between marking
    // it disabled and stopping its work, and a stop never reaches work started after an Enable.
    await users.withAccountLock(found._id, async () => {
      let disabled;
      const answered = await users.withAdminChangeLock(async () => {
        const target = await db.getUserById(found._id.toString(), LIST_FIELDS + ' tenantId');
        if (!target) {
          res.status(404).json({ error: 'No such user.' });
          return true;
        }
        if (target.disabledAt) {
          res.json({ user: users.toListItem(target) });
          return true;
        }
        const refused = await users.guardAccountChange({
          actorId: actorId(req),
          target,
          change: 'disable',
        });
        if (refused) {
          res.status(refused.status).json({ error: refused.error });
          return true;
        }
        await users.auditAccountChange({
          action: 'user.disabled',
          actor: users.actorFromRequest(req),
          target,
          failClosed: true,
        });
        const updated = await db.updateUser(target._id.toString(), { disabledAt: new Date() });
        disabled = { target, item: users.toListItem(updated) };
        return false;
      });
      if (answered) return;
      // MindStone-Agent #786: a disabled account is never on the Teams Admin list.
      requestTeamsAdminsPush();
      // Disabled now, and admission rechecks refuse a disabled account, so nothing new starts.
      // Outside the Users lock: stopping can wait on drains, and other changes shouldn't queue.
      if (!(await cutOff(disabled.target, revokingAdmin(req)))) {
        res
          .status(500)
          .json({ error: CUT_OFF_UNCONFIRMED, code: 'stop_unconfirmed', user: disabled.item });
        return;
      }
      res.json({ user: disabled.item });
    });
  } catch (error) {
    logger.error('[mindstone-users] disable failed', error?.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Could not disable the user.' });
    }
  }
});

/**
 * #164: in the account's own turn, stops a disabled account's work again. The Admin's use of it is
 * recorded first, the way other account changes are: no record, no stop.
 */
function stopInTurn(target, actor, admin) {
  return users.withAccountLock(target._id, async () => {
    const current = await db.getUserById(target._id.toString(), '_id disabledAt');
    if (!current) return 'missing';
    if (!current.disabledAt) return 'enabled';
    await users.auditAccountChange({
      action: 'user.work_stopped',
      actor,
      target,
      failClosed: true,
    });
    return (await cutOff(target, admin)) ? 'stopped' : 'unconfirmed';
  });
}

/** #164: ends a disabled account's sessions and stops what it has running again (the retry). */
router.post('/:id/stop-work', requireManage, async (req, res) => {
  try {
    const target = await loadTarget(req, res);
    if (!target) return;
    const outcome = await stopInTurn(target, users.actorFromRequest(req), revokingAdmin(req));
    if (outcome === 'missing') {
      return res.status(404).json({ error: 'No such user.' });
    }
    if (outcome === 'enabled') {
      return res
        .status(409)
        .json({ error: "This account isn't disabled, so nothing was stopped." });
    }
    if (outcome === 'unconfirmed') {
      return res.status(500).json({
        error: CUT_OFF_UNCONFIRMED,
        code: 'stop_unconfirmed',
        user: users.toListItem(target),
      });
    }
    return res.json({ user: users.toListItem(target) });
  } catch (error) {
    logger.error('[mindstone-users] stop-work failed', error?.message);
    return res.status(500).json({ error: 'Could not stop what the account has running.' });
  }
});

router.post('/:id/enable', requireManage, async (req, res) => {
  try {
    const found = await loadTarget(req, res);
    if (!found) return;
    // #164: in this account's turn, so a stop still running finishes before the person is back.
    const updated = await users.withAccountLock(found._id, async () => {
      const target = await db.getUserById(found._id.toString(), LIST_FIELDS + ' tenantId');
      if (!target || !target.disabledAt) return target;
      // The schedules the Disable paused come back first. If they can't, nothing is recorded,
      // the account stays disabled, and Enable can be tried again.
      await resumeAccountSchedules(target._id.toString());
      await users.auditAccountChange({
        action: 'user.enabled',
        actor: users.actorFromRequest(req),
        target,
        failClosed: true,
      });
      const enabled = await db.updateUser(target._id.toString(), { disabledAt: null });
      // MindStone-Agent #786: an enabled Admin is back on the Teams Admin list.
      requestTeamsAdminsPush();
      return enabled;
    });
    if (!updated) {
      return res.status(404).json({ error: 'No such user.' });
    }
    return res.json({ user: users.toListItem(updated) });
  } catch (error) {
    logger.error('[mindstone-users] enable failed', error?.message);
    return res.status(500).json({ error: 'Could not enable the user.' });
  }
});

// #164: in the account's turn too, so a Delete never overlaps an Enable or a stop of the same account.
router.delete('/:id', requireManage, (req, res) =>
  // Keyed as the other account actions key it (the stored id is lowercase hex).
  users.withAccountLock(String(req.params.id).toLowerCase(), () =>
    users.withAdminChangeLock(async () => {
      let started = false;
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
        const config = await getAppConfig({
          role: target.role,
          userId: id,
          tenantId: target.tenantId,
        });
        // The log is append-only, so each entry says only what is true when it's written. "Pending"
        // goes first, before anything is removed, and a delete the log can't record doesn't happen.
        // The outcome follows as a second entry, best-effort: by then the delete has finished, or
        // stopped partway or before it began.
        const record = (outcome, failClosed = false) =>
          users.auditAccountChange({
            action: 'user.deleted',
            actor: users.actorFromRequest(req),
            target,
            outcome,
            failClosed,
          });
        // MindStone-Agent #491: the account's Teams link goes first. If the gateway can't confirm it,
        // nothing is deleted, so a deleted account's link can never go on routing.
        if (
          !(await revokeTeamsLink({
            targetId: id,
            targetRole: target.role,
            admin: revokingAdmin(req),
          }))
        ) {
          return res
            .status(502)
            .json({ error: TEAMS_REVOKE_UNCONFIRMED, code: 'teams_link_unconfirmed' });
        }
        await record('pending', true);
        started = true;
        try {
          await deleteUserAccount({
            user: { ...target, _id: target._id, id, email: target.email, role: target.role },
            body: {},
            config,
          });
        } catch (error) {
          await record('failure');
          throw error;
        }
        await record('success');
        // A link made while the deletion ran (#491) goes too; best effort, since the account is gone.
        if (
          !(await revokeTeamsLink({
            targetId: id,
            targetRole: target.role,
            admin: revokingAdmin(req),
          }))
        ) {
          logger.error('[mindstone-users] the Teams link check after a delete was not confirmed');
        }
        return res.json({ deleted: true });
      } catch (error) {
        logger.error('[mindstone-users] delete failed', error?.message);
        return res.status(500).json({
          error: started
            ? "The delete didn't finish. If the account is still listed, try again. The server log has the details."
            : 'Could not delete the user.',
        });
      } finally {
        // MindStone-Agent #786: once a delete has begun, finished or not, the Teams Admin list is pushed.
        if (started) requestTeamsAdminsPush();
      }
    }),
  ),
);

module.exports = router;
