import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { utils, write } from 'xlsx';
import { performance } from 'node:perf_hooks';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { parseDocument } from './crud';

/**
 * The server answers other requests while it reads a spreadsheet. One HTTP server on loopback
 * serves POST /extract (the real document parser on a sheet of about 250,000 cells, inside every
 * bound) and GET /ping. While /extract runs, /ping is sent every 25 ms. The row passes when at least
 * three pings answer before /extract does, and the slowest of them takes under 150 ms. Reading the
 * same sheet on the server's own thread holds every other request for about 0.75 to 1.15 s on a
 * developer laptop, so 150 ms is at least five times below that, and far above a ping's own 1 to 3
 * ms. It runs five times.
 *
 * Ports: MINDSTONE_SMOKE_PORT_BASE (default 49000) and up, the next free one in its block of 300.
 * With SPREADSHEET_LOOP_REPORT set to a path, the measurements are written there as JSON.
 */

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const THRESHOLD_MS = 150;
const PING_EVERY_MS = 25;
const MIN_OVERLAPPING_PINGS = 3;
const RUNS = 5;

jest.setTimeout(180_000);

async function listen(server: http.Server): Promise<number> {
  const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE ?? 49000);
  for (let port = base; port < base + 300; port++) {
    const bound = await new Promise<boolean>((resolve) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (error.code === 'EADDRINUSE') resolve(false);
        else throw error;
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

function request(port: number, method: string, pathname: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: pathname, agent: false },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('the server answers other requests while it reads a spreadsheet', () => {
  let directory: string;
  let filePath: string;
  let server: http.Server;
  let port: number;
  const runs: Array<{ pings: number; overlapping: number; slowestMs: number; extractMs: number }> =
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
          req: { config: { spreadsheetParsing: { timeoutMs: 60_000 } } },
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
    const latencies: Array<{ ms: number; doneAt: number }> = [];
    const pending: Array<Promise<void>> = [];
    let extracting = true;
    const started = performance.now();
    const extraction = request(port, 'POST', '/extract').then((status) => {
      extracting = false;
      return { status, doneAt: performance.now() };
    });
    const ping = () => {
      const sent = performance.now();
      pending.push(
        request(port, 'GET', '/ping').then(() => {
          const now = performance.now();
          latencies.push({ ms: now - sent, doneAt: now });
        }),
      );
    };
    const timer = setInterval(() => {
      if (extracting) ping();
    }, PING_EVERY_MS);
    ping();
    const { status, doneAt } = await extraction;
    clearInterval(timer);
    await Promise.all(pending);
    const overlapping = latencies.filter((l) => l.doneAt < doneAt);
    const slowestMs = Math.max(...latencies.map((l) => l.ms));
    runs.push({
      pings: latencies.length,
      overlapping: overlapping.length,
      slowestMs: Math.round(slowestMs * 10) / 10,
      extractMs: Math.round(doneAt - started),
    });
    expect(status).toBe(200);
    expect(overlapping.length).toBeGreaterThanOrEqual(MIN_OVERLAPPING_PINGS);
    expect(slowestMs).toBeLessThan(THRESHOLD_MS);
  });
});
