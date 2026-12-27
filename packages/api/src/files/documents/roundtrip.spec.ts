/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectRecorded"] }] */
/**
 * Round-trip rows for the parsers that read uploaded documents: mammoth (.docx to
 * text and HTML) and sanitize-html (the HTML the Office previews render). Each row
 * runs one real file through the Console's own code path and compares the output,
 * byte for byte, with a recorded file in `__roundtrip__/expected/`. A dependency
 * update that changes any output fails its row.
 *
 * To record the expected files again (only when an output change is intended),
 * run `UPDATE_ROUNDTRIP=1 npx jest src/files/documents/roundtrip.spec.ts` in
 * packages/api, and review the diff of `__roundtrip__/expected/`.
 */
import path from 'path';
import * as fs from 'fs';
import { _internal, csvToHtml, excelSheetToHtml, sanitizeOfficeHtml } from './html';
import { parseDocument } from './crud';

const DOCS = __dirname;
const EXPECTED = path.join(DOCS, '__roundtrip__', 'expected');
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const readFixture = (name: string): Buffer => fs.readFileSync(path.join(DOCS, name));

/** Compares `actual` with the recorded file `name`, or records it when UPDATE_ROUNDTRIP=1. */
function expectRecorded(name: string, actual: string): void {
  const file = path.join(EXPECTED, name);
  if (process.env.UPDATE_ROUNDTRIP === '1') {
    fs.mkdirSync(EXPECTED, { recursive: true });
    fs.writeFileSync(file, actual);
    return;
  }
  if (!fs.existsSync(file)) {
    throw new Error(`no recorded output ${name}; record it with UPDATE_ROUNDTRIP=1`);
  }
  expect(actual).toBe(fs.readFileSync(file, 'utf8'));
}

/** The outcome of a call as text: its value, or the error it threw. */
async function outcome(run: () => Promise<string>): Promise<string> {
  try {
    return await run();
  } catch (error) {
    return `THREW ${(error as Error).message}\n`;
  }
}

const DOCX_FIXTURES = [
  'sample.docx',
  'empty.docx',
  'revisions-customxml.docx',
  'stray-field-end.docx',
];

describe('document round trip: mammoth on real .docx files', () => {
  describe.each(DOCX_FIXTURES)('%s', (name) => {
    test('upload text (parseDocument) matches the recorded text', async () => {
      const file = {
        originalname: name,
        path: path.join(DOCS, name),
        mimetype: DOCX_MIME,
      } as Express.Multer.File;
      const text = await outcome(async () =>
        JSON.stringify(await parseDocument({ file }), null, 2),
      );
      expectRecorded(`${name}.upload.txt`, text);
    });

    test("mammoth's HTML with the Console's style map matches the recorded HTML", async () => {
      const { convertToHtml } = await import('mammoth');
      const html = await outcome(
        async () =>
          (
            await convertToHtml(
              { buffer: readFixture(name) },
              { styleMap: [..._internal.DOCX_STYLE_MAP] },
            )
          ).value,
      );
      expectRecorded(`${name}.mammoth.html`, html);
    });

    test('the sanitized preview document matches the recorded document', async () => {
      const html = await outcome(() => _internal.wordDocToHtmlViaMammoth(readFixture(name)));
      expectRecorded(`${name}.preview.html`, html);
    });
  });
});

describe('document round trip: sanitize-html on real producer output', () => {
  test.each(['sample.xlsx', 'sample.xls', 'sample.ods'])(
    '%s spreadsheet preview matches the recorded document',
    async (name) => {
      const html = await outcome(() => excelSheetToHtml(readFixture(name)));
      expectRecorded(`${name}.preview.html`, html);
    },
  );

  test('roundtrip.csv preview matches the recorded document', async () => {
    const html = await outcome(() => csvToHtml(readFixture('roundtrip.csv')));
    expectRecorded('roundtrip.csv.preview.html', html);
  });

  test('each case of the markup corpus sanitizes to the recorded output', async () => {
    const corpus = fs.readFileSync(
      path.join(DOCS, '__roundtrip__', 'sanitize-corpus.html'),
      'utf8',
    );
    const cases = corpus.replace(/\n$/, '').split('\n----\n');
    expect(cases.length).toBeGreaterThan(5);
    const outputs: string[] = [];
    for (const input of cases) {
      outputs.push(await sanitizeOfficeHtml(input));
    }
    expectRecorded('sanitize-corpus.out.html', `${outputs.join('\n----\n')}\n`);
  });
});
