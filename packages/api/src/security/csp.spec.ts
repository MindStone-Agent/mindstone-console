import type { CspOptions } from './csp';
import {
  issueCsp,
  applyCspNonce,
  createCspPolicy,
  shellCacheHeaders,
  buildCspDirectives,
  configuredIconUrls,
  serializeCspDirectives,
} from './csp';

function headerFor(env: NodeJS.ProcessEnv, options?: CspOptions): string {
  const policy = createCspPolicy({ CSP_ENABLED: 'true', ...env }, options);
  if (!policy) {
    throw new Error('expected a policy');
  }
  return issueCsp(policy).headerValue;
}

describe('createCspPolicy', () => {
  it('stays off unless explicitly enabled', () => {
    expect(createCspPolicy({})).toBeNull();
    expect(createCspPolicy({ CSP_ENABLED: 'false' })).toBeNull();
  });

  it('defaults to report-only and switches to enforcing on request', () => {
    expect(createCspPolicy({ CSP_ENABLED: 'true' })?.headerName).toBe(
      'Content-Security-Policy-Report-Only',
    );
    expect(createCspPolicy({ CSP_ENABLED: 'true', CSP_REPORT_ONLY: 'false' })?.headerName).toBe(
      'Content-Security-Policy',
    );
  });

  it('only enforces on a recognized false value, never on a typo', () => {
    for (const value of ['1', 'yes', 'on', 'treu', 'report-only', 'maybe']) {
      expect(createCspPolicy({ CSP_ENABLED: 'true', CSP_REPORT_ONLY: value })?.headerName).toBe(
        'Content-Security-Policy-Report-Only',
      );
    }

    for (const value of ['false', 'off', '0', 'no']) {
      expect(createCspPolicy({ CSP_ENABLED: 'true', CSP_REPORT_ONLY: value })?.headerName).toBe(
        'Content-Security-Policy',
      );
    }
  });

  it('yields to the global SECURITY_HEADERS kill switch', () => {
    expect(createCspPolicy({ CSP_ENABLED: 'true', SECURITY_HEADERS: 'false' })).toBeNull();
    expect(createCspPolicy({ CSP_ENABLED: 'true', SECURITY_HEADERS: 'off' })).toBeNull();
    expect(createCspPolicy({ CSP_ENABLED: 'true', SECURITY_HEADERS: 'true' })).not.toBeNull();
  });

  it('mints a fresh nonce per response', () => {
    const policy = createCspPolicy({ CSP_ENABLED: 'true' });
    if (!policy) {
      throw new Error('expected a policy');
    }

    const first = issueCsp(policy);
    const second = issueCsp(policy);

    expect(first.nonce).not.toBe(second.nonce);
    expect(first.headerValue).toContain(`'nonce-${first.nonce}'`);
    expect(second.headerValue).toContain(`'nonce-${second.nonce}'`);
    expect(first.headerValue).not.toContain(second.nonce);
  });
});

describe('policy directives', () => {
  it('locks down the directives that carry the XSS and clickjacking value', () => {
    const header = headerFor({});

    expect(header).toContain("'strict-dynamic'");
    expect(header).toContain("script-src-attr 'none'");
    expect(header).toContain("object-src 'none'");
    expect(header).toContain("base-uri 'self'");
    expect(header).toContain("frame-ancestors 'self'");
  });

  it('permits the runtime dependencies the app actually ships, and no data: workers', () => {
    const header = headerFor({});
    const workerSrc = header.split('; ').find((directive) => directive.startsWith('worker-src'));

    expect(header).toContain("'wasm-unsafe-eval'");
    expect(workerSrc).toBe("worker-src 'self' blob:");
  });

  it('lets a deployment that needs neither drop them', () => {
    const header = headerFor({ CSP_ALLOW_WASM: 'false', CSP_ALLOW_DATA_WORKERS: 'false' });
    const workerSrc = header.split('; ').find((directive) => directive.startsWith('worker-src'));

    expect(header).not.toContain("'wasm-unsafe-eval'");
    expect(workerSrc).toBe("worker-src 'self' blob:");
    expect(header).toContain("'strict-dynamic'");
  });

  it('adds data: workers only when an operator turns them on', () => {
    const header = headerFor({ CSP_ALLOW_DATA_WORKERS: 'true' });
    const workerSrc = header.split('; ').find((directive) => directive.startsWith('worker-src'));

    expect(workerSrc).toBe("worker-src 'self' blob: data:");
  });

  it('keeps styles on unsafe-inline with no nonce', () => {
    const header = headerFor({});
    const styleSrc = header.split('; ').find((directive) => directive.startsWith('style-src'));

    expect(styleSrc).toBe("style-src 'self' 'unsafe-inline'");
    expect(header).not.toContain('style-src-elem');
  });

  it("drops 'strict-dynamic' when script hosts are configured, since it would ignore them", () => {
    const header = headerFor({ CSP_SCRIPT_SRC_EXTRA: 'https://scripts.example.com' });

    expect(header).not.toContain("'strict-dynamic'");
    expect(header).toContain('https://scripts.example.com');
    expect(header).toMatch(
      /script-src 'nonce-[^']+' 'wasm-unsafe-eval' 'self' https:\/\/scripts\.example\.com/,
    );
  });

  it('adds deployment-specific sources without dropping the safe defaults', () => {
    const header = headerFor({
      CSP_CONNECT_SRC_EXTRA: 'https://telemetry.example.com,wss://stream.example.com',
      CSP_FRAME_SRC_EXTRA: 'https://tenant.sharepoint.com',
      CSP_REPORT_URI: 'https://reports.example.com/csp',
    });

    expect(header).toContain(
      "connect-src 'self' https: wss: https://telemetry.example.com wss://stream.example.com",
    );
    expect(header).toContain('https://tenant.sharepoint.com');
    expect(header).toContain("frame-src 'self' https: blob: data: about:");
    expect(header).toContain('report-uri https://reports.example.com/csp');
  });

  it('replaces frame-ancestors when the deployment is embedded elsewhere', () => {
    const header = headerFor({ CSP_FRAME_ANCESTORS: "'self' https://portal.example.com" });

    expect(header).toContain("frame-ancestors 'self' https://portal.example.com");
  });

  it("replaces rather than merges frame-ancestors, so 'none' is not diluted by 'self'", () => {
    const header = headerFor({ CSP_FRAME_ANCESTORS: "'none'" });

    expect(header).toContain("frame-ancestors 'none'");
    expect(header).not.toContain("frame-ancestors 'self'");
  });

  it('appends additional directives and skips malformed ones', () => {
    const header = serializeCspDirectives(
      buildCspDirectives({
        CSP_ADDITIONAL_DIRECTIVES:
          "upgrade-insecure-requests; require-trusted-types-for 'script'; 99-bogus 'self'",
      }),
    );

    expect(header).toContain('upgrade-insecure-requests');
    expect(header).toContain("require-trusted-types-for 'script'");
    expect(header).not.toContain('99-bogus');
  });
});

describe('shellCacheHeaders', () => {
  it('honors the documented overrides when CSP is off', () => {
    expect(shellCacheHeaders(false, {})).toEqual({
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    });
    expect(
      shellCacheHeaders(false, { INDEX_CACHE_CONTROL: 'public, max-age=3600' })['Cache-Control'],
    ).toBe('public, max-age=3600');
  });

  it('refuses a cacheable shell when CSP is on, so a nonce cannot be replayed', () => {
    expect(
      shellCacheHeaders(true, {
        INDEX_CACHE_CONTROL: 'public, max-age=3600',
        INDEX_EXPIRES: '900',
      }),
    ).toEqual({
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      Expires: '0',
    });
  });
});

describe('applyCspNonce', () => {
  it('stamps script tags and leaves styles alone', () => {
    const html = [
      '<style>body { margin: 0; }</style>',
      '<script>window.theme = "dark";</script>',
      '<script defer src="/assets/app.js"></script>',
    ].join('');

    expect(applyCspNonce(html, 'abc123')).toBe(
      [
        '<style>body { margin: 0; }</style>',
        '<script nonce="abc123">window.theme = "dark";</script>',
        '<script nonce="abc123" defer src="/assets/app.js"></script>',
      ].join(''),
    );
  });

  it('replaces a stale nonce rather than preserving it', () => {
    const html = '<script nonce="from-the-build">window.ok = true;</script>';

    expect(applyCspNonce(html, 'abc123')).toBe('<script nonce="abc123">window.ok = true;</script>');
    expect(applyCspNonce(html, 'abc123')).not.toContain('from-the-build');
  });

  it('stamps module preloads, which strict-dynamic does not cover', () => {
    const html = [
      '<link rel="modulepreload" crossorigin href="/assets/chunk.js">',
      '<link rel="preload" as="script" href="/assets/other.js">',
      '<link rel="stylesheet" crossorigin href="/assets/app.css">',
      '<link rel="icon" type="image/png" href="/favicon.png">',
    ].join('');

    expect(applyCspNonce(html, 'abc123')).toBe(
      [
        '<link nonce="abc123" rel="modulepreload" crossorigin href="/assets/chunk.js">',
        '<link nonce="abc123" rel="preload" as="script" href="/assets/other.js">',
        '<link rel="stylesheet" crossorigin href="/assets/app.css">',
        '<link rel="icon" type="image/png" href="/favicon.png">',
      ].join(''),
    );
  });

  it('returns the html untouched without a nonce', () => {
    const html = '<script src="/app.js"></script>';
    expect(applyCspNonce(html, '')).toBe(html);
  });
});

const INSTALL_ORIGIN = 'https://console.example.org';

function imgSources(header: string): string[] {
  const directive = header.split('; ').find((part) => part.startsWith('img-src '));
  return directive ? directive.split(' ').slice(1) : [];
}

/**
 * Whether a browser would load `url` as an image under the header's `img-src`, for the source
 * expressions this policy uses: 'self', scheme sources, and host sources with an optional
 * `*.` wildcard and port (CSP Level 3, section 6.7.2).
 */
function allowsImage(header: string, url: string): boolean {
  const target = new URL(url, INSTALL_ORIGIN);
  return imgSources(header).some((source) => {
    if (source === "'self'") {
      return /^https?:$/.test(target.protocol) && target.origin === INSTALL_ORIGIN;
    }
    if (/^[a-z][a-z0-9+.-]*:$/i.test(source)) {
      return target.protocol === source.toLowerCase();
    }
    const match = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*\.)?([^/:]+)(?::(\d+|\*))?$/i.exec(source);
    if (!match) {
      return false;
    }
    const [, scheme, wildcard, host, port] = match;
    if (scheme && `${scheme.toLowerCase()}:` !== target.protocol) {
      return false;
    }
    const hostMatches = wildcard
      ? target.hostname.endsWith(`.${host.toLowerCase()}`)
      : target.hostname === host.toLowerCase();
    const portMatches = port === '*' || (port ?? '') === target.port;
    return hostMatches && portMatches;
  });
}

describe('img-src', () => {
  it('matches the matcher against a known header, so the surface tests below can fail', () => {
    const header = "img-src 'self' data: https://a.example.com *.b.example.com";
    expect(allowsImage(header, '/images/x.png')).toBe(true);
    expect(allowsImage(header, 'data:image/png;base64,AA==')).toBe(true);
    expect(allowsImage(header, 'https://a.example.com/x.png')).toBe(true);
    expect(allowsImage(header, 'https://c.b.example.com/x.png')).toBe(true);
    expect(allowsImage(header, 'https://evil.example.com/x.png')).toBe(false);
    expect(allowsImage(header, 'http://a.example.com/x.png')).toBe(false);
    expect(allowsImage(header, 'blob:https://console.example.org/1')).toBe(false);
  });

  it('does not allow images from any https host by default', () => {
    const header = headerFor({});

    expect(imgSources(header)).toEqual(["'self'", 'data:', 'blob:']);
    expect(allowsImage(header, 'https://example.com/pixel.png?q=1')).toBe(false);
  });

  it('still allows the images the install serves, and data: and blob: images', () => {
    const header = headerFor({});

    expect(allowsImage(header, '/images/user/avatar.png')).toBe(true);
    expect(allowsImage(header, `${INSTALL_ORIGIN}/api/files/code/download/a/chart.png`)).toBe(true);
    expect(allowsImage(header, 'data:image/png;base64,AA==')).toBe(true);
    expect(allowsImage(header, `blob:${INSTALL_ORIGIN}/0b6e`)).toBe(true);
  });

  it('adds the hosts in CSP_IMG_SRC_EXTRA and no others', () => {
    const header = headerFor({ CSP_IMG_SRC_EXTRA: 'https://cdn.example.com *.media.example.net' });

    expect(allowsImage(header, 'https://cdn.example.com/a.png')).toBe(true);
    expect(allowsImage(header, 'https://eu.media.example.net/a.png')).toBe(true);
    expect(allowsImage(header, 'https://example.com/a.png')).toBe(false);
  });

  it('allows a Google sign-in avatar while Google sign-in is configured', () => {
    const avatar = 'https://lh3.googleusercontent.com/a/ACg8ocK=s96-c';

    expect(allowsImage(headerFor({ GOOGLE_CLIENT_ID: 'id' }), avatar)).toBe(true);
    expect(allowsImage(headerFor({}), avatar)).toBe(false);
  });

  it('allows a GitHub sign-in avatar while GitHub sign-in is configured', () => {
    const avatar = 'https://avatars.githubusercontent.com/u/1?v=4';

    expect(allowsImage(headerFor({ GITHUB_CLIENT_ID: 'id' }), avatar)).toBe(true);
    expect(allowsImage(headerFor({}), avatar)).toBe(false);
  });

  it('allows a Discord sign-in avatar while Discord sign-in is configured', () => {
    const avatar = 'https://cdn.discordapp.com/avatars/80351110224678912/a_1269e74af4df.gif';

    expect(allowsImage(headerFor({ DISCORD_CLIENT_ID: 'id' }), avatar)).toBe(true);
    expect(allowsImage(headerFor({}), avatar)).toBe(false);
  });

  it('allows the brand logo, dark logo and favicon hosts the deployment sets', () => {
    const header = headerFor({
      BRAND_LOGO_URL: 'https://brand.example.com/logo.svg',
      BRAND_LOGO_URL_DARK: 'https://brand-dark.example.com/logo.svg',
      BRAND_FAVICON_URL: 'https://icons.example.com/favicon.ico',
    });

    expect(allowsImage(header, 'https://brand.example.com/logo.svg')).toBe(true);
    expect(allowsImage(header, 'https://brand-dark.example.com/logo.svg')).toBe(true);
    expect(allowsImage(header, 'https://icons.example.com/favicon.ico')).toBe(true);
  });

  it('allows the OpenID and SAML sign-in button icons the deployment sets', () => {
    const header = headerFor({
      OPENID_IMAGE_URL: 'https://login.example.com/openid.png',
      SAML_IMAGE_URL: 'https://idp.example.com:8443/saml.png',
    });

    expect(allowsImage(header, 'https://login.example.com/openid.png')).toBe(true);
    expect(allowsImage(header, 'https://idp.example.com:8443/saml.png')).toBe(true);
    expect(allowsImage(header, 'https://idp.example.com/saml.png')).toBe(false);
  });

  it('allows the endpoint, model spec and MCP server icons the app config names', () => {
    const imageUrls = configuredIconUrls({
      endpoints: { custom: [{ iconURL: 'https://endpoint-icons.example.com/e.png' }] },
      modelSpecs: { list: [{ iconURL: 'https://spec-icons.example.com/s.svg' }] },
      mcpConfig: { tools: { iconPath: 'https://mcp-icons.example.com/m.png' } },
    });
    const header = headerFor({}, { imageUrls });

    expect(allowsImage(header, 'https://endpoint-icons.example.com/e.png')).toBe(true);
    expect(allowsImage(header, 'https://spec-icons.example.com/s.svg')).toBe(true);
    expect(allowsImage(header, 'https://mcp-icons.example.com/m.png')).toBe(true);
  });

  it('allows web search favicons while the interface leaves web search on', () => {
    const favicon = 'https://www.google.com/s2/favicons?domain=news.example&sz=32';

    expect(
      allowsImage(
        headerFor({}, { imageUrls: configuredIconUrls({ interfaceConfig: {} }) }),
        favicon,
      ),
    ).toBe(true);
    expect(
      allowsImage(
        headerFor({}, { imageUrls: configuredIconUrls({ interfaceConfig: { webSearch: false } }) }),
        favicon,
      ),
    ).toBe(false);
  });

  it('never allows web search thumbnails, which come from any site', () => {
    const header = headerFor({}, { imageUrls: configuredIconUrls({ interfaceConfig: {} }) });

    expect(allowsImage(header, 'https://cdn.news.example/story/thumb.jpg')).toBe(false);
  });

  it('adds nothing for icon values that are not https URLs', () => {
    const imageUrls = configuredIconUrls({
      endpoints: { custom: [{ iconURL: '/assets/local.png' }, { iconURL: 'openAI' }, {}] },
      modelSpecs: { list: [{ iconURL: 'http://plain.example.com/s.png' }] },
      mcpConfig: { tools: { iconPath: 'data:image/png;base64,AA==' } },
      interfaceConfig: { webSearch: false },
    });
    const header = headerFor({ BRAND_LOGO_URL: '/brand/logo.svg', OPENID_IMAGE_URL: 'not a url' });

    expect(imgSources(headerFor({}, { imageUrls }))).toEqual(["'self'", 'data:', 'blob:']);
    expect(imgSources(header)).toEqual(["'self'", 'data:', 'blob:']);
  });

  it('reads no icons from a missing config', () => {
    expect(configuredIconUrls(undefined)).toEqual([]);
    expect(configuredIconUrls({ mcpConfig: null, interfaceConfig: { webSearch: false } })).toEqual(
      [],
    );
  });
});
