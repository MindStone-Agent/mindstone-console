/**
 * Round-trip row for the server-side SVG sanitizer (DOMPurify under jsdom): every
 * real SVG in client/public/assets goes through `sanitizeMcpIconPath` as a data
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

function decode(dataUri: string): string {
  const prefix = 'data:image/svg+xml;base64,';
  return dataUri.startsWith(prefix)
    ? Buffer.from(dataUri.slice(prefix.length), 'base64').toString('utf-8')
    : `NOT BASE64: ${dataUri}`;
}

describe('MCP icon round trip: DOMPurify on the real asset SVGs', () => {
  test('every asset SVG sanitizes to the recorded output', () => {
    const names = fs
      .readdirSync(ASSETS)
      .filter((name) => name.endsWith('.svg'))
      .sort();
    expect(names.length).toBeGreaterThanOrEqual(20);
    const out = names
      .map((name) => {
        /* A Windows checkout's CRLF line endings are read as LF. */
        const svg = fs.readFileSync(path.join(ASSETS, name), 'utf8').replace(/\r\n/g, '\n');
        const uri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf-8').toString('base64')}`;
        return `## ${name}\n${decode(sanitizeMcpIconPath(uri))}\n`;
      })
      .join('');
    if (process.env.UPDATE_ROUNDTRIP === '1') {
      fs.mkdirSync(path.dirname(EXPECTED), { recursive: true });
      fs.writeFileSync(EXPECTED, out);
      return;
    }
    expect(out).toBe(fs.readFileSync(EXPECTED, 'utf8'));
  });
});
