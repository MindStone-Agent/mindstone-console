#!/usr/bin/env node
/**
 * Mutation check for how chat replies and skills load images, how diagrams that load from other
 * hosts are refused, the default CSP's img-src, and how artifact previews wait for Run (the A
 * mutants). Each mutant breaks one rule in the real
 * code; a test named for that rule must then fail on an assertion. A mutant counts as killed only
 * when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it compiles (`tsc --noEmit` in its TypeScript workspace, `node --check` for a file in api/), so
 *   a mutant that breaks compilation is never a kill;
 * - one of its named tests fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT or SIGTERM,
 * on a thrown error, or on any other exit. The client's and api's tests load the workspace packages
 * from their dist folders: build them first (`npm run build`).
 *
 *   node scripts/image-loading-mutation.mjs               # every mutant
 *   node scripts/image-loading-mutation.mjs --only I1,C2  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const CLIENT = 'client';
const API = 'packages/api';
const SERVER = 'api';
const COMPONENT = 'client/src/components/Chat/Messages/Content/MarkdownComponents.tsx';
const MEDIA = 'client/src/utils/media.ts';
const CSP = 'packages/api/src/security/csp.ts';

const IMAGE_SPEC = 'src/components/Chat/Messages/Content/__tests__/MarkdownImage.test.tsx';
const REQUESTS_SPEC =
  'src/components/Chat/Messages/Content/__tests__/MarkdownImageRequests.test.tsx';
const MEDIA_SPEC = 'src/utils/__tests__/media.spec.ts';
const CSP_SPEC = 'src/security/csp.spec.ts';
const SERVER_CSP_SPEC = 'server/csp.spec.js';
const SOURCES = 'client/src/utils/diagram/sources.ts';
const USE_MERMAID = 'client/src/hooks/Mermaid/useMermaid.ts';
const DEBOUNCED_MERMAID = 'client/src/hooks/Mermaid/useDebouncedMermaid.ts';
const FRAME = 'client/src/utils/diagram/frame.ts';
const MERMAID_UTILS = 'client/src/utils/mermaid.ts';
const ARTIFACT_TABS = 'client/src/components/Artifacts/ArtifactTabs.tsx';
const MERMAID_VIEW = 'client/src/components/Messages/Content/Mermaid/Mermaid.tsx';
const MARKDOWN_BLOCKS = 'client/src/components/Chat/Messages/Content/MarkdownBlocks.tsx';
const SKILL_RENDERER = 'client/src/components/Skills/display/SkillMarkdownRenderer.tsx';
const SOURCES_SPEC = 'src/utils/diagram/__tests__/sources.spec.ts';
/** Small inputs a slow pattern takes about a second on, each in a file of its own (see E1, E2). */
const ESCAPE_TIMING_SPEC = 'src/utils/diagram/__tests__/escapeTiming.spec.ts';
const URL_TIMING_SPEC = 'src/utils/__tests__/mermaidUrlTiming.test.ts';
const TIMING_SPEC = 'src/utils/diagram/__tests__/timing.spec.ts';
const FRAME_READY_SPEC = 'src/utils/diagram/__tests__/frameReady.spec.ts';
const HOOK_SPEC = 'src/hooks/Mermaid/__tests__/useMermaidSources.spec.tsx';
const ARTIFACT_TABS_SPEC = 'src/components/Artifacts/__tests__/ArtifactTabs.mermaid.test.tsx';
/** Run with Playwright from the repo root (see runPlaywright); the rest run with jest. */
const BROWSER_SPEC = 'e2e/diagrams/diagrams.spec.ts';
const MERMAID_UTILS_SPEC = 'src/utils/__tests__/mermaid.test.ts';
const MERMAID_VIEW_SPEC = 'src/components/Messages/Content/Mermaid/Mermaid.test.tsx';
const SKILL_SPEC = 'src/components/Skills/display/__tests__/SkillMarkdownRenderer.spec.tsx';
const HOOK = 'useMermaid and diagrams that load from other hosts';
const FRAME_ALONE = 'the frame alone, with the text check off';
const MESSAGES = 'the diagram frame and its messages';

const SHARE_ARTIFACTS = 'client/src/components/Share/ShareArtifacts.tsx';
const USE_ARTIFACTS = 'client/src/hooks/Artifacts/useArtifacts.ts';
const SANDBOX_TABS = 'client/src/components/Artifacts/SandboxArtifactTabs.tsx';
const RUN_CARD = 'client/src/components/Artifacts/ArtifactRunCard.tsx';
const BUNDLER = 'client/src/utils/bundler.ts';
const RUN_SPEC = 'src/components/Artifacts/__tests__/ArtifactRun.test.tsx';
const PREVIEW_REQUESTS_SPEC = 'src/components/Artifacts/__tests__/ArtifactPreviewRequests.test.tsx';
const BUNDLER_SPEC = 'src/utils/__tests__/bundler.spec.ts';
const PREVIEW_REQUESTS = 'requests an artifact preview makes';

const REMOTE = 'markdown img from another host';
const INSTALL = 'markdown img from the install';
const REQUESTS = 'requests a reply with an image makes';

/** Each mutant: one exact replacement, and the tests (spec and full name) any of which must kill it. */
const MUTANTS = [
  {
    id: 'I1',
    name: 'a remote image loads eagerly instead of as a placeholder',
    workspace: CLIENT,
    file: COMPONENT,
    find: "  if (source.kind !== 'install') {",
    replace: "  if (source.kind === 'unavailable') {",
    kills: [
      [
        IMAGE_SPEC,
        `${REMOTE} renders a placeholder and no img element with that source before any click`,
      ],
      [
        REQUESTS_SPEC,
        `${REQUESTS} makes no request to the remote host before the click, and one after`,
      ],
    ],
  },
  {
    id: 'I2',
    name: 'the placeholder hides the destination host',
    workspace: CLIENT,
    file: COMPONENT,
    find: "localize('com_ui_image_open_remote', { 0: source.host })",
    replace: "localize('com_ui_image_open_remote', { 0: '' })",
    kills: [
      [
        IMAGE_SPEC,
        `${REMOTE} shows the alt text and the destination host, never the path or query`,
      ],
    ],
  },
  {
    id: 'I3',
    name: 'the placeholder shows the full address, path and query included',
    workspace: CLIENT,
    file: MEDIA,
    find: "return { kind: 'remote', href: url.href, host: url.host };",
    replace: "return { kind: 'remote', href: url.href, host: url.href };",
    kills: [
      [
        IMAGE_SPEC,
        `${REMOTE} shows the alt text and the destination host, never the path or query`,
      ],
    ],
  },
  {
    id: 'I4',
    name: 'the new tab is opened with the page as referrer',
    workspace: CLIENT,
    file: COMPONENT,
    find: '          referrerPolicy="no-referrer"\n',
    replace: '',
    kills: [
      [
        IMAGE_SPEC,
        `${REMOTE} opens the image in a new tab with no referrer and no opener when clicked`,
      ],
      [
        REQUESTS_SPEC,
        `${REQUESTS} opens that one request in a new tab, with no referrer and no opener`,
      ],
    ],
  },
  {
    id: 'I5',
    name: 'the new tab is opened with an opener',
    workspace: CLIENT,
    file: COMPONENT,
    find: '          rel="noopener noreferrer"\n',
    replace: '',
    kills: [
      [
        IMAGE_SPEC,
        `${REMOTE} opens the image in a new tab with no referrer and no opener when clicked`,
      ],
    ],
  },
  {
    id: 'I6',
    name: 'any scheme is offered as a link',
    workspace: CLIENT,
    file: MEDIA,
    find: "  if (url.protocol !== 'http:' && url.protocol !== 'https:') {\n    return UNAVAILABLE_SOURCE;\n  }\n",
    replace: '',
    kills: [[IMAGE_SPEC, `${REMOTE} never offers a javascript: address as a link`]],
  },
  {
    id: 'I7',
    name: 'a blob: from another origin is loaded',
    workspace: CLIENT,
    file: MEDIA,
    find: 'return url.origin === pageOrigin ? INSTALL_SOURCE : UNAVAILABLE_SOURCE;',
    replace: 'return INSTALL_SOURCE;',
    kills: [
      [
        IMAGE_SPEC,
        `${INSTALL} does not load a blob: image from another origin, or offer it as a link`,
      ],
    ],
  },
  {
    id: 'I8',
    name: "a turn's attachment stored on another host becomes a placeholder",
    workspace: CLIENT,
    file: COMPONENT,
    find: 'attachment != null && resolved ? INSTALL_SOURCE : classifyImageSource(resolved, baseURL)',
    replace: 'classifyImageSource(resolved, baseURL)',
    kills: [
      [IMAGE_SPEC, `${INSTALL} loads a turn's attachment directly, wherever its file is stored`],
    ],
  },
  {
    id: 'I9',
    name: 'a data: image becomes a placeholder',
    workspace: CLIENT,
    file: MEDIA,
    find: "  if (url.protocol === 'data:') {\n    return INSTALL_SOURCE;\n  }\n",
    replace: '',
    kills: [[IMAGE_SPEC, `${INSTALL} loads a data: image directly`]],
  },
  {
    id: 'I10',
    name: "the API base's origin is not treated as the install",
    workspace: CLIENT,
    file: MEDIA,
    find: ' || url.origin === originOf(`${baseUrl}/`, pageUrl)',
    replace: '',
    kills: [
      [IMAGE_SPEC, 'markdown img still prefixes the API base onto a bare /images/ path'],
      [MEDIA_SPEC, 'classifyImageSource treats the API base origin as the install too'],
    ],
  },
  {
    id: 'C1',
    name: 'https: back in the default img-src',
    workspace: API,
    file: CSP,
    find: "['img-src', [\"'self'\", 'data:', 'blob:', ...imageHosts]]",
    replace: "['img-src', [\"'self'\", 'data:', 'blob:', 'https:', ...imageHosts]]",
    kills: [[CSP_SPEC, 'img-src does not allow images from any https host by default']],
  },
  {
    id: 'C2',
    name: 'the Google avatar host dropped',
    workspace: API,
    file: CSP,
    find: "  ['GOOGLE_CLIENT_ID', 'https://lh3.googleusercontent.com'],\n",
    replace: '',
    kills: [
      [CSP_SPEC, 'img-src allows a Google sign-in avatar while Google sign-in is configured'],
    ],
  },
  {
    id: 'C3',
    name: 'the GitHub avatar host dropped',
    workspace: API,
    file: CSP,
    find: "  ['GITHUB_CLIENT_ID', 'https://avatars.githubusercontent.com'],\n",
    replace: '',
    kills: [
      [CSP_SPEC, 'img-src allows a GitHub sign-in avatar while GitHub sign-in is configured'],
    ],
  },
  {
    id: 'C4',
    name: 'the Discord avatar host dropped',
    workspace: API,
    file: CSP,
    find: "  ['DISCORD_CLIENT_ID', 'https://cdn.discordapp.com'],\n",
    replace: '',
    kills: [
      [CSP_SPEC, 'img-src allows a Discord sign-in avatar while Discord sign-in is configured'],
    ],
  },
  {
    id: 'C5',
    name: 'an avatar host allowed with its sign-in not configured',
    workspace: API,
    file: CSP,
    find: 'SIGN_IN_AVATAR_HOSTS.filter(([envName]) => env[envName]?.trim())',
    replace: 'SIGN_IN_AVATAR_HOSTS.filter(() => true)',
    kills: [
      [CSP_SPEC, 'img-src allows a GitHub sign-in avatar while GitHub sign-in is configured'],
    ],
  },
  ...['BRAND_LOGO_URL', 'BRAND_LOGO_URL_DARK', 'BRAND_FAVICON_URL'].map((name, index) => ({
    id: `C${6 + index}`,
    name: `${name} dropped`,
    workspace: API,
    file: CSP,
    find: `  '${name}',\n`,
    replace: '',
    kills: [
      [CSP_SPEC, 'img-src allows the brand logo, dark logo and favicon hosts the deployment sets'],
    ],
  })),
  ...['OPENID_IMAGE_URL', 'SAML_IMAGE_URL'].map((name, index) => ({
    id: `C${9 + index}`,
    name: `${name} dropped`,
    workspace: API,
    file: CSP,
    find: `  '${name}',\n`,
    replace: '',
    kills: [
      [CSP_SPEC, 'img-src allows the OpenID and SAML sign-in button icons the deployment sets'],
    ],
  })),
  ...[
    [
      'custom endpoint icons',
      '    ...(config?.endpoints?.custom ?? []).map((endpoint) => endpoint.iconURL),\n',
    ],
    ['model spec icons', '    ...(config?.modelSpecs?.list ?? []).map((spec) => spec.iconURL),\n'],
    [
      'MCP server icons',
      '    ...Object.values(config?.mcpConfig ?? {}).map((server) => server.iconPath),\n',
    ],
  ].map(([label, find], index) => ({
    id: `C${11 + index}`,
    name: `${label} dropped`,
    workspace: API,
    file: CSP,
    find,
    replace: '',
    kills: [
      [
        CSP_SPEC,
        'img-src allows the endpoint, model spec and MCP server icons the app config names',
      ],
    ],
  })),
  {
    id: 'W1',
    name: "the server builds its policy without the config's icon URLs",
    workspace: SERVER,
    file: 'api/server/index.js',
    find: 'createCspPolicy(process.env, { imageUrls: configuredIconUrls(appConfig) })',
    replace: 'createCspPolicy(process.env)',
    kills: [
      [
        SERVER_CSP_SPEC,
        'Content Security Policy allows images only from the install and the hosts the config names',
      ],
    ],
  },
  {
    id: 'C14',
    name: 'an http: image URL allowed as a source',
    workspace: API,
    file: CSP,
    find: "return url.protocol === 'https:' ? url.origin : undefined;",
    replace: 'return /^https?:$/.test(url.protocol) ? url.origin : undefined;',
    kills: [[CSP_SPEC, 'img-src adds nothing for icon values that are not https URLs']],
  },
  {
    id: 'M1',
    name: 'image shapes are not checked',
    workspace: CLIENT,
    file: SOURCES,
    find: '    ...imageShapeSources(content, isLocal),\n',
    replace: '',
    kills: [
      [SOURCES_SPEC, 'image shapes finds a remote img in node metadata'],
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for an image shape, and never renders it`,
      ],
    ],
  },
  {
    id: 'M2',
    name: 'sequence actor icons are not checked',
    workspace: CLIENT,
    file: SOURCES,
    find: '    ...actorIconSources(content, isLocal),\n',
    replace: '',
    kills: [
      [SOURCES_SPEC, 'sequence actor icons finds a remote icon in an actor properties statement'],
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for a sequence actor icon, and never renders it`,
      ],
    ],
  },
  {
    id: 'M3',
    name: 'CSS resources are not checked',
    workspace: CLIENT,
    file: SOURCES,
    find: '    ...cssSources(content, isLocal),\n',
    replace: '',
    kills: [
      [SOURCES_SPEC, 'CSS resources finds url()'],
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for a CSS url() in a classDef, and never renders it`,
      ],
    ],
  },
  {
    id: 'M4',
    name: 'CSS escapes in a function name are not resolved',
    workspace: CLIENT,
    file: SOURCES,
    find: 'const name = unescapeCss(token.name).toLowerCase();',
    replace: 'const name = token.name.toLowerCase();',
    kills: [[SOURCES_SPEC, 'CSS resources finds an escaped url()']],
  },
  {
    id: 'M5',
    name: 'image-set() and the other string-taking image functions are not checked',
    workspace: CLIENT,
    file: SOURCES,
    find: '    } else if (IMAGE_FUNCTIONS.has(name)) {',
    replace: '    } else if (IMAGE_FUNCTIONS.has(`${name}-unchecked`)) {',
    kills: [[SOURCES_SPEC, 'CSS resources refuses image-set(), which loads strings as addresses']],
  },
  {
    id: 'M6',
    name: '@import and @font-face are not checked',
    workspace: CLIENT,
    file: SOURCES,
    find: "const FETCHING_AT_RULES = new Set(['import', 'font-face']);",
    replace: 'const FETCHING_AT_RULES = new Set<string>([]);',
    kills: [
      [SOURCES_SPEC, 'CSS resources refuses @import with a string'],
      [SOURCES_SPEC, 'CSS resources refuses @font-face'],
      [SOURCES_SPEC, 'CSS resources refuses an @import spelled with a CSS escape'],
    ],
  },
  {
    id: 'M7',
    name: 'image metadata with escapes or aliases is read as plain text',
    workspace: CLIENT,
    file: SOURCES,
    find: "    if (block.includes('\\n') || block.includes('\\\\') || YAML_INDIRECTION.test(block)) {",
    replace: "    if (block.includes('\\n')) {",
    kills: [
      [
        SOURCES_SPEC,
        'image shapes refuses to read a backslash escape that could spell the key, and counts it as remote',
      ],
      [SOURCES_SPEC, 'image shapes refuses to read an alias, and counts it as remote'],
    ],
  },
  {
    id: 'M8',
    name: 'actor properties with markup are parsed as written',
    workspace: CLIENT,
    file: SOURCES,
    find: '      properties = /[<&]/.test(text) ? undefined : JSON.parse(text);',
    replace: '      properties = JSON.parse(text);',
    kills: [
      [
        SOURCES_SPEC,
        'sequence actor icons refuses to read text with markup, which mermaid would sanitize before parsing',
      ],
    ],
  },
  {
    id: 'T1',
    name: 'image metadata over several lines is read as one line',
    workspace: CLIENT,
    file: SOURCES,
    find: "    if (block.includes('\\n') || block.includes('\\\\') || YAML_INDIRECTION.test(block)) {",
    replace: "    if (block.includes('\\\\') || YAML_INDIRECTION.test(block)) {",
    kills: [
      [
        SOURCES_SPEC,
        'image shapes refuses to read a value on the next line, and counts it as remote',
      ],
      [SOURCES_SPEC, 'image shapes refuses to read an explicit ? img key, and counts it as remote'],
      [
        SOURCES_SPEC,
        'image shapes refuses to read a value behind a comment, and counts it as remote',
      ],
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for an image value on the next line, and never renders it`,
      ],
    ],
  },
  {
    id: 'T2',
    name: 'an actor statement is read past the ; or # that ends it for mermaid',
    workspace: CLIENT,
    file: SOURCES,
    find: ':([^\\n;#]*)/gi;',
    replace: ':([^\\n]*)/gi;',
    kills: [
      [SOURCES_SPEC, 'sequence actor icons reads a statement ended by ; where mermaid ends it'],
      [SOURCES_SPEC, 'sequence actor icons reads a statement ended by # where mermaid ends it'],
    ],
  },
  {
    id: 'T3',
    name: 'actor properties that are not JSON pass',
    workspace: CLIENT,
    file: SOURCES,
    find: "    if (properties == null || typeof properties !== 'object') {\n      add(found, UNREADABLE);\n      continue;\n    }",
    replace:
      "    if (properties == null || typeof properties !== 'object') {\n      continue;\n    }",
    kills: [[SOURCES_SPEC, 'sequence actor icons refuses text that is not JSON']],
  },
  {
    id: 'T5',
    name: 'an error inside the check lets the diagram through',
    workspace: CLIENT,
    file: SOURCES,
    find: '    return [error instanceof TooManySources ? TOO_MANY : UNREADABLE];',
    replace: '    return error instanceof TooManySources ? [TOO_MANY] : [];',
    kills: [
      [
        SOURCES_SPEC,
        'text the check cannot read counts any failure inside the check as unreadable instead of throwing',
      ],
    ],
  },
  {
    id: 'T6',
    name: 'an escape past U+10FFFF is not replaced',
    workspace: CLIENT,
    file: SOURCES,
    find: '  if (value === 0 || (value >= 0xd800 && value <= 0xdfff) || value > 0x10ffff) {',
    replace: '  if (value === 0) {',
    kills: [
      [
        SOURCES_SPEC,
        'CSS strings and escapes reads an escape past U+10FFFF as U+FFFD, without throwing',
      ],
    ],
  },
  {
    id: 'T7',
    name: 'a quoted url() is cut at its first )',
    workspace: CLIENT,
    file: SOURCES,
    find: `  if (quote !== '"' && quote !== "'") {`,
    replace: '  if (from >= 0) {',
    kills: [
      [
        SOURCES_SPEC,
        'CSS strings and escapes reads a quoted url() with a ) inside single quotes to its closing quote',
      ],
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for a quoted url() with ) inside, and never renders it`,
      ],
    ],
  },
  {
    id: 'T8',
    name: 'a quoted url() that never closes passes',
    workspace: CLIENT,
    file: SOURCES,
    find: '    close === -1 ||\n    close - i > MAX_ADDRESS ||\n    (lineBreak',
    replace: '    close - i > MAX_ADDRESS ||\n    (lineBreak',
    kills: [
      [
        SOURCES_SPEC,
        'CSS strings and escapes refuses a quoted url() still open at the end of the diagram',
      ],
    ],
  },
  {
    id: 'T11',
    name: 'a quoted url() is read across a line break',
    workspace: CLIENT,
    file: SOURCES,
    find: '    (lineBreak !== -1 && lineBreak < close) ||\n',
    replace: '',
    kills: [
      [
        SOURCES_SPEC,
        'CSS strings and escapes refuses a quoted url() whose quote closes only on a later line, as CSS does',
      ],
    ],
  },
  {
    id: 'T9',
    name: 'an image block with no end passes',
    workspace: CLIENT,
    file: SOURCES,
    find: '      blocks.push(null);',
    replace: "      blocks.push('');",
    kills: [
      [SOURCES_SPEC, 'image shapes refuses to read a block with no end, and counts it as remote'],
    ],
  },
  {
    id: 'T10',
    name: 'the chat draws a diagram the check could not read',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      if (remoteSources.length > 0) {',
    replace: "      if (remoteSources.some((source) => source.kind !== 'unreadable')) {",
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for lines ended by a lone CR, and never renders it`,
      ],
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for an image value on the next line, and never renders it`,
      ],
    ],
  },
  ...['htmlLabels', 'flowchart', 'themeCSS', 'fontFamily', 'altFontFamily', 'dompurifyConfig'].map(
    (key, index) => ({
      id: `L${index + 1}`,
      name: `a diagram's directive may set ${key}`,
      workspace: CLIENT,
      file: SOURCES,
      find: `  '${key}',\n`,
      replace: '',
      kills: [[SOURCES_SPEC, `mermaid locks won't let a diagram's directive set ${key}`]],
    }),
  ),
  {
    id: 'L7',
    name: 'labels keep images',
    workspace: CLIENT,
    file: SOURCES,
    find: "    'mark',\n  ],",
    replace: "    'mark',\n    'img',\n  ],",
    kills: [
      [
        SOURCES_SPEC,
        'mermaid locks sanitizes labels down to text formatting, dropping images and style',
      ],
    ],
  },
  {
    id: 'L8',
    name: 'labels keep inline style',
    workspace: CLIENT,
    file: SOURCES,
    find: "  ALLOWED_ATTR: ['class'],",
    replace: "  ALLOWED_ATTR: ['class', 'style'],",
    kills: [
      [
        SOURCES_SPEC,
        'mermaid locks sanitizes labels down to text formatting, dropping images and style',
      ],
    ],
  },
  {
    id: 'G1',
    name: 'the chat renders a diagram without checking it',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      if (remoteSources.length > 0) {\n        throw new RemoteDiagramSourcesError(remoteSources);\n      }\n',
    replace: '',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for an image shape, and never renders it`,
      ],
    ],
  },
  {
    id: 'G2',
    name: 'the chat sends the renderer no locks',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      ...MERMAID_LOCKS,\n',
    replace: '',
    kills: [[HOOK_SPEC, `${HOOK} sends the renderer the locks, whatever the caller's config says`]],
  },
  {
    id: 'G3',
    name: 'the chat leaves HTML labels to the caller',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      htmlLabels: false,\n',
    replace: '',
    kills: [[HOOK_SPEC, `${HOOK} sends the renderer the locks, whatever the caller's config says`]],
  },
  {
    id: 'G6',
    name: 'a refused diagram is reported as a render failure',
    workspace: CLIENT,
    file: MERMAID_VIEW,
    find: '  if (error && isRemoteDiagramSourcesError(error)) {',
    replace: '  if (error && isRemoteDiagramSourcesError(error) && error.hosts.length < 0) {',
    kills: [
      [
        MERMAID_VIEW_SPEC,
        'Mermaid Artifact expansion says a diagram loading from other hosts is not drawn, with no retry',
      ],
    ],
  },
  {
    id: 'R1',
    name: 'a refusal is retried',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      !isRemoteDiagramSourcesError(retryError) && !isDiagramNotDrawnError(retryError),',
    replace: '      !isDiagramNotDrawnError(retryError),',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} shows a refusal at once and never asks again, with the production retry settings`,
      ],
    ],
  },
  {
    id: 'R2',
    name: 'a refusal waits for three failures before it shows',
    workspace: CLIENT,
    file: DEBOUNCED_MERMAID,
    find: '      isRemoteDiagramSourcesError(result.error) ||\n      isDiagramNotDrawnError(result.error));',
    replace: '      isDiagramNotDrawnError(result.error));',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} surfaces a refusal through the debounced hook the diagram component uses, at once`,
      ],
    ],
  },
  {
    id: 'B1',
    name: 'the artifact panel draws a diagram with no error boundary',
    workspace: CLIENT,
    file: ARTIFACT_TABS,
    find: "import MermaidErrorBoundary from '~/components/Messages/Content/Mermaid/MermaidErrorBoundary';",
    replace:
      'const MermaidErrorBoundary = ({ children }: { children: React.ReactNode; code: string }) => <>{children}</>;',
    kills: [
      [
        ARTIFACT_TABS_SPEC,
        'ArtifactTabs with a diagram shows the diagram source instead of failing the whole panel when the renderer throws',
      ],
    ],
  },
  {
    id: 'F1',
    name: 'the frame lets images load from any host',
    workspace: CLIENT,
    file: FRAME,
    find: "    'img-src data: blob:',",
    replace: "    'img-src data: blob: https: http:',",
    kills: [
      [BROWSER_SPEC, `${FRAME_ALONE} actorIconSemicolon: makes no request outside the install`],
      [BROWSER_SPEC, `${FRAME_ALONE} imageNextLine: makes no request outside the install`],
      [BROWSER_SPEC, `${FRAME_ALONE} cssQuotedUrl: makes no request outside the install`],
    ],
  },
  {
    id: 'F2',
    name: 'the frame shares the page origin',
    workspace: CLIENT,
    file: FRAME,
    find: "export const FRAME_SANDBOX = 'allow-scripts';",
    replace: "export const FRAME_SANDBOX = 'allow-scripts allow-same-origin';",
    kills: [
      [BROWSER_SPEC, 'the diagram frame is sandboxed to scripts only and cannot reach the page'],
    ],
  },
  {
    id: 'F3',
    name: "mermaid's SVG is put into the page",
    workspace: CLIENT,
    file: FRAME,
    find: '          request.resolve(message.svg as string);',
    replace:
      "          document.body.insertAdjacentHTML('beforeend', message.svg as string);\n          request.resolve(message.svg as string);",
    kills: [[BROWSER_SPEC, `${FRAME_ALONE} keeps the SVG mermaid drew out of the page itself`]],
  },
  {
    id: 'P1',
    name: "the frame's loads are not counted, so a navigated frame is kept",
    workspace: CLIENT,
    file: FRAME,
    find: '    frame.loads += 1;\n',
    replace: '',
    kills: [
      [
        BROWSER_SPEC,
        `${MESSAGES} a frame that navigates itself is dropped, and the next diagram never reaches the page it went to`,
      ],
    ],
  },
  {
    id: 'P2',
    name: 'the page takes a port from any window',
    workspace: CLIENT,
    file: FRAME,
    find: '        event.source !== iframe.contentWindow ||\n',
    replace: '',
    kills: [[BROWSER_SPEC, `${MESSAGES} the page takes its port only from the frame`]],
  },
  {
    id: 'P4',
    name: 'the frame allows connections to any host',
    workspace: CLIENT,
    file: FRAME,
    find: '    "default-src \'none\'",',
    replace: "    'default-src *',",
    kills: [[BROWSER_SPEC, `${MESSAGES} opens no other kind of connection from inside the frame`]],
  },
  {
    id: 'N3',
    name: 'text of any length is scanned',
    workspace: CLIENT,
    file: SOURCES,
    find: '    if (content.length > MAX_DIAGRAM_TEXT) {\n      return [TOO_LARGE];',
    replace: '    if (content.length < 0) {\n      return [TOO_LARGE];',
    kills: [
      [
        SOURCES_SPEC,
        'text the check cannot read reports text of 50,001 characters, past what mermaid accepts, as too large',
      ],
    ],
  },
  {
    id: 'N5',
    name: 'the SVG keeps references to other hosts',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: "  purify.addHook('afterSanitizeAttributes', stripReferences);\n",
    replace: '',
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents keeps no reference to another host, so an exported file loads nothing',
      ],
    ],
  },
  {
    id: 'N1',
    name: 'the notice keeps the code block from wrapping it',
    workspace: CLIENT,
    file: MERMAID_VIEW,
    find: 'data-testid="mermaid-remote-sources"\n            className="whitespace-normal break-words border-t',
    replace: 'data-testid="mermaid-remote-sources"\n            className="break-words border-t',
    kills: [
      [BROWSER_SPEC, 'the notice wraps and stays fully visible at 390 px'],
      [BROWSER_SPEC, 'the notice wraps and stays fully visible at 1280 px'],
    ],
  },
  {
    id: 'W2',
    name: 'web search favicons are not allowed while web search is on',
    workspace: API,
    file: CSP,
    find: '    ...(webSearchOn ? [WEB_SEARCH_FAVICON_URL] : []),',
    replace: '    ...(webSearchOn ? [] : [WEB_SEARCH_FAVICON_URL]),',
    kills: [
      [CSP_SPEC, 'img-src allows web search favicons while the interface leaves web search on'],
    ],
  },
  {
    id: 'S1',
    name: 'the skills renderer loads images from other hosts eagerly',
    workspace: CLIENT,
    file: SKILL_RENDERER,
    find: 'const MARKDOWN_COMPONENTS = { code: codeNoExecution, img };',
    replace: 'const MARKDOWN_COMPONENTS = { code: codeNoExecution };',
    kills: [
      [
        SKILL_SPEC,
        'SkillMarkdownRenderer shows an image from another host as a placeholder, with no img before the click',
      ],
    ],
  },
  {
    id: 'U1',
    name: 'Unicode spaces are not read as the spaces mermaid reads them as',
    workspace: CLIENT,
    file: SOURCES,
    find: "    const spaced = content.replace(UNICODE_SPACE, ' ');",
    replace: '    const spaced = content;',
    kills: [
      [
        SOURCES_SPEC,
        'spaces and line breaks reads a statement after a no-break space, as mermaid does, and names its host',
      ],
      [
        SOURCES_SPEC,
        'spaces and line breaks reads a statement after an ideographic space, as mermaid does, and names its host',
      ],
    ],
  },
  {
    id: 'U2',
    name: 'any Unicode space makes a diagram unreadable',
    workspace: CLIENT,
    file: SOURCES,
    find: '    if (content.length > MAX_DIAGRAM_TEXT) {\n      return [TOO_LARGE];',
    replace:
      '    if (content.length > MAX_DIAGRAM_TEXT || /[^\\S \\t\\n\\r]/.test(content)) {\n      return [TOO_LARGE];',
    kills: [
      [
        SOURCES_SPEC,
        'spaces and line breaks reads a no-break space in a French label as plain text, with nothing to refuse',
      ],
      [
        SOURCES_SPEC,
        'spaces and line breaks reads an ideographic space in a Japanese label as plain text, with nothing to refuse',
      ],
    ],
  },
  {
    id: 'U3',
    name: 'characters that may break a line are read only as spaces',
    workspace: CLIENT,
    file: SOURCES,
    find: '    return [...sourcesIn(asSpaces, isLocalOnce), ...sourcesIn(asBreaks, isLocalOnce)];',
    replace: '    return sourcesIn(asSpaces, isLocalOnce);',
    kills: [
      [
        SOURCES_SPEC,
        'spaces and line breaks reads a lone carriage return as the line break mermaid makes of it',
      ],
    ],
  },
  {
    id: 'E1',
    name: 'CSS names are found with a pattern that backtracks over escapes',
    workspace: CLIENT,
    file: SOURCES,
    find: '  for (const token of cssTokens(content)) {',
    replace: [
      "  const slowEscape = '\\\\\\\\(?:[0-9A-Fa-f]{1,6}\\\\s?|[^\\\\n0-9A-Fa-f])';",
      "  const slowName = '(?:-?(?:[A-Za-z_]|' + slowEscape + ')(?:[\\\\w-]|' + slowEscape + ')*)';",
      "  const slowPattern = new RegExp('(?<![\\\\w\\\\\\\\-])(' + slowName + ')\\\\(', 'g');",
      '  const slowTokens = [...content.matchAll(slowPattern)].map(',
      "    (match): CssToken => ({\n      kind: 'function',\n      name: match[1],\n      start: match.index ?? 0,\n      end: (match.index ?? 0) + match[0].length,\n    }),",
      '  );',
      '  for (const token of slowTokens) {',
    ].join('\n'),
    kills: [[ESCAPE_TIMING_SPEC, 'reads ten escapes in a row within the budget']],
  },
  {
    id: 'E2',
    name: 'url() in SVG styles is rewritten with a pattern that backtracks over spaces',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: "  return rewriteUrls(withoutImports(css)) ?? '';",
    replace: [
      '  return withoutImports(css).replace(',
      '    /url\\(\\s*(?:"([^"]*)"|\'([^\']*)\'|([^)]*))\\s*\\)/gi,',
      "    (match, a, b, c) => (isLocalReference(String(a ?? b ?? c ?? '')) ? match : 'none'),",
      '  );',
    ].join('\n'),
    kills: [[URL_TIMING_SPEC, 'reads url( and 2,000 spaces within the budget']],
  },
  {
    id: 'NC1',
    name: 'an unquoted url() that never closes stays in the SVG',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: "      const close = css.indexOf(')', j);\n      if (close === -1) {\n        return null;\n      }",
    replace:
      "      const close = css.indexOf(')', j);\n      if (close === -1) {\n        return out + css.slice(i);\n      }",
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents drops CSS whose url() never closes, in a style element',
      ],
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents drops CSS whose url() never closes, in a style attribute',
      ],
    ],
  },
  {
    id: 'NC2',
    name: 'a quoted url() that never closes stays in the SVG',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: '      const close = css.indexOf(quote, j + 1);\n      if (close === -1) {\n        return null;\n      }',
    replace:
      '      const close = css.indexOf(quote, j + 1);\n      if (close === -1) {\n        return out + css.slice(i);\n      }',
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents drops CSS whose url() never closes, quoted',
      ],
    ],
  },
  {
    id: 'CAP',
    name: 'an SVG of any size is sanitized',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: '  if (svg.length > MAX_DIAGRAM_SVG) {',
    replace: '  if (svg.length > MAX_DIAGRAM_SVG * 1000) {',
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents refuses an SVG longer than 5,000,000 characters before reading it',
      ],
    ],
  },
  {
    id: 'TL1',
    name: 'a diagram too large to draw shows the last diagram drawn',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      if (isDiagramNotDrawnError(error)) {\n        throw error;\n      }\n',
    replace: '',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} reports a diagram too large to draw rather than showing the last diagram it drew`,
      ],
    ],
  },
  {
    id: 'TL2',
    name: 'a diagram too large to draw is retried',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      !isRemoteDiagramSourcesError(retryError) && !isDiagramNotDrawnError(retryError),',
    replace: '      !isRemoteDiagramSourcesError(retryError),',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} shows a diagram too large to draw at once, through the debounced hook, and never asks again`,
      ],
    ],
  },
  {
    id: 'TL3',
    name: 'a diagram too large to draw waits for three failures before it shows',
    workspace: CLIENT,
    file: DEBOUNCED_MERMAID,
    find: '      isRemoteDiagramSourcesError(result.error) ||\n      isDiagramNotDrawnError(result.error));',
    replace: '      isRemoteDiagramSourcesError(result.error));',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} shows a diagram too large to draw at once, through the debounced hook, and never asks again`,
      ],
    ],
  },
  {
    id: 'TL4',
    name: 'a diagram too large to draw is reported as a render failure',
    workspace: CLIENT,
    file: MERMAID_VIEW,
    find: '  if (error && isDiagramNotDrawnError(error)) {',
    replace: '  if (error && isDiagramNotDrawnError(error) && error.reason.length < 0) {',
    kills: [
      [
        MERMAID_VIEW_SPEC,
        'Mermaid Artifact expansion shows a diagram not drawn (too-large) as its source with the reason, and no retry',
      ],
    ],
  },
  {
    id: 'AD1',
    name: 'a diagram may have any number of sources',
    workspace: CLIENT,
    file: SOURCES,
    find: '  if (found.length >= MAX_ADDRESSES) {',
    replace: '  if (found.length >= MAX_ADDRESSES * 1000) {',
    kills: [
      [
        SOURCES_SPEC,
        'text the check cannot read reports a diagram with 201 remote sources as too many to check',
      ],
    ],
  },
  {
    id: 'AD2',
    name: 'a diagram may name any number of different addresses',
    workspace: CLIENT,
    file: SOURCES,
    find: '        if (judged.size >= MAX_ADDRESSES) {',
    replace: '        if (judged.size >= MAX_ADDRESSES * 1000) {',
    kills: [
      [
        SOURCES_SPEC,
        'text the check cannot read reports a diagram naming 201 different addresses as too many to check',
      ],
    ],
  },
  {
    id: 'RV6',
    name: 'a protocol-relative address counts as local in the SVG',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: 'const isLocalReference = (value: string) => /^\\s*(?:#|data:)/i.test(value);',
    replace: 'const isLocalReference = (value: string) => /^\\s*(?:#|data:|\\/)/i.test(value);',
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents removes protocol-relative addresses from href and src',
      ],
    ],
  },
  {
    id: 'RV7',
    name: 'srcset is not treated as an address',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: "  'srcset',\n",
    replace: '',
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents removes srcset from an image in a label',
      ],
    ],
  },
  {
    id: 'RV9',
    name: 'the check reads text up to 1,000,000 characters',
    workspace: CLIENT,
    file: SOURCES,
    find: 'export const MAX_DIAGRAM_TEXT = 50_000;',
    replace: 'export const MAX_DIAGRAM_TEXT = 1_000_000;',
    kills: [
      [
        SOURCES_SPEC,
        'text the check cannot read reports text of 50,001 characters, past what mermaid accepts, as too large',
      ],
    ],
  },
  {
    id: 'H1',
    name: 'the page takes a port from every booted message its frame sends',
    workspace: CLIENT,
    file: FRAME,
    find: '        handshaken ||\n',
    replace: '',
    kills: [
      [
        BROWSER_SPEC,
        `${MESSAGES} a page the frame went to after it reported in gets no port and no diagram`,
      ],
    ],
  },
  {
    id: 'TM1',
    name: 'a diagram with too many sources is reported as loading from an unreadable address',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: "      if (remoteSources.some((source) => source.kind === 'too-many')) {",
    replace: "      if (remoteSources.some((source) => (source.kind as string) === 'never')) {",
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} shows a diagram naming more than 200 addresses as its source with the reason, at once, without rendering it`,
      ],
    ],
  },
  {
    id: 'TM2',
    name: 'text past the limit is reported as loading from an unreadable address',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: "      if (remoteSources.some((source) => source.kind === 'too-large')) {",
    replace: "      if (remoteSources.some((source) => (source.kind as string) === 'never')) {",
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} shows a diagram longer than 50,000 characters as its source with the reason, at once, without rendering it`,
      ],
    ],
  },
  {
    id: 'TM3',
    name: 'the check reports too many sources as unreadable',
    workspace: CLIENT,
    file: SOURCES,
    find: '    return [error instanceof TooManySources ? TOO_MANY : UNREADABLE];',
    replace: '    return [UNREADABLE];',
    kills: [
      [
        SOURCES_SPEC,
        'text the check cannot read reports a diagram with 201 remote sources as too many to check',
      ],
    ],
  },
  {
    id: 'RT1',
    name: 'a frame that never reports ready is kept',
    workspace: CLIENT,
    file: FRAME,
    find: "    () => frame.dispose(new DiagramNotDrawnError('renderer-unavailable')),",
    replace: '    () => undefined,',
    kills: [
      [
        FRAME_READY_SPEC,
        'a frame that never reports ready is removed after 30 seconds, and its diagram fails with the renderer-unavailable reason',
      ],
      [
        BROWSER_SPEC,
        `${MESSAGES} a frame that never reports ready shows the diagram as its source with the reason`,
      ],
    ],
  },
  {
    id: 'RT2',
    name: 'a frame that never reports ready fails its diagram as a reset, which is retried',
    workspace: CLIENT,
    file: FRAME,
    find: "    () => frame.dispose(new DiagramNotDrawnError('renderer-unavailable')),",
    replace: '    () => frame.dispose(),',
    kills: [
      [
        FRAME_READY_SPEC,
        'a frame that never reports ready is removed after 30 seconds, and its diagram fails with the renderer-unavailable reason',
      ],
    ],
  },
  {
    id: 'LK',
    name: 'the frame lets scripts load once mermaid is in',
    workspace: CLIENT,
    file: FRAME,
    find: '      document.head.appendChild(lock);\n',
    replace: '',
    kills: [[BROWSER_SPEC, `${MESSAGES} opens no other kind of connection from inside the frame`]],
  },
  {
    id: 'SC1',
    name: "a frame is reused for another message's diagrams",
    workspace: CLIENT,
    file: FRAME,
    find: '    const existing = scope === undefined ? undefined : framesByScope.get(scope);',
    replace:
      '    const existing =\n      scope === undefined ? undefined : (framesByScope.get(scope) ?? [...framesByScope.values()][0]);',
    kills: [
      [
        FRAME_READY_SPEC,
        "a frame that never reports ready gives each message's diagrams a frame of their own",
      ],
      [
        BROWSER_SPEC,
        `${MESSAGES} gives each message's diagrams a frame of their own, and removes it when idle`,
      ],
    ],
  },
  {
    id: 'SC2',
    name: 'an idle frame is never removed',
    workspace: CLIENT,
    file: FRAME,
    find: '  frame.idleTimer = setTimeout(() => frame.dispose(), IDLE_MS);',
    replace: '  frame.idleTimer = undefined;',
    kills: [
      [
        BROWSER_SPEC,
        `${MESSAGES} gives each message's diagrams a frame of their own, and removes it when idle`,
      ],
    ],
  },
  {
    id: 'UR1',
    name: 'an unquoted url() is read with a search that starts again from each url(',
    workspace: CLIENT,
    file: SOURCES,
    find: [
      '    for (let end = i; end - i <= MAX_ADDRESS; end += 1) {',
      '      const c = content[end];',
      "      if (c === undefined || c === '(' || c === '\"' || c === \"'\") {",
      '        return null;',
      '      }',
      "      if (c === ')') {",
      '        return unescapeCss(content.slice(i, end)).trim();',
      '      }',
      "      if (c === '\\\\') {",
      '        end += 1;',
      '      }',
      '    }',
      '    return null;',
    ].join('\n'),
    replace: [
      "    const close = find(')', i);",
      '    if (close === -1 || close - i > MAX_ADDRESS) {',
      '      return null;',
      '    }',
      '    return unescapeCss(content.slice(i, close)).trim();',
    ].join('\n'),
    kills: [
      [
        TIMING_SPEC,
        'time the text check takes reads escaped url( names in blocks after a vertical tab well inside a tighter budget',
      ],
    ],
  },
  {
    id: 'RV13',
    name: 'only the no-break and ideographic spaces are read as spaces',
    workspace: CLIENT,
    file: SOURCES,
    find: 'const UNICODE_SPACE = /[^\\S \\t\\n\\r\\v\\f\\u2028\\u2029]/g;',
    replace: 'const UNICODE_SPACE = /[\\u00a0\\u3000]/g;',
    kills: [
      [
        SOURCES_SPEC,
        'spaces and line breaks reads a statement after a narrow no-break space, as mermaid does, and names its host',
      ],
      [
        SOURCES_SPEC,
        'spaces and line breaks reads a statement after a thin space, as mermaid does, and names its host',
      ],
    ],
  },
  {
    id: 'RV14',
    name: 'the escape scanner reads seven hex digits',
    workspace: CLIENT,
    file: SOURCES,
    find: '  while (end < at + 7 && isHexDigit(text[end])) {',
    replace: '  while (end < at + 8 && isHexDigit(text[end])) {',
    kills: [
      [
        SOURCES_SPEC,
        'CSS strings and escapes reads a six-digit escape and the letter after it, as CSS does',
      ],
    ],
  },
  {
    id: 'RV15',
    name: 'an unquoted url() is read up to twice the address limit',
    workspace: CLIENT,
    file: SOURCES,
    find: '    for (let end = i; end - i <= MAX_ADDRESS; end += 1) {',
    replace: '    for (let end = i; end - i <= MAX_ADDRESS * 2; end += 1) {',
    kills: [
      [
        SOURCES_SPEC,
        'CSS strings and escapes refuses an unquoted url() longer than 2,048 characters',
      ],
    ],
  },
  {
    id: 'RV21',
    name: 'a line separator is read neither as a space nor as a line break',
    workspace: CLIENT,
    file: SOURCES,
    find: 'const LINE_LIKE = /\\r(?!\\n)|[\\v\\f\\u2028\\u2029]/g;',
    replace: 'const LINE_LIKE = /\\r(?!\\n)|[\\v\\f\\u2029]/g;',
    kills: [
      [
        SOURCES_SPEC,
        'spaces and line breaks reads a statement after a line separator, as mermaid does, and names its host',
      ],
    ],
  },
  {
    id: 'LC1',
    name: 'the SVG sanitizer finds url( and @import in a lower case that can change length',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: 'const asciiLower = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());',
    replace: 'const asciiLower = (text: string) => text.toLowerCase();',
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents keeps no remote reference for a url() after a character whose lower case is longer',
      ],
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents keeps no remote reference for an @import after a character whose lower case is longer',
      ],
    ],
  },
  {
    id: 'KU1',
    name: 'the SVG sanitizer keeps any url() whose value starts with #',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: '(KEPT_URL.test(value.trim()) ?',
    replace: '(isLocalReference(value) ?',
    kills: [
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents keeps no remote reference for a url() between quotes paired across comments',
      ],
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents keeps no remote reference for a url() between quotes paired across strings',
      ],
      [
        MERMAID_UTILS_SPEC,
        'sanitizeMermaidSvg and references to other documents keeps no remote reference for a url() between quotes paired across comments in a style attribute',
      ],
    ],
  },
  {
    id: 'FC1',
    name: 'any number of frames is kept alive at once',
    workspace: CLIENT,
    file: FRAME,
    find: 'const MAX_FRAMES = 4;',
    replace: 'const MAX_FRAMES = 1000;',
    kills: [
      [
        FRAME_READY_SPEC,
        'a frame that never reports ready keeps at most four frames alive, and makes the next when one goes',
      ],
    ],
  },
  {
    id: 'SR1',
    name: 'diagram frames go in the document body, where a walk of window.frames finds them',
    workspace: CLIENT,
    file: FRAME,
    find: '  framesParent().appendChild(iframe);',
    replace: '  document.body.appendChild(iframe);',
    kills: [
      [
        BROWSER_SPEC,
        'removed diagram frames are freed once the page collects garbage, so none stays in memory',
      ],
    ],
  },
  {
    id: 'BL1',
    name: 'a done frame keeps its document until it is removed',
    workspace: CLIENT,
    file: FRAME,
    find: '  iframe.srcdoc = BLANK_DOCUMENT;\n',
    replace: '',
    kills: [
      [
        FRAME_READY_SPEC,
        'a frame that never reports ready is given an empty document before it is removed',
      ],
      [BROWSER_SPEC, 'a done frame loads its empty document before it is removed'],
    ],
  },
  {
    id: 'SP1',
    name: 'a reply streaming under its preliminary id shares a frame by that id',
    workspace: CLIENT,
    file: MERMAID_VIEW,
    find: "  if (renderScope?.endsWith('_')) {",
    replace: "  if (renderScope?.endsWith('never-')) {",
    kills: [
      [
        MERMAID_VIEW_SPEC,
        'Mermaid Artifact expansion scopes the renderer frame of two diagrams in a reply streaming under its preliminary id, which a later regeneration can reuse',
      ],
    ],
  },
  {
    id: 'RV23',
    name: 'with four frames alive, an idle frame of another message is reused instead of removed',
    workspace: CLIENT,
    file: FRAME,
    find: '    if (idle) {\n      idle.dispose();\n    } else {',
    replace:
      '    if (idle) {\n      if (scope !== undefined) {\n        framesByScope.set(scope, idle);\n      }\n      clearTimeout(idle.idleTimer);\n      idle.active += 1;\n      return idle;\n    } else {',
    kills: [
      [
        BROWSER_SPEC,
        "frames at the cap a fifth message gets a new frame while four idle ones are alive, never another message's",
      ],
    ],
  },
  {
    id: 'RV24',
    name: 'the ready timer is not cleared once the frame is ready',
    workspace: CLIENT,
    file: FRAME,
    find: '  frame.ready.then(\n    () => clearTimeout(readyTimer),\n    () => clearTimeout(readyTimer),\n  );',
    replace: '  frame.ready.then(\n    () => undefined,\n    () => clearTimeout(readyTimer),\n  );',
    kills: [
      [
        BROWSER_SPEC,
        'a frame in use for more than 30 seconds keeps drawing its message, with no ready timeout once it is ready',
      ],
    ],
  },
  {
    id: 'RV30',
    name: 'a single-diagram frame stays after its answer',
    workspace: CLIENT,
    file: FRAME,
    find: '  if (frame.scope === undefined || waitingForFrame.length > 0) {',
    replace: '  if (waitingForFrame.length > 0) {',
    kills: [
      [
        BROWSER_SPEC,
        'a diagram outside a message gets a frame of its own, sent mermaid and that diagram only, and removed as soon as it answers',
      ],
    ],
  },
  {
    id: 'RV41',
    name: 'a done frame is removed before its empty document loads',
    workspace: CLIENT,
    file: FRAME,
    find: '  iframe.srcdoc = BLANK_DOCUMENT;\n',
    replace: '  iframe.srcdoc = BLANK_DOCUMENT;\n  remove();\n',
    kills: [[BROWSER_SPEC, 'a done frame loads its empty document before it is removed']],
  },
  {
    id: 'RV42',
    name: 'a frame dropped for navigating is removed without the empty document',
    workspace: CLIENT,
    file: FRAME,
    find: '      removeFrame(iframe);',
    replace:
      '      if (frame.loads > 1) {\n        iframe.remove();\n      } else {\n        removeFrame(iframe);\n      }',
    kills: [
      [
        FRAME_READY_SPEC,
        'a frame that never reports ready is given an empty document when it is dropped for loading a second one',
      ],
    ],
  },
  {
    id: 'RV43',
    name: "a reply streaming under its preliminary id is scoped by the diagram's index",
    workspace: CLIENT,
    file: MERMAID_VIEW,
    find: '    renderScope = `${renderScope}${instanceId}`;',
    replace: '    renderScope = `${renderScope}${id}`;',
    kills: [
      [
        MERMAID_VIEW_SPEC,
        'Mermaid Artifact expansion gives a later reply streaming under the same preliminary id a scope of its own',
      ],
    ],
  },
  {
    id: 'D1',
    name: 'the reply pipeline passes a data: image address through to the image component',
    workspace: CLIENT,
    file: MARKDOWN_BLOCKS,
    find: '            components={components}\n          >',
    replace:
      '            components={components}\n            urlTransform={(url: string) => url}\n          >',
    kills: [
      [
        REQUESTS_SPEC,
        `${REQUESTS} shows the placeholder for a data: image, with no img and no frame`,
      ],
    ],
  },
  {
    id: 'A1',
    name: 'the share view opens the artifact panel by itself',
    workspace: CLIENT,
    file: SHARE_ARTIFACTS,
    find: '    artifactsVisibility === true && artifactsContextValue != null && hasSelectedArtifact;',
    replace:
      '    artifactsVisibility === true &&\n    artifactsContextValue != null &&\n    (hasSelectedArtifact || Object.values(artifacts ?? {}).some((artifact) => artifact != null));',
    kills: [
      [
        PREVIEW_REQUESTS_SPEC,
        `${PREVIEW_REQUESTS} (b) opens no panel and makes no remote request on a shared link until a row is clicked and Run`,
      ],
    ],
  },
  {
    id: 'A2',
    name: 'the streaming auto-select runs the preview it selects',
    workspace: CLIENT,
    file: USE_ARTIFACTS,
    find: '    setCurrentArtifactId(latestArtifactId);\n',
    replace:
      "    setCurrentArtifactId(latestArtifactId);\n    setRanPreviews((prev) => new Map(prev).set(latestArtifactId, latestArtifact?.content ?? ''));\n",
    kills: [
      [RUN_SPEC, 'Run is not carried to an artifact that streams in while the panel is open'],
      [
        PREVIEW_REQUESTS_SPEC,
        `${PREVIEW_REQUESTS} (a) makes no request to the bundler or the artifact hosts when a new artifact streams in after the panel was opened once`,
      ],
      [
        PREVIEW_REQUESTS_SPEC,
        `${PREVIEW_REQUESTS} (a) does not carry a Run to an artifact that streams in after it`,
      ],
    ],
  },
  {
    id: 'A3',
    name: 'the preview mounts without Run (the card is bypassed)',
    workspace: CLIENT,
    file: SANDBOX_TABS,
    find: '        {isPreviewRun ? (',
    replace: '        {isPreviewRun || artifact.id !== "" ? (',
    kills: [
      [
        RUN_SPEC,
        'the Run card shows the bundler host, the line saying the code is sent there, and the source hosts',
      ],
      [
        PREVIEW_REQUESTS_SPEC,
        `${PREVIEW_REQUESTS} (c) makes no remote request when the panel is first opened, and only the bundler request after Run`,
      ],
    ],
  },
  {
    id: 'A4',
    name: 'the card hides the bundler host',
    workspace: CLIENT,
    file: RUN_CARD,
    find: "localize('com_ui_artifact_run_sent_to', { 0: bundlerHost })",
    replace: "localize('com_ui_artifact_run_sent_to', { 0: '' })",
    kills: [
      [
        RUN_SPEC,
        'the Run card shows the bundler host, the line saying the code is sent there, and the source hosts',
      ],
      [
        PREVIEW_REQUESTS_SPEC,
        `${PREVIEW_REQUESTS} (c) makes no remote request when the panel is first opened, and only the bundler request after Run`,
      ],
    ],
  },
  {
    id: 'A5',
    name: "the card names Sandpack's host when the install hosts its own bundler",
    workspace: CLIENT,
    file: BUNDLER,
    find: '  const configured = buildSandpackOptions(template, startupConfig)?.bundlerURL;',
    replace: "  const configured = '' as string | undefined;",
    kills: [
      [RUN_SPEC, 'the Run card shows a self-hosted bundler URL as its own host'],
      [
        BUNDLER_SPEC,
        "previewBundlerHost names the install's own bundler host when SANDPACK_BUNDLER_URL is set",
      ],
    ],
  },
  {
    id: 'A6',
    name: 'the Run state is carried to a different artifact',
    workspace: CLIENT,
    file: USE_ARTIFACTS,
    find: "    ranPreviews.get(currentArtifact.id) === (currentArtifact.content ?? '');",
    replace: '    ranPreviews.size > 0;',
    kills: [[RUN_SPEC, 'Run mounts the preview for that artifact only']],
  },
  {
    id: 'A7',
    name: 'the Run state is carried to a new version of the same artifact',
    workspace: CLIENT,
    file: USE_ARTIFACTS,
    find: "    ranPreviews.get(currentArtifact.id) === (currentArtifact.content ?? '');",
    replace: '    ranPreviews.has(currentArtifact.id);',
    kills: [[RUN_SPEC, 'Run is needed again for a new version of the same artifact']],
  },
  {
    id: 'A8',
    name: 'the card lists source addresses with their path and query',
    workspace: CLIENT,
    file: BUNDLER,
    find: '        found.push(url.host);',
    replace: '        found.push(url.href);',
    kills: [
      [
        RUN_SPEC,
        'the Run card shows the bundler host, the line saying the code is sent there, and the source hosts',
      ],
      [BUNDLER_SPEC, 'findSourceHosts reads hosts only, never a path, query or credentials'],
    ],
  },
  {
    id: 'A9',
    name: "Run is offered before the install's settings have loaded",
    workspace: CLIENT,
    file: RUN_CARD,
    find: 'disabled={bundlerHost == null}',
    replace: 'disabled={false}',
    kills: [
      [
        RUN_SPEC,
        "the Run card waits for the install's settings before it says where the code goes or offers Run",
      ],
    ],
  },
  {
    id: 'HP1',
    name: 'the card skips protocol-relative addresses',
    workspace: CLIENT,
    file: BUNDLER,
    find: String.raw`|(?<![\w/\\]|[\w+.-]:)[/\\]{2,})`,
    replace: ')',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads a protocol-relative address in an attribute, which a browser loads from that host',
      ],
      [RUN_SPEC, 'the Run card lists a host the code names without a scheme'],
    ],
  },
  {
    id: 'HP2',
    name: 'the card skips ws: and wss: addresses',
    workspace: CLIENT,
    file: BUNDLER,
    find: '(?:https?|wss?):',
    replace: '(?:https?):',
    kills: [
      [BUNDLER_SPEC, 'findSourceHosts reads a wss: address, which a browser loads from that host'],
      [BUNDLER_SPEC, 'findSourceHosts reads a ws: address, which a browser loads from that host'],
    ],
  },
  {
    id: 'HP3',
    name: 'the card reads a scheme only when two forward slashes follow it',
    workspace: CLIENT,
    file: BUNDLER,
    find: String.raw`:[/\\]*|`,
    replace: String.raw`:(?:\/\/|\\\/\\\/)|`,
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads https: with backslashes, which a browser loads from that host',
      ],
      [
        BUNDLER_SPEC,
        'findSourceHosts reads http: with one slash, which a browser loads from that host',
      ],
    ],
  },
  {
    id: 'HP4',
    name: 'the card needs at least one slash after the scheme',
    workspace: CLIENT,
    file: BUNDLER,
    find: String.raw`:[/\\]*|`,
    replace: String.raw`:[/\\]+|`,
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads http: with no slash, which a browser loads from that host',
      ],
    ],
  },
  {
    id: 'HP5',
    name: 'the card reads an address without the preview as its base',
    workspace: CLIENT,
    file: BUNDLER,
    find: '  for (const base of [PREVIEW_BASE, undefined]) {',
    replace: '  for (const base of [undefined]) {',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads a protocol-relative address in an attribute, which a browser loads from that host',
      ],
    ],
  },
  {
    id: 'RA2',
    name: 'content that only adds to the version that ran counts as already run',
    workspace: CLIENT,
    file: USE_ARTIFACTS,
    find: "    ranPreviews.get(currentArtifact.id) === (currentArtifact.content ?? '');",
    replace:
      "    (currentArtifact.content ?? '').startsWith(ranPreviews.get(currentArtifact.id) ?? '\\u0000');",
    kills: [
      [
        RUN_SPEC,
        'Run is needed again when the content grows past the version that ran, or changes at the same length',
      ],
    ],
  },
  {
    id: 'RA3',
    name: 'a change of the same length counts as already run',
    workspace: CLIENT,
    file: USE_ARTIFACTS,
    find: "    ranPreviews.get(currentArtifact.id) === (currentArtifact.content ?? '');",
    replace:
      "    ranPreviews.get(currentArtifact.id)?.length === (currentArtifact.content ?? '').length;",
    kills: [
      [
        RUN_SPEC,
        'Run is needed again when the content grows past the version that ran, or changes at the same length',
      ],
    ],
  },
  {
    id: 'RA5c',
    name: 'the card drops IP hosts',
    workspace: CLIENT,
    file: BUNDLER,
    find: '        found.push(url.host);',
    replace: '        found.push(...(/^[\\d[]/.test(url.host) ? [] : [url.host]));',
    kills: [[BUNDLER_SPEC, 'findSourceHosts reads IPv4 and IPv6 hosts']],
  },
  {
    id: 'RA8',
    name: "the card reads hosts from the artifact's own files, not the edited code",
    workspace: CLIENT,
    file: RUN_CARD,
    find: 'findPreviewHosts(withEditedCode(files, fileKey, currentCode), template, startupConfig)',
    replace: 'findPreviewHosts(files, template, startupConfig)',
    kills: [
      [
        RUN_SPEC,
        "the Run card shows the editor's text, and the hosts in it, once the user has edited the code",
      ],
    ],
  },
  {
    id: 'RA9',
    name: "the card shows the artifact's own code, not the edited code",
    workspace: CLIENT,
    file: SANDBOX_TABS,
    find: "code={editedCode ?? artifact.content ?? ''}",
    replace: "code={artifact.content ?? ''}",
    kills: [
      [
        RUN_SPEC,
        "the Run card shows the editor's text, and the hosts in it, once the user has edited the code",
      ],
    ],
  },
  {
    id: 'HP6',
    name: 'the card reads at most two slashes after a scheme',
    workspace: CLIENT,
    file: BUNDLER,
    find: String.raw`:[/\\]*|`,
    replace: String.raw`:[/\\]{0,2}|`,
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads https: with three slashes, which a browser loads from that host',
      ],
      [
        BUNDLER_SPEC,
        'findSourceHosts reads wss: with three slashes, which a browser loads from that host',
      ],
    ],
  },
  {
    id: 'HP7',
    name: 'the card reads exactly two slashes for a protocol-relative address',
    workspace: CLIENT,
    file: BUNDLER,
    find: String.raw`[/\\]{2,})`,
    replace: String.raw`[/\\]{2})`,
    kills: [
      [BUNDLER_SPEC, 'findSourceHosts reads three slashes, which a browser loads from that host'],
    ],
  },
  {
    id: 'HP8',
    name: 'the card skips a protocol-relative address after any colon',
    workspace: CLIENT,
    file: BUNDLER,
    find: String.raw`(?<![\w/\\]|[\w+.-]:)`,
    replace: String.raw`(?<![\w:/\\])`,
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads a markdown reference definition with no space after its colon, which a browser loads from that host',
      ],
    ],
  },
  {
    id: 'HP9',
    name: 'the card reads addresses only against the https preview',
    workspace: CLIENT,
    file: BUNDLER,
    find: '  for (const base of [PREVIEW_BASE, undefined]) {',
    replace: '  for (const base of [PREVIEW_BASE]) {',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads https:host and https:/host as a frame with a data: address does',
      ],
    ],
  },
  {
    id: 'HP10',
    name: 'the card ends a host at a character a user name can hold',
    workspace: CLIENT,
    file: BUNDLER,
    find: '      if (nextAt >= authorityEnd) {',
    replace: '      if (nextAt >= authorityEnd || start >= 0) {',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads the host after a user name that holds a character ending a host',
      ],
    ],
  },
  {
    id: 'DC1',
    name: 'the card also lists the text before a user name as a host (a decoy)',
    workspace: CLIENT,
    file: BUNDLER,
    find: '      extendedTo = authorityEnd;\n',
    replace: '      extendedTo = authorityEnd;\n      readAddress(match[0]);\n',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts names only the host after a user name holding a brace, never the text before the @',
      ],
      [
        BUNDLER_SPEC,
        'findSourceHosts names only the host after a user name holding a less-than sign, never the text before the @',
      ],
    ],
  },
  {
    id: 'DC2',
    name: 'the card reads past a quote or ) to an @ as if it were a user name',
    workspace: CLIENT,
    file: BUNDLER,
    find: '      if (ADDRESS_CLOSE.test(source.slice(end, lastAt))) {',
    replace: '      if (ADDRESS_CLOSE.test(source.slice(end, end))) {',
    kills: [[BUNDLER_SPEC, 'findSourceHosts names no host it cannot tell from a user name']],
  },
  {
    id: 'DC3',
    name: 'the host after a user name runs on past a quote or )',
    workspace: CLIENT,
    file: BUNDLER,
    find: '      HOST_END.lastIndex = lastAt + 1;\n      const hostEnd = HOST_END.exec(source)?.index ?? source.length;\n',
    replace: '      const hostEnd = authorityEnd;\n',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts names only the host after a user name holding a closing brace, never the text before the @',
      ],
    ],
  },
  {
    id: 'DE1',
    name: 'an address holding an HTML entity is listed',
    workspace: CLIENT,
    file: BUNDLER,
    find: '      if (DECODED_IN.test(match[0]) || DECODED_AFTER.test(source.slice(end, end + 8))) {',
    replace: '      if (DECODED_AFTER.test(source.slice(end, end + 8))) {',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts names no host when an HTML entity can change the address before the URL parser reads it',
      ],
    ],
  },
  {
    id: 'DE2',
    name: 'an address followed by an escape, a tab or a line break is listed',
    workspace: CLIENT,
    file: BUNDLER,
    find: '      if (DECODED_IN.test(match[0]) || DECODED_AFTER.test(source.slice(end, end + 8))) {',
    replace: '      if (DECODED_IN.test(match[0])) {',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts names no host when a JS hex escape can change the address before the URL parser reads it',
      ],
    ],
  },
  {
    id: 'DE3',
    name: 'whitespace ends the host part again',
    workspace: CLIENT,
    file: BUNDLER,
    find: 'const AUTHORITY_END = /[\\\\/?#]/g;',
    replace: 'const AUTHORITY_END = /[\\s\\\\/?#]/g;',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts names no host when a space can change the address before the URL parser reads it',
      ],
    ],
  },
  {
    id: 'DE4',
    name: 'whitespace or an HTML entity between the address and the @ no longer stops the user-name reading',
    workspace: CLIENT,
    file: BUNDLER,
    find: 'const ADDRESS_CLOSE = /["\'`)>\\s&]/;',
    replace: 'const ADDRESS_CLOSE = /["\'`)>]/;',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts names no host when a space can change the address before the URL parser reads it',
      ],
    ],
  },
  {
    id: 'RD1',
    name: 'a > between the address and the @ no longer stops the user-name reading',
    workspace: CLIENT,
    file: BUNDLER,
    find: 'const ADDRESS_CLOSE = /["\'`)>\\s&]/;',
    replace: 'const ADDRESS_CLOSE = /["\'`)\\s&]/;',
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts names no host past a > that could end the address before a user name',
      ],
    ],
  },
  {
    id: 'RD2',
    name: 'the host after the first @ is read, not the last',
    workspace: CLIENT,
    file: BUNDLER,
    find: '      HOST_END.lastIndex = lastAt + 1;\n',
    replace: "      HOST_END.lastIndex = source.indexOf('@', end) + 1;\n",
    kills: [
      [
        BUNDLER_SPEC,
        'findSourceHosts reads the host after the last @ of a user name, not the first',
      ],
    ],
  },
  {
    id: 'RD4',
    name: "only a word character before a colon marks a scheme's //",
    workspace: CLIENT,
    file: BUNDLER,
    find: String.raw`(?<![\w/\\]|[\w+.-]:)`,
    replace: String.raw`(?<![\w/\\]|\w:)`,
    kills: [
      [BUNDLER_SPEC, 'findSourceHosts skips // after any scheme, whatever characters end its name'],
    ],
  },
];

const args = process.argv.slice(2);
let only;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/image-loading-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
    );
    process.exit(2);
  }
}
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted
  ? MUTANTS.filter((m) => wanted.some((w) => m.id === w || m.name.includes(w)))
  : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'image-loading-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

function restoreAll() {
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
}

function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Runs one spec in its workspace; returns { name -> { status, assertion } } and whether it ran. */
function runSpec(workspace, spec, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, '--coverage=false', '--json', `--outputFile=${out}`, '--silent'],
    { cwd: join(ROOT, workspace), encoding: 'utf8', env: { ...process.env, CI: '1' } },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, results: {} };
  }
  const suite = report.testResults[0];
  const ran =
    Boolean(suite) &&
    !/Test suite failed to run/.test(suite.message ?? '') &&
    report.numRuntimeErrorTestSuites === 0;
  const results = {};
  for (const name of names) {
    const found = suite?.assertionResults?.find((r) => r.fullName === name);
    results[name] = found
      ? {
          status: found.status,
          assertion: (found.failureDetails ?? []).some((d) => d && d.matcherResult),
        }
      : { status: 'missing', assertion: false };
  }
  return { ran, results };
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Runs the named browser tests with Playwright (Chromium, against the client's Vite dev server);
 * returns { name -> { status, assertion } } and whether the run reached the tests.
 */
function runPlaywright(names) {
  const out = join(scratch, `pw-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    process.execPath,
    [
      join(ROOT, 'node_modules/@playwright/test/cli.js'),
      'test',
      '--config',
      'e2e/playwright.config.diagrams.ts',
      '--reporter=json',
      '--grep',
      names.map(escapeRegExp).join('|'),
    ],
    {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: {
        ...process.env,
        CI: '1',
        PLAYWRIGHT_JSON_OUTPUT_FILE: out,
        E2E_DIAGRAMS_PORT: '47844',
      },
    },
  );
  if (run.signal === 'SIGINT' || run.signal === 'SIGTERM') stop(run.signal);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    return { ran: false, results: {} };
  }
  const found = new Map();
  const walk = (suite, titles) => {
    const path = suite.file === suite.title ? titles : [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      const result = spec.tests?.[0]?.results?.at(-1);
      found.set([...path, spec.title].join(' '), {
        status: result?.status === 'timedOut' ? 'failed' : (result?.status ?? 'missing'),
        assertion: (result?.errors ?? []).some((error) => /\bexpect\(/.test(error.message ?? '')),
      });
    }
    for (const child of suite.suites ?? []) walk(child, path);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  const results = {};
  for (const name of names) {
    results[name] = found.get(name) ?? { status: 'missing', assertion: false };
  }
  return { ran: (report.errors ?? []).length === 0, results };
}

/** Runs every named test, grouped by spec; returns a map "spec\u0000name" -> result, or null if a spec didn't run. */
function runKills(workspace, kills) {
  const bySpec = new Map();
  for (const [spec, name] of kills) {
    bySpec.set(spec, [...(bySpec.get(spec) ?? []), name]);
  }
  const results = new Map();
  for (const [spec, names] of bySpec) {
    const run = spec === BROWSER_SPEC ? runPlaywright(names) : runSpec(workspace, spec, names);
    if (!run.ran) {
      return { ran: false, spec, results };
    }
    for (const name of names) results.set(`${spec}\u0000${name}`, run.results[name]);
  }
  return { ran: true, results };
}

let problems = 0;
const rows = [];

console.log('-- control run (unmutated)');
for (const workspace of [...new Set(selected.map((m) => m.workspace))]) {
  const kills = selected
    .filter((m) => m.workspace === workspace)
    .flatMap((m) => m.kills)
    .filter(([spec, name], i, all) => all.findIndex(([s, n]) => s === spec && n === name) === i);
  const control = runKills(workspace, kills);
  await tick();
  for (const [spec, name] of kills) {
    const result = control.results.get(`${spec}\u0000${name}`);
    if (!control.ran || result?.status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: "${name}" (${workspace}/${spec}) is ${control.ran ? result?.status : 'not run'} on the unmutated code`,
      );
    }
  }
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log('ok control: every named test passes on the unmutated code');

for (const mutant of selected) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${mutant.file}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    if (mutant.workspace === SERVER) {
      execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    } else {
      execFileSync('npx', ['tsc', '--noEmit'], {
        cwd: join(ROOT, mutant.workspace),
        stdio: 'pipe',
      });
    }
    const run = runKills(mutant.workspace, mutant.kills);
    const killedBy = [];
    if (!run.ran) {
      console.log(`   ${mutant.id}: ${run.spec} did not run (crash, not a kill)`);
    }
    for (const [spec, name] of run.ran ? mutant.kills : []) {
      const result = run.results.get(`${spec}\u0000${name}`);
      if (result?.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result?.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    if (killedBy.length) {
      verdict = 'KILLED';
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${killedBy.join('; ')}`);
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    const detail = `${error.stdout ?? ''}${error.message}`.split('\n').find((line) => line.trim());
    console.log(`FAIL ${mutant.id} ${mutant.name}: does not compile: ${detail} (not a kill)`);
  } finally {
    writeFileSync(path, original);
    mutated.delete(path);
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| id | mutant | verdict |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\n${problems} problem(s)`
    : `\nall ${rows.length} mutants killed by a named test failing on an assertion`,
);
process.exit(problems ? 1 : 0);
