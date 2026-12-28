/**
 * The Console's identity signer (MindStone-Agent #394), against the contract's test vectors and its
 * signer requirements (MindStone-Agent docs/gateway/SIGNED_IDENTITY.md section 8).
 */
import dotenv from 'dotenv';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { logger } from '@librechat/data-schemas';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { ForwardedIdentityValues } from './mindstoneIdentity';
import {
  CONSOLE_SYSTEM_USER_ID,
  isConsoleSystemUserId,
  IDENTITY_SIGNATURE_HEADER,
  MINDSTONE_IDENTITY_KEY_ENV,
  identityMessage,
  identitySignatureHeader,
  identityTarget,
  identityValuesSignable,
  loadMindStoneIdentityKey,
  mindStoneIdentityKeyId,
  parseMindStoneIdentityKey,
  resetMindStoneIdentityKey,
  signMindStoneIdentity,
  signMindStoneRequest,
} from './mindstoneIdentity';
import { parseSignature, testIdentityKey, verifiesFor } from './__tests__/helpers/identity';

jest.mock('@librechat/data-schemas', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const VECTORS_PATH = join(__dirname, '__tests__', 'fixtures', 'identity-signature-vectors.json');
/**
 * SHA-256 of MindStone-Agent's scripts/fixtures/identity-signature-vectors.json, which this copy must
 * equal byte for byte. A change to the vectors is made in both repositories together.
 */
const VECTORS_SHA256 = '0d99670a00e6b8c7a45ed7abf1078fd30e644b3cb480fc88df5319654882ad6c';

type Vector = {
  name: string;
  key: string;
  input: {
    ts: number;
    scope: 'chat' | 'request';
    nonce: string | null;
    method: string | null;
    target: string | null;
    bodyBase64: string | null;
    model: string | null;
    headers: ForwardedIdentityValues;
  };
  bodySha256: string | null;
  message: string;
  signature: string;
  header: string;
};
type Negative = {
  name: string;
  of: string | null;
  request: { headers: ForwardedIdentityValues };
  expect: string;
};
const vectorsText = readFileSync(VECTORS_PATH);
const vectors = JSON.parse(vectorsText.toString('utf8')) as {
  keys: Record<string, { privateKey: string; publicKey: string; kid: string }>;
  vectors: Vector[];
  negatives: Negative[];
};

/** Every identity header, each with a value: checked as ForwardedIdentityValues, typed as strings (a header map). */
const USER = {
  'x-mindstone-user-id': '6650f1c2a9b3e4d5f6a7b8c9',
  'x-mindstone-user-role': 'USER',
  'x-mindstone-conversation-id': 'c-1',
  'x-mindstone-history': 'full',
  'x-mindstone-parent-message-id': '00000000-0000-0000-0000-000000000000',
} satisfies ForwardedIdentityValues;

function useKey(privateKey: string): void {
  process.env[MINDSTONE_IDENTITY_KEY_ENV] = privateKey;
  resetMindStoneIdentityKey();
  loadMindStoneIdentityKey();
}

afterEach(() => {
  delete process.env[MINDSTONE_IDENTITY_KEY_ENV];
  resetMindStoneIdentityKey();
});

describe('the test vectors', () => {
  it('are a byte-for-byte copy of the gateway repository’s', () => {
    expect(createHash('sha256').update(vectorsText).digest('hex')).toBe(VECTORS_SHA256);
  });

  it('each key parses to the key id the vectors give', () => {
    for (const key of Object.values(vectors.keys)) {
      expect(parseMindStoneIdentityKey(key.privateKey)?.kid).toBe(key.kid);
    }
  });

  it.each(vectors.vectors.map((vector) => [vector.name, vector] as const))(
    '%s: the message and the header byte for byte',
    (_name, vector) => {
      const key = parseMindStoneIdentityKey(vectors.keys[vector.key].privateKey)!;
      const body =
        vector.input.bodyBase64 === null ? null : Buffer.from(vector.input.bodyBase64, 'base64');
      const request = vector.input.scope === 'request';
      expect(
        identityMessage({
          kid: key.kid,
          ts: vector.input.ts,
          scope: vector.input.scope,
          nonce: vector.input.nonce,
          method: vector.input.method,
          target: vector.input.target,
          bodySha256:
            request && body && body.length > 0
              ? createHash('sha256').update(body).digest('hex')
              : null,
          model: vector.input.model,
          values: vector.input.headers,
        }),
      ).toBe(vector.message);
      expect(
        identitySignatureHeader({
          key,
          ts: vector.input.ts,
          scope: vector.input.scope,
          nonce: vector.input.nonce,
          method: vector.input.method,
          target: vector.input.target,
          body,
          model: vector.input.model,
          values: vector.input.headers,
        }),
      ).toBe(vector.header);
    },
  );

  it.each(
    vectors.negatives
      .filter((negative) => negative.of === null)
      .map((negative) => [negative.name, negative] as const),
  )('%s: values the gateway would change are never signed', (_name, negative) => {
    expect(identityValuesSignable(negative.request.headers)).toBe(false);
  });

  it('every vector’s own values are signable', () => {
    for (const vector of vectors.vectors) {
      expect(identityValuesSignable(vector.input.headers)).toBe(true);
    }
  });
});

describe('the key', () => {
  it('is read once and then deleted from the environment', () => {
    const { privateKey, kid } = testIdentityKey();
    process.env[MINDSTONE_IDENTITY_KEY_ENV] = privateKey;
    resetMindStoneIdentityKey();
    expect(loadMindStoneIdentityKey()).toBe('loaded');
    expect(process.env[MINDSTONE_IDENTITY_KEY_ENV]).toBe('');
    expect(mindStoneIdentityKeyId()).toBe(kid);
    // A second load keeps the key it has.
    expect(loadMindStoneIdentityKey()).toBe('loaded');
    expect(mindStoneIdentityKeyId()).toBe(kid);
  });

  it('is loaded and deleted on first use when the server did not load it', () => {
    const { privateKey } = testIdentityKey();
    process.env[MINDSTONE_IDENTITY_KEY_ENV] = privateKey;
    resetMindStoneIdentityKey();
    const signed = signMindStoneIdentity({
      'x-mindstone-user-id': 'u1',
      'x-mindstone-user-role': 'USER',
    });
    expect(signed[IDENTITY_SIGNATURE_HEADER]).toBeDefined();
    expect(process.env[MINDSTONE_IDENTITY_KEY_ENV]).toBe('');
  });

  it('a malformed key signs nothing, is deleted, and the log never quotes it', () => {
    const bad = 'ed25519-priv:not-a-key-0123456789';
    process.env[MINDSTONE_IDENTITY_KEY_ENV] = bad;
    resetMindStoneIdentityKey();
    expect(loadMindStoneIdentityKey()).toBe('invalid');
    expect(process.env[MINDSTONE_IDENTITY_KEY_ENV]).toBe('');
    const signed = signMindStoneIdentity({
      'x-mindstone-user-id': 'u1',
      'x-mindstone-user-role': 'USER',
    });
    expect(signed[IDENTITY_SIGNATURE_HEADER]).toBeUndefined();
    const logged = JSON.stringify([
      (logger.error as jest.Mock).mock.calls,
      (logger.info as jest.Mock).mock.calls,
      (logger.warn as jest.Mock).mock.calls,
    ]);
    expect(logged).not.toContain('not-a-key');
  });

  it.each([
    ['no prefix', Buffer.alloc(32, 1).toString('base64')],
    ['31 bytes', `ed25519-priv:${Buffer.alloc(31, 1).toString('base64')}`],
    ['33 bytes', `ed25519-priv:${Buffer.alloc(33, 1).toString('base64')}`],
    ['a public key', 'ed25519:gYd2TMnVrDyZmP5XIPiGDtRi1nICrvJLVGjljg9/5O8='],
    ['trailing space', `ed25519-priv:${Buffer.alloc(32, 1).toString('base64')} `],
  ])('refuses %s', (_name, text) => {
    expect(parseMindStoneIdentityKey(text)).toBeUndefined();
  });

  it('without a key nothing is signed, and an incoming signature is still dropped', () => {
    resetMindStoneIdentityKey();
    expect(loadMindStoneIdentityKey()).toBe('absent');
    const signed = signMindStoneIdentity({
      'x-mindstone-user-id': 'u1',
      'x-mindstone-user-role': 'USER',
      [IDENTITY_SIGNATURE_HEADER]: 'v1;forged',
    });
    expect(signed).toEqual({ 'x-mindstone-user-id': 'u1', 'x-mindstone-user-role': 'USER' });
  });
});

describe('the key stays out of process.env after a later .env load or in a forked process', () => {
  /** A .env holding the key, as a source run keeps it in the working directory (made here, mode 600). */
  function envFileWithKey(privateKey: string): { dir: string; path: string } {
    const dir = mkdtempSync(join(tmpdir(), 'mindstone-identity-env-'));
    const path = join(dir, '.env');
    writeFileSync(path, `OTHER=1\n${MINDSTONE_IDENTITY_KEY_ENV}=${privateKey}\n`, { mode: 0o600 });
    return { dir, path };
  }

  it('a dotenv load after the key is read leaves the variable empty', () => {
    const { privateKey } = testIdentityKey();
    const { dir, path } = envFileWithKey(privateKey);
    try {
      useKey(privateKey);
      dotenv.config({ path, quiet: true } as dotenv.DotenvConfigOptions);
      expect(process.env[MINDSTONE_IDENTITY_KEY_ENV]).toBe('');
      expect(JSON.stringify(process.env)).not.toContain(privateKey.slice('ed25519-priv:'.length));
    } finally {
      rmSync(dir, { recursive: true, force: true });
      delete process.env.OTHER;
    }
  });

  it('a forked process (a cluster worker) inherits the empty variable, and its own dotenv load leaves it empty', () => {
    const { privateKey } = testIdentityKey();
    const { dir, path } = envFileWithKey(privateKey);
    try {
      useKey(privateKey);
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          'require(process.argv[1]).config({ path: process.argv[2], quiet: true }); process.stdout.write(JSON.stringify(process.env[process.argv[3]] ?? null));',
          require.resolve('dotenv'),
          path,
          MINDSTONE_IDENTITY_KEY_ENV,
        ],
        { env: process.env, encoding: 'utf8' },
      );
      expect(child.status).toBe(0);
      expect(JSON.parse(child.stdout)).toBe('');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the journey harness takes exactly the keys the Console takes', () => {
  // The harness's own signer (e2e/mindstone-journey/lib/sign-identity.js), plain CommonJS.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const harness = require('../../../../e2e/mindstone-journey/lib/sign-identity.js') as {
    parseKey: (text: unknown) => { kid: string } | null;
    loadKeyFile: (file: string) => { kid: string } | null;
  };
  const { privateKey } = testIdentityKey();
  it.each([
    ['a valid key', privateKey],
    ['a trailing space', `${privateKey} `],
    ['a leading space', ` ${privateKey}`],
    ['a trailing tab', `${privateKey}\t`],
    ['a trailing newline', `${privateKey}\n`],
    ['a trailing CRLF', `${privateKey}\r\n`],
    ['a trailing no-break space', `${privateKey}\u00a0`],
    ['no prefix', privateKey.slice('ed25519-priv:'.length)],
    ['a seed that is not canonical base64', `${privateKey.slice(0, -2)}B=`],
  ])('%s: both take it, or both refuse it', (_name, text) => {
    const console_ = parseMindStoneIdentityKey(text);
    const fromHarness = harness.parseKey(text);
    expect(fromHarness === null).toBe(console_ === undefined);
    if (console_) {
      expect(fromHarness?.kid).toBe(console_.kid);
    }
  });

  it('a key line with spaces and a CR in the env file: the harness copies the key the Console gets from dotenv', () => {
    const runJourney = readFileSync(
      join(__dirname, '..', '..', '..', '..', 'e2e', 'mindstone-journey', 'run-journey.sh'),
      'utf8',
    );
    const fn = /^write_identity_key_file\(\) \{\n[\s\S]*?^\}\n/m.exec(runJourney);
    expect(fn).not.toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'mindstone-identity-copy-'));
    try {
      const line = `${MINDSTONE_IDENTITY_KEY_ENV}=${privateKey}  \r\n`;
      writeFileSync(join(dir, '.env'), `OTHER=1\n${line}`, { mode: 0o600 });
      const run = spawnSync(
        '/bin/bash',
        ['-c', `${(fn as RegExpExecArray)[0]}\nwrite_identity_key_file`],
        {
          env: {
            PATH: process.env.PATH,
            INSTALL_MODE: 'native',
            COMPOSE_DIR: dir,
            SECRETS_DIR: dir,
          },
          encoding: 'utf8',
        },
      );
      expect(run.status).toBe(0);
      const fromConsole = parseMindStoneIdentityKey(dotenv.parse(line)[MINDSTONE_IDENTITY_KEY_ENV]);
      expect(fromConsole).toBeDefined();
      // The harness refuses (throws on) a key it can't parse: recorded as a refusal, so the assertion says which.
      let copied: string | undefined;
      try {
        copied = harness.loadKeyFile(join(dir, 'identity-key'))?.kid;
      } catch {
        copied = 'refused by the harness';
      }
      expect(copied).toBe(fromConsole?.kid);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a key with trailing whitespace is refused by both', () => {
    expect(parseMindStoneIdentityKey(`${privateKey} `)).toBeUndefined();
    expect(harness.parseKey(`${privateKey} `)).toBeNull();
  });
});

describe('the chat hook (signMindStoneIdentity)', () => {
  it('signs a map that forwards identity, over the model and the five values as sent', () => {
    const { privateKey, publicKey } = testIdentityKey();
    useKey(privateKey);
    const headers = { ...USER, 'x-other': 'kept' } as Record<string, string>;
    const signed = signMindStoneIdentity(headers, {
      model: 'mindstone/default',
      now: () => 1765500000_500,
    });
    const header = signed[IDENTITY_SIGNATURE_HEADER];
    expect(parseSignature(header)).toMatchObject({
      scope: 'chat',
      ts: 1765500000,
      nonce: null,
      model: 'mindstone/default',
    });
    expect(verifiesFor(header, publicKey, { values: Object.values(USER) })).toBe(true);
    expect(signed['x-other']).toBe('kept');
    // A new map: the input is left as it was.
    expect(headers[IDENTITY_SIGNATURE_HEADER]).toBeUndefined();
  });

  it('a role sent empty is signed as empty, and an absent header as absent', () => {
    const { privateKey, publicKey } = testIdentityKey();
    useKey(privateKey);
    const signed = signMindStoneIdentity(
      { 'x-mindstone-user-id': 'u1', 'x-mindstone-user-role': '' },
      { model: 'mindstone/default' },
    );
    const header = signed[IDENTITY_SIGNATURE_HEADER];
    expect(verifiesFor(header, publicKey, { values: ['u1', '', null, null, null] })).toBe(true);
    expect(verifiesFor(header, publicKey, { values: ['u1', null, null, null, null] })).toBe(false);
  });

  it('an empty model is signed as no model', () => {
    const { privateKey } = testIdentityKey();
    useKey(privateKey);
    const signed = signMindStoneIdentity({ ...USER }, { model: '' });
    expect(signed[IDENTITY_SIGNATURE_HEADER]).toContain(';model=;');
  });

  it("never signs the Console's own user id: a model call is always a person's (MindStone-Agent #786)", () => {
    const { privateKey } = testIdentityKey();
    useKey(privateKey);
    for (const userId of [CONSOLE_SYSTEM_USER_ID, 'Mindstone-Console']) {
      const signed = signMindStoneIdentity(
        { ...USER, 'x-mindstone-user-id': userId, [IDENTITY_SIGNATURE_HEADER]: 'v1;smuggled' },
        { model: 'mindstone/default' },
      );
      expect(signed[IDENTITY_SIGNATURE_HEADER]).toBeUndefined();
      expect(signed['x-mindstone-user-id']).toBe(userId);
    }
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('#786'));
  });

  it('leaves a map that forwards no identity unsigned', () => {
    const { privateKey } = testIdentityKey();
    useKey(privateKey);
    const other = { authorization: 'Bearer x', 'x-mindstone-conversation-id': 'c-1' };
    expect(signMindStoneIdentity(other, { model: 'gpt' })).toEqual(other);
    expect(signMindStoneIdentity({}, { model: 'gpt' })).toEqual({});
  });

  it('replaces a signature header the map already has, in any spelling', () => {
    const { privateKey, publicKey } = testIdentityKey();
    useKey(privateKey);
    const signed = signMindStoneIdentity(
      {
        ...USER,
        'X-MindStone-Identity-Signature': 'v1;forged',
        [IDENTITY_SIGNATURE_HEADER]: 'v1;forged',
      },
      { model: 'mindstone/default' },
    );
    expect(
      Object.keys(signed).filter((name) => name.toLowerCase() === IDENTITY_SIGNATURE_HEADER),
    ).toEqual([IDENTITY_SIGNATURE_HEADER]);
    expect(
      verifiesFor(signed[IDENTITY_SIGNATURE_HEADER], publicKey, { values: Object.values(USER) }),
    ).toBe(true);
  });

  it('matches header names in any case', () => {
    const { privateKey, publicKey } = testIdentityKey();
    useKey(privateKey);
    const signed = signMindStoneIdentity(
      { 'X-MindStone-User-Id': 'u1', 'X-MINDSTONE-USER-ROLE': 'USER' },
      { model: 'mindstone/default' },
    );
    expect(
      verifiesFor(signed[IDENTITY_SIGNATURE_HEADER], publicKey, {
        values: ['u1', 'USER', null, null, null],
      }),
    ).toBe(true);
  });

  it.each([
    [
      'a header under two spellings',
      { 'x-mindstone-user-id': 'u1', 'X-Mindstone-User-Id': 'u2', 'x-mindstone-user-role': 'USER' },
    ],
    ['a trailing space', { ...USER, 'x-mindstone-conversation-id': 'c-1 ' }],
    ['a leading no-break space', { ...USER, 'x-mindstone-history': ' full' }],
    ['a full-width user id', { ...USER, 'x-mindstone-user-id': 'ｕ１' }],
    ['a zero-width character in the role', { ...USER, 'x-mindstone-user-role': 'US​ER' }],
    ['a user id with no role', { 'x-mindstone-user-id': 'u1' }],
  ])('never signs %s', (_name, headers) => {
    const { privateKey } = testIdentityKey();
    useKey(privateKey);
    const signed = signMindStoneIdentity(headers as Record<string, string>, { model: 'm' });
    expect(signed[IDENTITY_SIGNATURE_HEADER]).toBeUndefined();
  });
});

describe('the request signer (signMindStoneRequest)', () => {
  const root = 'http://gateway.test:19789';
  const identity = { 'x-mindstone-user-id': 'u1', 'x-mindstone-user-role': 'admin' };

  it('binds the method, the path and query as sent, and the exact body', () => {
    const { privateKey, publicKey } = testIdentityKey();
    useKey(privateKey);
    const url = new URL(`${root}/admin/usage/summary?from=2026-12-01&to=2026-12-12`);
    const body = Buffer.from('{"a":"é"}', 'utf8');
    const header = signMindStoneRequest({ method: 'post', url, root, body, headers: identity });
    const values = ['u1', 'admin', null, null, null];
    const sent = {
      method: 'POST',
      target: '/admin/usage/summary?from=2026-12-01&to=2026-12-12',
      body,
      values,
    };
    expect(verifiesFor(header, publicKey, sent)).toBe(true);
    expect(verifiesFor(header, publicKey, { ...sent, target: '/admin/usage/summary' })).toBe(false);
    expect(verifiesFor(header, publicKey, { ...sent, method: 'GET' })).toBe(false);
    expect(verifiesFor(header, publicKey, { ...sent, body: Buffer.from('{"a":"e"}') })).toBe(false);
    const parsed = parseSignature(header)!;
    expect(parsed).toMatchObject({ scope: 'request', model: null });
    expect(parsed.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('a zero-byte body signs as no body', () => {
    const { privateKey, publicKey } = testIdentityKey();
    useKey(privateKey);
    const url = new URL(`${root}/admin/updates/check`);
    const header = signMindStoneRequest({
      method: 'POST',
      url,
      root,
      body: Buffer.alloc(0),
      headers: identity,
    });
    expect(
      verifiesFor(header, publicKey, {
        method: 'POST',
        target: '/admin/updates/check',
        body: null,
        values: ['u1', 'admin', null, null, null],
      }),
    ).toBe(true);
  });

  it('a new nonce for every request, so two identical requests never share a signature', () => {
    const { privateKey } = testIdentityKey();
    useKey(privateKey);
    const url = new URL(`${root}/admin/status`);
    const nonces = new Set(
      Array.from(
        { length: 50 },
        () =>
          parseSignature(
            signMindStoneRequest({
              method: 'GET',
              url,
              root,
              body: null,
              headers: identity,
              now: () => 1765500000_000,
            }),
          )!.nonce,
      ),
    );
    expect(nonces.size).toBe(50);
  });

  it('the target is relative to the gateway’s root, and keeps a percent-encoded segment as sent', () => {
    expect(identityTarget(new URL('http://g:1/admin/status?x=1'), 'http://g:1')).toBe(
      '/admin/status?x=1',
    );
    expect(identityTarget(new URL('http://g:1/v1/models'), 'http://g:1/')).toBe('/v1/models');
    expect(identityTarget(new URL('http://g:1/gw/admin/status?x=1'), 'http://g:1/gw')).toBe(
      '/admin/status?x=1',
    );
    expect(
      identityTarget(
        new URL('http://g:1/admin/conversations/conv%2Fwith%20slash/plan'),
        'http://g:1',
      ),
    ).toBe('/admin/conversations/conv%2Fwith%20slash/plan');
  });

  it('null without a key, or for values that can’t be signed', () => {
    resetMindStoneIdentityKey();
    loadMindStoneIdentityKey();
    const url = new URL(`${root}/admin/status`);
    expect(
      signMindStoneRequest({ method: 'GET', url, root, body: null, headers: identity }),
    ).toBeNull();
    const { privateKey } = testIdentityKey();
    useKey(privateKey);
    expect(
      signMindStoneRequest({
        method: 'GET',
        url,
        root,
        body: null,
        headers: { 'x-mindstone-user-id': 'u 1', 'x-mindstone-user-role': 'admin' },
      }),
    ).toBeNull();
  });

  it("the Console's own user id is signed only for a system call, in any case (MindStone-Agent #786)", () => {
    const { privateKey, publicKey } = testIdentityKey();
    useKey(privateKey);
    const url = new URL(`${root}/admin/teams/admins`);
    const body = Buffer.from('{"admins":[]}');
    for (const userId of [CONSOLE_SYSTEM_USER_ID, 'MindStone-Console', 'MINDSTONE-CONSOLE']) {
      const headers = { 'x-mindstone-user-id': userId, 'x-mindstone-user-role': 'admin' };
      expect(signMindStoneRequest({ method: 'POST', url, root, body, headers })).toBeNull();
      expect(
        signMindStoneRequest({ method: 'POST', url, root, body, headers, system: false }),
      ).toBeNull();
    }
    const header = signMindStoneRequest({
      method: 'POST',
      url,
      root,
      body,
      headers: { 'x-mindstone-user-id': CONSOLE_SYSTEM_USER_ID, 'x-mindstone-user-role': 'admin' },
      system: true,
    });
    expect(
      verifiesFor(header, publicKey, {
        method: 'POST',
        target: '/admin/teams/admins',
        body,
        values: [CONSOLE_SYSTEM_USER_ID, 'admin', null, null, null],
      }),
    ).toBe(true);
    // A person's id still signs, with or without the flag.
    expect(
      signMindStoneRequest({ method: 'POST', url, root, body, headers: identity }),
    ).not.toBeNull();
    expect(CONSOLE_SYSTEM_USER_ID).toBe('mindstone-console');
    expect(isConsoleSystemUserId('6650f1c2a9b3e4d5f6a7b8c9')).toBe(false);
  });

  it('a signature made with one key never verifies under another', () => {
    const a = testIdentityKey();
    const b = testIdentityKey();
    useKey(a.privateKey);
    const url = new URL(`${root}/admin/status`);
    const header = signMindStoneRequest({
      method: 'GET',
      url,
      root,
      body: null,
      headers: identity,
    });
    expect(
      verifiesFor(header, b.publicKey, {
        method: 'GET',
        target: '/admin/status',
        values: ['u1', 'admin', null, null, null],
      }),
    ).toBe(false);
  });
});
