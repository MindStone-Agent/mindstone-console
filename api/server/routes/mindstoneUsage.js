/**
 * MindStone Console: the usage and cost report (MindStone-Agent #323). Every signed-in user may read
 * usage, but only their own; an admin reads everyone's. The gateway decides the scope from the role
 * this route forwards: `admin` gives every user's usage, anything else gives only the forwarded
 * user's, held to that id on the gateway, which also refuses a `user` filter naming someone else.
 *
 * So the one decision made here is which role to forward. It is `admin` only for a user who passes
 * the same check as the MindStone admin pages' reads (routes/mindstone.js: the Admin role, #391, and
 * access:admin and read:configs, at platform level). Everyone else, including a custom role given
 * those capabilities and a user whose check fails with an error, is forwarded as `user`, with their
 * own id. A non-admin's `user` filter is refused here too,
 * before the gateway is asked.
 *
 * Read-only: GET only, six gateway routes, and only the report's own filters reach the gateway.
 * The report as Word or PDF passes through as the bytes the gateway made, only for its own routes.
 * The report holds counts and metadata, never message text (the gateway's ledger stores none).
 */
const express = require('express');
const { logger, SystemCapabilities } = require('@librechat/data-schemas');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const { isMindStoneAdmin } = require('~/server/services/MindStone/admin');
const {
  gatewayBase,
  gatewayRequest,
  identityRefusal,
} = require('~/server/services/MindStone/gateway');
const { mindStoneUserLimiter } = require('~/server/middleware/limiters/mindstoneUserLimiter');

const router = express.Router();

const TIMEOUT_MS = 30_000;
/** The report's filters and paging (MindStone-Agent docs/gateway/API_REFERENCE.md, "Usage and cost report"). */
const QUERY_KEYS = [
  'from',
  'to',
  'agent',
  'model',
  'purpose',
  'conversation',
  'groupBy',
  'sort',
  'limit',
  'cursor',
];
/** A filter value or a conversation id: some text, one line, nothing hidden. The gateway checks the rest. */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const PLAIN = /^[^\u0000-\u001F\u007F]{1,256}$/;
/** The report as a document: each route's one content type, passed through as bytes when it is 200. */
const DOCUMENTS = {
  'usage/export.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'usage/export.pdf': 'application/pdf',
};
/** Response headers the CSV and document exports carry through. */
const CSV_HEADERS = [
  'content-disposition',
  'x-mindstone-usage-rows',
  'x-mindstone-usage-truncated',
];

/** True only when the user passes the MindStone admin pages' read check; false on any error. */
async function isUsageAdmin(req) {
  const id = req.user?.id ?? req.user?._id?.toString();
  if (!id) return false;
  // The Admin role first (#391): a custom role with the capabilities sees only its own usage.
  if (!isMindStoneAdmin(req.user)) return false;
  const user = {
    id,
    role: req.user.role ?? '',
    tenantId: req.user.tenantId,
    idOnTheSource: req.user.idOnTheSource ?? null,
  };
  try {
    return (
      (await hasCapability(user, SystemCapabilities.ACCESS_ADMIN)) &&
      (await hasCapability(user, SystemCapabilities.READ_CONFIGS, { platformOnly: true }))
    );
  } catch (error) {
    logger.warn('[mindstone] usage: the admin check failed, so own usage only:', error?.message);
    return false;
  }
}

/** The gateway query string, from the report's filters only; null and a reason when one is refused. */
function buildQuery(query, admin) {
  const params = new URLSearchParams();
  const keys = admin ? [...QUERY_KEYS, 'user'] : QUERY_KEYS;
  if (!admin && query.user !== undefined) {
    return { error: 'only an admin can see another user’s usage', status: 403 };
  }
  for (const key of keys) {
    const value = query[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !PLAIN.test(value)) {
      return { error: `${key} must be one line of text`, status: 400 };
    }
    params.set(key, value);
  }
  const text = params.toString();
  return { query: text ? `?${text}` : '' };
}

async function relay(req, res, gatewayPath) {
  res.set('Cache-Control', 'private, no-store');
  const base = gatewayBase();
  const token = process.env.MINDSTONE_GATEWAY_TOKEN;
  const adminToken = process.env.MINDSTONE_ADMIN_TOKEN;
  if (!base || !token || !adminToken) {
    return res.status(503).json({ ok: false, error: 'the MindStone gateway is not configured' });
  }
  const userId = req.user?.id ?? req.user?._id;
  if (!userId) {
    return res.status(401).json({ ok: false, error: 'no signed-in user' });
  }
  const admin = await isUsageAdmin(req);
  const built = buildQuery(req.query ?? {}, admin);
  if (built.error) {
    return res.status(built.status).json({ ok: false, error: built.error });
  }
  try {
    const response = await gatewayRequest({
      path: `/admin/${gatewayPath}`,
      query: built.query,
      identity: { userId, role: admin ? 'admin' : 'user' },
      admin: true,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const raw = Buffer.from(await response.arrayBuffer());
    const type = response.headers.get('content-type') ?? '';
    if (response.status === 200 && DOCUMENTS[gatewayPath] && type === DOCUMENTS[gatewayPath]) {
      res.type(type);
      for (const name of CSV_HEADERS) {
        const value = response.headers.get(name);
        if (value) res.set(name, value);
      }
      return res.status(200).send(raw);
    }
    const body = raw.toString('utf8');
    if (type.startsWith('text/csv')) {
      res.type('text/csv; charset=utf-8');
      for (const name of CSV_HEADERS) {
        const value = response.headers.get(name);
        if (value) res.set(name, value);
      }
      return res.status(response.status).send(body);
    }
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      return res
        .status(502)
        .json({ ok: false, error: `the gateway answered ${response.status} with no report` });
    }
    const refusal = identityRefusal(response.status, json);
    if (refusal) {
      logger.warn(
        `[mindstone] usage: the gateway refused the signed identity (${refusal.body.code})`,
      );
      return res.status(refusal.status).json(refusal.body);
    }
    return res.status(response.status).json(json);
  } catch (error) {
    logger.warn('[mindstone] usage: the gateway could not be read:', error?.message ?? error);
    return res.status(502).json({ ok: false, error: 'the MindStone gateway could not be reached' });
  }
}

router.use(requireJwtAuth);
// Each signed-in user: at most 10 requests a second across usage, plan and model names (MindStone-Agent #394).
router.use(mindStoneUserLimiter);

/** Whether the caller sees everyone's usage, so the page can offer the admin views. */
router.get('/scope', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  return res.json({ scope: (await isUsageAdmin(req)) ? 'all' : 'own' });
});
router.get('/summary', (req, res) => relay(req, res, 'usage/summary'));
router.get('/models', (req, res) => relay(req, res, 'usage/models'));
router.get('/export.csv', (req, res) => relay(req, res, 'usage/export.csv'));
router.get('/export.docx', (req, res) => relay(req, res, 'usage/export.docx'));
router.get('/export.pdf', (req, res) => relay(req, res, 'usage/export.pdf'));
router.get('/conversations/:id', (req, res) => {
  const id = req.params.id;
  if (typeof id !== 'string' || !PLAIN.test(id)) {
    return res.status(400).json({ ok: false, error: 'not a conversation id' });
  }
  return relay(req, res, `usage/conversations/${encodeURIComponent(id)}`);
});

router.buildQuery = buildQuery;

module.exports = router;
