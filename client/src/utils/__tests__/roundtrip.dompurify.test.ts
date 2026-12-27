/* eslint jest/expect-expect: ["warn", { "assertFunctionNames": ["expect", "expectRecorded"] }] */
/**
 * Round-trip rows for the Console's DOMPurify paths in the browser bundle (run here
 * under jsdom): the SVG icon sanitizer on every real SVG in client/public/assets,
 * the mermaid sanitizer on real mermaid output (captured with
 * scripts/roundtrip/capture-mermaid-svg.mjs), and the config HTML sanitizers on a
 * markup corpus. Each row compares the output, byte for byte, with a recorded file
 * in `__roundtrip__/expected/`. A dependency update that changes any output fails.
 *
 * To record the expected files again (only when an output change is intended),
 * run `UPDATE_ROUNDTRIP=1 npx jest src/utils/__tests__/roundtrip.dompurify.test.ts`
 * in client, and review the diff of `__roundtrip__/expected/`.
 */
import { join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  CONFIG_HTML_BLOCK_TAGS,
  CONFIG_HTML_CLASS_ATTR,
  CONFIG_HTML_MEDIA_ATTR,
  CONFIG_HTML_MEDIA_TAGS,
  createConfigHtmlSanitizer,
  createConfigHtmlTextSanitizer,
} from '../configHtml';
import { sanitizeMermaidSvg } from '../mermaid';
import { sanitizeSvg } from '../svg';

const FIXTURES = join(__dirname, '__roundtrip__');
const EXPECTED = join(FIXTURES, 'expected');
const ASSETS = join(__dirname, '..', '..', '..', 'public', 'assets');

/** Compares `actual` with the recorded file `name`, or records it when UPDATE_ROUNDTRIP=1. */
function expectRecorded(name: string, actual: string): void {
  const file = join(EXPECTED, name);
  if (process.env.UPDATE_ROUNDTRIP === '1') {
    mkdirSync(EXPECTED, { recursive: true });
    writeFileSync(file, actual);
    return;
  }
  if (!existsSync(file)) {
    throw new Error(`no recorded output ${name}; record it with UPDATE_ROUNDTRIP=1`);
  }
  expect(actual).toBe(readFileSync(file, 'utf8'));
}

/** Reads a text input; a Windows checkout's CRLF line endings are read as LF. */
const readText = (file: string): string => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

const corpus = (): string[] => {
  const cases = readText(join(FIXTURES, 'dompurify-corpus.html'))
    .replace(/\n$/, '')
    .split('\n----\n');
  expect(cases.length).toBeGreaterThan(20);
  return cases;
};

describe('DOMPurify round trip', () => {
  test('every asset SVG sanitizes (sanitizeSvg) to the recorded output', () => {
    const names = readdirSync(ASSETS)
      .filter((name) => name.endsWith('.svg'))
      .sort();
    expect(names.length).toBeGreaterThanOrEqual(20);
    const out = names
      .map((name) => `## ${name}\n${sanitizeSvg(readText(join(ASSETS, name)))}\n`)
      .join('');
    expectRecorded('assets-svg.out.txt', out);
  });

  test.each([
    'mermaid-flowchart-html-labels.svg',
    'mermaid-flowchart-svg-labels.svg',
    'mermaid-sequence.svg',
  ])('real mermaid output %s sanitizes (sanitizeMermaidSvg) to the recorded SVG', (name) => {
    const svg = readText(join(FIXTURES, name));
    expectRecorded(`${name}.out.svg`, `${sanitizeMermaidSvg(svg)}\n`);
  });

  test.each([
    ['inline', {}],
    ['block-class', { allowedTags: CONFIG_HTML_BLOCK_TAGS, allowedAttr: CONFIG_HTML_CLASS_ATTR }],
    ['media', { allowedTags: CONFIG_HTML_MEDIA_TAGS, allowedAttr: CONFIG_HTML_MEDIA_ATTR }],
  ] as const)(
    'the %s config HTML sanitizer gives the recorded output for each corpus case',
    (label, options) => {
      const sanitize = createConfigHtmlSanitizer(options);
      expectRecorded(
        `config-html-${label}.out.html`,
        `${corpus().map(sanitize).join('\n----\n')}\n`,
      );
    },
  );

  test('the config HTML text sanitizer gives the recorded text for each corpus case', () => {
    const toText = createConfigHtmlTextSanitizer();
    expectRecorded('config-html-text.out.txt', `${corpus().map(toText).join('\n----\n')}\n`);
  });
});
