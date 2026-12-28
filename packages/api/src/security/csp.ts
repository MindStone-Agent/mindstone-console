import { randomBytes } from 'crypto';
import { logger } from '@librechat/data-schemas';
import { parseEnvSwitch } from './env';
import { isEnabled } from '../utils';

/** Split point for the per-request nonce. Randomized so no env value can collide. */
const NONCE_SLOT = `__csp_nonce_${randomBytes(8).toString('hex')}__`;

const DIRECTIVE_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;
/** `<link>` is in here because module preloads are fetched under `script-src`. */
const NONCEABLE_TAG_PATTERN = /<(script|link)\b([^>]*)>/gi;
const NONCE_ATTRIBUTE_PATTERN = /\snonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const REL_PATTERN = /\srel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const AS_SCRIPT_PATTERN = /\sas\s*=\s*(?:"script"|'script'|script\b)/i;

type CspDirective = [string, string[]];

/** Precomputed once at startup; only the nonce varies per response. */
export interface CspPolicy {
  headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only';
  prefix: string;
  suffix: string;
}

export interface CspResponse {
  headerName: CspPolicy['headerName'];
  headerValue: string;
  nonce: string;
}

const SOURCE_EXTRA_ENV: Record<string, string> = {
  'default-src': 'CSP_DEFAULT_SRC_EXTRA',
  'script-src': 'CSP_SCRIPT_SRC_EXTRA',
  'style-src': 'CSP_STYLE_SRC_EXTRA',
  'img-src': 'CSP_IMG_SRC_EXTRA',
  'font-src': 'CSP_FONT_SRC_EXTRA',
  'connect-src': 'CSP_CONNECT_SRC_EXTRA',
  'media-src': 'CSP_MEDIA_SRC_EXTRA',
  'frame-src': 'CSP_FRAME_SRC_EXTRA',
  'worker-src': 'CSP_WORKER_SRC_EXTRA',
  'form-action': 'CSP_FORM_ACTION_EXTRA',
};

/**
 * `img-src` does not allow every `https:` host. The Console loads an image from another host
 * without a click only where the deployment itself chose that host, listed here; an image a chat
 * reply points at elsewhere is opened in a new tab when the user clicks it, which `img-src` does
 * not govern.
 *
 * Google, GitHub and Discord sign-ins store the account picture's URL as the user's avatar when
 * files are stored locally (`api/strategies/process.js`), so each host is allowed while that
 * sign-in is configured. Facebook requests no picture, and OpenID and SAML pictures are saved
 * through the file strategy and served by the install.
 */
const SIGN_IN_AVATAR_HOSTS: ReadonlyArray<readonly [envName: string, source: string]> = [
  ['GOOGLE_CLIENT_ID', 'https://lh3.googleusercontent.com'],
  ['GITHUB_CLIENT_ID', 'https://avatars.githubusercontent.com'],
  ['DISCORD_CLIENT_ID', 'https://cdn.discordapp.com'],
];

/** Images an operator gives by URL: the brand logo and favicon, and the OpenID and SAML button icons. */
const IMAGE_URL_ENV = [
  'BRAND_LOGO_URL',
  'BRAND_LOGO_URL_DARK',
  'BRAND_FAVICON_URL',
  'OPENID_IMAGE_URL',
  'SAML_IMAGE_URL',
];

/**
 * Web search shows each result's favicon from Google's favicon service
 * (`client/src/components/Web/SourceHovercard.tsx`). Result thumbnails come from whatever site the
 * result names, so no host can be listed for them: an enforcing policy blocks them unless the
 * operator adds hosts with `CSP_IMG_SRC_EXTRA`.
 */
export const WEB_SEARCH_FAVICON_URL = 'https://www.google.com/s2/favicons';

/** The parts of the app config that name an icon by URL, or turn web search off. */
export interface ConfiguredIconSources {
  endpoints?: { custom?: ReadonlyArray<{ iconURL?: string }> };
  modelSpecs?: { list?: ReadonlyArray<{ iconURL?: string }> };
  mcpConfig?: Readonly<Record<string, { iconPath?: string }>> | null;
  interfaceConfig?: { webSearch?: boolean } | null;
}

/**
 * Endpoint, model spec and MCP server icons the app config names, and the web search favicon
 * service unless the interface turns web search off, for `createCspPolicy`.
 */
export function configuredIconUrls(config: ConfiguredIconSources | null | undefined): string[] {
  const webSearchOn = config != null && config.interfaceConfig?.webSearch !== false;
  const urls: Array<string | undefined> = [
    ...(config?.endpoints?.custom ?? []).map((endpoint) => endpoint.iconURL),
    ...(config?.modelSpecs?.list ?? []).map((spec) => spec.iconURL),
    ...Object.values(config?.mcpConfig ?? {}).map((server) => server.iconPath),
    ...(webSearchOn ? [WEB_SEARCH_FAVICON_URL] : []),
  ];
  return urls.filter((url): url is string => typeof url === 'string' && url.length > 0);
}

/** The origin of an https URL; anything else (a path, a data URI, an endpoint name) gives nothing. */
function httpsOrigin(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function imageSources(env: NodeJS.ProcessEnv, imageUrls: readonly string[]): string[] {
  const avatarHosts = SIGN_IN_AVATAR_HOSTS.filter(([envName]) => env[envName]?.trim()).map(
    ([, source]) => source,
  );
  const configured = [...IMAGE_URL_ENV.map((name) => env[name]), ...imageUrls]
    .map(httpsOrigin)
    .filter((origin): origin is string => origin != null);
  return [...avatarHosts, ...configured];
}

function splitSourceList(value: string | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(/[,\s]+/)
    .map((source) => source.trim())
    .filter(Boolean);
}

/**
 * Only an explicitly recognized false value enforces. A typo or an unrecognized
 * truthy spelling stays report-only, so a config slip cannot turn a rollout into
 * a blocked SPA.
 */
function isReportOnly(env: NodeJS.ProcessEnv): boolean {
  return parseEnvSwitch('CSP_REPORT_ONLY', env.CSP_REPORT_ONLY, true);
}

/**
 * `'strict-dynamic'` makes browsers ignore every host source in `script-src`, so it
 * cannot coexist with operator-supplied script hosts. When extras are configured we
 * drop it and let the (now honored) `'self'` plus those hosts govern script loading.
 */
function scriptSources(scriptExtras: string[], allowWasm: boolean): string[] {
  /* 'wasm-unsafe-eval' permits WebAssembly compilation without permitting eval();
   * the HEIC upload path (client/src/utils/heicConverter.ts -> heic-to) needs it. */
  const wasm = allowWasm ? ["'wasm-unsafe-eval'"] : [];
  if (scriptExtras.length === 0) {
    return [`'nonce-${NONCE_SLOT}'`, "'strict-dynamic'", ...wasm, "'self'"];
  }
  logger.info(
    "[CSP] CSP_SCRIPT_SRC_EXTRA is set; omitting 'strict-dynamic' so the configured script hosts take effect.",
  );
  return [`'nonce-${NONCE_SLOT}'`, ...wasm, "'self'"];
}

/**
 * Styles intentionally carry no nonce. A nonce in `style-src` makes browsers ignore
 * `'unsafe-inline'`, which would block every `<style>` element injected at runtime by
 * the app shell and by third-party components that cannot know our nonce.
 */
function defaultDirectives(
  scriptExtras: string[],
  frameAncestors: string[],
  allowWasm: boolean,
  allowDataWorkers: boolean,
  imageHosts: string[],
): CspDirective[] {
  return [
    ['default-src', ["'self'"]],
    ['base-uri', ["'self'"]],
    ['object-src', ["'none'"]],
    ['script-src', scriptSources(scriptExtras, allowWasm)],
    ['script-src-attr', ["'none'"]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    /* See SIGN_IN_AVATAR_HOSTS for why `https:` is not here. */
    ['img-src', ["'self'", 'data:', 'blob:', ...imageHosts]],
    ['font-src', ["'self'", 'data:']],
    ['connect-src', ["'self'", 'https:', 'wss:']],
    ['media-src', ["'self'", 'data:', 'blob:']],
    ['frame-src', ["'self'", 'https:', 'blob:', 'data:', 'about:']],
    /* The app's own workers come from `'self'` (the code editor's, from the build)
     * or `blob:` (HEIC conversion). Nothing it ships starts a worker from a `data:`
     * URL, so `data:` is only added when an operator turns `CSP_ALLOW_DATA_WORKERS` on. */
    ['worker-src', allowDataWorkers ? ["'self'", 'blob:', 'data:'] : ["'self'", 'blob:']],
    ['manifest-src', ["'self'"]],
    ['form-action', ["'self'", 'https:']],
    /* Replaced wholesale, not appended: merging would turn a deliberate
     * `'none'` into `'self' 'none'`, which browsers resolve back to `'self'`. */
    ['frame-ancestors', frameAncestors],
  ];
}

function parseAdditionalDirectives(value: string | undefined): CspDirective[] {
  if (!value) {
    return [];
  }

  const directives: CspDirective[] = [];
  for (const directive of value.split(';')) {
    const trimmed = directive.trim();
    if (!trimmed) {
      continue;
    }

    const [name, ...sources] = trimmed.split(/\s+/);
    if (!DIRECTIVE_NAME_PATTERN.test(name)) {
      logger.warn(`[CSP] Ignoring invalid directive name "${name}" in CSP_ADDITIONAL_DIRECTIVES.`);
      continue;
    }

    directives.push([name, sources]);
  }

  return directives;
}

function mergeDirectives(directives: CspDirective[]): CspDirective[] {
  const order: string[] = [];
  const merged = new Map<string, string[]>();

  for (const [name, values] of directives) {
    let current = merged.get(name);
    if (!current) {
      current = [];
      order.push(name);
      merged.set(name, current);
    }

    for (const value of values) {
      if (!current.includes(value)) {
        current.push(value);
      }
    }
  }

  return order.map((name) => [name, merged.get(name) ?? []]);
}

/** What the policy is built from besides the environment. */
export interface CspOptions {
  /** Image URLs the app config names (`configuredIconUrls`); each https origin joins `img-src`. */
  imageUrls?: readonly string[];
}

export function buildCspDirectives(
  env: NodeJS.ProcessEnv = process.env,
  options: CspOptions = {},
): CspDirective[] {
  const scriptExtras = splitSourceList(env.CSP_SCRIPT_SRC_EXTRA);
  const frameAncestors = splitSourceList(env.CSP_FRAME_ANCESTORS);
  const directives = defaultDirectives(
    scriptExtras,
    frameAncestors.length > 0 ? frameAncestors : ["'self'"],
    parseEnvSwitch('CSP_ALLOW_WASM', env.CSP_ALLOW_WASM, true),
    parseEnvSwitch('CSP_ALLOW_DATA_WORKERS', env.CSP_ALLOW_DATA_WORKERS, false),
    imageSources(env, options.imageUrls ?? []),
  );

  for (const [directive, envName] of Object.entries(SOURCE_EXTRA_ENV)) {
    const extraSources = splitSourceList(env[envName]);
    if (extraSources.length > 0) {
      directives.push([directive, extraSources]);
    }
  }

  const reportUri = env.CSP_REPORT_URI?.trim();
  if (reportUri) {
    directives.push(['report-uri', [reportUri]]);
  }

  return mergeDirectives([
    ...directives,
    ...parseAdditionalDirectives(env.CSP_ADDITIONAL_DIRECTIVES),
  ]);
}

export function serializeCspDirectives(directives: CspDirective[]): string {
  return directives
    .map(([name, values]) => (values.length > 0 ? `${name} ${values.join(' ')}` : name))
    .join('; ');
}

/**
 * Resolves the policy once at startup. Returns `null` unless `CSP_ENABLED` is set,
 * so existing deployments are unaffected until they opt in.
 */
export function createCspPolicy(
  env: NodeJS.ProcessEnv = process.env,
  options: CspOptions = {},
): CspPolicy | null {
  if (!isEnabled(env.CSP_ENABLED)) {
    return null;
  }

  /* SECURITY_HEADERS is the documented global kill switch; an operator reaching for
   * it to recover a broken shell must not be left with an enforcing policy. */
  if (!parseEnvSwitch('SECURITY_HEADERS', env.SECURITY_HEADERS, true)) {
    logger.warn('[CSP] SECURITY_HEADERS is false; CSP is disabled despite CSP_ENABLED.');
    return null;
  }

  const serialized = serializeCspDirectives(buildCspDirectives(env, options));
  const [prefix, suffix] = serialized.split(NONCE_SLOT);
  if (suffix == null) {
    logger.error(
      '[CSP] Policy has no nonce slot; refusing to send a policy the shell cannot match.',
    );
    return null;
  }

  const reportOnly = isReportOnly(env);
  logger.info(
    `[CSP] Content Security Policy enabled in ${reportOnly ? 'report-only' : 'enforcing'} mode.`,
  );

  return {
    headerName: reportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy',
    prefix,
    suffix,
  };
}

export interface ShellCacheHeaders {
  'Cache-Control': string;
  Pragma: string;
  Expires: string;
}

/**
 * Cache headers for the SPA shell. A nonce policy is only as strong as the
 * response being unique, so when CSP is on the shell is forced non-storable and a
 * cacheable `INDEX_CACHE_CONTROL` override is refused: a cached shell would pin one
 * nonce across page loads and users, which is exactly what an injected script needs.
 */
export function shellCacheHeaders(
  cspEnabled: boolean,
  env: NodeJS.ProcessEnv = process.env,
): ShellCacheHeaders {
  if (!cspEnabled) {
    return {
      'Cache-Control': env.INDEX_CACHE_CONTROL || 'no-cache, no-store, must-revalidate',
      Pragma: env.INDEX_PRAGMA || 'no-cache',
      Expires: env.INDEX_EXPIRES || '0',
    };
  }

  if (env.INDEX_CACHE_CONTROL || env.INDEX_PRAGMA || env.INDEX_EXPIRES) {
    logger.warn(
      '[CSP] Ignoring INDEX_CACHE_CONTROL/INDEX_PRAGMA/INDEX_EXPIRES for the SPA shell: a cached shell would reuse one nonce across responses.',
    );
  }

  return { 'Cache-Control': 'no-store', Pragma: 'no-cache', Expires: '0' };
}

/** Mints the per-response nonce and its header value. */
export function issueCsp(policy: CspPolicy): CspResponse {
  const nonce = randomBytes(16).toString('base64');
  return {
    headerName: policy.headerName,
    headerValue: `${policy.prefix}${nonce}${policy.suffix}`,
    nonce,
  };
}

/** `<link>` elements that the browser fetches under `script-src`. */
function isScriptPreload(attributes: string): boolean {
  const match = REL_PATTERN.exec(attributes);
  const rel = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').toLowerCase();
  if (rel === 'modulepreload') {
    return true;
  }
  return rel === 'preload' && AS_SCRIPT_PATTERN.test(attributes);
}

/**
 * Stamps the response nonce onto the shell's `<script>` elements and onto the
 * module preloads a production build emits, which are parser-inserted and so are
 * not covered by `'strict-dynamic'`. Any nonce already in the markup is replaced,
 * never kept: only the current response's nonce is authorized by the header.
 *
 * Styles are deliberately untouched; see `defaultDirectives`.
 */
export function applyCspNonce(html: string, nonce: string): string {
  if (!nonce) {
    return html;
  }

  return html.replace(NONCEABLE_TAG_PATTERN, (match, tag: string, attributes: string) => {
    const isScript = tag.toLowerCase() === 'script';
    if (!isScript && !isScriptPreload(attributes)) {
      return match;
    }

    const stripped = attributes.replace(NONCE_ATTRIBUTE_PATTERN, '');
    return `<${tag} nonce="${nonce}"${stripped}>`;
  });
}
