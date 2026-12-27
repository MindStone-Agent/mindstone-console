import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { utils, write } from 'xlsx';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { ServerRequest } from '~/types';
import { parseDocument } from './crud';

/**
 * The server answers other requests while it reads a spreadsheet. One HTTP server on loopback, in
 * this process, serves POST /extract (the real document parser on a sheet of about 250,000 cells,
 * inside every bound) and GET /ping. A separate process sends /ping every 25 ms, so its timers keep
 * running whatever the server's thread does. The row passes when at least three pings are sent while
 * /extract is open and the slowest of those takes under 150 ms. With the sheet read on the server's
 * own thread, as before, this row's slowest ping took 432 to 480 ms on a developer laptop (the
 * sheet alone held the thread for up to 1.15 s in other runs), so 150 ms is about three times below
 * that, and far above a ping's own 1 to 3 ms. It runs five times.
 *
 * Ports: MINDSTONE_SMOKE_PORT_BASE (default 49000) and up, the next free one in its block of 300.
 * With SPREADSHEET_LOOP_REPORT set to a path, the measurements are written there as JSON.
 */

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const THRESHOLD_MS = 150;
const PING_EVERY_MS = 25;
const MIN_OVERLAPPING_PINGS = 3;
const RUNS = 5;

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

jest.setTimeout(180_000);

async function listen(server: http.Server): Promise<number> {
  const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE ?? 49000);
  for (let port = base; port < base + 300; port++) {
    const bound = await new Promise<boolean>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (error.code === 'EADDRINUSE') resolve(false);
        else reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(true);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    if (bound) return (server.address() as AddressInfo).port;
  }
  throw new Error(`No free port from ${base}`);
}

function extract(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'POST', path: '/extract', agent: false },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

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

describe('the server answers other requests while it reads a spreadsheet', () => {
  let directory: string;
  let filePath: string;
  let server: http.Server;
  let port: number;
  const runs: Array<{ sent: number; overlapping: number; slowestMs: number; extractMs: number }> =
    [];

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-loop-'));
    const rows = Array.from({ length: 12_499 }, (_, r) =>
      Array.from({ length: 20 }, (_, c) => (c % 2 ? r * 20 + c : `v${r}_${c}`.padEnd(8, 'x'))),
    );
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Data');
    filePath = path.join(directory, 'large.xlsx');
    await writeFile(
      filePath,
      write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true }),
    );
    server = http.createServer((req, res) => {
      if (req.url === '/ping') {
        res.end('pong');
        return;
      }
      if (req.url === '/extract') {
        parseDocument({
          file: {
            path: filePath,
            originalname: 'large.xlsx',
            mimetype: XLSX_MIME,
          } as Express.Multer.File,
          req: { config: { spreadsheetParsing: { timeoutMs: 60_000 } } } as Pick<
            ServerRequest,
            'config'
          >,
        }).then(
          (result) => res.end(String(result.text.length)),
          (error: Error) => {
            res.statusCode = 500;
            res.end(error.message);
          },
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    port = await listen(server);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
    if (process.env.SPREADSHEET_LOOP_REPORT) {
      await writeFile(
        process.env.SPREADSHEET_LOOP_REPORT,
        JSON.stringify({ port, thresholdMs: THRESHOLD_MS, runs }, null, 2),
      );
    }
  });

  it.each(Array.from({ length: RUNS }, (_, i) => i + 1))('run %i', async () => {
    const stop = await startPinger(port);
    const startedAt = Date.now();
    const status = await extract(port);
    const endedAt = Date.now();
    const pings = await stop();
    const overlapping = pings.filter((p) => p.sentAt >= startedAt && p.sentAt <= endedAt);
    const slowestMs = Math.max(0, ...overlapping.map((p) => p.ms));
    runs.push({
      sent: pings.length,
      overlapping: overlapping.length,
      slowestMs: Math.round(slowestMs * 10) / 10,
      extractMs: endedAt - startedAt,
    });
    expect(status).toBe(200);
    expect(overlapping.length).toBeGreaterThanOrEqual(MIN_OVERLAPPING_PINGS);
    expect(slowestMs).toBeLessThan(THRESHOLD_MS);
  });
});
