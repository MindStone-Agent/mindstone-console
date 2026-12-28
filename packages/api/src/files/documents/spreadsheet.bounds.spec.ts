import JSZip from 'jszip';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { utils, write } from 'xlsx';
import { spreadsheetParsingSchema } from 'librechat-data-provider';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import type { ChildProcess } from 'node:child_process';
import type { WorkBook } from 'xlsx';
import type { ServerRequest } from '~/types';
import { parseDocument } from './crud';

/**
 * Each bound of spreadsheet text extraction, read through the real parser process: a file just
 * inside the bound is read, and a file just over it is refused with the limit answer. The rows use
 * a long deadline so that only the bound under test can refuse the file. The parser's own modules
 * are loaded inside the rows that need them, so the rows that go through `parseDocument` alone also
 * run against a reader that has none of these bounds.
 */

const MIB = 1024 * 1024;
const loadParser = async () => (await import('./spreadsheet')).createSpreadsheetParser;

const MIME_TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
} as const;
type Format = keyof typeof MIME_TYPES;
const LONG_DEADLINE = { config: { spreadsheetParsing: { timeoutMs: 60_000 } } } as Pick<
  ServerRequest,
  'config'
>;
const LIMIT = { code: 'SPREADSHEET_LIMIT', userErrorStatusCode: 413 };

jest.setTimeout(120_000);

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-bounds-'));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function grid(rows: number, cols: number): number[][] {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => 1));
}

function book(sheets: Array<[string, unknown[][]]>): WorkBook {
  const workbook = utils.book_new();
  for (const [name, rows] of sheets) {
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), name);
  }
  return workbook;
}

function xlsx(workbook: WorkBook): Buffer {
  return write(workbook, { type: 'buffer', bookType: 'xlsx', bookSST: true, compression: true });
}

/** A workbook in .xls or .ods, as SheetJS writes it. */
function other(workbook: WorkBook, bookType: 'xls' | 'ods'): Buffer {
  return write(workbook, { type: 'buffer', bookType, compression: bookType === 'ods' });
}

/** A small .xlsx with extra entries of zeros that inflate to the given sizes. */
async function inflating(sizes: number[]): Promise<Buffer> {
  const archive = await JSZip.loadAsync(xlsx(book([['Data', [['x']]]])));
  sizes.forEach((size, i) => archive.file(`xl/media/pad${i}.bin`, Buffer.alloc(size)));
  return archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

let counter = 0;
async function parse(
  buffer: Buffer,
  req = LONG_DEADLINE,
  format: Format = 'xlsx',
): Promise<string> {
  const filePath = path.join(directory, `bounds-${counter++}.${format}`);
  await writeFile(filePath, buffer);
  const file = {
    path: filePath,
    originalname: path.basename(filePath),
    mimetype: MIME_TYPES[format],
    size: buffer.length,
  } as Express.Multer.File;
  return (await parseDocument({ file, req })).text;
}

describe('spreadsheet bounds, through the real parser process', () => {
  it('pins the documented bounds and defaults', async () => {
    const { SPREADSHEET_LIMITS } = await import('./workbook');
    expect(SPREADSHEET_LIMITS).toEqual({
      inputBytes: 15 * 1024 * 1024,
      outputBytes: 8 * 1024 * 1024,
      cells: 250_000,
      sheets: 100,
      heapMb: 128,
    });
    expect(spreadsheetParsingSchema.parse({})).toEqual({ timeoutMs: 5000, maxConcurrent: 2 });
  });

  describe('cells: 250,000 across the workbook', () => {
    it('reads a sheet of exactly 250,000 cells', async () => {
      await expect(parse(xlsx(book([['Data', grid(12_500, 20)]])))).resolves.toMatch(
        /^Data:\n1,1,1/,
      );
    });

    it('refuses a sheet of 250,020 cells', async () => {
      await expect(parse(xlsx(book([['Data', grid(12_501, 20)]])))).rejects.toMatchObject(LIMIT);
    });

    it('counts cells across sheets: 250,000 in two sheets is read, 250,001 is refused', async () => {
      const at = book([
        ['A', grid(6_250, 20)],
        ['B', grid(125_000, 1)],
      ]);
      await expect(parse(xlsx(at))).resolves.toContain('B:\n1\n');
      const over = book([
        ['A', grid(6_250, 20)],
        ['B', grid(125_001, 1)],
      ]);
      await expect(parse(xlsx(over))).rejects.toMatchObject(LIMIT);
    });
  });

  describe('sheets: 100', () => {
    const sheets = (count: number): Array<[string, unknown[][]]> =>
      Array.from({ length: count }, (_, i) => [`S${i + 1}`, [['x']]]);

    it('reads a workbook of 100 sheets', async () => {
      await expect(parse(xlsx(book(sheets(100))))).resolves.toMatch(/S100:\nx\n$/);
    });

    it('refuses a workbook of 101 sheets', async () => {
      await expect(parse(xlsx(book(sheets(101))))).rejects.toMatchObject(LIMIT);
    });
  });

  describe('output: 8 MiB of text, counted as the most the CSV can take', () => {
    /* One sheet "S" (name + 3 bytes), 1,024 cells in one column (one byte each for delimiters),
     * each cell counted as twice its UTF-8 length plus 2 (quotes doubled, surrounded by quotes).
     * Cell length 4,094 comes to 8,387,588 bytes; 4,095 comes to 8,389,636, over 8,388,608. The real
     * text is about 4 MiB either way, and 1,024 cells is far below the cell bound. */
    const column = (length: number): string[][] =>
      Array.from({ length: 1024 }, (_, i) => [`${String(i).padStart(4, '0')}`.padEnd(length, 'a')]);

    it('reads text whose worst case fits in 8 MiB', async () => {
      const rows = column(4094);
      await expect(parse(xlsx(book([['S', rows]])))).resolves.toBe(
        `S:\n${rows.map(([cell]) => cell).join('\n')}\n`,
      );
    });

    it('refuses text whose worst case is over 8 MiB', async () => {
      await expect(parse(xlsx(book([['S', column(4095)]])))).rejects.toMatchObject(LIMIT);
    });
  });

  describe('input: 15 MiB, checked in the parser process whatever the upload metadata says', () => {
    const worker = path.join(
      path.dirname(require.resolve('@librechat/api')),
      'files/documents/spreadsheet-worker.cjs',
    );

    it('passes the size check at exactly 15 MiB and refuses 15 MiB and one byte', async () => {
      const at = path.join(directory, 'at-limit.xlsx');
      const over = path.join(directory, 'over-limit.xlsx');
      /* An .xls header followed by zeros: past the size check, it is not a readable workbook. The
       * two files differ only in their last byte, so only the size check can tell them apart. */
      const notAWorkbook = (size: number): Buffer => {
        const bytes = Buffer.alloc(size);
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(bytes);
        return bytes;
      };
      await writeFile(at, notAWorkbook(15 * MIB));
      await writeFile(over, notAWorkbook(15 * MIB + 1));
      const parser = (await loadParser())(worker);
      await expect(parser(at, { timeoutMs: 60_000 })).rejects.toThrow(
        /^Spreadsheet processing failed\.$/,
      );
      await expect(parser(over, { timeoutMs: 60_000 })).rejects.toMatchObject(LIMIT);
    });
  });

  describe('time: the deadline', () => {
    it('stops a stalled parser at its deadline, even when it never answers', async () => {
      /* The child processes are recorded so that each is killed here whatever the outcome: a
       * stalled child that outlived the row would keep a core busy. */
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const childProcess = require('node:child_process') as typeof import('node:child_process');
      const realSpawn = childProcess.spawn;
      const children: ChildProcess[] = [];
      const spawn = jest.spyOn(childProcess, 'spawn').mockImplementation(((
        ...args: Parameters<typeof realSpawn>
      ) => {
        const child = realSpawn(...args);
        children.push(child);
        return child;
      }) as typeof realSpawn);
      let watchdog: NodeJS.Timeout | undefined;
      try {
        const parser = (await loadParser())(
          path.join(__dirname, '__fixtures__', 'spreadsheet-worker.cjs'),
        );
        const outcome = await Promise.race([
          parser('stall', { timeoutMs: 500 }).then(
            () => 'answered',
            (error: unknown) => error,
          ),
          new Promise((resolve) => {
            watchdog = setTimeout(() => resolve('still running after 5 s'), 5000);
          }),
        ]);
        expect({ outcome }).toMatchObject({ outcome: LIMIT });
        expect(children).toHaveLength(1);
        expect(children[0].signalCode ?? children[0].exitCode).not.toBeNull();
      } finally {
        clearTimeout(watchdog);
        spawn.mockRestore();
        for (const child of children) child.kill('SIGKILL');
      }
    });

    it('refuses an admitted sheet that takes longer than the deadline', async () => {
      const slow = { config: { spreadsheetParsing: { timeoutMs: 100 } } } as Pick<
        ServerRequest,
        'config'
      >;
      await expect(parse(xlsx(book([['Data', grid(12_500, 20)]])), slow)).rejects.toMatchObject(
        LIMIT,
      );
    });
  });

  describe('ZIP inflation: 25 MiB per entry and 100 MiB in all, for .xlsx and .ods', () => {
    it('reads a workbook with an entry that inflates to exactly 25 MiB', async () => {
      await expect(parse(await inflating([25 * MIB]))).resolves.toBe('Data:\nx\n');
    });

    it('refuses a workbook with an entry that inflates past 25 MiB', async () => {
      await expect(parse(await inflating([25 * MIB + 1]))).rejects.toMatchObject(LIMIT);
    });

    it('refuses a workbook whose entries inflate past 100 MiB in all', async () => {
      await expect(
        parse(await inflating([20 * MIB, 20 * MIB, 20 * MIB, 20 * MIB, 20 * MIB + 1])),
      ).rejects.toMatchObject(LIMIT);
    });
  });

  /* Each format's real limit, measured: an .xlsx reaches the cell bound (above); an .xls runs out of
   * the reader's 128 MB heap first, between 174,760 and 174,780 number cells; an .ods is refused by
   * the ZIP check first, once its content inflates past 25 MiB, between 234,760 and 234,780 number
   * cells. Each pair sits a few percent either side, under the cell bound, so a change to the heap,
   * the ZIP check or the cell bound shows here. */
  describe('.xls: the heap of the reader process', () => {
    it('reads an .xls of 160,000 cells', async () => {
      await expect(
        parse(other(book([['Data', grid(8_000, 20)]]), 'xls'), LONG_DEADLINE, 'xls'),
      ).resolves.toMatch(/^Data:\n1,1,1/);
    });

    it('refuses an .xls of 190,000 cells', async () => {
      await expect(
        parse(other(book([['Data', grid(9_500, 20)]]), 'xls'), LONG_DEADLINE, 'xls'),
      ).rejects.toMatchObject(LIMIT);
    });
  });

  describe('.ods: the ZIP inflation check', () => {
    it('reads an .ods of 234,000 cells', async () => {
      await expect(
        parse(other(book([['Data', grid(11_700, 20)]]), 'ods'), LONG_DEADLINE, 'ods'),
      ).resolves.toMatch(/^Data:\n1,1,1/);
    });

    it('refuses an .ods of 236,000 cells', async () => {
      await expect(
        parse(other(book([['Data', grid(11_800, 20)]]), 'ods'), LONG_DEADLINE, 'ods'),
      ).rejects.toMatchObject(LIMIT);
    });
  });

  describe('declared ranges that claim far more cells than they hold', () => {
    it('reads a sheet whose dimension claims 300,000 cells the same as with its true dimension', async () => {
      const original = await readFile(path.join(__dirname, 'sample.xlsx'));
      const archive = await JSZip.loadAsync(original);
      const entry = archive.file('xl/worksheets/sheet1.xml');
      if (!entry) throw new Error('Missing worksheet fixture');
      archive.file(
        'xl/worksheets/sheet1.xml',
        (await entry.async('string')).replace(
          '<sheetData>',
          '<dimension ref="A1:AD10000"/><sheetData>',
        ),
      );
      const expected = await parse(original);
      await expect(parse(await archive.generateAsync({ type: 'nodebuffer' }))).resolves.toBe(
        expected,
      );
    });
  });
});
