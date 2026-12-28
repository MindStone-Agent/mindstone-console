import os from 'node:os';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { mkdtemp, rm } from 'node:fs/promises';
import { spreadsheetParsingSchema } from 'librechat-data-provider';
import type { SpreadsheetParsing } from 'librechat-data-provider';
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { REPLY_HEADER_BYTES, REPLY_MAGIC, REPLY_STATUS } from './reply-frame';
import { SPREADSHEET_LIMITS, SpreadsheetLimitError } from './workbook';
import { SpreadsheetBusyError } from '../upload/errors';

/**
 * V8 aborts the process when an allocation fails at the child's heap ceiling. A file that needs
 * more than the ceiling is over a bound, so it gets the same answer as any other bound; any other
 * exit without a reply stays a processing failure.
 */
const HEAP_EXHAUSTED_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set(['SIGABRT', 'SIGTRAP']);

/** Process groups are POSIX. Elsewhere the reader is stopped by its own pid alone. */
const GROUPS = process.platform !== 'win32';

/**
 * The payload length a reply header announces, or `undefined` for a header the reader never sends:
 * the wrong magic, an unknown status, a failure that carries text, or a payload over the text
 * bound. It is decided from the 9 header bytes alone, before anything is allocated for the payload.
 */
function announcedLength(header: Buffer): number | undefined {
  const status = header[4];
  const length = header.readUInt32BE(5);
  if (!header.subarray(0, REPLY_MAGIC.length).equals(REPLY_MAGIC)) return undefined;
  if (
    status !== REPLY_STATUS.text &&
    status !== REPLY_STATUS.failed &&
    status !== REPLY_STATUS.limited
  ) {
    return undefined;
  }
  if (status !== REPLY_STATUS.text && length !== 0) return undefined;
  if (length > SPREADSHEET_LIMITS.outputBytes) return undefined;
  return length;
}

/**
 * Stops the reader and every process still in its group. A process that left the group (with
 * `setsid` or `setpgid`) is out of reach here. Once the reader is reaped, its group id names a
 * group only while a process is left in it, and Linux does not hand that id to a new process until
 * the group is gone. Residual: with the group already empty, the group stop reaches another group
 * only if the pid space wraps and that number is handed to a new group leader in between.
 */
function stop(worker: ChildProcess): void {
  // A reader that was never started has no pid: there is nothing to stop, and nothing to signal.
  if (worker.pid == null) return;
  if (GROUPS) {
    try {
      process.kill(-worker.pid, 'SIGKILL');
    } catch {
      /* Nothing is left in the group. */
    }
  }
  worker.kill('SIGKILL');
}

/** No queue or in-process fallback: read() shares neither the API heap nor its event loop. */
export function createSpreadsheetParser(
  workerPath: string,
): (filePath: string, configured?: Partial<SpreadsheetParsing>) => Promise<string> {
  let active = 0;
  return async (filePath, configured): Promise<string> => {
    const parsed = spreadsheetParsingSchema.safeParse(configured ?? {});
    if (!parsed.success) throw new Error('Spreadsheet processing configuration is invalid.');
    const limits = parsed.data;
    if (active >= limits.maxConcurrent) {
      throw new SpreadsheetBusyError();
    }
    active++;
    let directory: string | undefined;
    try {
      const deadline = performance.now() + limits.timeoutMs;
      let worker: ChildProcess;
      try {
        // Each reader starts in an empty directory of its own, removed once the reader has exited.
        directory = await mkdtemp(path.join(os.tmpdir(), 'spreadsheet-reader-'));
        worker = spawn(
          process.execPath,
          [
            // Worker-thread resourceLimits are overridden by the parent's V8 flags.
            `--max-old-space-size=${SPREADSHEET_LIMITS.heapMb}`,
            '--max-semi-space-size=8',
            '--stack-size=1024',
            workerPath,
            filePath,
          ],
          {
            cwd: directory,
            env: {},
            // The reader leads a process group of its own, so a stop reaches what it starts.
            detached: GROUPS,
            // No IPC channel: the reply is one frame on a socket pair at fd 3 (`reply-frame.ts`).
            stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
          },
        );
      } catch {
        throw new Error('Spreadsheet processing failed.');
      }
      return await new Promise<string>((resolve, reject) => {
        let settled = false;
        let signal: NodeJS.Signals | null = null;
        // The reply pipe, read from the reader's stdio once the listeners below are in place.
        let channel: Readable | null | undefined = null;
        /* `exit` comes once the reader itself is reaped. `close` also waits for the reply pipe to
         * close, so it is only the fallback for a reader that never started (no `exit` is emitted
         * then). */
        const exited = new Promise<void>((done) => {
          worker.once('exit', () => done());
          worker.once('close', () => done());
        });
        const finish = async (error?: Error, text?: string): Promise<void> => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // Kill even synchronous parser stalls. Hold admission until the process is reaped.
          stop(worker);
          // A process that left the reader's group may still hold the pipe: close this end of it.
          channel?.destroy();
          await exited;
          if (error) reject(error);
          else resolve(text ?? '');
        };
        const failed = (): void => {
          void finish(new Error('Spreadsheet processing failed.'));
        };
        const timer = setTimeout(
          () => {
            void finish(new SpreadsheetLimitError());
          },
          Math.max(0, deadline - performance.now()),
        );
        const heapExhausted = (): boolean => signal != null && HEAP_EXHAUSTED_SIGNALS.has(signal);
        /* These listeners come before anything reads the reader's stdio. A reader that can't be
         * started (no file descriptor left for its pipe, for one) has no stdio at all, and its
         * `error` comes on the next tick. */
        worker.on('error', failed);
        worker.once('exit', (_code: number | null, exitSignal: NodeJS.Signals | null) => {
          signal = exitSignal;
          if (heapExhausted()) void finish(new SpreadsheetLimitError());
        });
        channel = worker.stdio?.[3] as Readable | null | undefined;
        if (channel == null) {
          failed();
          return;
        }

        /* The reply frame. The header is copied into its own 9 bytes; the payload buffer is
         * allocated only once the header is known to be one the reader sends, at exactly the
         * announced length, and nothing past that length is ever copied. */
        const header = Buffer.alloc(REPLY_HEADER_BYTES);
        let headerBytes = 0;
        let payload: Buffer | undefined;
        let payloadBytes = 0;
        let framed = false;
        const complete = (frame: Buffer): void => {
          // The first complete frame is the reply. Everything after it is dropped unread.
          framed = true;
          channel.destroy();
          if (performance.now() >= deadline) {
            void finish(new SpreadsheetLimitError());
          } else if (header[4] === REPLY_STATUS.limited) {
            void finish(new SpreadsheetLimitError());
          } else if (header[4] === REPLY_STATUS.failed) {
            failed();
          } else {
            let text: string;
            try {
              text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(frame);
            } catch {
              failed();
              return;
            }
            void finish(undefined, text);
          }
        };
        const ended = (): void => {
          if (settled || framed) return;
          // Ended without a whole frame: once the reader has exited, its signal says which answer.
          void exited.then(() => {
            if (heapExhausted()) void finish(new SpreadsheetLimitError());
            else failed();
          });
        };
        channel.on('error', ended);
        channel.once('end', ended);
        channel.once('close', ended);
        channel.on('data', (chunk: Buffer) => {
          if (settled || framed) return;
          let offset = 0;
          if (payload === undefined) {
            offset = chunk.copy(header, headerBytes, 0, REPLY_HEADER_BYTES - headerBytes);
            headerBytes += offset;
            if (headerBytes < REPLY_HEADER_BYTES) return;
            const length = announcedLength(header);
            if (length === undefined) {
              failed();
              return;
            }
            payload = Buffer.allocUnsafe(length);
          }
          const copied = chunk.copy(payload, payloadBytes, offset);
          payloadBytes += copied;
          if (payloadBytes === payload.length) complete(payload);
        });
      });
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      active--;
    }
  };
}

let parser: ReturnType<typeof createSpreadsheetParser> | undefined;

export function spreadsheetToText(
  file: Express.Multer.File,
  configured?: Partial<SpreadsheetParsing>,
): Promise<string> {
  parser ??= createSpreadsheetParser(
    path.join(
      path.dirname(require.resolve('@librechat/api')),
      'files/documents/spreadsheet-worker.cjs',
    ),
  );
  return parser(file.path, configured);
}
