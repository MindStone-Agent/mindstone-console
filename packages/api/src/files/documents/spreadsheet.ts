import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { mkdtemp, rm } from 'node:fs/promises';
import { spreadsheetParsingSchema } from 'librechat-data-provider';
import type { SpreadsheetParsing } from 'librechat-data-provider';
import type { ChildProcess } from 'node:child_process';
import type { SpreadsheetReply } from './spreadsheet-worker';
import { SPREADSHEET_LIMITS, SpreadsheetLimitError } from './workbook';
import { SpreadsheetBusyError } from '../upload/errors';

/**
 * V8 aborts the process when an allocation fails at the child's heap ceiling. A file that needs
 * more than the ceiling is over a bound, so it gets the same answer as any other bound; any other
 * exit without a reply stays a processing failure.
 */
const HEAP_EXHAUSTED_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set(['SIGABRT', 'SIGTRAP']);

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
        worker = fork(workerPath, [filePath], {
          cwd: directory,
          // Worker-thread resourceLimits are overridden by the parent's V8 flags.
          execArgv: [
            `--max-old-space-size=${SPREADSHEET_LIMITS.heapMb}`,
            '--max-semi-space-size=8',
            '--stack-size=1024',
          ],
          env: {},
          serialization: 'advanced',
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
      } catch {
        throw new Error('Spreadsheet processing failed.');
      }
      return await new Promise<string>((resolve, reject) => {
        let settled = false;
        /* `exit` comes once the reader itself is reaped. `close` also waits for every process
         * holding the reader's IPC channel, which a descendant could keep open past the deadline,
         * so it is only the fallback for a reader that never started (no `exit` is emitted then). */
        const exited = new Promise<void>((done) => {
          worker.once('exit', () => done());
          worker.once('close', () => done());
        });
        const finish = async (error?: Error, text?: string): Promise<void> => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // Kill even synchronous parser stalls. Hold admission until the process is reaped.
          worker.kill('SIGKILL');
          await exited;
          // A descendant may still hold the channel: close this end of it.
          if (worker.connected) worker.disconnect();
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
        worker.on('error', failed);
        worker.once('close', (_code: number | null, signal: NodeJS.Signals | null) => {
          if (signal != null && HEAP_EXHAUSTED_SIGNALS.has(signal)) {
            void finish(new SpreadsheetLimitError());
          } else {
            failed();
          }
        });
        worker.once('message', (message: unknown) => {
          // Only the reader's own reply shape is read; anything else is a processing failure.
          if (message == null || typeof message !== 'object') {
            failed();
            return;
          }
          const reply = message as SpreadsheetReply;
          if (performance.now() >= deadline) {
            void finish(new SpreadsheetLimitError());
          } else if (!reply.ok) {
            void finish(
              reply.limited
                ? new SpreadsheetLimitError()
                : new Error('Spreadsheet processing failed.'),
            );
          } else if (
            typeof reply.text !== 'string' ||
            reply.text.length > SPREADSHEET_LIMITS.outputBytes ||
            Buffer.byteLength(reply.text, 'utf8') > SPREADSHEET_LIMITS.outputBytes
          ) {
            void finish(new SpreadsheetLimitError());
          } else {
            void finish(undefined, reply.text);
          }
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
