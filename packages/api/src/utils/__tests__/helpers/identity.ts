/**
 * Test helpers for signed forwarded identity (MindStone-Agent #394): fresh Ed25519 keys made in the
 * test that uses them, and a verifier that checks a signature header as the gateway does
 * (MindStone-Agent docs/gateway/SIGNED_IDENTITY.md sections 2 and 3), so a test can say a signature
 * is valid for exactly the request that was sent.
 */
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

const PKCS8_ED25519_PREFIX_LENGTH = 16;
export const IDENTITY_HEADERS = [
  'x-mindstone-user-id',
  'x-mindstone-user-role',
  'x-mindstone-conversation-id',
  'x-mindstone-history',
  'x-mindstone-parent-message-id',
] as const;

/** A fresh key pair: the private key in its env form, the public key and its key id. */
export function testIdentityKey(): { privateKey: string; publicKey: KeyObject; kid: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const seed = pkcs8.subarray(PKCS8_ED25519_PREFIX_LENGTH);
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const kid = createHash('sha256')
    .update(spki.subarray(spki.length - 32))
    .digest('hex')
    .slice(0, 16);
  return { privateKey: `ed25519-priv:${seed.toString('base64')}`, publicKey, kid };
}

export function publicKeyOf(privateKey: KeyObject): KeyObject {
  return createPublicKey(privateKey);
}

const FORMAT =
  /^v1;kid=([0-9a-f]{16});ts=(0|[1-9][0-9]{0,11});scope=(chat|request);nonce=([A-Za-z0-9_-]*);model=([A-Za-z0-9\-_.!~*'()%]*);sig=([A-Za-z0-9_-]{86})$/;

export type ParsedSignature = {
  kid: string;
  ts: number;
  scope: 'chat' | 'request';
  nonce: string | null;
  model: string | null;
};

export function parseSignature(header: unknown): ParsedSignature | undefined {
  if (typeof header !== 'string') return undefined;
  const match = FORMAT.exec(header);
  if (!match) return undefined;
  const [, kid, ts, scope, nonce, model] = match;
  return {
    kid,
    ts: Number(ts),
    scope: scope as 'chat' | 'request',
    nonce: nonce === '' ? null : nonce,
    model: model === '' ? null : decodeURIComponent(model),
  };
}

/** The five identity values of a received header map (lowercase names), null when absent. */
export function receivedValues(
  headers: Record<string, string | string[] | undefined>,
): (string | null)[] {
  return IDENTITY_HEADERS.map((name) => {
    const value = headers[name];
    if (value === undefined) return null;
    return Array.isArray(value) ? value.join(', ') : value;
  });
}

/**
 * Whether `header` verifies, under `publicKey`, for a request with these values as received: the
 * method, target (path and query) and body for `request` scope, the model for `chat`.
 */
export function verifiesFor(
  header: unknown,
  publicKey: KeyObject,
  request: {
    method?: string;
    target?: string;
    body?: Buffer | null;
    values: (string | null)[];
  },
): boolean {
  const parsed = parseSignature(header);
  if (!parsed) return false;
  const isRequest = parsed.scope === 'request';
  const body = request.body ?? null;
  const message = JSON.stringify([
    'mindstone-identity-v1',
    parsed.kid,
    parsed.ts,
    parsed.scope,
    parsed.nonce,
    isRequest ? (request.method ?? null) : null,
    isRequest ? (request.target ?? null) : null,
    isRequest && body && body.length > 0 ? createHash('sha256').update(body).digest('hex') : null,
    parsed.model,
    ...request.values,
  ]);
  const sig = Buffer.from(String(header).split(';sig=')[1], 'base64url');
  return verify(null, Buffer.from(message, 'utf8'), publicKey, sig);
}
