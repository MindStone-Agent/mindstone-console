import { dirname, join } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import {
  withEditedCode,
  findSourceHosts,
  findPreviewHosts,
  previewBundlerHost,
  DEFAULT_BUNDLER_URLS,
} from '../bundler';

describe('previewBundlerHost', () => {
  it("names Sandpack's own hosts when the install sets no bundler URL", () => {
    expect(previewBundlerHost('react-ts', {})).toBe('2-19-8-sandpack.codesandbox.io');
    expect(previewBundlerHost('static', {})).toBe('preview.sandpack-static-server.codesandbox.io');
    expect(previewBundlerHost('react-ts', undefined)).toBe('2-19-8-sandpack.codesandbox.io');
  });

  it("names the install's own bundler host when SANDPACK_BUNDLER_URL is set", () => {
    const config = { bundlerURL: 'https://bundler.example.org:8443/sandpack/' };
    expect(previewBundlerHost('react-ts', config)).toBe('bundler.example.org:8443');
  });

  it('names the static bundler for the static template, and only for it', () => {
    const config = {
      bundlerURL: 'https://bundler.example.org',
      staticBundlerURL: 'https://static.example.org',
    };
    expect(previewBundlerHost('static', config)).toBe('static.example.org');
    expect(previewBundlerHost('react-ts', config)).toBe('bundler.example.org');
    expect(previewBundlerHost('static', { bundlerURL: 'https://bundler.example.org' })).toBe(
      'preview.sandpack-static-server.codesandbox.io',
    );
  });

  it('matches the sandpack-client version installed, which builds the default host from it', () => {
    const dist = dirname(require.resolve('@codesandbox/sandpack-client'));
    const manifest = readFileSync(join(dist, '..', 'package.json'), 'utf8');
    const { version } = JSON.parse(manifest) as { version: string };
    expect(DEFAULT_BUNDLER_URLS.runtime).toBe(
      `https://${version.replace(/\./g, '-')}-sandpack.codesandbox.io/`,
    );
    const builtSources = readdirSync(dist)
      .filter((name) => name.endsWith('.js'))
      .map((name) => readFileSync(join(dist, name), 'utf8'))
      .join('\n');
    expect(builtSources).toContain(`"${DEFAULT_BUNDLER_URLS.static}"`);
  });
});

describe('findSourceHosts', () => {
  it('reads hosts only, never a path, query or credentials', () => {
    const source =
      '<img src="https://cdn.example.org/a/b.png?token=secret#x">\n' +
      "fetch('https://user:pw@api.example.net:8443/v1/data?q=1')";
    expect(findSourceHosts([source])).toEqual(['cdn.example.org', 'api.example.net:8443']);
  });

  it('gives a non-ASCII host in its punycode form', () => {
    expect(findSourceHosts(['<link href="https://bücher.example/style.css">'])).toEqual([
      'xn--bcher-kva.example',
    ]);
  });

  it('reads addresses with escaped slashes, in any case, once each', () => {
    const source =
      '"https:\\/\\/escaped.example.com\\/x.js" HTTP://Upper.Example.COM/y https://cdn.example.org https://cdn.example.org/again';
    expect(findSourceHosts([source])).toEqual([
      'escaped.example.com',
      'upper.example.com',
      'cdn.example.org',
    ]);
  });

  it('skips what is not an http(s) address', () => {
    const source =
      'ftp://files.example.com data:text/plain,hi javascript:alert(1) // a comment //nohost.example';
    expect(findSourceHosts([source, undefined, ''])).toEqual([]);
  });
});

describe('findPreviewHosts', () => {
  it('reads the artifact files and what Sandpack injects into every preview', () => {
    const hosts = findPreviewHosts(
      { 'index.html': '<script src="https://cdn.example.org/lib.js"></script>' },
      'static',
      {},
    );
    expect(hosts).toContain('cdn.example.org');
    expect(hosts).toContain('cdn.tailwindcss.com');
  });

  it("reads the edited code in place of the artifact's own", () => {
    const files = withEditedCode(
      { 'index.html': '<img src="https://before.example.org/a.png">' },
      'index.html',
      '<img src="https://after.example.org/a.png">',
    );
    const hosts = findPreviewHosts(files, 'static', {});
    expect(hosts).toContain('after.example.org');
    expect(hosts).not.toContain('before.example.org');
  });
});
