#!/usr/bin/env node
/**
 * Checks the Node.js runtime an image ships: its version is the one the
 * Dockerfiles name, and its built-in fetch enforces Subresource Integrity
 * metadata. A digest that does not match the body must be refused whether the
 * metadata is padded with ASCII whitespace or names the algorithm in upper or
 * mixed case, and refused for that reason ("integrity mismatch"). A matching
 * digest must still be accepted, so a fetch that fails for some other reason
 * cannot pass the check.
 *
 * The API runtime smoke (.github/workflows/docker-smoke.yml) pipes this file
 * into the built production image:
 *
 *   docker run --rm -i -e EXPECTED_NODE_VERSION=24.24.0 <image> node --input-type=module - < this file
 *
 * Locally: EXPECTED_NODE_VERSION=24.24.0 node .github/scripts/node-runtime-check.mjs
 * The test server listens on 127.0.0.1, on MINDSTONE_SMOKE_PORT_BASE when that is
 * set and on a free port otherwise. Exits 1 when any row fails, 2 on bad usage.
 */
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

const expected = process.env.EXPECTED_NODE_VERSION;
if (!expected || !/^\d+\.\d+\.\d+$/.test(expected)) {
  console.log('FAIL usage: set EXPECTED_NODE_VERSION to x.y.z');
  process.exit(2);
}

const BODY = 'node-runtime-check';
const right = createHash('sha256').update(BODY).digest('base64');
const wrong = createHash('sha256').update('').digest('base64');

const server = createServer((req, res) => res.end(BODY));
server.listen(Number(process.env.MINDSTONE_SMOKE_PORT_BASE ?? 0), '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;

const rows = [];
const row = (name, ok, detail) => rows.push({ name, ok, detail });

row(
  `Node.js is ${expected}`,
  process.version === `v${expected}`,
  `running ${process.version} (bundled undici ${process.versions.undici}, OpenSSL ${process.versions.openssl})`,
);

/** Fetches with the given integrity metadata: 'accepted', or 'refused: <reason>'. */
async function fetchWith(integrity) {
  try {
    const response = await fetch(url, { integrity, cache: 'no-store' });
    await response.text();
    return 'accepted';
  } catch (error) {
    return `refused: ${error.cause?.message ?? error.message}`;
  }
}

const control = await fetchWith(`sha256-${right}`);
row('a matching sha256 digest is accepted', control === 'accepted', control);

const mismatches = [
  ['space', ` sha256-${wrong} `],
  ['tab', `\tsha256-${wrong}\t`],
  ['line feed', `\nsha256-${wrong}\n`],
  ['form feed', `\fsha256-${wrong}\f`],
  ['carriage return', `\rsha256-${wrong}\r`],
  ['upper-case algorithm', `SHA256-${wrong}`],
  ['mixed-case algorithm', `Sha256-${wrong}`],
];
for (const [label, integrity] of mismatches) {
  const result = await fetchWith(integrity);
  row(
    `a non-matching digest (${label}) is refused`,
    result === 'refused: integrity mismatch',
    result,
  );
}

server.close();

let failed = 0;
for (const { name, ok, detail } of rows) {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`);
}
console.log(failed ? `${failed} of ${rows.length} rows failed` : `all ${rows.length} rows passed`);
process.exit(failed ? 1 : 0);
