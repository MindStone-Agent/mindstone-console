/**
 * MindStone Console: Teams link revokes the gateway must confirm, kept until it does (MindStone-Agent #491).
 *
 * Some account changes end the account's Teams link. When one does, a record goes here first: the account and
 * the reason. Each pass sends every waiting revoke to the gateway (`revokeTeamsLink`, as the account itself)
 * and removes the ones it confirms; the others wait for the next pass. The records are in MongoDB, so a
 * revoke the gateway couldn't take survives a Console restart. One pass runs at startup, then one every
 * 30 seconds, and one straight after each new record. Keyv's MongoDB store (`keyvMongo`) can't list its
 * records, so the queue is its own small collection.
 *
 * Reasons:
 * - `ban`: the account was banned (`banViolation`). The record carries the ban's end; once the ban is over
 *   it is dropped unsent, since a revoke then could end a link the person made after the ban.
 *
 * A link code asked for just before the reason began can still be issued after the first revoke is
 * confirmed: its request passed the ban check first, and the link routes give the gateway up to 15 s
 * (teamsLinks.js LINK_ROUTE_TIMEOUT_MS). So a record goes only on a revoke sent at least SETTLE_MS after it
 * was last queued; an earlier confirmation keeps it, and a later pass sends it again. A record is removed
 * only as it was read (its `requestedAt`), so one queued again during a pass stays for its new reason.
 *
 * Each pass that leaves revokes waiting logs how many, and how long the oldest has waited, without naming
 * an account.
 */
const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const { describeBanStoreError } = require('@librechat/api');
const { LINK_ROUTE_TIMEOUT_MS, revokeTeamsLink, teamsGatewayConfigured } = require('./teamsLinks');

const DRAIN_INTERVAL_MS = 30_000;
/**
 * The link routes' gateway timeout (LINK_ROUTE_TIMEOUT_MS, 15 s), with SETTLE_MARGIN_MS for the gateway to
 * act on a request it took just before that timeout and for clocks between Console servers: 20 s.
 */
const SETTLE_MARGIN_MS = 5_000;
const SETTLE_MS = LINK_ROUTE_TIMEOUT_MS + SETTLE_MARGIN_MS;
const REASONS = ['ban'];

const revokeSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true },
    reason: { type: String, required: true, enum: REASONS },
    /** The account's role, as the gateway is told it with the revoke. */
    role: { type: String, default: '' },
    /** When the reason ends (a ban's end); after it the record is dropped unsent. None: until confirmed. */
    endsAt: { type: Date, default: null },
    queuedAt: { type: Date, required: true },
    /** When the record was last queued (a new ban on the same account queues it again). */
    requestedAt: { type: Date, default: null },
  },
  { collection: 'mindstone_teams_link_revokes', versionKey: false },
);
revokeSchema.index({ userId: 1, reason: 1 }, { unique: true });

function revokes() {
  return (
    mongoose.models.MindStoneTeamsLinkRevoke ??
    mongoose.model('MindStoneTeamsLinkRevoke', revokeSchema)
  );
}

/** The pass running now, and the one pass queued behind it. */
let pass;
let queued;

/**
 * Sends every waiting revoke once. One pass at a time in this process: a call while one runs queues one
 * more pass after it (one at most), so a record written during a pass is sent without waiting for the
 * timer. Resolves to what the pass did, by count.
 */
function drainTeamsLinkRevokes() {
  if (!pass) {
    pass = runPass().finally(() => {
      pass = undefined;
    });
    return pass;
  }
  queued ??= pass
    .catch(() => undefined)
    .then(() => {
      queued = undefined;
      return drainTeamsLinkRevokes();
    });
  return queued;
}

/** When a record was last queued (a record from before `requestedAt` was kept: when it was first queued). */
const requestedAtOf = (record) => record.requestedAt ?? record.queuedAt;
/** Removes a record only as it was read: one queued again since (a new `requestedAt`) stays. */
const removeAsRead = (record) =>
  revokes().deleteOne({ _id: record._id, requestedAt: record.requestedAt ?? null });

async function runPass() {
  const done = { confirmed: 0, settling: 0, ended: 0, waiting: 0 };
  /** The records confirmed this pass but kept to settle, by id, at the `requestedAt` they were read with. */
  const settling = new Map();
  const records = await revokes().find({}).sort({ queuedAt: 1 }).lean();
  for (const record of records) {
    if (record.endsAt && record.endsAt.getTime() <= Date.now()) {
      await removeAsRead(record);
      done.ended += 1;
      continue;
    }
    const sentAt = Date.now();
    if (await revokeTeamsLink({ targetId: record.userId, targetRole: record.role })) {
      if (sentAt - requestedAtOf(record).getTime() >= SETTLE_MS) {
        await removeAsRead(record);
        done.confirmed += 1;
      } else {
        settling.set(String(record._id), record.requestedAt?.getTime() ?? null);
        done.settling += 1;
      }
    }
  }
  const left = (
    await revokes().find({}, { queuedAt: 1, requestedAt: 1 }).sort({ queuedAt: 1 }).lean()
  ).filter(
    (record) =>
      !settling.has(String(record._id)) ||
      settling.get(String(record._id)) !== (record.requestedAt?.getTime() ?? null),
  );
  done.waiting = left.length;
  if (left.length > 0) {
    const oldest = Math.max(0, Math.round((Date.now() - left[0].queuedAt.getTime()) / 1000));
    logger.warn(
      `[mindstone] Teams link revokes waiting for the gateway: ${left.length}; the oldest for ${oldest} s`,
    );
  }
  return done;
}

/** One pass, its failure logged by kind (a store that can't be read, say): the next pass tries again. */
function drainLogged() {
  return drainTeamsLinkRevokes().catch((error) => {
    logger.error(
      '[mindstone] Teams link revokes: a pass could not finish',
      describeBanStoreError(error),
    );
    return undefined;
  });
}

/**
 * Queues the end of an account's Teams link. Resolves once the record is written; the gateway is told on
 * a pass that starts now, which the caller doesn't wait for. With no gateway configured there is no link
 * to end, and nothing is written. A record that can't be written is logged by kind, and the revoke is
 * tried once straight away instead.
 *
 * @param {{ userId: string, reason: 'ban', role?: string, endsAt?: number | Date }} input
 */
async function queueTeamsLinkRevoke({ userId, reason, role, endsAt }) {
  if (!REASONS.includes(reason)) {
    throw new TypeError(`a Teams link revoke needs a known reason (got ${String(reason)})`);
  }
  if (!teamsGatewayConfigured()) {
    return;
  }
  const targetId = String(userId);
  try {
    await revokes().updateOne(
      { userId: targetId, reason },
      {
        $set: {
          role: String(role ?? ''),
          endsAt: endsAt == null ? null : new Date(endsAt),
          requestedAt: new Date(),
        },
        $setOnInsert: { queuedAt: new Date() },
      },
      { upsert: true },
    );
  } catch (error) {
    logger.error(
      '[mindstone] Teams link: a revoke could not be queued; it is tried once now',
      describeBanStoreError(error),
    );
    void revokeTeamsLink({ targetId, targetRole: role });
    return;
  }
  void drainLogged();
}

let timer;

/** At startup, with a gateway configured: a first pass now, then one every 30 seconds until shutdown. */
function startTeamsLinkRevokeDrain() {
  if (timer || !teamsGatewayConfigured()) {
    return false;
  }
  void drainLogged();
  timer = setInterval(drainLogged, DRAIN_INTERVAL_MS);
  timer.unref?.();
  return true;
}

function stopTeamsLinkRevokeDrain() {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

module.exports = {
  DRAIN_INTERVAL_MS,
  SETTLE_MARGIN_MS,
  SETTLE_MS,
  queueTeamsLinkRevoke,
  drainTeamsLinkRevokes,
  startTeamsLinkRevokeDrain,
  stopTeamsLinkRevokeDrain,
};
