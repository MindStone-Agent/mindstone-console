/**
 * The journey harness's signer for its own calls to the gateway (MindStone-Agent #394): the gateway
 * probes in run-journey.sh and lib/stack.sh, and journey.ts's probeGatewayAdmin, gatewayJson and
 * gatewayPostJson (J14 among them). Standalone (node:crypto only), so it runs before the Console is
 * built. It signs `request` scope exactly as the Console's own routes do
 * (packages/api/src/utils/mindstoneIdentity.ts), and lib/sign-identity.selftest.mjs checks it against
 * the contract's test vectors byte for byte.
 *
 * The key is the Console's own, from the install's Console env file (console.env on a stack, the
 * Console's .env on a source install), copied by run-journey.sh to a 600 file whose path is in
 * UAT_IDENTITY_KEY_FILE. With no key there, nothing is signed, as on a Console without one.
 *
 * CLI, for curl's -H @file:
 *   node lib/sign-identity.js header --key-file F --method GET --target /admin/status --user-id U --role R
 * prints `x-mindstone-identity-signature: v1;…` (or nothing without a key).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');

const SIGNATURE_HEADER = 'x-mindstone-identity-signature';
const IDENTITY_HEADERS = [
  'x-mindstone-user-id',
  'x-mindstone-user-role',
  'x-mindstone-conversation-id',
  'x-mindstone-history',
  'x-mindstone-parent-message-id',
];
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * { privateKey: KeyObject, kid } from `ed25519-priv:<base64 of 32 bytes>`, or null. The same rule as the Console's
 * parseMindStoneIdentityKey (packages/api/src/utils/mindstoneIdentity.ts): nothing trimmed here. The Console's
 * loaders (compose env_file, dotenv) trim the value first, and run-journey.sh's copy does the same.
 */
function parseKey(text) {
  if (typeof text !== 'string') return null;
  const match = /^ed25519-priv:([A-Za-z0-9+/]{43}=)$/.exec(text);
  if (!match) return null;
  const seed = Buffer.from(match[1], 'base64');
  if (seed.length !== 32 || seed.toString('base64') !== match[1]) return null;
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const kid = crypto
    .createHash('sha256')
    .update(spki.subarray(spki.length - 32))
    .digest('hex')
    .slice(0, 16);
  return { privateKey, kid };
}

/** The key in `file`, or null when the file is missing or empty. A malformed key throws (the run should say so). */
function loadKeyFile(file) {
  if (!file) return null;
  let text;
  try {
    // Strips the file's own line ending only. run-journey.sh writes the value as compose and dotenv hand it to the
    // Console (trimmed, no newline).
    text = fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch {
    return null;
  }
  if (!text) return null;
  const key = parseKey(text);
  if (!key)
    throw new Error(`the identity key in ${file} is not an ed25519-priv:<base64 of 32 bytes> key`);
  return key;
}

/**
 * The signature header's value. `headers` holds the identity headers that are sent (names in any
 * case); the others are null in the message. `body` is the exact bytes sent (string as UTF-8).
 */
function signIdentity({
  key,
  ts = Math.floor(Date.now() / 1000),
  scope = 'request',
  nonce,
  method = null,
  target = null,
  body = null,
  model = null,
  headers = {},
}) {
  const request = scope === 'request';
  const usedNonce = request ? (nonce ?? crypto.randomBytes(16).toString('base64url')) : null;
  let bytes = null;
  if (body != null) bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const digest =
    request && bytes && bytes.length > 0
      ? crypto.createHash('sha256').update(bytes).digest('hex')
      : null;
  const lower = Object.fromEntries(Object.entries(headers).map(([n, v]) => [n.toLowerCase(), v]));
  const signedModel = request || model == null || model === '' ? null : model;
  const message = JSON.stringify([
    'mindstone-identity-v1',
    key.kid,
    ts,
    scope,
    usedNonce,
    request ? method : null,
    request ? target : null,
    digest,
    signedModel,
    ...IDENTITY_HEADERS.map((name) => (lower[name] === undefined ? null : lower[name])),
  ]);
  const sig = crypto.sign(null, Buffer.from(message, 'utf8'), key.privateKey).toString('base64url');
  return `v1;kid=${key.kid};ts=${ts};scope=${scope};nonce=${usedNonce ?? ''};model=${
    signedModel === null ? '' : encodeURIComponent(signedModel)
  };sig=${sig}`;
}

/**
 * `headers` with a `request` signature for `method` to `url` (relative to the gateway's root
 * `root`) with `body`, when `keyFile` holds a key; `headers` as they were otherwise. Any signature
 * header already in `headers` is dropped.
 */
function signedRequestHeaders({ keyFile, method, url, root, body = null, headers }) {
  const out = Object.fromEntries(
    Object.entries(headers).filter(([name]) => name.toLowerCase() !== SIGNATURE_HEADER),
  );
  const key = loadKeyFile(keyFile);
  if (!key) return out;
  const parsed = new URL(url);
  const rootPath = new URL(root).pathname.replace(/\/+$/, '');
  const path =
    rootPath && parsed.pathname.startsWith(`${rootPath}/`)
      ? parsed.pathname.slice(rootPath.length)
      : parsed.pathname;
  out[SIGNATURE_HEADER] = signIdentity({
    key,
    method: method.toUpperCase(),
    target: `${path}${parsed.search}`,
    body,
    headers: out,
  });
  return out;
}

module.exports = {
  SIGNATURE_HEADER,
  IDENTITY_HEADERS,
  parseKey,
  loadKeyFile,
  signIdentity,
  signedRequestHeaders,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  if (args[0] !== 'header') {
    process.stderr.write(
      'usage: sign-identity.js header --key-file F --method M --target T --user-id U --role R\n',
    );
    process.exit(2);
  }
  const key = loadKeyFile(option('key-file'));
  if (key) {
    const header = signIdentity({
      key,
      method: String(option('method') ?? 'GET').toUpperCase(),
      target: option('target'),
      headers: {
        'x-mindstone-user-id': option('user-id'),
        'x-mindstone-user-role': option('role'),
      },
    });
    process.stdout.write(`${SIGNATURE_HEADER}: ${header}\n`);
  }
}
