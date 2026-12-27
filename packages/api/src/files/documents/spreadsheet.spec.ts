import JSZip from 'jszip';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { read, utils, write } from 'xlsx';
import { performance } from 'node:perf_hooks';
import { execFileSync, spawn } from 'node:child_process';
import { spreadsheetParsingSchema } from 'librechat-data-provider';
import { mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import { appendFileSync, existsSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import type { SpreadsheetParsing } from 'librechat-data-provider';
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { ServerRequest } from '~/types';
import { SpreadsheetBusyError } from '../upload/errors';
import { createSpreadsheetParser } from './spreadsheet';
import { SPREADSHEET_LIMITS } from './workbook';
import { encodeReply } from './reply-frame';
import { parseDocument } from './crud';

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Whether a process is the one a `descendant:` (or `group-descendant...:`) fixture child started for
 * this row: its command carries one of the fixture's markers, its working directory is the row's
 * directory, and its parent is that fixture child, or no spreadsheet process at all once that child
 * has been killed.
 */
function isRowDescendant(pid: number, rowDirectory: string): boolean {
  try {
    const ps = (args: string[]): string => execFileSync('ps', args, { encoding: 'utf8' }).trim();
    const [ppid, ...command] = ps(['-o', 'ppid=,command=', '-p', String(pid)]).split(/\s+/);
    const marker = command.join(' ');
    if (
      !marker.includes('spreadsheet-descendant-holder') &&
      !marker.includes('spreadsheet-group-descendant')
    ) {
      return false;
    }
    let parent = '';
    try {
      parent = ps(['-o', 'command=', '-p', ppid]);
    } catch {
      /* The parent is gone. */
    }
    const parentIsRowChild = parent.includes(`descendant:${rowDirectory}`);
    if (!parentIsRowChild && parent.includes('spreadsheet')) return false;
    const cwd =
      process.platform === 'linux'
        ? readlinkSync(`/proc/${pid}/cwd`)
        : (execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' })
            .split('\n')
            .find((line) => line.startsWith('n'))
            ?.slice(1) ?? '');
    return cwd === realpathSync(rowDirectory);
  } catch {
    return false;
  }
}

/** Whether a process exists and is not a zombie (a zombie has stopped; it only waits to be reaped). */
function isLive(pid: number | undefined): boolean {
  if (pid == null) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const state =
      process.platform === 'linux'
        ? (() => {
            const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
            return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
          })()
        : execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return !state.startsWith('Z');
  } catch {
    return false;
  }
}

/** Waits up to `ms` for a process to stop; true once it has. */
async function stopsWithin(pid: number | undefined, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (isLive(pid) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return !isLive(pid);
}

/**
 * Whether the row's descendant was gone before its own time was up: stopped with the group, or
 * (the holder) gone once the pipe closed. Each descendant's own time is 10 s, and it writes
 * `left-on-its-own` in the row's directory just before it leaves then, so this waits for it to be
 * gone (12 s at most, past its own time) and then reads that file: the outcome decides, not how
 * soon it was gone.
 */
async function goneBeforeItsOwnTime(
  pid: number | undefined,
  rowDirectory: string,
): Promise<boolean> {
  await stopsWithin(pid, 12_000);
  return !isLive(pid) && !existsSync(path.join(rowDirectory, 'left-on-its-own'));
}

/** The pid a `descendant:` or `group-descendant...:` fixture child recorded in the row's directory. */
async function descendantPid(rowDirectory: string): Promise<number | undefined> {
  const pidFile = path.join(rowDirectory, 'descendant.pid');
  const pid = existsSync(pidFile) ? Number(await readFile(pidFile, 'utf8')) : NaN;
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

/**
 * Waits for the row's descendant to leave (each leaves on its own within 10 s, and the holder also
 * when the pipe closes), then removes the row's directory. The descendant is stopped here only if
 * it is still there after that, and only when `isRowDescendant` says it is the row's own.
 */
async function removeDescendant(rowDirectory: string): Promise<void> {
  const pid = await descendantPid(rowDirectory);
  if (pid !== undefined) {
    if (!(await stopsWithin(pid, 12_000)) && isRowDescendant(pid, rowDirectory)) {
      process.kill(pid, 'SIGKILL');
    }
  }
  await rm(rowDirectory, { recursive: true, force: true });
}

describe('spreadsheet parser regressions', () => {
  let directory: string;
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-'));
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function parse(buffer: Buffer, name: string): Promise<string> {
    const filePath = path.join(directory, name);
    await writeFile(filePath, buffer);
    return (
      await parseDocument({
        file: {
          path: filePath,
          originalname: name,
          mimetype: mime,
          size: buffer.length,
        } as Express.Multer.File,
      })
    ).text;
  }

  it('rejects a compact shared-string amplification workbook while API timers run', async () => {
    const sheet = utils.aoa_to_sheet(Array.from({ length: 1024 }, () => ['x'.repeat(8192)]));
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, sheet, 'Shared');
    const buffer: Buffer = write(workbook, {
      type: 'buffer',
      bookType: 'xlsx',
      bookSST: true,
      compression: true,
    });
    expect(buffer.length).toBeLessThan(100_000);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    try {
      await expect(parse(buffer, 'shared.xlsx')).rejects.toMatchObject({
        code: 'SPREADSHEET_LIMIT',
        userErrorStatusCode: 413,
      });
      expect(ticks).toBeGreaterThan(0);
    } finally {
      clearInterval(timer);
    }
  });

  it('trims an inflated XML dimension to the populated cells before counting traversal', async () => {
    const original = await readFile(path.join(__dirname, 'sample.xlsx'));
    const archive = await JSZip.loadAsync(original);
    const entry = archive.file('xl/worksheets/sheet1.xml');
    if (!entry) throw new Error('Missing worksheet fixture');
    archive.file(
      'xl/worksheets/sheet1.xml',
      (await entry.async('string')).replace(
        '<sheetData>',
        '<dimension ref="A1:XFD1048576"/><sheetData>',
      ),
    );
    const inflated = await parse(
      await archive.generateAsync({ type: 'nodebuffer' }),
      'dimension.xlsx',
    );
    expect(inflated).toBe(await parse(original, 'original.xlsx'));
  });

  it.each(['A1048576', 'XFD104', 'XFD1048576'])(
    'bounds sparse real cell %s, even without a declared dimension',
    async (address) => {
      const archive = await JSZip.loadAsync(await readFile(path.join(__dirname, 'sample.xlsx')));
      const row = address.match(/\d+$/)?.[0];
      archive.file(
        'xl/worksheets/sheet1.xml',
        `<?xml version="1.0"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1"><c r="A1" t="inlineStr"><is><t>start</t></is></c></row>
            <row r="${row}"><c r="${address}" t="inlineStr"><is><t>end</t></is></c></row>
          </sheetData>
        </worksheet>`,
      );
      await expect(
        parse(await archive.generateAsync({ type: 'nodebuffer' }), `sparse-${address}.xlsx`),
      ).rejects.toThrow('safe processing limits');
    },
  );

  it('preserves offset ranges, numeric formats, Unicode, and blank rows', async () => {
    const sheet = utils.aoa_to_sheet([]);
    utils.sheet_add_aoa(
      sheet,
      [['ID', 'comma,quote"', 'é😀'], [], [42, true, { t: 'n', v: 0.25, z: '0%' }]],
      { origin: 'B3' },
    );
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, sheet, 'Offset');
    const expected = `Offset:\n${utils.sheet_to_csv(sheet)}\n`;
    await expect(
      parse(write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'normal.xlsx'),
    ).resolves.toBe(expected);
  });

  it.each([
    ['xlsx', false, '1900-01-01'],
    ['xlsx', true, '1904-01-02'],
    ['xls', false, '1900-01-01'],
    ['xls', true, '1904-01-02'],
  ] as const)('preserves %s dates with date1904=%s', async (bookType, date1904, expected) => {
    const workbook = utils.book_new();
    workbook.Workbook = { WBProps: { date1904 } };
    utils.book_append_sheet(
      workbook,
      utils.aoa_to_sheet([
        [
          { t: 'n', v: 1, z: 'yyyy-mm-dd' },
          { t: 'n', v: 1.5, z: 'yyyy-mm-dd hh:mm:ss' },
          { t: 'n', v: 1.5, z: '[h]:mm' },
          { t: 'n', v: 0.25, z: '0%' },
        ],
      ]),
      'Dates',
    );
    await expect(
      parse(write(workbook, { type: 'buffer', bookType }), `dates-${date1904}.${bookType}`),
    ).resolves.toBe(`Dates:\n${expected},${expected} 12:00:00,36:00,25%\n`);
  });

  it.each(['ods', 'fods'] as const)(
    'preserves stored %s display text instead of reformatting it',
    async (bookType) => {
      const workbook = utils.book_new();
      utils.book_append_sheet(
        workbook,
        utils.aoa_to_sheet([
          [
            { t: 'n', v: 0.25, z: '0%' },
            { t: 'n', v: 1234.5, z: '#,##0.00' },
          ],
        ]),
        'Display',
      );
      const data: Buffer = write(workbook, { type: 'buffer', bookType });
      const baseline = read(data, { type: 'buffer' });
      // ODS XML stores 0.25 and 1234.5 as its display text despite the number formats.
      expect(baseline.Sheets.Display.A1.w).toBe('0.25');
      const expected = `Display:\n${utils.sheet_to_csv(baseline.Sheets.Display)}\n`;
      expect(expected).toBe('Display:\n0.25,1234.5\n');
      await expect(parse(data, `display.${bookType}`)).resolves.toBe(expected);
    },
  );

  it('preserves UTF-16 flat OpenDocument display text without decoding the input twice', async () => {
    const workbook = utils.book_new();
    utils.book_append_sheet(
      workbook,
      utils.aoa_to_sheet([[{ t: 'n', v: 0.25, z: '0%' }, 'stored']]),
      'Display',
    );
    const xml = write(workbook, { type: 'string', bookType: 'fods' }).replace(
      'encoding="UTF-8"',
      'encoding="UTF-16"',
    );
    const data = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]);
    const baseline = read(data, { type: 'buffer' });
    const expected = `Display:\n${utils.sheet_to_csv(baseline.Sheets.Display)}\n`;
    expect(expected).toBe('Display:\n0.25,stored\n');
    await expect(parse(data, 'display-utf16.ods')).resolves.toBe(expected);
  });

  it('recognizes OpenDocument markers with the same case-insensitive rules as SheetJS', async () => {
    const workbook = utils.book_new();
    utils.book_append_sheet(
      workbook,
      utils.aoa_to_sheet([[{ t: 'n', v: 0.25, z: '0%' }]]),
      'Display',
    );
    const archive = await JSZip.loadAsync(write(workbook, { type: 'buffer', bookType: 'ods' }));
    const manifest = archive.file('META-INF/manifest.xml');
    if (!manifest) throw new Error('Missing generated ODS manifest');
    archive.file('meta-inf/MANIFEST.XML', await manifest.async('string'));
    archive.remove('META-INF/manifest.xml');
    await expect(
      parse(await archive.generateAsync({ type: 'nodebuffer' }), 'display-case.ods'),
    ).resolves.toBe('Display:\n0.25\n');
  });

  it('bounds repeated ODS display text before CSV generation', async () => {
    const archive = await JSZip.loadAsync(await readFile(path.join(__dirname, 'sample.ods')));
    archive.file(
      'content.xml',
      `<?xml version="1.0"?>
      <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
        xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
        xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
        <office:body><office:spreadsheet><table:table table:name="Display">
          <table:table-row table:number-rows-repeated="1024">
            <table:table-cell office:value-type="float" office:value="1"><text:p>${'x'.repeat(8192)}</text:p>
          </table:table-cell></table:table-row>
        </table:table></office:spreadsheet></office:body>
      </office:document-content>`,
    );
    await expect(
      parse(await archive.generateAsync({ type: 'nodebuffer' }), 'display-repeat.ods'),
    ).rejects.toMatchObject({ code: 'SPREADSHEET_LIMIT', userErrorStatusCode: 413 });
  });

  it('passes the request policy to spreadsheet parsing', async () => {
    const file = {
      path: path.join(__dirname, 'sample.xlsx'),
      mimetype: mime,
    } as Express.Multer.File;
    const req = { config: { spreadsheetParsing: { maxConcurrent: 0 } } } as Pick<
      ServerRequest,
      'config'
    >;
    await expect(parseDocument({ file, req })).rejects.toThrow('configuration is invalid');
  });

  it('does not trust upload size metadata in the parser process', async () => {
    const buffer = Buffer.alloc(SPREADSHEET_LIMITS.inputBytes + 1);
    /* With its real size, the file is refused before any process starts, with the limit answer. */
    await expect(parse(buffer, 'oversize.xlsx')).rejects.toMatchObject({
      code: 'SPREADSHEET_LIMIT',
      userErrorStatusCode: 413,
    });
    const parser = createSpreadsheetParser(
      path.join(
        path.dirname(require.resolve('@librechat/api')),
        'files/documents/spreadsheet-worker.cjs',
      ),
    );
    await expect(parser(path.join(directory, 'oversize.xlsx'))).rejects.toThrow(
      'safe processing limits',
    );
  });
});

describe('spreadsheet process lifecycle', () => {
  const fixture = path.join(__dirname, '__fixtures__', 'spreadsheet-worker.cjs');

  it('limits concurrency without a queue, terminates synchronous stalls, and recovers admission', async () => {
    const parser = createSpreadsheetParser(fixture);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const jobs = Array.from({ length: spreadsheetParsingSchema.parse({}).maxConcurrent }, () =>
      parser('stall'),
    );
    const results = Promise.allSettled(jobs);
    try {
      await expect(parser('extra')).rejects.toThrow('busy');
      for (const result of await results) {
        expect(result).toMatchObject({
          status: 'rejected',
          reason: { code: 'SPREADSHEET_LIMIT', userErrorStatusCode: 413 },
        });
      }
      expect(ticks).toBeGreaterThan(0);
      await expect(parser('normal')).resolves.toBe('recovered');
    } finally {
      clearInterval(timer);
    }
  });

  it.each([1, 3])(
    'applies configured concurrency %i without a queue and recovers capacity',
    async (maxConcurrent) => {
      const parser = createSpreadsheetParser(fixture);
      const jobs = Promise.allSettled(
        Array.from({ length: maxConcurrent }, () =>
          parser('stall', { maxConcurrent, timeoutMs: 500 }),
        ),
      );
      await expect(parser('extra', { maxConcurrent })).rejects.toBeInstanceOf(SpreadsheetBusyError);
      await expect(parser('extra', { maxConcurrent })).rejects.toMatchObject({
        code: 'SPREADSHEET_BUSY',
        userErrorStatusCode: 503,
      });
      for (const result of await jobs) {
        expect(result).toMatchObject({
          status: 'rejected',
          reason: { code: 'SPREADSHEET_LIMIT', userErrorStatusCode: 413 },
        });
      }
      await expect(parser('normal', { maxConcurrent })).resolves.toBe('recovered');
    },
  );

  it('honors a configured deadline longer than the default', async () => {
    const clock = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValue(5000);
    try {
      await expect(createSpreadsheetParser(fixture)('normal', { timeoutMs: 6000 })).resolves.toBe(
        'recovered',
      );
    } finally {
      clock.mockRestore();
    }
  });

  it.each([{ maxConcurrent: 9 }, { timeoutMs: 60_001 }, { timeoutMs: Infinity }])(
    'fails closed on unsafe parser policy %p before starting work',
    async (configured) => {
      await expect(createSpreadsheetParser(fixture)('normal', configured)).rejects.toThrow(
        'configuration is invalid',
      );
    },
  );

  it.each(['crash', 'exit'])('sanitizes a process %s and releases admission', async (operation) => {
    const parser = createSpreadsheetParser(fixture);
    await expect(parser(operation)).rejects.toThrow(/^Spreadsheet processing failed\.$/);
    await expect(parser('normal')).resolves.toBe('recovered');
  });

  it('rejects a reply at the monotonic deadline, even before the timer callback', async () => {
    const clock = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValue(spreadsheetParsingSchema.parse({}).timeoutMs);
    try {
      await expect(createSpreadsheetParser(fixture)('normal')).rejects.toThrow(
        'safe processing limits',
      );
    } finally {
      clock.mockRestore();
    }
  });

  it('enforces its own effective heap ceiling despite inherited Node heap flags', async () => {
    const original = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = '--max-old-space-size=6144';
    try {
      const parser = createSpreadsheetParser(fixture);
      const heapLimit = Number(await parser('heap'));
      expect(heapLimit).toBeGreaterThan(SPREADSHEET_LIMITS.heapMb);
      expect(heapLimit).toBeLessThan(200);
      /* The Console's own rule: a file that exhausts the child's heap is over a bound. */
      await expect(parser('allocate')).rejects.toMatchObject({
        code: 'SPREADSHEET_LIMIT',
        userErrorStatusCode: 413,
      });
      await expect(parser('normal')).resolves.toBe('recovered');
    } finally {
      if (original === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = original;
    }
  });

  it('starts with an empty environment', async () => {
    process.env.SPREADSHEET_MARKER = 'marker';
    try {
      const names = await createSpreadsheetParser(fixture)('environment');
      expect(names).not.toContain('SPREADSHEET_MARKER');
    } finally {
      delete process.env.SPREADSHEET_MARKER;
    }
  });

  it('reads a reply of 8 MiB of text, and a frame over 8 MiB, by length or by UTF-8 bytes, is a processing failure', async () => {
    const parser = createSpreadsheetParser(fixture);
    await expect(parser('output-at')).resolves.toHaveLength(SPREADSHEET_LIMITS.outputBytes);
    /* Only a reader that misbehaves sends such a frame: the real reader sends text over the bound
     * as the limit answer (see the row on the reader's encoder). */
    await expect(parser('output-over')).rejects.toThrow(/^Spreadsheet processing failed\.$/);
    await expect(parser('output-over-utf8')).rejects.toThrow(/^Spreadsheet processing failed\.$/);
  });

  it('gives the child no secret from the parent environment', async () => {
    process.env.SPREADSHEET_CANARY = 'canary-7f3a9c';
    try {
      const parser = createSpreadsheetParser(fixture);
      await expect(parser('canary')).resolves.toBe('');
      /* macOS sets one variable of its own on every process start; nothing else is there. */
      const names = (await parser('environment')).split(' ').filter(Boolean);
      expect(names.filter((name) => name !== '__CF_USER_TEXT_ENCODING')).toEqual([]);
    } finally {
      delete process.env.SPREADSHEET_CANARY;
    }
  });

  it('answers at the deadline and frees its place while a process that left its group holds the pipe', async () => {
    /* The holder calls setsid, so the group stop can't reach it (a stated residual on installs
     * without a reader identity of its own). It leaves once the server closes its end of the pipe. */
    const rowDirectory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-descendant-'));
    const timeoutMs = 500;
    const parser = createSpreadsheetParser(fixture);
    const started = performance.now();
    const pending = parser(`descendant:${rowDirectory}`, { maxConcurrent: 1, timeoutMs }).then(
      () => 'answered',
      (error: unknown) => error,
    );
    let watchdog: NodeJS.Timeout | undefined;
    try {
      const outcome = await Promise.race([
        pending,
        new Promise((resolve) => {
          watchdog = setTimeout(
            () => resolve('no answer 1.5 s past the deadline'),
            timeoutMs + 1500,
          );
        }),
      ]);
      expect({ outcome }).toMatchObject({
        outcome: { code: 'SPREADSHEET_LIMIT', userErrorStatusCode: 413 },
      });
      expect(performance.now() - started).toBeLessThan(timeoutMs + 1500);
      await expect(parser('normal', { maxConcurrent: 1 })).resolves.toBe('recovered');
      const holder = await descendantPid(rowDirectory);
      expect({
        recorded: holder !== undefined,
        leftOncePipeClosed: await goneBeforeItsOwnTime(holder, rowDirectory),
      }).toEqual({ recorded: true, leftOncePipeClosed: true });
    } finally {
      clearTimeout(watchdog);
      await removeDescendant(rowDirectory);
      await pending;
    }
  });

  it('starts each reader in an empty directory of its own, removed once it has exited', async () => {
    const parser = createSpreadsheetParser(fixture);
    const first = JSON.parse(await parser('cwd')) as { cwd: string; entries: string[] };
    const second = JSON.parse(await parser('cwd')) as { cwd: string; entries: string[] };
    expect(first.entries).toEqual([]);
    expect(first.cwd).not.toBe(await realpath(process.cwd()));
    expect(path.dirname(first.cwd)).toBe(await realpath(tmpdir()));
    expect(path.basename(first.cwd)).toMatch(/^spreadsheet-reader-/);
    expect(second.cwd).not.toBe(first.cwd);
    expect({ first: existsSync(first.cwd), second: existsSync(second.cwd) }).toEqual({
      first: false,
      second: false,
    });
  });

  it("writes nothing to the server's stdout or stderr from the reader's", async () => {
    /* The parser runs in a process of its own here, so everything written to its stdout and
     * stderr can be read. */
    const parent = spawn(
      process.execPath,
      [
        '--no-warnings',
        path.join(__dirname, '__fixtures__', 'spreadsheet-parent.cjs'),
        fixture,
        'stdio',
      ],
      { env: { TMPDIR: tmpdir() }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    );
    let stdout = '';
    let stderr = '';
    parent.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    parent.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const reply = new Promise((resolve) => {
      parent.once('message', resolve);
      parent.once('close', () => resolve('closed without a reply'));
    });
    await new Promise((resolve) => parent.once('close', resolve));
    await expect(reply).resolves.toEqual({ text: 'wrote' });
    expect({ stdout, stderr }).toEqual({ stdout: '', stderr: '' });
  });

  it('sanitizes asynchronous startup failures and releases admission', async () => {
    const parser = createSpreadsheetParser(path.join(__dirname, 'missing-worker.cjs'));
    await expect(parser('normal')).rejects.toThrow(/^Spreadsheet processing failed\.$/);
    await expect(parser('normal')).rejects.toThrow(/^Spreadsheet processing failed\.$/);
  });

  it('sanitizes startup failures without consuming capacity', async () => {
    const startup = jest
      .spyOn(jest.requireActual<typeof import('node:child_process')>('node:child_process'), 'spawn')
      .mockImplementationOnce(() => {
        throw new Error('PRIVATE-STARTUP');
      });
    const parser = createSpreadsheetParser(fixture);
    await expect(parser('normal')).rejects.toThrow(/^Spreadsheet processing failed\.$/);
    startup.mockRestore();
    await expect(parser('normal')).resolves.toBe('recovered');
  });

  it('a reader that cannot be started, with no file descriptor left for its pipe, gets the processing error through the real parseDocument, with nothing thrown and no unhandled error event', async () => {
    /* The real parseDocument runs in a process of its own under a low descriptor limit, with every
     * descriptor it may open in use, so the spawn can't make the reader's socket pair. */
    const rowDirectory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-unstartable-'));
    try {
      const input = path.join(rowDirectory, 'input.xlsx');
      await writeFile(input, 'x');
      const parent = spawn(
        '/bin/sh',
        [
          '-c',
          'ulimit -n 128 && exec "$0" "$@"',
          process.execPath,
          '--no-warnings',
          path.join(__dirname, '__fixtures__', 'spreadsheet-unstartable.cjs'),
          input,
        ],
        { env: { TMPDIR: rowDirectory }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
      );
      let stderr = '';
      parent.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      type Unstartable = {
        outcome: { text: string } | { error: string };
        held: number;
        thrown: string[];
        unhandledErrorEvents: string[];
      };
      const reply = await new Promise<Unstartable | string>((resolve) => {
        parent.once('message', (message) => resolve(message as Unstartable));
        parent.once('close', (code, signal) =>
          resolve(`closed without a reply (${code ?? signal}): ${stderr.slice(-600)}`),
        );
      });
      const sent = typeof reply === 'string' ? undefined : reply;
      expect({
        reply: sent ? 'sent' : reply,
        descriptorsFilled: (sent?.held ?? 0) > 0,
        outcome: sent?.outcome,
        thrown: sent?.thrown,
        unhandledErrorEvents: sent?.unhandledErrorEvents,
      }).toEqual({
        reply: 'sent',
        descriptorsFilled: true,
        outcome: { error: 'Spreadsheet processing failed.' },
        thrown: [],
        unhandledErrorEvents: [],
      });
    } finally {
      await rm(rowDirectory, { recursive: true, force: true });
    }
  });
});

describe("the reader's reply channel, through the real parseDocument", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const childProcess = require('node:child_process') as typeof import('node:child_process');
  const fixture = path.join(__dirname, '__fixtures__', 'spreadsheet-worker.cjs');
  const FAILED = { error: 'Spreadsheet processing failed.', code: undefined };
  const LIMITED = {
    error: 'Spreadsheet exceeds the safe processing limits.',
    code: 'SPREADSHEET_LIMIT',
  };
  /** The most a reply frame can be: the text bound plus the 9-byte header. */
  const CAP = SPREADSHEET_LIMITS.outputBytes + 9;
  /** What the server's chunk handlers may set aside for a header they refuse: nothing for the
   * payload, so only their own small buffers, well under 1 MiB. */
  const REFUSED = 1024 * 1024;
  /** For the PR's RSS figures only (evidence, not asserted): the payload buffer, the decoded text,
   * and a 16 MiB margin. */
  const MEMORY_BOUND = 2 * CAP + 16 * 1024 * 1024;

  let directory: string;
  let input: string;
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-channel-'));
    input = path.join(directory, 'input.xlsx');
    await writeFile(input, 'x');
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  type Hostile = {
    readers: ChildProcess[];
    thrown: string[];
    peakRss: number;
    /** Buffer memory the server's chunk handlers set aside, summed over every chunk they read. */
    setAside: number;
    restore: () => void;
  };

  const isReader = (file: unknown): boolean =>
    typeof file === 'string' &&
    file.endsWith(path.join('files', 'documents', 'spreadsheet-worker.cjs')) &&
    file !== fixture;

  /**
   * The real parseDocument starts the real reader; this keeps that start, option for option, and
   * swaps only the reader's script and its file for the hostile fixture and the next operation
   * (the last one repeats). Each event the server's own listeners handle, on the reader and on its
   * pipe, is delivered through a wrapper that records anything a listener throws, which would
   * otherwise be thrown in the server process. Each chunk handler's growth in Buffer memory
   * (`arrayBuffers`, read right before and right after it) is added to `setAside`: that counts what
   * the server's code allocates for the reply, which allocator reuse and GC timing can't hide, and
   * an allocation counts whether or not its pages are ever touched. The server's RSS is also sampled
   * every 5 ms and after each chunk, for the PR's figures only.
   */
  function hostileReaders(...operations: string[]): Hostile {
    const realSpawn = childProcess.spawn;
    const realFork = childProcess.fork;
    const state: Hostile = {
      readers: [],
      thrown: [],
      peakRss: 0,
      setAside: 0,
      restore: () => undefined,
    };
    let next = 0;
    const operation = (): string => operations[Math.min(next++, operations.length - 1)];
    const sample = (): void => {
      state.peakRss = Math.max(state.peakRss, process.memoryUsage.rss());
    };
    const guard = (emitter: NodeJS.EventEmitter | null | undefined): void => {
      if (!emitter) return;
      const emit = emitter.emit.bind(emitter);
      emitter.emit = ((event: string | symbol, ...rest: unknown[]) => {
        const before = event === 'data' ? process.memoryUsage().arrayBuffers : 0;
        try {
          return emit(event, ...rest);
        } catch (error) {
          state.thrown.push(String(error));
          return true;
        } finally {
          if (event === 'data') {
            state.setAside += Math.max(0, process.memoryUsage().arrayBuffers - before);
            sample();
          }
        }
      }) as typeof emitter.emit;
    };
    const watch = (child: ChildProcess): ChildProcess => {
      state.readers.push(child);
      guard(child);
      guard(child.stdio[3] as Readable | null | undefined);
      return child;
    };
    const spawnSpy = jest.spyOn(childProcess, 'spawn').mockImplementation(((
      command: string,
      args: readonly string[],
      options: import('node:child_process').SpawnOptions,
    ) => {
      const at = args.findIndex(isReader);
      if (at === -1) return realSpawn(command, args, options);
      return watch(realSpawn(command, [...args.slice(0, at), fixture, operation()], options));
    }) as unknown as typeof childProcess.spawn);
    /* The earlier design started the reader with fork, over Node's IPC channel. The same swap
     * applies there, so these rows also run against that design. */
    const forkSpy = jest
      .spyOn(childProcess, 'fork')
      .mockImplementation(((
        modulePath: string,
        args: readonly string[],
        options: import('node:child_process').ForkOptions,
      ) =>
        isReader(modulePath)
          ? watch(realFork(fixture, [operation()], options))
          : realFork(modulePath, args, options)) as unknown as typeof childProcess.fork);
    const sampler = setInterval(sample, 5);
    state.restore = () => {
      clearInterval(sampler);
      spawnSpy.mockRestore();
      forkSpy.mockRestore();
    };
    return state;
  }

  type Outcome = { text: string } | { error: string; code: string | undefined };

  async function read(configured?: Partial<SpreadsheetParsing>): Promise<Outcome> {
    const req = configured
      ? ({ config: { spreadsheetParsing: configured } } as Pick<ServerRequest, 'config'>)
      : undefined;
    const file = {
      path: input,
      originalname: 'input.xlsx',
      mimetype: mime,
      size: 1,
    } as Express.Multer.File;
    return parseDocument({ file, req }).then(
      ({ text }) => ({ text }),
      (error: Error & { code?: string }) => ({ error: error.message, code: error.code }),
    );
  }

  /** Records a measurement for the PR when SPREADSHEET_MEMORY_REPORT names a file. */
  function report(row: string, values: Record<string, number>): void {
    const target = process.env.SPREADSHEET_MEMORY_REPORT;
    if (target) appendFileSync(target, `${JSON.stringify({ row, ...values })}\n`);
  }

  it('a malformed frame gets the processing error, nothing is thrown in the server, and the next read is admitted', async () => {
    const hostile = hostileReaders('garbage', 'normal');
    try {
      const first = await read({ maxConcurrent: 1 });
      const setAside = hostile.setAside;
      const next = await read({ maxConcurrent: 1 });
      report('malformed', { setAside });
      expect({
        first,
        next,
        thrown: hostile.thrown,
        readerStopped: !isLive(hostile.readers[0]?.pid),
        nothingSetAside: setAside < REFUSED,
      }).toEqual({
        first: FAILED,
        next: { text: 'recovered' },
        thrown: [],
        readerStopped: true,
        nothingSetAside: true,
      });
    } finally {
      hostile.restore();
    }
  });

  it('a header with the wrong magic gets the processing error, whatever follows it', async () => {
    const hostile = hostileReaders('wrong-magic');
    try {
      expect({ outcome: await read(), thrown: hostile.thrown }).toEqual({
        outcome: FAILED,
        thrown: [],
      });
    } finally {
      hostile.restore();
    }
  });

  it('a header the reader never sends gets the processing error: an unknown status, or a failure or limit answer that carries text', async () => {
    const hostile = hostileReaders(
      'status-unknown',
      'failed-with-text',
      'limited-with-text',
      'limited',
      'normal',
    );
    try {
      const outcomes = [await read(), await read(), await read(), await read(), await read()];
      expect({ outcomes, thrown: hostile.thrown }).toEqual({
        outcomes: [FAILED, FAILED, FAILED, LIMITED, { text: 'recovered' }],
        thrown: [],
      });
    } finally {
      hostile.restore();
    }
  });

  it('text that is not UTF-8 gets the processing error', async () => {
    const hostile = hostileReaders('bad-utf8');
    try {
      expect({ outcome: await read(), thrown: hostile.thrown }).toEqual({
        outcome: FAILED,
        thrown: [],
      });
    } finally {
      hostile.restore();
    }
  });

  it('a pipe that ends inside a frame gets the processing error at once, not the deadline', async () => {
    const hostile = hostileReaders('half-frame');
    try {
      /* The deadline would answer with the limit error instead, so the answer itself shows it came
       * before the deadline. */
      expect({ outcome: await read({ timeoutMs: 3000 }), thrown: hostile.thrown }).toEqual({
        outcome: FAILED,
        thrown: [],
      });
    } finally {
      hostile.restore();
    }
  });

  it('a frame announced one byte over the text bound gets the processing error, with the reader stopped', async () => {
    const hostile = hostileReaders('over-cap');
    try {
      const outcome = await read();
      report('over-cap', { setAside: hostile.setAside });
      expect({
        outcome,
        readerStopped: !isLive(hostile.readers[0]?.pid),
        thrown: hostile.thrown,
        nothingSetAside: hostile.setAside < REFUSED,
      }).toEqual({ outcome: FAILED, readerStopped: true, thrown: [], nothingSetAside: true });
    } finally {
      hostile.restore();
    }
  });

  it('a reader that announces about 2 GiB and streams it gets the processing error before the deadline, with the reader stopped and nothing set aside for the payload', async () => {
    const hostile = hostileReaders('flood');
    try {
      const baseline = process.memoryUsage.rss();
      hostile.peakRss = baseline;
      const started = performance.now();
      /* The deadline would answer with the limit error, so the answer shows it came first. */
      const outcome = await read({ timeoutMs: 3000 });
      const elapsed = performance.now() - started;
      report('flood', {
        setAside: hostile.setAside,
        rssGrowth: hostile.peakRss - baseline,
        elapsed,
        rssBound: MEMORY_BOUND,
      });
      expect({
        outcome,
        nothingSetAside: hostile.setAside < REFUSED,
        readerStopped: !isLive(hostile.readers[0]?.pid),
        thrown: hostile.thrown,
      }).toEqual({
        outcome: FAILED,
        nothingSetAside: true,
        readerStopped: true,
        thrown: [],
      });
    } finally {
      hostile.restore();
    }
  });

  it('a whole 10-byte frame is the reply, while bytes keep streaming after it in the same write or in later ones', async () => {
    const hostile = hostileReaders('stream-same-write', 'stream-later-writes');
    try {
      const baseline = process.memoryUsage.rss();
      hostile.peakRss = baseline;
      const same = await read({ timeoutMs: 3000 });
      const later = await read({ timeoutMs: 3000 });
      report('stream-after-frame', {
        setAside: hostile.setAside,
        rssGrowth: hostile.peakRss - baseline,
        rssBound: MEMORY_BOUND,
      });
      expect({
        same,
        later,
        readersStopped: hostile.readers.map((reader) => !isLive(reader.pid)),
        setAsideWithinCap: hostile.setAside <= CAP,
      }).toEqual({
        same: { text: 'ten bytes!' },
        later: { text: 'ten bytes!' },
        readersStopped: [true, true],
        setAsideWithinCap: true,
      });
    } finally {
      hostile.restore();
    }
  });

  it('a second frame is ignored, in the same write as the first or in a later one', async () => {
    const hostile = hostileReaders('second-frame-same-write', 'second-frame-later-write');
    try {
      expect([await read(), await read()]).toEqual([{ text: 'first' }, { text: 'first' }]);
    } finally {
      hostile.restore();
    }
  });

  it('a header written one byte at a time is read as one header', async () => {
    const hostile = hostileReaders('split-header');
    try {
      expect({ outcome: await read(), thrown: hostile.thrown }).toEqual({
        outcome: { text: 'split header' },
        thrown: [],
      });
    } finally {
      hostile.restore();
    }
  });

  it('a reader that answers and stays alive is stopped when the request settles', async () => {
    const hostile = hostileReaders('answer-and-stay');
    try {
      /* The answer comes once the reader has exited. A reader the server stops exits on SIGKILL; one
       * it doesn't stop leaves on its own after 5 s with exit code 0, so how it exited decides. */
      const outcome = await read({ timeoutMs: 3000 });
      const reader = hostile.readers[0];
      expect({
        outcome,
        readerStopped: !isLive(reader?.pid),
        stoppedByTheServer: reader?.signalCode === 'SIGKILL',
      }).toEqual({
        outcome: { text: 'answered' },
        readerStopped: true,
        stoppedByTheServer: true,
      });
    } finally {
      hostile.restore();
    }
  });

  it('a full 8 MiB reply reads byte for byte, in one-byte text and in multi-byte text that starts with a byte order mark', async () => {
    const hostile = hostileReaders('output-at', 'output-at-utf8');
    try {
      const baseline = process.memoryUsage.rss();
      hostile.peakRss = baseline;
      const ascii = await read();
      const rssGrowth = hostile.peakRss - baseline;
      const asciiSetAside = hostile.setAside;
      const multibyte = await read();
      const multibyteSetAside = hostile.setAside - asciiSetAside;
      report('full-reply', { asciiSetAside, multibyteSetAside, rssGrowth, rssBound: MEMORY_BOUND });
      const text = (outcome: Outcome): string => ('text' in outcome ? outcome.text : '');
      const expectedMultibyte = '﻿x' + 'é'.repeat(SPREADSHEET_LIMITS.outputBytes / 2 - 2);
      expect({
        ascii: text(ascii) === 'x'.repeat(SPREADSHEET_LIMITS.outputBytes),
        multibyte: text(multibyte) === expectedMultibyte,
        multibyteBytes: Buffer.byteLength(text(multibyte), 'utf8'),
        setAsideWithinCap: [asciiSetAside <= CAP, multibyteSetAside <= CAP],
      }).toEqual({
        ascii: true,
        multibyte: true,
        multibyteBytes: SPREADSHEET_LIMITS.outputBytes,
        setAsideWithinCap: [true, true],
      });
    } finally {
      hostile.restore();
    }
  });

  it("the real reader's encoder sends text over the bound as the limit answer, which gets 413 SPREADSHEET_LIMIT", async () => {
    const over = path.join(directory, 'over.frame');
    const at = path.join(directory, 'at.frame');
    await writeFile(
      over,
      encodeReply({ ok: true, text: 'é'.repeat(SPREADSHEET_LIMITS.outputBytes / 2 + 1) }),
    );
    await writeFile(
      at,
      encodeReply({ ok: true, text: 'é'.repeat(SPREADSHEET_LIMITS.outputBytes / 2) }),
    );
    const hostile = hostileReaders(`frame-file:${over}`, `frame-file:${at}`);
    try {
      const overBound = await read();
      const atBound = await read();
      expect({
        overBound,
        atBound: 'text' in atBound ? atBound.text.length : atBound,
      }).toEqual({ overBound: LIMITED, atBound: SPREADSHEET_LIMITS.outputBytes / 2 });
    } finally {
      hostile.restore();
    }
  });

  it('a process the reader starts in its group is stopped with it', async () => {
    const rowDirectory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-group-'));
    const hostile = hostileReaders(`group-descendant:${rowDirectory}`);
    try {
      const outcome = await read();
      const descendant = await descendantPid(rowDirectory);
      expect({
        outcome,
        recorded: descendant !== undefined,
        stopped: await goneBeforeItsOwnTime(descendant, rowDirectory),
      }).toEqual({ outcome: { text: 'answered' }, recorded: true, stopped: true });
    } finally {
      hostile.restore();
      await removeDescendant(rowDirectory);
    }
  });

  it('the deadline stops a reader that never answers and the busy process it started in its group, and frees its place', async () => {
    const rowDirectory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-group-'));
    const hostile = hostileReaders(`group-descendant-busy:${rowDirectory}`, 'normal');
    try {
      const outcome = await read({ maxConcurrent: 1, timeoutMs: 500 });
      const descendant = await descendantPid(rowDirectory);
      const stopped = await goneBeforeItsOwnTime(descendant, rowDirectory);
      const next = await read({ maxConcurrent: 1 });
      expect({ outcome, recorded: descendant !== undefined, stopped, next }).toEqual({
        outcome: LIMITED,
        recorded: true,
        stopped: true,
        next: { text: 'recovered' },
      });
    } finally {
      hostile.restore();
      await removeDescendant(rowDirectory);
    }
  });
});
