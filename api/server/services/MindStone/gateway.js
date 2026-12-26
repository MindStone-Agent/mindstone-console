/**
 * The Console's own calls to the MindStone gateway (MindStone-Agent #394): the admin pages, file
 * downloads, usage, plan and model names all go through `gatewayRequest`, which builds the URL,
 * serializes the body once, and sends the service token, the admin credential when asked, the
 * identity the route decided on (user id and role, always both) and a `request`-scope signature
 * over exactly that request: the method, the path and query as fetch sends them, the body bytes and
 * a fresh nonce. The contract is MindStone-Agent docs/gateway/SIGNED_IDENTITY.md.
 *
 * Nothing from the browser reaches these headers: each route passes the session user's id and the
 * role it decided, and builds the rest here. Redirects are never followed (fetch would carry the
 * credentials, and the body, to wherever one points).
 */
const {
  signMindStoneRequest,
  isConsoleSystemUserId,
  CONSOLE_SYSTEM_USER_ID,
  IDENTITY_SIGNATURE_HEADER,
} = require('@librechat/api');

/**
 * The identity the Console's own calls use (MindStone-Agent #786): the agent names read
 * (routes/mindstoneModelNames.js) and the Teams Admin list (services/MindStone/teamsAdmins.js). Each
 * passes `system: true` with it; every other caller passes a person's id, a Mongo ObjectId string.
 */
const CONSOLE_IDENTITY = Object.freeze({ userId: CONSOLE_SYSTEM_USER_ID, role: 'admin' });

/**
 * Header names only gatewayRequest sets: the credentials, the five identity headers and the signature. A caller's
 * other headers (`if-match`) can't override or add any of them, in any spelling, with or without a signing key.
 */
const RESERVED_HEADERS = new Set([
  'authorization',
  'x-mindstone-admin-token',
  IDENTITY_SIGNATURE_HEADER,
  'x-mindstone-user-id',
  'x-mindstone-user-role',
  'x-mindstone-conversation-id',
  'x-mindstone-history',
  'x-mindstone-parent-message-id',
]);

/** The gateway's root: MINDSTONE_GATEWAY_URL is the OpenAI base (…/v1); the admin API sits at the root. */
function gatewayBase() {
  const url = process.env.MINDSTONE_GATEWAY_URL ?? '';
  return url.replace(/\/+$/, '').replace(/\/v1$/, '');
}

/**
 * Sends one request to the gateway and returns fetch's Response (or throws as fetch does).
 *
 * @param {object} options
 * @param {string} options.path - the path from the gateway's root, starting with `/`, each segment already encoded
 * @param {string} [options.query] - `''` or a query string starting with `?`, already encoded
 * @param {string} [options.method]
 * @param {string | Buffer} [options.body] - sent as these exact bytes (a string as UTF-8)
 * @param {{ userId: string, role: string }} options.identity - who the request is for, as the route decided
 * @param {boolean} [options.admin] - send the admin credential
 * @param {string} [options.contentType]
 * @param {Record<string, string>} [options.headers] - other headers (if-match); reserved names are dropped
 * @param {AbortSignal} [options.signal]
 * @param {boolean} [options.system] - the Console itself is the caller: only then may the identity be the
 *   Console's own user id (MindStone-Agent #786). Without it such a request throws and is never sent.
 */
async function gatewayRequest({
  path,
  query = '',
  method = 'GET',
  body,
  identity,
  admin = false,
  contentType,
  headers: extra = {},
  signal,
  system = false,
}) {
  if (system !== true && isConsoleSystemUserId(String(identity?.userId ?? ''))) {
    throw new Error("the Console's own identity is reserved for the Console's own calls");
  }
  const root = gatewayBase();
  const url = new URL(`${root}${path}${query}`);
  const callerHeaders = Object.fromEntries(
    Object.entries(extra).filter(([name]) => !RESERVED_HEADERS.has(name.toLowerCase())),
  );
  const headers = {
    ...callerHeaders,
    authorization: `Bearer ${process.env.MINDSTONE_GATEWAY_TOKEN}`,
    ...(contentType ? { 'content-type': contentType } : {}),
    ...(admin ? { 'x-mindstone-admin-token': process.env.MINDSTONE_ADMIN_TOKEN } : {}),
    'x-mindstone-user-id': String(identity.userId),
    'x-mindstone-user-role': String(identity.role),
  };
  // One byte form, signed and sent: a string as UTF-8, a Buffer or other byte array as its bytes.
  let bytes = null;
  if (body !== undefined) {
    bytes = body instanceof Uint8Array ? Buffer.from(body) : Buffer.from(String(body), 'utf8');
  }
  // Signed last, right before it is sent: the request scope's window is 30 s back and 2 s ahead.
  const signature = signMindStoneRequest({
    method,
    url,
    root,
    body: bytes,
    headers,
    system: system === true,
  });
  if (signature) {
    headers[IDENTITY_SIGNATURE_HEADER] = signature;
  }
  return fetch(url.href, {
    method,
    headers,
    body: bytes ?? undefined,
    redirect: 'error',
    signal,
  });
}

/** The gateway's refusals of a signed identity, by code: answered to the browser as 502 with the gateway's text. */
const IDENTITY_REFUSALS = new Set([
  'identity_signature_required',
  'identity_signature_invalid',
  'identity_signature_expired',
  'identity_signature_replayed',
  'identity_signature_before_restart',
  'identity_signature_scope',
  'identity_replay_cache_full',
]);

/**
 * When the gateway refused the Console's signed identity: the answer for the browser. A 502, never the
 * gateway's 401 (the browser reads 401 as its own session ending), with the gateway's own text, which
 * says what to do (check both clocks, send it again). Undefined for any other answer.
 */
function identityRefusal(status, json) {
  const code = json?.code;
  if ((status !== 401 && status !== 403 && status !== 503) || !IDENTITY_REFUSALS.has(code)) {
    return undefined;
  }
  const error =
    typeof json.error === 'string' && json.error.length <= 300
      ? json.error
      : "the MindStone gateway refused the Console's signed identity";
  return { status: 502, body: { ok: false, error, code } };
}

module.exports = {
  CONSOLE_IDENTITY,
  gatewayBase,
  gatewayRequest,
  identityRefusal,
  IDENTITY_REFUSALS,
  RESERVED_HEADERS,
};
