/**
 * MindStone Console: a conversation's plan (MindStone-Agent #342 item 3), the agent's todo list, shown
 * beside the chat. Every signed-in user reads and clears only their own conversation's plan.
 *
 * The gateway rebuilds the conversation's session key from the forwarded user id and role and the
 * conversation id, exactly as it does for a chat turn. So this route forwards what the chat endpoint's
 * headers carry (mindstone/librechat.yaml: {{LIBRECHAT_USER_ID}} and {{LIBRECHAT_USER_ROLE}}), and a
 * user can only ever name their own conversations. The gateway answers another user's conversation,
 * one that doesn't exist and one with no plan with the same 404. For a read, this route answers that 404
 * as a 200 with an empty plan, so the browser doesn't log a failed request on every chat without one
 * (#134); nothing more is told, since all three look the same. A DELETE's 404 passes through.
 *
 * GET and DELETE only, one gateway route.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');

const router = express.Router();

const TIMEOUT_MS = 15_000;
/** A conversation id: some text, one line, nothing hidden. The gateway checks the rest. */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const PLAIN = /^[^\u0000-\u001F\u007F]{1,256}$/;

/** Gateway base URL: MINDSTONE_GATEWAY_URL is the OpenAI base (…/v1); the admin API sits at the root. */
function gatewayBase() {
  const url = process.env.MINDSTONE_GATEWAY_URL ?? '';
  return url.replace(/\/+$/, '').replace(/\/v1$/, '');
}

async function relay(req, res, method) {
  res.set('Cache-Control', 'private, no-store');
  const id = req.params.id;
  // `.` and `..` would be resolved as path segments on the way to the gateway, reaching another route.
  if (typeof id !== 'string' || !PLAIN.test(id) || id === '.' || id === '..') {
    return res.status(400).json({ ok: false, error: 'not a conversation id' });
  }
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
  try {
    const response = await fetch(`${base}/admin/conversations/${encodeURIComponent(id)}/plan`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'x-mindstone-admin-token': adminToken,
        // The same two values the chat endpoint's headers carry, so the key is the chat's own.
        'x-mindstone-user-id': String(userId),
        'x-mindstone-user-role': String(req.user?.role ?? ''),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (method === 'GET' && response.status === 404) {
      // The gateway's 404 is JSON. Anything else is likely a gateway URL pointing at another server.
      if (!/json/i.test(response.headers.get('content-type') ?? '')) {
        logger.warn(
          '[mindstone] plan: the gateway answered 404 without JSON; is MINDSTONE_GATEWAY_URL right?',
        );
      }
      return res.status(200).json({ ok: true, items: [] });
    }
    const body = await response.text();
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      return res
        .status(502)
        .json({ ok: false, error: `the gateway answered ${response.status} with no plan` });
    }
    return res.status(response.status).json(json);
  } catch (error) {
    logger.warn('[mindstone] plan: the gateway could not be read:', error?.message ?? error);
    return res.status(502).json({ ok: false, error: 'the MindStone gateway could not be reached' });
  }
}

router.use(requireJwtAuth);
router.get('/conversations/:id', (req, res) => relay(req, res, 'GET'));
router.delete('/conversations/:id', (req, res) => relay(req, res, 'DELETE'));

module.exports = router;
