/**
 * Signed forwarded identity (MindStone-Agent #394): the Console's side of the MindStone-Agent
 * contract `docs/gateway/SIGNED_IDENTITY.md`. The Console tells the gateway who a request is for in
 * five `x-mindstone-*` headers and signs them with an Ed25519 key only the Console holds; the
 * gateway holds the public key.
 *
 * Two scopes, one format:
 * - `chat`: the MindStone endpoint's model calls (chat, titles, activity labels, summaries, the model
 *   menu). Signed once per run, where the run's headers are resolved for the last time
 *   (`resolveModelHeaders`, and the model list in `endpoints/models.ts`), and reused by every call of
 *   the run. Bound to the model and the five headers.
 * - `request`: the Console's own server routes to the gateway (`api/server/services/MindStone/gateway.js`).
 *   Also bound to the method, the path and query, the exact body bytes and a fresh random nonce.
 *
 * The key is read once from `MINDSTONE_IDENTITY_SIGNING_KEY`, and the variable is then left set to an
 * empty value in `process.env`: no `${...}` expansion, no later dotenv load (dotenv never overrides a
 * variable that is set) and no child process gets the key from there.
 * Without a key nothing is signed, and a gateway that enforces signed identity refuses the request.
 */
import { logger } from '@librechat/data-schemas';
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

export const MINDSTONE_IDENTITY_KEY_ENV = 'MINDSTONE_IDENTITY_SIGNING_KEY';
export const IDENTITY_SIGNATURE_HEADER = 'x-mindstone-identity-signature';
export const IDENTITY_MESSAGE_VERSION = 'mindstone-identity-v1';
/** The five forwarded headers, in the order the signed message lists them. */
export const FORWARDED_IDENTITY_HEADERS = [
  'x-mindstone-user-id',
  'x-mindstone-user-role',
  'x-mindstone-conversation-id',
  'x-mindstone-history',
  'x-mindstone-parent-message-id',
] as const;
export type ForwardedIdentityHeader = (typeof FORWARDED_IDENTITY_HEADERS)[number];
/** Each header's value exactly as sent, or null when it isn't sent ("" is a header sent empty). */
export type ForwardedIdentityValues = Record<ForwardedIdentityHeader, string | null>;
export type IdentityScope = 'chat' | 'request';

/**
 * The Console's own user id on the gateway (MindStone-Agent #786), for the calls the Console makes as
 * itself: the agent names read and the Teams Admin list. The gateway takes a Teams Admin list only from
 * a `request`-scope signature for this id, so a person must never be signed as it. A person's id is a
 * Mongo ObjectId's 24 hex characters and can't equal it; the signers below refuse it all the same
 * (in any case) unless the caller says it is the Console itself (`system: true`), so no header
 * template or later change can make a person's request carry it.
 */
export const CONSOLE_SYSTEM_USER_ID = 'mindstone-console';

/** Whether a user id is the Console's own, in any case. */
export function isConsoleSystemUserId(userId: string | null | undefined): boolean {
  return typeof userId === 'string' && userId.toLowerCase() === CONSOLE_SYSTEM_USER_ID;
}

/** The DER prefix that makes a 32-byte Ed25519 seed a PKCS#8 private key. */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const PRIVATE_KEY_FORMAT = /^ed25519-priv:([A-Za-z0-9+/]{43}=)$/;

export type MindStoneIdentityKey = { privateKey: KeyObject; kid: string };

/**
 * A private key from its text form, `ed25519-priv:<base64 of the 32-byte seed>`, with its key id:
 * the first 8 bytes of SHA-256 over the raw public key, as 16 lowercase hex characters.
 * Undefined for anything else. The error never quotes the value.
 */
export function parseMindStoneIdentityKey(text: unknown): MindStoneIdentityKey | undefined {
  if (typeof text !== 'string') {
    return undefined;
  }
  const match = PRIVATE_KEY_FORMAT.exec(text);
  if (!match) {
    return undefined;
  }
  const seed = Buffer.from(match[1], 'base64');
  if (seed.length !== 32 || seed.toString('base64') !== match[1]) {
    return undefined;
  }
  try {
    const privateKey = createPrivateKey({
      key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
      format: 'der',
      type: 'pkcs8',
    });
    const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    const rawPublic = spki.subarray(spki.length - 32);
    const kid = createHash('sha256').update(rawPublic).digest('hex').slice(0, 16);
    return { privateKey, kid };
  } catch {
    return undefined;
  }
}

type KeyState =
  | { state: 'unloaded' }
  | { state: 'absent' }
  | { state: 'invalid' }
  | { state: 'loaded'; key: MindStoneIdentityKey };

let keyState: KeyState = { state: 'unloaded' };

/**
 * Reads the signing key from the environment once, then leaves the variable empty there. Called at
 * server start, right after the environment is loaded; the first signature loads it otherwise.
 * A malformed key signs nothing (the gateway, where it enforces, then refuses), and the log says
 * so without quoting it.
 */
export function loadMindStoneIdentityKey(
  env: NodeJS.ProcessEnv = process.env,
): 'loaded' | 'absent' | 'invalid' {
  if (keyState.state !== 'unloaded') {
    return keyState.state;
  }
  const hasKey = Object.prototype.hasOwnProperty.call(env, MINDSTONE_IDENTITY_KEY_ENV);
  const text = env[MINDSTONE_IDENTITY_KEY_ENV];
  delete env[MINDSTONE_IDENTITY_KEY_ENV];
  // Empty, not unset: dotenv (api/config/credentials.js, api/db/connect.js and others) never overrides a variable
  // that is set, so a later dotenv.config() can't put the key back from a .env file, and a forked process inherits
  // the empty value. An empty value reads as no key.
  env[MINDSTONE_IDENTITY_KEY_ENV] = '';
  if (!hasKey || text === undefined || text === '') {
    keyState = { state: 'absent' };
    logger.info?.(
      `[mindstone] ${MINDSTONE_IDENTITY_KEY_ENV} is not set: requests to the MindStone gateway are not signed, and a gateway that enforces signed identity refuses them.`,
    );
    return 'absent';
  }
  const key = parseMindStoneIdentityKey(text);
  if (!key) {
    keyState = { state: 'invalid' };
    logger.error?.(
      `[mindstone] ${MINDSTONE_IDENTITY_KEY_ENV} is not an ed25519-priv:<base64 of 32 bytes> key: nothing is signed, and a gateway that enforces signed identity refuses the Console's requests.`,
    );
    return 'invalid';
  }
  keyState = { state: 'loaded', key };
  logger.info?.(`[mindstone] signing forwarded identity with key ${key.kid}`);
  return 'loaded';
}

/** The loaded key, loading it on first use. */
function signingKey(): MindStoneIdentityKey | undefined {
  if (keyState.state === 'unloaded') {
    loadMindStoneIdentityKey();
  }
  return keyState.state === 'loaded' ? keyState.key : undefined;
}

/** The key id of the loaded signing key, or null without one. */
export function mindStoneIdentityKeyId(): string | null {
  return signingKey()?.kid ?? null;
}

/** For tests: forget the loaded key, so the next use reads the environment again. */
export function resetMindStoneIdentityKey(): void {
  keyState = { state: 'unloaded' };
}

/** The canonical message: JSON of a fixed-order array; absent is null and an empty header stays "". */
export function identityMessage(fields: {
  kid: string;
  ts: number;
  scope: IdentityScope;
  nonce: string | null;
  method: string | null;
  target: string | null;
  bodySha256: string | null;
  model: string | null;
  values: ForwardedIdentityValues;
}): string {
  return JSON.stringify([
    IDENTITY_MESSAGE_VERSION,
    fields.kid,
    fields.ts,
    fields.scope,
    fields.nonce,
    fields.method,
    fields.target,
    fields.bodySha256,
    fields.model,
    ...FORWARDED_IDENTITY_HEADERS.map((name) => fields.values[name]),
  ]);
}

/** The hex SHA-256 of a body, or null for none (no body, or zero bytes). */
export function identityBodyDigest(body: Buffer | null | undefined): string | null {
  return body && body.length > 0 ? createHash('sha256').update(body).digest('hex') : null;
}

/** A `request` nonce: 16 random bytes, base64url (22 characters). */
export function identityNonce(): string {
  return randomBytes(16).toString('base64url');
}

/** Whitespace, control and format characters: refused in a signed user id or role. */
const NORMALISED_AWAY = /[\s\p{Cc}\p{Cf}]/u;

/**
 * Whether the values are in the form the gateway acts on unchanged (the contract's section 2): every
 * value equals itself trimmed, the user id and role are NFKC-stable and hold no whitespace, control
 * or format character, and a user id comes with a role. A value that fails is never signed.
 */
export function identityValuesSignable(values: ForwardedIdentityValues): boolean {
  for (const name of FORWARDED_IDENTITY_HEADERS) {
    const value = values[name];
    if (value !== null && value !== value.trim()) {
      return false;
    }
  }
  for (const name of ['x-mindstone-user-id', 'x-mindstone-user-role'] as const) {
    const value = values[name];
    if (value !== null && (value !== value.normalize('NFKC') || NORMALISED_AWAY.test(value))) {
      return false;
    }
  }
  return !(values['x-mindstone-user-id'] !== null && values['x-mindstone-user-role'] === null);
}

/** The header value for one signature (the contract's section 3). */
export function identitySignatureHeader(fields: {
  key: MindStoneIdentityKey;
  ts: number;
  scope: IdentityScope;
  nonce: string | null;
  method: string | null;
  target: string | null;
  body: Buffer | null;
  model: string | null;
  values: ForwardedIdentityValues;
}): string {
  const request = fields.scope === 'request';
  // The model is never "": missing or empty is null, and `request` scope signs none.
  const model = request || fields.model == null || fields.model === '' ? null : fields.model;
  const message = identityMessage({
    kid: fields.key.kid,
    ts: fields.ts,
    scope: fields.scope,
    nonce: request ? fields.nonce : null,
    method: request ? fields.method : null,
    target: request ? fields.target : null,
    bodySha256: request ? identityBodyDigest(fields.body) : null,
    model,
    values: fields.values,
  });
  const sig = sign(null, Buffer.from(message, 'utf8'), fields.key.privateKey).toString('base64url');
  return [
    'v1',
    `kid=${fields.key.kid}`,
    `ts=${fields.ts}`,
    `scope=${fields.scope}`,
    `nonce=${request ? (fields.nonce ?? '') : ''}`,
    `model=${model === null ? '' : encodeURIComponent(model)}`,
    `sig=${sig}`,
  ].join(';');
}

/**
 * The five identity values of a header map, matched by name in any case; undefined when one is sent
 * under two spellings (a transport would join them, so it can't be signed as one value) or isn't text.
 */
function identityValuesOf(headers: Record<string, unknown>): ForwardedIdentityValues | undefined {
  const values = Object.fromEntries(
    FORWARDED_IDENTITY_HEADERS.map((name) => [name, null]),
  ) as ForwardedIdentityValues;
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase() as ForwardedIdentityHeader;
    if (!(FORWARDED_IDENTITY_HEADERS as readonly string[]).includes(lower)) {
      continue;
    }
    if (values[lower] !== null || typeof value !== 'string') {
      return undefined;
    }
    values[lower] = value;
  }
  return values;
}

/** The header map without any spelling of the signature header: only the Console's signer sets one. */
function withoutSignature(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => name.toLowerCase() !== IDENTITY_SIGNATURE_HEADER),
  );
}

/** Whether a header map forwards identity: it names a user id or a role, in any case. */
function forwardsIdentity(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((name) => {
    const lower = name.toLowerCase();
    return lower === 'x-mindstone-user-id' || lower === 'x-mindstone-user-role';
  });
}

let warnedReserved = 0;
/** Logged at most once a minute, never with a value. */
function warnReserved(): void {
  const now = Date.now();
  if (now - warnedReserved < 60_000) {
    return;
  }
  warnedReserved = now;
  logger.error?.(
    `[mindstone] forwarded identity not signed: the user id is the Console's own (${CONSOLE_SYSTEM_USER_ID}), which only the Console's own calls may use (MindStone-Agent #786).`,
  );
}

let warnedUnsignable = 0;
/** Logged at most once a minute, never with a value. */
function warnUnsignable(): void {
  const now = Date.now();
  if (now - warnedUnsignable < 60_000) {
    return;
  }
  warnedUnsignable = now;
  logger.warn?.(
    '[mindstone] forwarded identity not signed: a value has leading or trailing whitespace, a user id or role is not in plain form, or a user id has no role. The gateway, where it enforces signed identity, refuses the request.',
  );
}

/**
 * The `chat` hook, run on a model call's final header map (after tenant substitution): drops any
 * incoming signature header and, when the map forwards identity and a key is loaded, adds a `chat`
 * signature over `model` and the five headers. Other maps come back as they were, less a signature
 * header. Returns a new map.
 */
export function signMindStoneIdentity(
  headers: Record<string, string>,
  { model = null, now = Date.now }: { model?: string | null; now?: () => number } = {},
): Record<string, string> {
  const out = withoutSignature(headers);
  if (!forwardsIdentity(out)) {
    return out;
  }
  const key = signingKey();
  if (!key) {
    return out;
  }
  const values = identityValuesOf(out);
  if (!values || !identityValuesSignable(values)) {
    warnUnsignable();
    return out;
  }
  // A model call is always a person's (MindStone-Agent #786): the Console's own id is never signed here.
  if (isConsoleSystemUserId(values['x-mindstone-user-id'])) {
    warnReserved();
    return out;
  }
  out[IDENTITY_SIGNATURE_HEADER] = identitySignatureHeader({
    key,
    ts: Math.floor(now() / 1000),
    scope: 'chat',
    nonce: null,
    method: null,
    target: null,
    body: null,
    model: typeof model === 'string' ? model : null,
    values,
  });
  return out;
}

/**
 * The request target as the gateway receives it: the URL's path and query, relative to the
 * gateway's root (the root's own path, if it has one, is what a proxy in front of it removes).
 */
export function identityTarget(url: URL, root: URL | string): string {
  const rootPath = new URL(String(root)).pathname.replace(/\/+$/, '');
  const path =
    rootPath && url.pathname.startsWith(`${rootPath}/`)
      ? url.pathname.slice(rootPath.length)
      : url.pathname;
  return `${path}${url.search}`;
}

/**
 * A `request` signature for one of the Console's own calls to the gateway, made right before it is
 * sent: bound to the method, the target `url` as fetch sends it (relative to `root`), the exact
 * `body` bytes, a fresh nonce and the five headers in `headers`. Null without a key, or when the
 * values can't be signed (the gateway, where it enforces, then refuses the call). The Console's own
 * user id (`CONSOLE_SYSTEM_USER_ID`) is signed only with `system: true`, which only the Console's own
 * calls pass (MindStone-Agent #786).
 */
export function signMindStoneRequest({
  method,
  url,
  root,
  body,
  headers,
  system = false,
  now = Date.now,
}: {
  method: string;
  url: URL;
  root: URL | string;
  body: Buffer | null;
  headers: Record<string, string>;
  system?: boolean;
  now?: () => number;
}): string | null {
  const key = signingKey();
  if (!key) {
    return null;
  }
  const values = identityValuesOf(headers);
  if (!values || !identityValuesSignable(values)) {
    warnUnsignable();
    return null;
  }
  if (system !== true && isConsoleSystemUserId(values['x-mindstone-user-id'])) {
    warnReserved();
    return null;
  }
  return identitySignatureHeader({
    key,
    ts: Math.floor(now() / 1000),
    scope: 'request',
    nonce: identityNonce(),
    method: method.toUpperCase(),
    target: identityTarget(url, root),
    body,
    model: null,
    values,
  });
}
