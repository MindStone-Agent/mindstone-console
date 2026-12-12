// Self-test for the harness's identity signer (lib/sign-identity.js, MindStone-Agent #394): it reproduces every
// vector of the contract's test vectors byte for byte (the Console's copy, packages/api/src/utils/__tests__/fixtures,
// itself pinned to the gateway repository's file by hash), binds the query and the body, drops a signature it is
// handed, signs nothing without a key, and its CLI prints one header line for curl. Offline; keys are made here.
// Prints "ok"/"FAIL" per check and a summary line; exits 1 on any failure.
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const {
  parseKey,
  loadKeyFile,
  signIdentity,
  signedRequestHeaders,
  SIGNATURE_HEADER,
} = require('./sign-identity.js');

const VECTORS = join(
  here,
  '..',
  '..',
  '..',
  'packages',
  'api',
  'src',
  'utils',
  '__tests__',
  'fixtures',
  'identity-signature-vectors.json',
);
const VECTORS_SHA256 = '0d99670a00e6b8c7a45ed7abf1078fd30e644b3cb480fc88df5319654882ad6c';

let failures = 0;
let checks = 0;
function check(name, condition, detail = '') {
  checks += 1;
  if (condition) console.log(`ok ${name}`);
  else {
    failures += 1;
    console.log(`FAIL ${name} ${detail}`.trim());
  }
}

const text = readFileSync(VECTORS);
check(
  'the vectors are the pinned copy',
  createHash('sha256').update(text).digest('hex') === VECTORS_SHA256,
);
const vectors = JSON.parse(text.toString('utf8'));
for (const vector of vectors.vectors) {
  const key = parseKey(vectors.keys[vector.key].privateKey);
  const { input } = vector;
  const header = signIdentity({
    key,
    ts: input.ts,
    scope: input.scope,
    nonce: input.nonce,
    method: input.method,
    target: input.target,
    body: input.bodyBase64 === null ? null : Buffer.from(input.bodyBase64, 'base64'),
    model: input.model,
    headers: Object.fromEntries(Object.entries(input.headers).filter(([, v]) => v !== null)),
  });
  check(
    `vector ${vector.name}`,
    header === vector.header,
    `\n  got  ${header}\n  want ${vector.header}`,
  );
}

// A key made here, written as the harness writes it.
const dir = mkdtempSync(join(tmpdir(), 'sign-identity-selftest-'));
try {
  const { privateKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const keyFile = join(dir, 'identity-key');
  writeFileSync(keyFile, `ed25519-priv:${seed.toString('base64')}\n`, { mode: 0o600 });
  const publicKey = createPublicKey(privateKey);
  const verifies = (header, { method, target, body, values }) => {
    const [, kid, ts, scope, nonce] =
      /^v1;kid=([0-9a-f]{16});ts=(\d+);scope=(\w+);nonce=([^;]*);model=;sig=/.exec(header) ?? [];
    if (!kid) return false;
    const digest = body && body.length ? createHash('sha256').update(body).digest('hex') : null;
    const message = JSON.stringify([
      'mindstone-identity-v1',
      kid,
      Number(ts),
      scope,
      nonce,
      method,
      target,
      digest,
      null,
      ...values,
    ]);
    return verify(
      null,
      Buffer.from(message),
      publicKey,
      Buffer.from(header.split(';sig=')[1], 'base64url'),
    );
  };
  const identity = { 'x-mindstone-user-id': 'uat-harness', 'x-mindstone-user-role': 'admin' };
  const values = ['uat-harness', 'admin', null, null, null];

  const read = signedRequestHeaders({
    keyFile,
    method: 'get',
    url: 'http://127.0.0.1:48960/admin/usage/summary?groupBy=conversation&limit=500',
    root: 'http://127.0.0.1:48960',
    headers: { ...identity, [SIGNATURE_HEADER]: 'v1;stale' },
  });
  check(
    'a read: signed over its path and query',
    verifies(read[SIGNATURE_HEADER], {
      method: 'GET',
      target: '/admin/usage/summary?groupBy=conversation&limit=500',
      values,
    }),
  );
  check(
    'a read: not valid without its query',
    !verifies(read[SIGNATURE_HEADER], { method: 'GET', target: '/admin/usage/summary', values }),
  );
  const body = JSON.stringify({ memoryId: 'learned:x.md', pinned: true });
  const write = signedRequestHeaders({
    keyFile,
    method: 'POST',
    url: 'http://127.0.0.1:48960/admin/memory/settings',
    root: 'http://127.0.0.1:48960',
    body,
    headers: { ...identity, 'content-type': 'application/json' },
  });
  check(
    'a write: signed over its body',
    verifies(write[SIGNATURE_HEADER], {
      method: 'POST',
      target: '/admin/memory/settings',
      body: Buffer.from(body),
      values,
    }),
  );
  check(
    'a write: not valid for another body',
    !verifies(write[SIGNATURE_HEADER], {
      method: 'POST',
      target: '/admin/memory/settings',
      body: Buffer.from(`${body} `),
      values,
    }),
  );
  const again = signedRequestHeaders({
    keyFile,
    method: 'GET',
    url: 'http://h:1/admin/status',
    root: 'http://h:1',
    headers: identity,
  });
  const twice = signedRequestHeaders({
    keyFile,
    method: 'GET',
    url: 'http://h:1/admin/status',
    root: 'http://h:1',
    headers: identity,
  });
  check(
    'two identical requests get different nonces',
    again[SIGNATURE_HEADER] !== twice[SIGNATURE_HEADER],
  );
  const none = signedRequestHeaders({
    keyFile: join(dir, 'missing'),
    method: 'GET',
    url: 'http://h:1/admin/status',
    root: 'http://h:1',
    headers: { ...identity, [SIGNATURE_HEADER]: 'v1;stale' },
  });
  check(
    'no key: nothing signed, and a signature handed in is dropped',
    JSON.stringify(none) === JSON.stringify(identity),
  );

  // run-journey.sh's copy of the key from the Console's env file trims it as compose and dotenv do: a key line ending
  // in spaces and a CR gives the same key id as the clean key. The function is taken from run-journey.sh itself.
  const runJourney = readFileSync(join(here, '..', 'run-journey.sh'), 'utf8');
  const fn = /^write_identity_key_file\(\) \{\n[\s\S]*?^\}\n/m.exec(runJourney);
  check('run-journey.sh has write_identity_key_file', fn !== null);
  if (fn) {
    const envDir = join(dir, 'console');
    mkdirSync(envDir);
    const text = readFileSync(keyFile, 'utf8').trim();
    writeFileSync(join(envDir, '.env'), `OTHER=1\nMINDSTONE_IDENTITY_SIGNING_KEY=${text}  \r\n`, {
      mode: 0o600,
    });
    execFileSync('/bin/bash', ['-c', `${fn[0]}\nwrite_identity_key_file`], {
      env: {
        PATH: process.env.PATH,
        INSTALL_MODE: 'native',
        COMPOSE_DIR: envDir,
        SECRETS_DIR: envDir,
      },
    });
    const copied = loadKeyFile(join(envDir, 'identity-key'));
    check(
      'a key line with spaces and a CR copies to the same key id',
      copied !== null && copied.kid === parseKey(text).kid,
    );
  }

  const cli = (file) =>
    execFileSync(
      process.execPath,
      [
        join(here, 'sign-identity.js'),
        'header',
        '--key-file',
        file,
        '--method',
        'get',
        '--target',
        '/admin/status',
        '--user-id',
        'uat-harness',
        '--role',
        'admin',
      ],
      { encoding: 'utf8' },
    );
  const line = cli(keyFile);
  check(
    'the CLI prints one header line for curl',
    /^x-mindstone-identity-signature: v1;[^\n]+\n$/.test(line),
  );
  check(
    'the CLI line verifies',
    verifies(line.trim().split(': ')[1], { method: 'GET', target: '/admin/status', values }),
  );
  check('the CLI prints nothing without a key', cli(join(dir, 'missing')) === '');
  writeFileSync(join(dir, 'empty'), '');
  check('the CLI prints nothing for an empty key file', cli(join(dir, 'empty')) === '');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(
  failures
    ? `sign-identity self-test: ${failures} of ${checks} checks FAILED`
    : `sign-identity self-test: all ${checks} checks passed`,
);
process.exit(failures ? 1 : 0);
