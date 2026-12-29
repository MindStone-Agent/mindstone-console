/**
 * MindStone Console: a signed-in person's own Teams link (MindStone-Agent #491).
 *
 * With Users' agents on, a person gets a one-time code here, sends it to the bot in a Teams 1:1 chat,
 * and from then on their 1:1 messages go to the agent they choose here. Group chats and channels are
 * unchanged. Every route reaches the gateway's /user/teams/* as the signed-in person (their id and role,
 * signed), so a person can only ever read or change their own link. The gateway answers 404 when
 * Users' agents are off: a read answers it as { ok: true, available: false } and the page shows no Teams card.
 *
 *   GET    /link        -> GET    /user/teams/link
 *   PUT    /link        -> PUT    /user/teams/link   { agentId: "ua-..." | null }
 *   DELETE /link        -> DELETE /user/teams/link
 *   POST   /link-code   -> POST   /user/teams/link-code
 *   POST   /agents/<ua-id>/classification/reset -> POST /user/agents/<ua-id>/classification/reset
 *
 * Bans (with BAN_VIOLATIONS on): a banned account, or a request from a banned address, gets no link code
 * and can't change its link's agent: `checkBan` answers before the gateway is asked, and a ban store that
 * can't be read refuses (the error controller's answer), as the sign-in routes do. Reading and removing the
 * link stay open, so a banned person can always see and end it. A ban also ends the link
 * (services/MindStone/teamsLinkRevokes.js).
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
// Loaded by path, not through ~/server/middleware, so specs that mock that index keep working.
const checkBan = require('~/server/middleware/checkBan');
const {
  gatewayBase,
  gatewayRequest,
  identityRefusal,
} = require('~/server/services/MindStone/gateway');
const { LINK_ROUTE_TIMEOUT_MS } = require('~/server/services/MindStone/teamsLinks');
const { mindStoneUserLimiter } = require('~/server/middleware/limiters/mindstoneUserLimiter');

const router = express.Router();

/** A User agent's id, as the gateway makes them; the gateway checks it is the caller's own. */
const USER_AGENT_ID = /^ua-[a-z0-9]{1,64}$/;

async function relay(req, res, { method, path, body }) {
  // A link code is shown once: never kept on the way.
  res.set('Cache-Control', 'private, no-store');
  if (
    !gatewayBase() ||
    !process.env.MINDSTONE_GATEWAY_TOKEN ||
    !process.env.MINDSTONE_ADMIN_TOKEN
  ) {
    return res.status(503).json({ ok: false, error: 'the MindStone gateway is not configured' });
  }
  const userId = req.user?.id ?? req.user?._id;
  if (!userId) {
    return res.status(401).json({ ok: false, error: 'no signed-in user' });
  }
  try {
    const response = await gatewayRequest({
      path,
      method,
      identity: { userId: String(userId), role: String(req.user?.role ?? '') },
      admin: true,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), contentType: 'application/json' }),
      // The one wait every route here makes on the gateway; the ban's revoke queue is sized to outlast it.
      signal: AbortSignal.timeout(LINK_ROUTE_TIMEOUT_MS),
    });
    // Users' agents off (or a gateway from before #491): the gateway's JSON 404. A read answers it as "not
    // available", so the browser doesn't log a failed request on every Settings open; the card stays hidden.
    if (
      method === 'GET' &&
      response.status === 404 &&
      /json/i.test(response.headers.get('content-type') ?? '')
    ) {
      return res.status(200).json({ ok: true, available: false });
    }
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return res
        .status(502)
        .json({ ok: false, error: `the gateway answered ${response.status} without JSON` });
    }
    const refusal = identityRefusal(response.status, json);
    if (refusal) {
      logger.warn(
        `[mindstone] Teams link: the gateway refused the signed identity (${refusal.body.code})`,
      );
      return res.status(refusal.status).json(refusal.body);
    }
    return res.status(response.status).json(json);
  } catch (error) {
    logger.warn(
      '[mindstone] Teams link: the gateway could not be reached:',
      error?.message ?? error,
    );
    return res.status(502).json({ ok: false, error: 'the MindStone gateway could not be reached' });
  }
}

router.use(requireJwtAuth);
router.use(mindStoneUserLimiter);
router.get('/link', (req, res) => relay(req, res, { method: 'GET', path: '/user/teams/link' }));
router.put('/link', checkBan, (req, res) => {
  const agentId = req.body?.agentId;
  if (agentId !== null && !(typeof agentId === 'string' && USER_AGENT_ID.test(agentId))) {
    return res.status(422).json({
      ok: false,
      error: 'Choose one of your agents, or the default.',
      code: 'agent_invalid',
    });
  }
  return relay(req, res, { method: 'PUT', path: '/user/teams/link', body: { agentId } });
});
router.delete('/link', (req, res) =>
  relay(req, res, { method: 'DELETE', path: '/user/teams/link' }),
);
router.post('/link-code', checkBan, (req, res) =>
  relay(req, res, { method: 'POST', path: '/user/teams/link-code' }),
);

// The reset of a Teams conversation's classification level on one of the person's own agents (#531 on #491). The
// gateway checks the agent is the caller's, with one answer for another's and a missing one.
router.post('/agents/:id/classification/reset', (req, res) => {
  const id = req.params.id;
  if (typeof id !== 'string' || !USER_AGENT_ID.test(id)) {
    return res.status(404).json({
      ok: false,
      error: 'there is no agent with that id that this request can use',
      code: 'agent_unavailable',
    });
  }
  return relay(req, res, { method: 'POST', path: `/user/agents/${id}/classification/reset` });
});

module.exports = router;
