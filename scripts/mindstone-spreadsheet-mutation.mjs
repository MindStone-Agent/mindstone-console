#!/usr/bin/env node
/**
 * Mutation check for the spreadsheet rule: reading text from an uploaded spreadsheet is bounded
 * (input size, ZIP inflation, sheets, cells, output, heap, time, concurrency) and runs in its own
 * process, with an empty environment, an empty working directory and no share of the server's
 * stdout or stderr, so one file can't hold up the server for everyone. The reader replies with one
 * frame on a socket pair at fd 3 (Node's `'pipe'`, not its IPC channel) that the server reads
 * within a fixed cap, and it is stopped together with its process group. Each mutant breaks one bound
 * or one part of the rule in the real code; a test named for it must then fail on an assertion. A
 * mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js, .cjs or .mjs file, a TypeScript transpile for a .ts or
 *   .tsx file);
 * - one of its named tests fails with an assertion (jest's matcher result, or its message for a
 *   `.rejects` or `.resolves` that settled the other way), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error or a timeout, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * The parser process runs from packages/api/dist, and packages/api reads librechat-data-provider from
 * its dist, so a mutant in the parser process's own code (the worker, workbook.ts, sheet.ts) is built
 * into packages/api/dist before its spec runs, a mutant in data-provider's config is built into
 * packages/data-provider/dist, and each is built again from the restored source after it. Every file
 * is restored after its mutant, and also when the run stops early: on SIGINT or SIGTERM, on a thrown
 * error, or on any other exit.
 *
 *   node scripts/mindstone-spreadsheet-mutation.mjs              # every mutant
 *   node scripts/mindstone-spreadsheet-mutation.mjs --only B1,S2 # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed". The list
 * holds EXPECTED_MUTANTS mutants: any other count fails before anything runs, and a run of every
 * mutant passes only when that many were applied and killed, so a mutant dropped from the list
 * can't read as "all killed" either.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const DOCS = 'packages/api/src/files/documents';
const WORKBOOK = `${DOCS}/workbook.ts`;
const SHEET = `${DOCS}/sheet.ts`;
const WORKER = `${DOCS}/spreadsheet-worker.ts`;
const PARSER = `${DOCS}/spreadsheet.ts`;
const REPLY_FRAME = `${DOCS}/reply-frame.ts`;
const CRUD = `${DOCS}/crud.ts`;
const ZIP_SAFETY = `${DOCS}/zipSafety.ts`;
const EXTRACT = 'packages/api/src/files/extract.ts';
const SSE = 'packages/api/src/files/sse.ts';
const CONFIG = 'packages/data-provider/src/config.ts';
const UPLOAD = 'packages/data-provider/src/upload.ts';
const CLIENT_HOOK = 'client/src/hooks/Files/useFileHandling.ts';

const packagesApi = (spec) => ({ cwd: join(ROOT, 'packages/api'), spec });
const BOUNDS_SPEC = packagesApi(`src/files/documents/spreadsheet.bounds.spec.ts`);
const PARSER_SPEC = packagesApi(`src/files/documents/spreadsheet.spec.ts`);
const WORKBOOK_SPEC = packagesApi(`src/files/documents/workbook.spec.ts`);
const GOLDEN_SPEC = packagesApi(`src/files/documents/spreadsheet.golden.spec.ts`);
const LOOP_SPEC = packagesApi(`src/files/documents/spreadsheet.loop.spec.ts`);
const EXTRACT_SPEC = packagesApi('src/files/extract.spec.ts');
const SSE_SPEC = packagesApi('src/files/sse.spec.ts');
const UPLOAD_SPEC = { cwd: join(ROOT, 'packages/data-provider'), spec: 'src/upload.spec.ts' };
const ROUTE_SPEC = { cwd: join(ROOT, 'api'), spec: 'server/routes/files/files.spreadsheet.test.js' };
const CLIENT_SPEC = {
  cwd: join(ROOT, 'client'),
  spec: 'src/hooks/Files/__tests__/useFileHandling.test.ts',
};

const BOUNDS = 'spreadsheet bounds, through the real parser process';
const PINS = `${BOUNDS} pins the documented bounds and defaults`;
const CELLS = (row) => `${BOUNDS} cells: 250,000 across the workbook ${row}`;
const SHEETS = (row) => `${BOUNDS} sheets: 100 ${row}`;
const OUTPUT = (row) =>
  `${BOUNDS} output: 8 MiB of text, counted as the most the CSV can take ${row}`;
const INPUT = `${BOUNDS} input: 15 MiB, checked in the parser process whatever the upload metadata says passes the size check at exactly 15 MiB and refuses 15 MiB and one byte`;
const STALL = `${BOUNDS} time: the deadline stops a stalled parser at its deadline, even when it never answers`;
const ZIP = (row) => `${BOUNDS} ZIP inflation: 25 MiB per entry and 100 MiB in all, for .xlsx and .ods ${row}`;
const XLS = (row) => `${BOUNDS} .xls: the heap of the reader process ${row}`;
const ODS = (row) => `${BOUNDS} .ods: the ZIP inflation check ${row}`;
const ROUTE = (row) => `a spreadsheet over a bound, through the real upload route ${row}`;
const LIFECYCLE = (row) => `spreadsheet process lifecycle ${row}`;
const HEAP = LIFECYCLE('enforces its own effective heap ceiling despite inherited Node heap flags');
const CHANNEL = (row) => `the reader's reply channel, through the real parseDocument ${row}`;
const MALFORMED = CHANNEL(
  'a malformed frame gets the processing error, nothing is thrown in the server, and the next read is admitted',
);
const NEVER_SENT = CHANNEL(
  'a header the reader never sends gets the processing error: an unknown status, or a failure or limit answer that carries text',
);
const OVER_CAP = CHANNEL(
  'a frame announced one byte over the text bound gets the processing error, with the reader stopped',
);
const FLOOD = CHANNEL(
  'a reader that announces about 2 GiB and streams it gets the processing error before the deadline, with the reader stopped and nothing set aside for the payload',
);
const SPLIT_HEADER = CHANNEL('a header written one byte at a time is read as one header');
const UNSTARTABLE = LIFECYCLE(
  'a reader that cannot be started, with no file descriptor left for its pipe, gets the processing error through the real parseDocument, with nothing thrown and no unhandled error event',
);
const STREAM_AFTER = CHANNEL(
  'a whole 10-byte frame is the reply, while bytes keep streaming after it in the same write or in later ones',
);
const SECOND_FRAME = CHANNEL(
  'a second frame is ignored, in the same write as the first or in a later one',
);
const FULL_REPLY = CHANNEL(
  'a full 8 MiB reply reads byte for byte, in one-byte text and in multi-byte text that starts with a byte order mark',
);
const OVER_FRAME = LIFECYCLE(
  'reads a reply of 8 MiB of text, and a frame over 8 MiB, by length or by UTF-8 bytes, is a processing failure',
);
const GROUP = [
  CHANNEL('a process the reader starts in its group is stopped with it'),
  CHANNEL(
    'the deadline stops a reader that never answers and the busy process it started in its group, and frees its place',
  ),
];
const CONCURRENCY = [1, 3].map((n) =>
  LIFECYCLE(`applies configured concurrency ${n} without a queue and recovers capacity`),
);
const CSV = (row) => `bounded spreadsheet CSV conversion ${row}`;
const GOLDEN = (name) => `ordinary spreadsheets keep their text byte for byte ${name}`;
const LOOP = [
  'the server reads a spreadsheet in a reader process of its own answers other requests while the reader is held, then answers with the text it read',
];

/** How many mutants the list below holds. Change it only together with the list. */
const EXPECTED_MUTANTS = 65;

/**
 * Each mutant: one exact replacement (or `edits`, several applied in order), the spec that must kill
 * it, the tests (full names) any of which must, and the build its spec reads ('api' for
 * packages/api/dist, 'data-provider' for its dist).
 */
const MUTANTS = [
  // Cells: 250,000 across the workbook.
  {
    id: 'B1',
    name: 'the cell bound is not checked',
    file: WORKBOOK,
    find: '    if (remainingCells < 0) throw new SpreadsheetLimitError();',
    replace: '    if (false) throw new SpreadsheetLimitError();',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [CELLS('refuses a sheet of 250,020 cells')],
  },
  {
    id: 'B2',
    name: 'the cell bound refuses exactly 250,000 cells',
    file: WORKBOOK,
    find: '    if (remainingCells < 0) throw new SpreadsheetLimitError();',
    replace: '    if (remainingCells <= 0) throw new SpreadsheetLimitError();',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [CELLS('reads a sheet of exactly 250,000 cells')],
  },
  {
    id: 'B3',
    name: 'the cell bound is counted per sheet, not across the workbook',
    file: WORKBOOK,
    find: '    remainingCells -= cells;',
    replace: '    remainingCells = SPREADSHEET_LIMITS.cells - cells;',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [CELLS('counts cells across sheets: 250,000 in two sheets is read, 250,001 is refused')],
  },
  {
    id: 'B4',
    name: 'the cell bound is raised to 1,000,000',
    file: WORKBOOK,
    find: '  cells: 250_000,',
    replace: '  cells: 1_000_000,',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [PINS, CELLS('refuses a sheet of 250,020 cells')],
  },
  // Sheets: 100.
  {
    id: 'S1',
    name: 'the sheet bound is not checked',
    file: WORKBOOK,
    find: '  if (workbook.SheetNames.length > SPREADSHEET_LIMITS.sheets) {',
    replace: '  if (false) {',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [SHEETS('refuses a workbook of 101 sheets')],
  },
  {
    id: 'S2',
    name: 'the sheet bound refuses exactly 100 sheets',
    file: WORKBOOK,
    find: '  if (workbook.SheetNames.length > SPREADSHEET_LIMITS.sheets) {',
    replace: '  if (workbook.SheetNames.length >= SPREADSHEET_LIMITS.sheets) {',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [SHEETS('reads a workbook of 100 sheets')],
  },
  // Output: 8 MiB of text.
  {
    id: 'O1',
    name: "a cell's text is not counted against the output bound",
    file: WORKBOOK,
    find: "        reserve(2 * Buffer.byteLength(formatted, 'utf8') + 2);",
    replace: '        reserve(0);',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [OUTPUT('refuses text whose worst case is over 8 MiB')],
  },
  {
    id: 'O2',
    name: "a cell's text is counted once, not as its doubled quotes",
    file: WORKBOOK,
    find: "        reserve(2 * Buffer.byteLength(formatted, 'utf8') + 2);",
    replace: "        reserve(1 * Buffer.byteLength(formatted, 'utf8') + 2);",
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [OUTPUT('refuses text whose worst case is over 8 MiB')],
  },
  {
    id: 'O3',
    name: 'a string longer than the remaining output is formatted before it is refused',
    file: WORKBOOK,
    find: "        if (typeof raw === 'string' && raw.length > remainingBytes) {",
    replace: '        if (false) {',
    run: WORKBOOK_SPEC,
    kills: [
      'shared-string guard refuses one string longer than the remaining output budget before formatting it',
    ],
  },
  {
    id: 'O4',
    name: "the reader's encoder sends text over the bound as text, not as the limit answer",
    file: REPLY_FRAME,
    find: '  if (payload.length > SPREADSHEET_LIMITS.outputBytes) {',
    replace: '  if (false) {',
    run: PARSER_SPEC,
    kills: [
      CHANNEL(
        "the real reader's encoder sends text over the bound as the limit answer, which gets 413 SPREADSHEET_LIMIT",
      ),
    ],
  },
  {
    id: 'O5',
    name: 'the output bound is raised to 16 MiB',
    file: WORKBOOK,
    find: '  outputBytes: 8 * 1024 * 1024,',
    replace: '  outputBytes: 16 * 1024 * 1024,',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [PINS, OUTPUT('refuses text whose worst case is over 8 MiB')],
  },
  // Input: 15 MiB.
  {
    id: 'I1',
    name: 'the input bound is raised to 16 MiB',
    file: WORKBOOK,
    find: '  inputBytes: 15 * 1024 * 1024,',
    replace: '  inputBytes: 16 * 1024 * 1024,',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [PINS, INPUT],
  },
  {
    id: 'I2',
    name: "the parser process's size check refuses exactly 15 MiB",
    file: WORKER,
    find: '    if ((await stat(filePath)).size > SPREADSHEET_LIMITS.inputBytes) {',
    replace: '    if ((await stat(filePath)).size >= SPREADSHEET_LIMITS.inputBytes) {',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [INPUT],
  },
  {
    id: 'I3',
    name: "the parser process's length check refuses exactly 15 MiB",
    file: WORKER,
    find: '    if (data.length > SPREADSHEET_LIMITS.inputBytes) throw new SpreadsheetLimitError();',
    replace:
      '    if (data.length >= SPREADSHEET_LIMITS.inputBytes) throw new SpreadsheetLimitError();',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [INPUT],
  },
  {
    id: 'I4',
    name: 'a spreadsheet over 15 MiB, sent with its real size, gets the generic failure',
    file: CRUD,
    find: '    if (isSpreadsheetMimeType(file.mimetype)) throw new SpreadsheetLimitError();',
    replace: '    void SpreadsheetLimitError;',
    run: ROUTE_SPEC,
    build: 'api',
    kills: [
      ROUTE('answers 413 SPREADSHEET_LIMIT for a file of 15 MiB and one byte, sent with its real size'),
    ],
  },
  // ZIP inflation: 25 MiB per entry, 100 MiB in all.
  {
    id: 'Z1',
    name: 'a ZIP over the inflation check is a processing failure, not the limit answer',
    file: WORKER,
    find: '      limited: error instanceof SpreadsheetLimitError || error instanceof ZipBombError,',
    replace: '      limited: error instanceof SpreadsheetLimitError,',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [
      ZIP('refuses a workbook with an entry that inflates past 25 MiB'),
      ZIP('refuses a workbook whose entries inflate past 100 MiB in all'),
      ODS('refuses an .ods of 236,000 cells'),
    ],
  },
  {
    id: 'Z2',
    name: 'the per-entry inflation cap is raised to 50 MiB',
    file: ZIP_SAFETY,
    find: 'const DEFAULT_MAX_ENTRY_BYTES = 25 * megabyte;',
    replace: 'const DEFAULT_MAX_ENTRY_BYTES = 50 * megabyte;',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [ZIP('refuses a workbook with an entry that inflates past 25 MiB')],
  },
  {
    id: 'Z3',
    name: 'the total inflation cap is raised to 200 MiB',
    file: ZIP_SAFETY,
    find: 'const DEFAULT_MAX_TOTAL_BYTES = 100 * megabyte;',
    replace: 'const DEFAULT_MAX_TOTAL_BYTES = 200 * megabyte;',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [ZIP('refuses a workbook whose entries inflate past 100 MiB in all')],
  },
  // Time: the deadline.
  {
    id: 'T1',
    name: 'the deadline timer does nothing',
    file: PARSER,
    find: '        const timer = setTimeout(\n          () => {\n            void finish(new SpreadsheetLimitError());\n          },',
    replace: '        const timer = setTimeout(\n          () => {},',
    run: BOUNDS_SPEC,
    kills: [STALL],
  },
  {
    id: 'T2',
    name: 'a reply after the deadline is accepted',
    file: PARSER,
    find: '          if (performance.now() >= deadline) {',
    replace: '          if (false) {',
    run: PARSER_SPEC,
    kills: [LIFECYCLE('rejects a reply at the monotonic deadline, even before the timer callback')],
  },
  {
    id: 'T3',
    name: 'the default deadline is 60 s, not 5 s',
    file: CONFIG,
    find: '    timeoutMs: z.number().int().min(100).max(60_000).default(5000),',
    replace: '    timeoutMs: z.number().int().min(100).max(60_000).default(60_000),',
    run: BOUNDS_SPEC,
    build: 'data-provider',
    kills: [PINS],
  },
  // Concurrency: 2 at once, no queue.
  {
    id: 'C1',
    name: 'one more file than the limit is admitted',
    file: PARSER,
    find: '    if (active >= limits.maxConcurrent) {',
    replace: '    if (active > limits.maxConcurrent) {',
    run: PARSER_SPEC,
    kills: CONCURRENCY,
  },
  {
    id: 'C2',
    name: 'a finished file does not give its place back',
    file: PARSER,
    find: '      active--;',
    replace: '      active += 0;',
    run: PARSER_SPEC,
    kills: CONCURRENCY,
  },
  {
    id: 'C3',
    name: 'the default is 3 at once, not 2',
    file: CONFIG,
    find: '    maxConcurrent: z.number().int().min(1).max(8).default(2),',
    replace: '    maxConcurrent: z.number().int().min(1).max(8).default(3),',
    run: BOUNDS_SPEC,
    build: 'data-provider',
    kills: [PINS],
  },
  // Heap: 128 MB, and a heap that runs out is over a bound.
  {
    id: 'H1',
    name: "the parser process's heap is 4 GB",
    file: PARSER,
    find: '            `--max-old-space-size=${SPREADSHEET_LIMITS.heapMb}`,',
    replace: "            '--max-old-space-size=4096',",
    run: PARSER_SPEC,
    kills: [HEAP],
  },
  {
    id: 'H2',
    name: 'a heap that runs out is a processing failure, not the limit answer',
    file: PARSER,
    find: '        const heapExhausted = (): boolean => signal != null && HEAP_EXHAUSTED_SIGNALS.has(signal);',
    replace: '        const heapExhausted = (): boolean => false;',
    run: PARSER_SPEC,
    kills: [HEAP],
  },
  {
    id: 'H4',
    name: "the parser process's heap is 4 GB, read through a real .xls",
    file: PARSER,
    find: '            `--max-old-space-size=${SPREADSHEET_LIMITS.heapMb}`,',
    replace: "            '--max-old-space-size=4096',",
    run: BOUNDS_SPEC,
    kills: [XLS('refuses an .xls of 190,000 cells')],
  },
  {
    id: 'H3',
    name: 'the heap bound is raised to 1024 MB',
    file: WORKBOOK,
    find: '  heapMb: 128,',
    replace: '  heapMb: 1024,',
    run: PARSER_SPEC,
    kills: [HEAP],
  },
  // The empty environment.
  {
    id: 'E1',
    name: "the parser process inherits the server's environment",
    file: PARSER,
    find: '            env: {},',
    replace: '            env: { ...process.env },',
    run: PARSER_SPEC,
    kills: [
      LIFECYCLE('gives the child no secret from the parent environment'),
      LIFECYCLE('starts with an empty environment'),
    ],
  },
  // The working directory and the output streams.
  {
    id: 'D1',
    name: "the parser process starts in the server's working directory",
    file: PARSER,
    find: '            cwd: directory,\n',
    replace: '',
    run: PARSER_SPEC,
    kills: [
      LIFECYCLE('starts each reader in an empty directory of its own, removed once it has exited'),
    ],
  },
  {
    id: 'D2',
    name: "the parser process's directory is left behind",
    file: PARSER,
    find: '      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);',
    replace: '      void rm;',
    run: PARSER_SPEC,
    kills: [
      LIFECYCLE('starts each reader in an empty directory of its own, removed once it has exited'),
    ],
  },
  {
    id: 'D3',
    name: "the parser process writes to the server's stdout and stderr",
    file: PARSER,
    find: "            stdio: ['ignore', 'ignore', 'ignore', 'pipe'],",
    replace: "            stdio: ['inherit', 'inherit', 'inherit', 'pipe'],",
    run: PARSER_SPEC,
    kills: [LIFECYCLE("writes nothing to the server's stdout or stderr from the reader's")],
  },
  // The reply: one frame on a socket pair at fd 3, read by the server's own bounded reader.
  {
    id: 'F1',
    name: 'the reader goes back to fork, replying over Node IPC with advanced serialization',
    file: PARSER,
    edits: [
      {
        find: "import { spawn } from 'node:child_process';",
        replace: "import { fork } from 'node:child_process';",
      },
      {
        find: [
          '        worker = spawn(',
          '          process.execPath,',
          '          [',
          "            // Worker-thread resourceLimits are overridden by the parent's V8 flags.",
          '            `--max-old-space-size=${SPREADSHEET_LIMITS.heapMb}`,',
          "            '--max-semi-space-size=8',",
          "            '--stack-size=1024',",
          '            workerPath,',
          '            filePath,',
          '          ],',
          '          {',
          '            cwd: directory,',
          '            env: {},',
          '            // The reader leads a process group of its own, so a stop reaches what it starts.',
          '            detached: GROUPS,',
          '            // No IPC channel: the reply is one frame on a socket pair at fd 3 (`reply-frame.ts`).',
          "            stdio: ['ignore', 'ignore', 'ignore', 'pipe'],",
          '          },',
          '        );',
        ].join('\n'),
        replace: [
          '        worker = fork(workerPath, [filePath], {',
          '          cwd: directory,',
          '          execArgv: [',
          '            `--max-old-space-size=${SPREADSHEET_LIMITS.heapMb}`,',
          "            '--max-semi-space-size=8',",
          "            '--stack-size=1024',",
          '          ],',
          '          env: {},',
          "          serialization: 'advanced',",
          "          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],",
          '        });',
          '        void GROUPS;',
        ].join('\n'),
      },
    ],
    run: PARSER_SPEC,
    kills: [MALFORMED, FULL_REPLY],
  },
  {
    id: 'F2',
    name: "the header's magic is not checked",
    file: PARSER,
    find: '  if (!header.subarray(0, REPLY_MAGIC.length).equals(REPLY_MAGIC)) return undefined;\n',
    replace: '',
    run: PARSER_SPEC,
    kills: [
      CHANNEL('a header with the wrong magic gets the processing error, whatever follows it'),
    ],
  },
  {
    id: 'F3',
    name: 'text that is not UTF-8 is decoded with replacement characters',
    file: PARSER,
    find: "new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })",
    replace: "new TextDecoder('utf-8', { fatal: false, ignoreBOM: true })",
    run: PARSER_SPEC,
    kills: [CHANNEL('text that is not UTF-8 gets the processing error')],
  },
  {
    id: 'F4',
    name: 'a pipe that ends before a whole frame waits for the deadline',
    file: PARSER,
    find: '        const ended = (): void => {\n          if (settled || framed) return;\n',
    replace: '        const ended = (): void => {\n          return;\n',
    run: PARSER_SPEC,
    kills: [
      CHANNEL(
        'a pipe that ends inside a frame gets the processing error at once, not the deadline',
      ),
    ],
  },
  {
    id: 'F5',
    name: 'the announced length is not checked against the cap',
    file: PARSER,
    find: '  if (length > SPREADSHEET_LIMITS.outputBytes) return undefined;\n',
    replace: '',
    run: PARSER_SPEC,
    kills: [OVER_CAP, FLOOD, OVER_FRAME],
  },
  {
    id: 'F6',
    name: 'the payload is allocated at the announced length and filled before the cap is checked',
    file: PARSER,
    edits: [
      { find: '  if (length > SPREADSHEET_LIMITS.outputBytes) return undefined;\n', replace: '' },
      {
        find: '          framed = true;\n',
        replace: [
          '          framed = true;',
          '          if (frame.length > SPREADSHEET_LIMITS.outputBytes) {',
          '            failed();',
          '            return;',
          '          }',
          '',
        ].join('\n'),
      },
    ],
    run: PARSER_SPEC,
    kills: [FLOOD, OVER_CAP],
  },
  {
    id: 'F7',
    name: 'a whole frame is taken as the reply only once the pipe ends',
    file: PARSER,
    edits: [
      { find: '          if (payloadBytes === payload.length) complete(payload);\n', replace: '' },
      {
        find: '        const ended = (): void => {\n          if (settled || framed) return;\n',
        replace: [
          '        const ended = (): void => {',
          '          if (settled || framed) return;',
          '          if (payload !== undefined && payloadBytes === payload.length) {',
          '            complete(payload);',
          '            return;',
          '          }',
          '',
        ].join('\n'),
      },
    ],
    run: PARSER_SPEC,
    kills: [STREAM_AFTER],
  },
  {
    id: 'F8',
    name: 'the reader is not stopped when the request settles',
    file: PARSER,
    find: '          stop(worker);\n',
    replace: '',
    run: PARSER_SPEC,
    kills: [CHANNEL('a reader that answers and stays alive is stopped when the request settles')],
  },
  {
    id: 'F9',
    name: 'the cap is one byte short of the text bound',
    file: PARSER,
    find: '  if (length > SPREADSHEET_LIMITS.outputBytes) return undefined;',
    replace: '  if (length >= SPREADSHEET_LIMITS.outputBytes) return undefined;',
    run: PARSER_SPEC,
    kills: [FULL_REPLY, OVER_FRAME],
  },
  {
    id: 'F10',
    name: 'bytes after the first whole frame, in the same chunk, fail the request',
    file: PARSER,
    find: '          if (payloadBytes === payload.length) complete(payload);',
    replace: [
      '          if (offset + copied < chunk.length) failed();',
      '          else if (payloadBytes === payload.length) complete(payload);',
    ].join('\n'),
    run: PARSER_SPEC,
    kills: [SECOND_FRAME, STREAM_AFTER],
  },
  {
    id: 'F11',
    name: "the reader's stdio is read as if it always exists, so a reader that can't be started throws",
    file: PARSER,
    find: '        channel = worker.stdio?.[3] as Readable | null | undefined;',
    replace: '        channel = worker.stdio[3] as Readable | null | undefined;',
    run: PARSER_SPEC,
    kills: [UNSTARTABLE],
  },
  {
    id: 'F12',
    name: 'the payload is allocated at the announced length before the header is checked',
    file: PARSER,
    find: '            const length = announcedLength(header);\n',
    replace: [
      '            payload = Buffer.allocUnsafe(header.readUInt32BE(5));',
      '            const length = announcedLength(header);',
      '',
    ].join('\n'),
    run: PARSER_SPEC,
    kills: [MALFORMED, OVER_CAP, FLOOD],
  },
  {
    id: 'F13',
    name: 'each chunk of a header is copied to the start of the header',
    file: PARSER,
    find: 'offset = chunk.copy(header, headerBytes, 0, REPLY_HEADER_BYTES - headerBytes);',
    replace: 'offset = chunk.copy(header, 0, 0, REPLY_HEADER_BYTES - headerBytes);',
    run: PARSER_SPEC,
    kills: [SPLIT_HEADER],
  },
  {
    id: 'F14',
    name: 'a header that arrives in more than one chunk is refused',
    file: PARSER,
    find: '            if (headerBytes < REPLY_HEADER_BYTES) return;\n',
    replace: [
      '            if (headerBytes < REPLY_HEADER_BYTES) {',
      '              failed();',
      '              return;',
      '            }',
      '',
    ].join('\n'),
    run: PARSER_SPEC,
    kills: [SPLIT_HEADER],
  },
  {
    id: 'W1',
    name: 'a header with an unknown status is read as text',
    file: PARSER,
    find: [
      '  if (',
      '    status !== REPLY_STATUS.text &&',
      '    status !== REPLY_STATUS.failed &&',
      '    status !== REPLY_STATUS.limited',
      '  ) {',
      '    return undefined;',
      '  }',
      '',
    ].join('\n'),
    replace: '',
    run: PARSER_SPEC,
    kills: [NEVER_SENT],
  },
  {
    id: 'W3',
    name: 'a failure or limit answer that carries text is accepted',
    file: PARSER,
    find: '  if (status !== REPLY_STATUS.text && length !== 0) return undefined;\n',
    replace: '',
    run: PARSER_SPEC,
    kills: [NEVER_SENT],
  },
  {
    id: 'W2',
    name: 'the server does not close its end of the pipe when the request ends',
    file: PARSER,
    find: '          channel?.destroy();\n',
    replace: '',
    run: PARSER_SPEC,
    kills: [
      LIFECYCLE(
        'answers at the deadline and frees its place while a process that left its group holds the pipe',
      ),
    ],
  },
  // Leftover processes: the reader's own process group.
  {
    id: 'K1',
    name: 'the reader does not get a process group of its own',
    file: PARSER,
    find: '            detached: GROUPS,',
    replace: '            detached: false,',
    run: PARSER_SPEC,
    kills: GROUP,
  },
  {
    id: 'K2',
    name: 'the stop goes to the reader alone, not to its group',
    file: PARSER,
    find: "      process.kill(-worker.pid, 'SIGKILL');",
    replace: "      process.kill(worker.pid, 'SIGKILL');",
    run: PARSER_SPEC,
    kills: GROUP,
  },
  // Off the main thread.
  {
    id: 'P1',
    name: "the spreadsheet is read in the server's own process",
    file: PARSER,
    find: '  return parser(file.path, configured);',
    replace: [
      "  const { read, utils, SSF } = require('xlsx');",
      "  const { workbookToText } = require('./workbook');",
      "  const data = require('node:fs').readFileSync(file.path);",
      '  void parser;',
      '  return Promise.resolve(',
      "    workbookToText(read(data, { type: 'buffer', cellNF: true, dense: false }), utils, SSF.format),",
      '  );',
    ].join('\n'),
    run: LOOP_SPEC,
    kills: LOOP,
  },
  {
    id: 'P2',
    name: "the sheet is read again on the server's thread after the reader answers",
    file: PARSER,
    find: '  return parser(file.path, configured);',
    replace: [
      '  return parser(file.path, configured).then(() => {',
      "    const { read, utils, SSF } = require('xlsx');",
      "    const { workbookToText } = require('./workbook');",
      "    const data = require('node:fs').readFileSync(file.path);",
      "    return workbookToText(read(data, { type: 'buffer', cellNF: true, dense: false }), utils, SSF.format);",
      '  });',
    ].join('\n'),
    run: LOOP_SPEC,
    kills: LOOP,
  },
  {
    id: 'P3',
    name: "the sheet is read on the server's thread before the reader runs",
    file: PARSER,
    find: '  return parser(file.path, configured);',
    replace: [
      "  const { read, utils, SSF } = require('xlsx');",
      "  const { workbookToText } = require('./workbook');",
      "  const data = require('node:fs').readFileSync(file.path);",
      "  void workbookToText(read(data, { type: 'buffer', cellNF: true, dense: false }), utils, SSF.format);",
      '  return parser(file.path, configured);',
    ].join('\n'),
    run: LOOP_SPEC,
    kills: LOOP,
  },
  // Declared ranges.
  {
    id: 'R1',
    name: 'a range one row past the last Excel row is accepted',
    file: SHEET,
    find: '    range.e.r < MAX_SHEET_ROWS &&',
    replace: '    range.e.r <= MAX_SHEET_ROWS &&',
    run: WORKBOOK_SPEC,
    kills: [CSV('rejects invalid or out-of-bounds dimension A1:A1048577 without trimming it away')],
  },
  {
    id: 'L1',
    name: 'an inflated range is not trimmed before it is counted',
    file: WORKBOOK,
    find: '    trimSheetRange(sheet, sheetUtils);',
    replace: '    void trimSheetRange;',
    run: BOUNDS_SPEC,
    build: 'api',
    kills: [
      `${BOUNDS} declared ranges that claim far more cells than they hold reads a sheet whose dimension claims 300,000 cells the same as with its true dimension`,
    ],
  },
  {
    id: 'L2',
    name: 'an empty string with no display text counts as content when trimming',
    file: SHEET,
    find: "    if (cell.v !== '') {",
    replace: '    if (true) {',
    run: WORKBOOK_SPEC,
    kills: [CSV('trims a declared range that outgrows the content before counting traversal')],
  },
  // Ordinary text is unchanged.
  {
    id: 'G1',
    name: 'number formats are not kept for deferred formatting',
    file: WORKER,
    find: '      cellNF: true,',
    replace: '      cellNF: false,',
    run: GOLDEN_SPEC,
    build: 'api',
    kills: [GOLDEN('formats.xlsx'), GOLDEN('formats.xls')],
  },
  {
    id: 'G2',
    name: 'the 1904 date epoch is ignored',
    file: WORKBOOK,
    find: '            formatting.date1904 &&',
    replace: '            false &&',
    run: GOLDEN_SPEC,
    build: 'api',
    kills: [GOLDEN('formats-1904.xlsx'), GOLDEN('formats-1904.xls')],
  },
  {
    id: 'G3',
    name: "OpenDocument display text isn't kept",
    file: WORKER,
    find: '      cellText: preserveDisplayText,',
    replace: '      cellText: false,',
    run: GOLDEN_SPEC,
    build: 'api',
    kills: [GOLDEN('formats.ods'), GOLDEN('formats.fods'), GOLDEN('mixed.ods')],
  },
  // The answers.
  {
    id: 'X1',
    name: 'strict file inspection turns the limit and busy answers into an uninspectable file',
    file: EXTRACT,
    find: '      error instanceof SpreadsheetBusyError ||\n      error instanceof SpreadsheetLimitError\n',
    replace: '      false\n',
    run: EXTRACT_SPEC,
    kills: [
      'extracted file text inspection boundary preserves resource-limit rejection under strict inspection without returning text',
      'extracted file text inspection boundary preserves retryable admission pressure without bypassing strict extraction',
    ],
  },
  {
    id: 'X2',
    name: 'the upload route answers the limit and busy errors as a generic failure',
    file: SSE,
    find: '  if (error instanceof SpreadsheetBusyError || error instanceof SpreadsheetLimitError) {',
    replace: '  if (false) {',
    run: SSE_SPEC,
    kills: [
      'sse sendUploadPolicyError returns a stable HTTP 413 for a spreadsheet resource limit',
      'sse sendUploadPolicyError returns retryable admission pressure as HTTP 503 with Retry-After',
    ],
  },
  {
    id: 'Q1',
    name: "the request's spreadsheet policy is ignored",
    file: CRUD,
    find: 'getParserForMimeType(file.mimetype, req?.config?.spreadsheetParsing)',
    replace: 'getParserForMimeType(file.mimetype, undefined)',
    run: PARSER_SPEC,
    kills: ['spreadsheet parser regressions passes the request policy to spreadsheet parsing'],
  },
  // What the person sees.
  {
    id: 'U1',
    name: 'the chat shows the server text for a busy answer, not "attach the file again"',
    file: CLIENT_HOOK,
    find: '        } else if (error?.response?.data?.error === SPREADSHEET_BUSY) {',
    replace: '        } else if (false) {',
    run: CLIENT_SPEC,
    kills: [
      'useFileHandling tells the person to attach a spreadsheet again when the server is busy reading others',
    ],
  },
  {
    id: 'U2',
    name: 'a streamed upload error drops the server error code',
    file: UPLOAD,
    find: "    typeof error.error === 'string' ? error.error : undefined,",
    replace: '    undefined,',
    run: UPLOAD_SPEC,
    kills: ['uploadEventStream keeps the server error code of a streamed spreadsheet refusal'],
  },
];

if (MUTANTS.length !== EXPECTED_MUTANTS) {
  console.log(
    `FAIL the list holds ${MUTANTS.length} mutants, and EXPECTED_MUTANTS is ${EXPECTED_MUTANTS}`,
  );
  process.exit(1);
}

const args = process.argv.slice(2);
let only;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-spreadsheet-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted
  ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-spreadsheet-mutation-'));

/** Builds one package's dist: 'api' (packages/api) or 'data-provider'. */
function build(target) {
  const run = spawnSync('npm', ['run', `build:${target}`], { cwd: ROOT, encoding: 'utf8' });
  if (run.status !== 0) {
    throw new Error(`npm run build:${target} failed: ${(run.stderr || run.stdout).slice(-400)}`);
  }
}

/** Each mutated file not yet restored: its original text and the build it was part of. */
const mutated = new Map();

/** Writes every mutated file back and rebuilds what it was built into. */
function restoreAll() {
  const rebuild = new Set();
  for (const [path, { original, target }] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
      if (target) rebuild.add(target);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
  for (const target of rebuild) build(target);
}

/** Stops the run at once: every file restored, the scratch folder removed, exit 130 or 143. */
function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Throws when a .ts or .tsx file does not parse as TypeScript. */
function checkParses(path) {
  const result = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length) {
    throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  }
}

/** Runs one spec; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec({ cwd, spec }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, '--ci', '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    /* Results come from the JSON report. jest's own output is not read: a failing row can print
     * megabytes (the text a mutant let through), and a captured stream over spawnSync's buffer
     * would stop jest with SIGTERM. */
    { cwd, stdio: 'ignore', env: { ...process.env, CI: '1' } },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, results: {} };
  }
  const suite = report.testResults[0];
  const ran =
    Boolean(suite) &&
    !/Test suite failed to run/.test(suite.message ?? '') &&
    report.numRuntimeErrorTestSuites === 0;
  const results = {};
  for (const name of names) {
    const found = suite?.assertionResults?.find((r) => r.fullName === name);
    results[name] = found
      ? {
          status: found.status,
          /* An assertion: a matcher's result, or jest's own message for a `.rejects` or
           * `.resolves` that settled the other way ("expect(received).rejects..."). A thrown
           * error, a missing module or a timeout has neither. */
          assertion: (found.failureDetails ?? []).some(
            (d) =>
              d &&
              (d.matcherResult ||
                (typeof d.message === 'string' &&
                  /^expect\(received\)\.(rejects|resolves)\./.test(d.message))),
          ),
        }
      : { status: 'missing', assertion: false };
  }
  return { ran, results };
}

let problems = 0;
const rows = [];

console.log('-- build data-provider and packages/api from the unmutated source');
build('data-provider');
build('api');
console.log('-- control run (unmutated)');
const runKey = (run) => `${run.cwd}::${run.spec}`;
const runs = new Map(selected.map((m) => [runKey(m.run), m.run]));
for (const [key, run] of runs) {
  const names = [...new Set(selected.filter((m) => runKey(m.run) === key).flatMap((m) => m.kills))];
  const control = runSpec(run, names);
  await tick();
  for (const name of names) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named test passes on the unmutated code');

for (const mutant of selected) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  /* A mutant is one replacement, or several in order (`edits`), each found exactly once. */
  let text = original;
  let stale;
  for (const [index, edit] of (mutant.edits ?? [mutant]).entries()) {
    const count = text.split(edit.find).length - 1;
    if (count !== 1) {
      stale = `its text${mutant.edits ? ` (edit ${index + 1})` : ''} is found ${count} times`;
      break;
    }
    text = text.replace(edit.find, () => edit.replace);
  }
  if (stale) {
    problems += 1;
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${stale} in ${mutant.file}`);
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  mutated.set(path, { original, target: mutant.build });
  writeFileSync(path, text);
  let verdict = 'SURVIVED';
  try {
    if (/\.[cm]?js$/.test(path)) {
      execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    }
    if (/\.tsx?$/.test(path)) checkParses(path);
    if (mutant.build) build(mutant.build);
    const { ran, results } = runSpec(mutant.run, mutant.kills);
    const killedBy = [];
    if (!ran) console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    if (killedBy.length) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    writeFileSync(path, original);
    mutated.delete(path);
    if (mutant.build) build(mutant.build);
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
const killed = rows.filter(([, , verdict]) => verdict === 'KILLED').length;
if (!wanted && (rows.length !== EXPECTED_MUTANTS || killed !== EXPECTED_MUTANTS)) {
  problems += 1;
  console.log(
    `FAIL ${rows.length} mutants ran and ${killed} were killed, of the ${EXPECTED_MUTANTS} expected`,
  );
}
let summary = `all ${killed} of ${EXPECTED_MUTANTS} mutants killed`;
if (wanted) summary = `all ${rows.length} selected mutants killed (--only)`;
if (problems) {
  summary = `${problems} problem(s); ${killed} of ${rows.length} mutants killed (${EXPECTED_MUTANTS} expected in a full run)`;
}
console.log(`\nmutation check: ${summary}`);
process.exit(problems ? 1 : 0);
