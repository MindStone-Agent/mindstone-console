/**
 * Round-trip row for the server-side SVG sanitizer (DOMPurify under jsdom): each
 * listed real SVG in client/public/assets goes through `sanitizeMcpIconPath` as a data
 * URI, and the decoded output is compared, byte for byte, with the recorded file
 * in `__roundtrip__/expected/`. A dependency update that changes any output fails.
 *
 * To record it again (only when an output change is intended), run
 * `UPDATE_ROUNDTRIP=1 npx jest src/mcp/icons.roundtrip.spec.ts` in packages/api.
 */
import path from 'path';
import * as fs from 'fs';
import { sanitizeMcpIconPath } from './icons';

const ASSETS = path.join(__dirname, '..', '..', '..', '..', 'client', 'public', 'assets');
const EXPECTED = path.join(__dirname, '__roundtrip__', 'expected', 'assets-icons.out.txt');

/** The asset SVGs these rows read, pinned so a new asset doesn't change a parser row. */
const ASSET_SVGS = [
  'azure-ai-search.svg',
  'bfl-ai.svg',
  'c.svg',
  'calculator.svg',
  'cplusplus.svg',
  'deepseek.svg',
  'fortran.svg',
  'gemini_image_gen.svg',
  'go.svg',
  'google-palm.svg',
  'google-search.svg',
  'google.svg',
  'helicone.svg',
  'huggingface.svg',
  'langfuse-icon-monochrome.svg',
  'logo.svg',
  'nodedotjs.svg',
  'openai.svg',
  'php.svg',
  'python.svg',
  'qwen.svg',
  'r.svg',
  'rust.svg',
  'stability-ai.svg',
  'tavily.svg',
  'tsnode.svg',
];

function decode(dataUri: string): string {
  const prefix = 'data:image/svg+xml;base64,';
  return dataUri.startsWith(prefix)
    ? Buffer.from(dataUri.slice(prefix.length), 'base64').toString('utf-8')
    : `NOT BASE64: ${dataUri}`;
}

describe('MCP icon round trip: DOMPurify on the real asset SVGs', () => {
  test('each listed asset SVG sanitizes to the recorded output', () => {
    const out = ASSET_SVGS.map((name) => {
      /* A Windows checkout's CRLF line endings are read as LF. */
      const svg = fs.readFileSync(path.join(ASSETS, name), 'utf8').replace(/\r\n/g, '\n');
      const uri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf-8').toString('base64')}`;
      return `## ${name}\n${decode(sanitizeMcpIconPath(uri))}\n`;
    }).join('');
    if (process.env.UPDATE_ROUNDTRIP === '1') {
      fs.mkdirSync(path.dirname(EXPECTED), { recursive: true });
      fs.writeFileSync(EXPECTED, out);
      return;
    }
    expect(out).toBe(fs.readFileSync(EXPECTED, 'utf8'));
  });
});
