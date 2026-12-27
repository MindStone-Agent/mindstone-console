import JSZip from 'jszip';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { read, utils, write } from 'xlsx';
import { performance } from 'node:perf_hooks';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readlinkSync, realpathSync } from 'node:fs';
import { spreadsheetParsingSchema } from 'librechat-data-provider';
import { mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import type { ServerRequest } from '~/types';
import { SpreadsheetBusyError } from '../upload/errors';
import { createSpreadsheetParser } from './spreadsheet';
import { SPREADSHEET_LIMITS } from './workbook';
import { parseDocument } from './crud';

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Whether a process is the holder a `descendant:` fixture child started for this row: its command
 * carries the fixture's marker, its working directory is the row's directory, and its parent is
 * that fixture child, or no spreadsheet process at all once that child has been killed.
 */
function isRowDescendant(pid: number, rowDirectory: string): boolean {
  try {
    const ps = (args: string[]): string => execFileSync('ps', args, { encoding: 'utf8' }).trim();
    const [ppid, ...command] = ps(['-o', 'ppid=,command=', '-p', String(pid)]).split(/\s+/);
    if (!command.join(' ').includes('spreadsheet-descendant-holder')) return false;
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

/**
 * Waits for the row's holder to leave (it leaves when the channel closes, or after 10 s), then
 * removes the row's directory. The holder is stopped here only if it is still there after that,
 * and only when `isRowDescendant` says it is the row's own.
 */
async function removeDescendant(rowDirectory: string): Promise<void> {
  const pidFile = path.join(rowDirectory, 'descendant.pid');
  const pid = existsSync(pidFile) ? Number(await readFile(pidFile, 'utf8')) : NaN;
  if (Number.isSafeInteger(pid) && pid > 0) {
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const until = Date.now() + 12_000;
    while (alive() && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (alive() && isRowDescendant(pid, rowDirectory)) process.kill(pid, 'SIGKILL');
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

  it('refuses a reply over 8 MiB of text from the parser process, by length and by UTF-8 bytes', async () => {
    const parser = createSpreadsheetParser(fixture);
    await expect(parser('output-at')).resolves.toHaveLength(SPREADSHEET_LIMITS.outputBytes);
    await expect(parser('output-over')).rejects.toMatchObject({ code: 'SPREADSHEET_LIMIT' });
    await expect(parser('output-over-utf8')).rejects.toMatchObject({ code: 'SPREADSHEET_LIMIT' });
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

  it('ends the request with the processing failure when a reply is not an object', async () => {
    /* Each child's events are delivered through a wrapper that records anything a listener throws,
     * which would otherwise be thrown in the API process, so the row can assert on it. */
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const childProcess = require('node:child_process') as typeof import('node:child_process');
    const realFork = childProcess.fork;
    const thrown: string[] = [];
    const fork = jest.spyOn(childProcess, 'fork').mockImplementation(((
      ...args: Parameters<typeof realFork>
    ) => {
      const child = realFork(...args);
      const emit = child.emit.bind(child);
      child.emit = ((event: string, ...rest: unknown[]) => {
        try {
          return emit(event, ...rest);
        } catch (error) {
          thrown.push(String(error));
          return true;
        }
      }) as typeof child.emit;
      return child;
    }) as typeof realFork);
    try {
      const parser = createSpreadsheetParser(fixture);
      for (const operation of ['reply-null', 'reply-number', 'reply-string']) {
        await expect(parser(operation)).rejects.toThrow(/^Spreadsheet processing failed\.$/);
      }
      await expect(parser('normal')).resolves.toBe('recovered');
    } finally {
      fork.mockRestore();
    }
    expect(thrown).toEqual([]);
  });

  it('answers at the deadline and frees its place while a descendant holds the channel', async () => {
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
      .spyOn(jest.requireActual<typeof import('node:child_process')>('node:child_process'), 'fork')
      .mockImplementationOnce(() => {
        throw new Error('PRIVATE-STARTUP');
      });
    const parser = createSpreadsheetParser(fixture);
    await expect(parser('normal')).rejects.toThrow(/^Spreadsheet processing failed\.$/);
    startup.mockRestore();
    await expect(parser('normal')).resolves.toBe('recovered');
  });
});
