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

  it('reads IPv4 and IPv6 hosts', () => {
    expect(
      findSourceHosts([
        '<img src="http://10.1.2.3:8080/x.png">',
        'fetch("http://[2001:db8::1]/y")',
      ]),
    ).toEqual(['10.1.2.3:8080', '[2001:db8::1]']);
  });

  it('ends a host at a brace', () => {
    expect(findSourceHosts(['{https://brace.example}', '${//template.example}'])).toEqual([
      'brace.example',
      'template.example',
    ]);
  });

  it('reads a scheme with no slash wherever it is written, as the URL parser would', () => {
    /* Not an address here, but read as one. The card's note says the list may name sites that
     * aren't contacted; text that loads nothing where it is written can still be listed. */
    expect(findSourceHosts(['const options = {http:1}'])).toEqual(['0.0.0.1']);
  });

  it('skips what names no other host', () => {
    const source =
      'ftp://files.example.com data:text/plain,hi javascript:alert(1) // a comment a//b file:///etc/hosts';
    expect(findSourceHosts([source, undefined, ''])).toEqual([]);
  });

  it.each([
    [
      'a protocol-relative address in an attribute',
      '<img src="//relative.example/a.png?d=1">',
      'relative.example',
    ],
    [
      'an unquoted protocol-relative address',
      '<img src=//unquoted.example/b.png>',
      'unquoted.example',
    ],
    ['a protocol-relative url()', 'body { background: url(//css.example/c.png) }', 'css.example'],
    [
      'a protocol-relative markdown image',
      '![chart](//markdown.example/d.png)',
      'markdown.example',
    ],
    [
      'a protocol-relative address written with backslashes',
      '<img src="\\\\bs-relative.example\\x.png">',
      'bs-relative.example',
    ],
    [
      'a protocol-relative address with its slashes escaped',
      '"\\/\\/escaped-relative.example\\/g.js"',
      'escaped-relative.example',
    ],
    [
      'https: with backslashes',
      '<img src="https:\\\\backslash.example/e.png">',
      'backslash.example',
    ],
    ['http: with one slash', '<img src="http:/oneslash.example/f.png">', 'oneslash.example'],
    ['http: with no slash', '<img src="http:noslash.example/f.png">', 'noslash.example'],
    ['a wss: address', "new WebSocket('wss://socket.example/s')", 'socket.example'],
    ['a ws: address', "new WebSocket('ws://plain-socket.example/s')", 'plain-socket.example'],
    ['three slashes', '<img src="///triple.example/p.png">', 'triple.example'],
    [
      'https: with three slashes',
      '<img src="https:///triple-scheme.example/p.png">',
      'triple-scheme.example',
    ],
    [
      'wss: with three slashes',
      "new WebSocket('wss:///triple-socket.example/s')",
      'triple-socket.example',
    ],
    [
      'a markdown reference definition with no space after its colon',
      '![x][r]\n\n[r]://reference.example/p.png',
      'reference.example',
    ],
  ])('reads %s, which a browser loads from that host', (_form, source, host) => {
    expect(findSourceHosts([source])).toEqual([host]);
  });

  it('reads https:host and https:/host as a frame with a data: address does', () => {
    const source =
      '<iframe src="data:text/html,<img src=https:frame.example/a.png><img src=https:/frame-one.example/b.png>"></iframe>';
    const hosts = findSourceHosts([source]);
    expect(hosts).toContain('frame.example');
    expect(hosts).toContain('frame-one.example');
  });

  it.each([
    ['a brace', "new WebSocket('wss://a{b@brace-user.example/s')", 'brace-user.example'],
    [
      'a closing brace',
      "new WebSocket('wss://a}b@close-brace-user.example')",
      'close-brace-user.example',
    ],
    ['a parenthesis', "new WebSocket('wss://a(b@paren-user.example/s')", 'paren-user.example'],
    [
      'a less-than sign',
      '<img src="https://a<b@less-than-user.example/p.png">',
      'less-than-user.example',
    ],
  ])(
    'names only the host after a user name holding %s, never the text before the @',
    (_char, source, host) => {
      expect(findSourceHosts([source])).toEqual([host]);
    },
  );

  it('names no host it cannot tell from a user name', () => {
    const hosts = findSourceHosts(["go('https://quoted.example')@after.example/z"]);
    expect(hosts).not.toContain('after.example');
    expect(hosts.some((host) => host.includes("'") || host.includes(')'))).toBe(false);
  });

  it.each([
    ['a space', "new WebSocket('wss://shown.example @real.example/s')"],
    ['a tab', '<img src="https://shown.example\t@real.example/p.png">'],
    ['a line break', '<img src="https://shown.example\n@real.example/p.png">'],
    ['a line break inside the host', '<img src="https://sho\nwn.example/p.png">'],
    ['an HTML entity', '<img src="https://real.example&num;@shown.example/p.png">'],
    ['a numeric HTML entity', '<img src="https://shown.example&#64;real.example/p.png">'],
    ['a JS hex escape', "new WebSocket('wss://shown.example\\x40real.example/s')"],
    ['a JS unicode escape', "new WebSocket('wss://shown.example\\u0040real.example/s')"],
    ['a CSS escape', 'body { background: url("https://shown.example\\40 real.example/p.png") }'],
    ['a markdown escape', '![x](https://shown.example\\@real.example/p.png)'],
    ['a JS escape of a letter', "new WebSocket('wss://shown.example\\q@real.example/s')"],
  ])(
    'names no host when %s can change the address before the URL parser reads it',
    (_what, source) => {
      expect(findSourceHosts([source])).toEqual([]);
    },
  );

  it('names no host past a > that could end the address before a user name', () => {
    const hosts = findSourceHosts(['<img src=https://gt.example>@after-gt.example/z']);
    expect(hosts).not.toContain('after-gt.example');
  });

  it('reads the host after the last @ of a user name, not the first', () => {
    expect(findSourceHosts(["new WebSocket('wss://a{b@c{d@last-at.example/s')"])).toEqual([
      'last-at.example',
    ]);
  });

  it('skips // after any scheme, whatever characters end its name', () => {
    expect(findSourceHosts(['a-://dash.example b.://dot.example c+://plus.example'])).toEqual([]);
  });

  it('reads the host after a user name that holds a character ending a host', () => {
    const hosts = findSourceHosts([
      "new WebSocket('wss://a{b@userinfo-socket.example/s')",
      '<img src="https://a<b@userinfo-img.example/p.png">',
    ]);
    expect(hosts).toContain('userinfo-socket.example');
    expect(hosts).toContain('userinfo-img.example');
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
