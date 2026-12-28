import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { FileHandle } from 'node:fs/promises';
import type http from 'node:http';
import {
  createDocumentServer,
  listen,
  request,
  sheetRow,
  writeSheet,
} from './spreadsheet.loop.helper';

/**
 * The server reads a spreadsheet in a reader process of its own, not on its own thread, and its
 * handlers answer other requests while that reader runs. One HTTP server on loopback, in this
 * process, serves POST /extract (the real document parser) and GET /ping.
 *
 * The row counts and orders events; no clock decides it. The reader is held at a barrier: every
 * process the parser starts gets one more preload, which opens a named pipe for reading and waits for
 * its end before the reader's own code runs. The row:
 * 1. sends POST /extract and waits for whichever comes first, a reader process started for the
 *    sheet, or the answer. A sheet read on the server's own thread answers first and starts no
 *    reader, so the row fails there;
 * 2. opens the pipe for writing, which completes only once the reader holds it open: the reader is
 *    running, at the barrier, and has not read the sheet;
 * 3. sends GET /ping three times, one after another. Each must be answered while /extract is still
 *    open and the reader is still alive;
 * 4. closes the pipe, which releases the reader, and /extract answers 200 with the sheet's text;
 * 5. requires that the server's own process never called the spreadsheet library's read or
 *    readFile, before, during or after the reader's run.
 * The reader can't pass the barrier before step 4, so steps 2 and 3 can't race it, whatever the
 * machine's speed or load. The one clock involved is the reader's own deadline (60 s here), which a
 * held reader comes nowhere near.
 *
 * The time bound (in one of up to 3 attempts, the median over 5 reads of a 249,980-cell sheet of
 * the slowest ping sent every 25 ms during the read stays under 150 ms) is a gate script run on a
 * dedicated machine, `npm run check:spreadsheet-loop`, not a CI row.
 *
 * Ports: MINDSTONE_SMOKE_PORT_BASE (default 49000) and up, the next free one in its block of 300.
 */

const ROWS = 50;
const PINGS = 3;

/* Above the reader's 60 s deadline, so a reader that never reached its barrier ends the row with
 * the parser's own answer, not jest's timeout. */
jest.setTimeout(90_000);

describe('the server reads a spreadsheet in a reader process of its own', () => {
  let directory: string;
  let filePath: string;
  let barrier: string;
  let preload: string;
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-loop-'));
    filePath = await writeSheet(directory, ROWS);
    barrier = path.join(directory, 'barrier');
    execFileSync('mkfifo', [barrier]);
    preload = path.join(directory, 'barrier.cjs');
    await writeFile(preload, `require('node:fs').readFileSync(${JSON.stringify(barrier)});\n`);
    server = createDocumentServer(filePath);
    const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE ?? 49000);
    port = await listen(server, base, base + 299);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });

  it('answers other requests while the reader is held, then answers with the text it read', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const childProcess = require('node:child_process') as typeof import('node:child_process');
    const realSpawn = childProcess.spawn;
    /* The same module object the parser's code gets in this process, so a read on the server's
     * thread through either entry point is counted. */
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const xlsx = require('xlsx') as typeof import('xlsx');
    const read = jest.spyOn(xlsx, 'read');
    const readFile = jest.spyOn(xlsx, 'readFile');
    const started: Array<{ modulePath: string; args: readonly string[]; child: ChildProcess }> = [];
    let onStarted: () => void = () => undefined;
    const readerStarted = new Promise<string>((resolve) => {
      onStarted = () => resolve('reader started');
    });
    const spawn = jest.spyOn(childProcess, 'spawn').mockImplementation(((
      command: string,
      argv: readonly string[],
      options: SpawnOptions,
    ) => {
      /* The reader is `node <flags> <worker> <file>`: the preload goes in with the flags. */
      const at = argv.findIndex((arg) => arg.endsWith('spreadsheet-worker.cjs'));
      if (at === -1) return realSpawn(command, argv, options);
      const child = realSpawn(
        command,
        [...argv.slice(0, at), '--require', preload, ...argv.slice(at)],
        options,
      );
      started.push({ modulePath: argv[at], args: argv.slice(at + 1), child });
      onStarted();
      return child;
    }) as unknown as typeof realSpawn);

    let answered = false;
    const extract = request(port, 'POST', '/extract').finally(() => {
      answered = true;
    });
    const answer = extract.then(() => 'answered');
    let writer: Promise<FileHandle> | undefined;
    try {
      // 1. A reader process is started for the sheet before any answer.
      await expect(Promise.race([readerStarted, answer])).resolves.toBe('reader started');
      expect(started).toHaveLength(1);
      const [{ modulePath, args, child }] = started;
      expect(modulePath).toMatch(/[\\/]files[\\/]documents[\\/]spreadsheet-worker\.cjs$/);
      expect(args).toEqual([filePath]);
      expect(child.pid).toEqual(expect.any(Number));
      expect(child.pid).not.toBe(process.pid);

      // 2. The reader is running and held at the barrier.
      writer = open(barrier, constants.O_WRONLY);
      await expect(Promise.race([writer.then(() => 'held'), answer])).resolves.toBe('held');

      // 3. The server's handlers answer while the reader is held.
      const pings: Array<{ status: number; body: string }> = [];
      for (let i = 0; i < PINGS; i++) {
        pings.push(await request(port, 'GET', '/ping'));
      }
      expect(pings).toEqual(Array.from({ length: PINGS }, () => ({ status: 200, body: 'pong' })));
      expect({ answered, exitCode: child.exitCode, signal: child.signalCode }).toEqual({
        answered: false,
        exitCode: null,
        signal: null,
      });

      // 4. Released, the reader reads the sheet and the server answers with its text.
      const handle = await writer;
      writer = undefined;
      await handle.close();
      const { status, body } = await extract;
      expect(status).toBe(200);
      const { length, head } = JSON.parse(body) as { length: number; head: string };
      const firstRow = `Data:\n${sheetRow(0).join(',')}\n`;
      expect(head.slice(0, firstRow.length)).toBe(firstRow);
      expect(length).toBeGreaterThan(ROWS * 20 * 2);

      // 5. The server's own process never read the sheet.
      expect({ read: read.mock.calls.length, readFile: readFile.mock.calls.length }).toEqual({
        read: 0,
        readFile: 0,
      });
    } finally {
      spawn.mockRestore();
      read.mockRestore();
      readFile.mockRestore();
      /* No barrier left open: end any reader still held, so a row that stopped before step 2 ends
       * now instead of at the parser's deadline (a reader that has already exited gets no signal). */
      if (!writer) for (const { child } of started) child.kill('SIGKILL');
      if (writer) {
        /* The row stopped with the barrier still up: a reader end opened without waiting lets a
         * pending open for writing complete, and closing both ends releases the reader. */
        const reader = openSync(barrier, constants.O_RDONLY | constants.O_NONBLOCK);
        await (await writer).close();
        closeSync(reader);
      }
      await extract.catch(() => undefined);
    }
  });
});
