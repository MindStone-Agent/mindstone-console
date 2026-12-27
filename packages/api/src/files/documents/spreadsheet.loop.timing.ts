import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import type http from 'node:http';
import { createDocumentServer, listen, request, writeSheet } from './spreadsheet.loop.helper';

/**
 * The measuring run of `npm run check:spreadsheet-loop` (scripts/check-spreadsheet-loop.mjs), a
 * gate script run on a dedicated machine; CI doesn't run it, and its name matches no test pattern.
 * One HTTP server on loopback, in this process, serves POST /extract (the real document parser on
 * a sheet of 249,980 cells, inside every bound) and GET /ping. A separate process sends /ping every
 * 25 ms, so its timers keep running whatever the server's thread does. Each run records the answer's
 * status, how many pings were sent while /extract was open, and the slowest of those. The script
 * judges the runs; this file only measures them.
 *
 *   SPREADSHEET_LOOP_OUT   where the runs are written, as JSON (required)
 *   SPREADSHEET_LOOP_RUNS  how many runs (default 5)
 *   SPREADSHEET_LOOP_PORT  the first port to try (default 0, any free port)
 *   SPREADSHEET_LOOP_PORTS how many ports to try from it (default 10); one in use is never taken
 *   SPREADSHEET_LOOP_READ_ON_THREAD  "1" reads the sheet on the server's own thread instead, so
 *                          the script can show its check fails then (`--read-on-thread`)
 */

jest.mock('./spreadsheet', () => {
  const actual = jest.requireActual<typeof import('./spreadsheet')>('./spreadsheet');
  if (process.env.SPREADSHEET_LOOP_READ_ON_THREAD !== '1') return actual;
  const { read, utils, SSF } = jest.requireActual<typeof import('xlsx')>('xlsx');
  const { workbookToText } = jest.requireActual<typeof import('./workbook')>('./workbook');
  const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    spreadsheetToText: async (file: Express.Multer.File) =>
      workbookToText(
        read(readFileSync(file.path), { type: 'buffer', cellNF: true, dense: false }),
        utils,
        SSF.format,
      ),
  };
});

const ROWS = 12_499;
const PING_EVERY_MS = 25;
const RUNS = Number(process.env.SPREADSHEET_LOOP_RUNS || 5);
const FIRST_PORT = Number(process.env.SPREADSHEET_LOOP_PORT || 0);
const PORTS = Number(process.env.SPREADSHEET_LOOP_PORTS || 10);

/** The pinger: sends GET /ping every interval until told to stop, then reports each ping. */
const PINGER = `
const http = require('node:http');
const [port, every] = process.argv.slice(1).map(Number);
const pings = [];
const pending = new Set();
const ping = () => {
  const sentAt = Date.now();
  const started = performance.now();
  const done = new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/ping', agent: false }, (res) => {
      res.resume();
      res.on('end', () => {
        pings.push({ sentAt, ms: performance.now() - started });
        resolve();
      });
    });
    req.on('error', () => resolve());
  });
  pending.add(done);
  done.then(() => pending.delete(done));
};
const timer = setInterval(ping, every);
ping();
process.send({ ready: true });
process.on('message', async () => {
  clearInterval(timer);
  await Promise.all([...pending]);
  process.send({ pings }, () => process.disconnect());
});
`;

type Ping = { sentAt: number; ms: number };

jest.setTimeout(600_000);

/** Starts the pinger and resolves once its first ping is out, with a function that stops it. */
function startPinger(port: number): Promise<() => Promise<Ping[]>> {
  const child = spawn(process.execPath, ['-e', PINGER, String(port), String(PING_EVERY_MS)], {
    env: {},
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('message', () =>
      resolve(
        () =>
          new Promise<Ping[]>((done) => {
            child.once('message', (reply: { pings: Ping[] }) => done(reply.pings));
            child.send('stop');
          }),
      ),
    );
  });
}

describe('spreadsheet loop timing', () => {
  let directory: string;
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-loop-timing-'));
    server = createDocumentServer(await writeSheet(directory, ROWS));
    port = await listen(server, FIRST_PORT, FIRST_PORT ? FIRST_PORT + PORTS - 1 : 0);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });

  it('measures the slowest ping while a large sheet is read', async () => {
    const out = process.env.SPREADSHEET_LOOP_OUT;
    if (!out) throw new Error('SPREADSHEET_LOOP_OUT is not set');
    const runs: Array<{
      status: number;
      sent: number;
      overlapping: number;
      slowestMs: number;
      extractMs: number;
    }> = [];
    for (let run = 0; run < RUNS; run++) {
      const stop = await startPinger(port);
      const startedAt = Date.now();
      const { status } = await request(port, 'POST', '/extract');
      const endedAt = Date.now();
      const pings = await stop();
      const overlapping = pings.filter((p) => p.sentAt >= startedAt && p.sentAt <= endedAt);
      runs.push({
        status,
        sent: pings.length,
        overlapping: overlapping.length,
        slowestMs: Math.round(Math.max(0, ...overlapping.map((p) => p.ms)) * 10) / 10,
        extractMs: endedAt - startedAt,
      });
    }
    await writeFile(out, JSON.stringify({ port, runs }, null, 2));
    expect(runs).toHaveLength(RUNS);
  });
});
