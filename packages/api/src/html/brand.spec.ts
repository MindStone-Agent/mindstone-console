import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  injectAppTitle,
  dropMissingBrandAssets,
  createBrandAssetFilter,
  createStaticAssetCheck,
} from './brand';

const SHELL =
  '<!doctype html><html><head><title>MindStone Console</title></head><body></body></html>';

describe('injectAppTitle', () => {
  it('serves the deployment title in the shell', () => {
    expect(injectAppTitle(SHELL, 'Example Co')).toContain('<title>Example Co</title>');
    expect(injectAppTitle(SHELL, 'Example Co')).not.toContain('MindStone Console');
  });

  it('escapes the title as text', () => {
    expect(injectAppTitle(SHELL, 'A & B <script>')).toContain(
      '<title>A &amp; B &lt;script&gt;</title>',
    );
  });

  it('leaves the built title when none is configured', () => {
    expect(injectAppTitle(SHELL, undefined)).toBe(SHELL);
    expect(injectAppTitle(SHELL, '  ')).toBe(SHELL);
  });

  it('treats replacement patterns in the title literally', () => {
    expect(injectAppTitle(SHELL, '$& $1')).toContain('<title>$&amp; $1</title>');
  });
});

describe('brand assets on this server', () => {
  /** The served root sits inside `parent`, beside a file it must not reach. */
  let parent: string;
  let root: string;
  beforeAll(() => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), 'brand-assets-'));
    root = path.join(parent, 'public');
    fs.mkdirSync(path.join(root, 'assets', 'acme'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'acme', 'logo.svg'), '<svg/>');
    fs.writeFileSync(path.join(parent, 'outside.txt'), 'not served');
  });
  afterAll(() => fs.rmSync(parent, { recursive: true, force: true }));

  it('finds a file a static root serves, and nothing outside the roots', () => {
    const exists = createStaticAssetCheck([root]);
    expect(exists('/assets/acme/logo.svg')).toBe(true);
    expect(exists('/assets/acme/logo.svg?v=2')).toBe(true);
    expect(exists('/assets/acme/favicon.png')).toBe(false);
    expect(exists('/assets/acme')).toBe(false);
    expect(exists('/../../etc/passwd')).toBe(false);
    expect(exists('/assets/%2e%2e/%2e%2e/etc/passwd')).toBe(false);
    // An encoded slash survives URL parsing and decodes to "../": only the root guard stops it.
    expect(exists('/..%2foutside.txt')).toBe(false);
    expect(exists('/assets/..%2f..%2f..%2foutside.txt')).toBe(false);
  });

  it('drops a missing same-origin logo or favicon and keeps https URLs', () => {
    const missing: string[] = [];
    const result = dropMissingBrandAssets(
      {
        logoUrl: '/assets/acme/logo.svg',
        logoUrlDark: 'https://cdn.example.test/dark.svg',
        faviconUrl: '/assets/acme/favicon.png',
      },
      createStaticAssetCheck([root]),
      (field) => missing.push(field),
    );
    expect(result).toEqual({
      logoUrl: '/assets/acme/logo.svg',
      logoUrlDark: 'https://cdn.example.test/dark.svg',
    });
    expect(missing).toEqual(['faviconUrl']);
  });

  it('looks each path up once, not on every config request', () => {
    const stat = jest.spyOn(fs, 'statSync');
    const filter = createBrandAssetFilter({ roots: [root], warn: jest.fn() });
    const brand = { logoUrl: '/assets/acme/logo.svg', faviconUrl: '/assets/acme/gone.png' };
    filter(brand);
    const firstCalls = stat.mock.calls.length;
    filter(brand);
    filter(brand);
    expect(stat.mock.calls.length).toBe(firstCalls);
    stat.mockRestore();
  });

  it('reports each missing image once per process', () => {
    const warn = jest.fn();
    const filter = createBrandAssetFilter({ roots: [root], warn });
    const brand = { logoUrl: '/assets/acme/logo.svg', faviconUrl: '/assets/acme/gone.png' };
    expect(filter(brand)).toEqual({ logoUrl: '/assets/acme/logo.svg' });
    expect(filter(brand)).toEqual({ logoUrl: '/assets/acme/logo.svg' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('/assets/acme/gone.png'));
  });
});
