import path from 'node:path';
import { tmpdir } from 'node:os';
import { utils, write } from 'xlsx';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import type { BookType, CellObject, WorkBook, WorkSheet } from 'xlsx';
import { parseDocument } from './crud';

/**
 * An ordinary spreadsheet gives the same text, byte for byte, as before spreadsheet reading moved
 * into its own bounded process. The expected text in `__fixtures__/spreadsheet-golden.json` was
 * written by the earlier reader (SheetJS `read` and `sheet_to_csv` in the API process) by running
 * this file with SPREADSHEET_GOLDEN_WRITE=1 before the change. Every workbook here has a declared
 * range that fits its data: a range that runs past the data now loses its trailing blank rows and
 * columns, which is intended and covered in spreadsheet.bounds.spec.ts.
 */

const GOLDEN = path.join(__dirname, '__fixtures__', 'spreadsheet-golden.json');
const MIME: Record<string, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
};

function numberCell(v: number, z?: string): CellObject {
  return z ? { t: 'n', v, z } : { t: 'n', v };
}

function formatsSheet(): WorkSheet {
  const rows: Array<[string, CellObject]> = [
    ['General', numberCell(1234.5)],
    ['Fixed', numberCell(3.14159, '0.00')],
    ['Percent', numberCell(0.256, '0%')],
    ['Currency', numberCell(-1234.5, '"$"#,##0.00')],
    ['Thousands', numberCell(1234567, '#,##0')],
    ['Scientific', numberCell(123456789, '0.00E+00')],
    ['Fraction', numberCell(0.75, '# ?/?')],
    ['Date', numberCell(45000, 'yyyy-mm-dd')],
    ['Time', numberCell(0.5, 'h:mm:ss')],
    ['DateTime', numberCell(45000.75, 'm/d/yy h:mm')],
    ['Long date', numberCell(45000, 'dddd, mmmm d, yyyy')],
    ['Large', numberCell(1e21)],
    ['Small', numberCell(1e-10)],
    ['Negative', numberCell(-0.5)],
    ['True', { t: 'b', v: true }],
    ['False', { t: 'b', v: false }],
    ['Text', { t: 's', v: 'plain text' }],
  ];
  const sheet: WorkSheet = {};
  rows.forEach(([label, cell], r) => {
    sheet[utils.encode_cell({ r, c: 0 })] = { t: 's', v: label };
    sheet[utils.encode_cell({ r, c: 1 })] = cell;
  });
  sheet['!ref'] = utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: 1 } });
  return sheet;
}

function formulasSheet(): WorkSheet {
  const sheet = utils.aoa_to_sheet([
    [1, 2],
    [3, 4],
  ]);
  sheet.C1 = { t: 'n', v: 3, f: 'A1+B1' };
  sheet.C2 = { t: 'n', v: 7, f: 'A2+B2' };
  sheet.D1 = { t: 's', v: 'yes', f: 'IF(A1>0,"yes","no")' };
  sheet.D2 = { t: 'n', v: 10, f: 'SUM(A1:B2)' };
  sheet['!ref'] = 'A1:D2';
  return sheet;
}

function quotingSheet(): WorkSheet {
  return utils.aoa_to_sheet([
    ['comma, inside', 'quote " inside', 'both, "here"'],
    ['line\nbreak', '  padded  ', "apostrophe's"],
    ['=not a formula', '+1', '-1'],
    ['tab\tinside', 'semi;colon', 'pipe|bar'],
  ]);
}

function unicodeSheet(): WorkSheet {
  return utils.aoa_to_sheet([
    ['日本語のテキスト', '中文', '한국어'],
    ['emoji 😀🎉', 'ZWJ 👩‍💻', 'flag 🇺🇸'],
    ['עברית', 'العربية', 'café naïve'],
    ['é combining', 'ß ſ ﬁ', 'Ω≈ç√∫'],
  ]);
}

function shapeSheet(): WorkSheet {
  const sheet = utils.aoa_to_sheet([['top'], [], ['after a blank row', 'x'], [], [], ['end', 'y']]);
  sheet['!merges'] = [utils.decode_range('A1:B1')];
  return sheet;
}

function offsetSheet(): WorkSheet {
  const sheet: WorkSheet = {
    B3: { t: 's', v: 'origin' },
    C3: { t: 'n', v: 1 },
    B4: { t: 's', v: 'second' },
    C4: { t: 'n', v: 2.5, z: '0.0' },
  };
  sheet['!ref'] = 'B3:C4';
  return sheet;
}

function formatsBook(date1904: boolean): WorkBook {
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, formatsSheet(), 'Formats');
  if (date1904) workbook.Workbook = { WBProps: { date1904: true } };
  return workbook;
}

function mixedBook(): WorkBook {
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, formulasSheet(), 'Formulas');
  utils.book_append_sheet(workbook, quotingSheet(), 'Quoting');
  utils.book_append_sheet(workbook, unicodeSheet(), 'Unicode ✓');
  utils.book_append_sheet(workbook, shapeSheet(), 'Shape');
  utils.book_append_sheet(workbook, offsetSheet(), 'Offset sheet');
  return workbook;
}

type Case = { name: string; mime: string; bytes: () => Promise<Buffer> };

const generated = (
  name: string,
  build: () => WorkBook,
  bookType: BookType,
  mime: string,
): Case => ({
  name,
  mime,
  bytes: async () => write(build(), { type: 'buffer', bookType, compression: true }) as Buffer,
});

const fixture = (name: string, mime: string): Case => ({
  name,
  mime,
  bytes: () => readFile(path.join(__dirname, name)),
});

const CASES: Case[] = [
  fixture('sample.xlsx', MIME.xlsx),
  fixture('sample.xls', MIME.xls),
  fixture('sample.ods', MIME.ods),
  fixture('empty.xlsx', MIME.xlsx),
  generated('formats.xlsx', () => formatsBook(false), 'xlsx', MIME.xlsx),
  generated('formats-1904.xlsx', () => formatsBook(true), 'xlsx', MIME.xlsx),
  generated('formats.xls', () => formatsBook(false), 'biff8', MIME.xls),
  generated('formats-1904.xls', () => formatsBook(true), 'biff8', MIME.xls),
  generated('formats.ods', () => formatsBook(false), 'ods', MIME.ods),
  generated('formats.fods', () => formatsBook(false), 'fods', MIME.ods),
  generated('mixed.xlsx', mixedBook, 'xlsx', MIME.xlsx),
  generated('mixed.xls', mixedBook, 'biff8', MIME.xls),
  generated('mixed.ods', mixedBook, 'ods', MIME.ods),
];

describe('ordinary spreadsheets keep their text byte for byte', () => {
  let directory: string;
  let golden: Record<string, string> = {};
  const writing = process.env.SPREADSHEET_GOLDEN_WRITE === '1';

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'spreadsheet-golden-'));
    if (!writing) golden = JSON.parse(await readFile(GOLDEN, 'utf8')) as Record<string, string>;
  });

  afterAll(async () => {
    if (writing) await writeFile(GOLDEN, `${JSON.stringify(golden, null, 2)}\n`);
    await rm(directory, { recursive: true, force: true });
  });

  it('has an expected text for every case and no other', () => {
    if (writing) return;
    expect(Object.keys(golden).sort()).toEqual(CASES.map((c) => c.name).sort());
  });

  it.each(CASES.map((c) => [c.name, c] as const))('%s', async (name, testCase) => {
    const filePath = path.join(directory, name);
    const buffer = await testCase.bytes();
    await writeFile(filePath, buffer);
    const { text } = await parseDocument({
      file: {
        path: filePath,
        originalname: name,
        mimetype: testCase.mime,
        size: buffer.length,
      } as Express.Multer.File,
    });
    if (writing) {
      golden[name] = text;
      return;
    }
    expect(text).toBe(golden[name]);
  });
});
