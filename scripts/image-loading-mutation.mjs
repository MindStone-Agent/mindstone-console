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
const MERMAID_UTILS = 'client/src/utils/mermaid.ts';
const MERMAID_VIEW = 'client/src/components/Messages/Content/Mermaid/Mermaid.tsx';
const SKILL_RENDERER = 'client/src/components/Skills/display/SkillMarkdownRenderer.tsx';
const SOURCES_SPEC = 'src/utils/diagram/__tests__/sources.spec.ts';
const HOOK_SPEC = 'src/hooks/Mermaid/__tests__/useMermaidSources.spec.tsx';
const MERMAID_FILES_SPEC = 'src/utils/__tests__/mermaid.test.ts';
const MERMAID_VIEW_SPEC = 'src/components/Messages/Content/Mermaid/Mermaid.test.tsx';
const SKILL_SPEC = 'src/components/Skills/display/__tests__/SkillMarkdownRenderer.spec.tsx';
const HOOK = 'useMermaid and diagrams that load from other hosts';
const PREVIEW = 'artifact preview of a diagram that loads from other hosts';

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
        `${HOOK} makes no request to the other host for an image shape, and never calls mermaid`,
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
        `${HOOK} makes no request to the other host for a sequence actor icon, and never calls mermaid`,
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
        `${HOOK} makes no request to the other host for a CSS url() in a classDef, and never calls mermaid`,
      ],
    ],
  },
  {
    id: 'M4',
    name: 'CSS escapes in a function name are not resolved',
    workspace: CLIENT,
    file: SOURCES,
    find: 'const name = unescapeCss(match[1]).toLowerCase();',
    replace: 'const name = match[1].toLowerCase();',
    kills: [[SOURCES_SPEC, 'CSS resources finds an escaped url()']],
  },
  {
    id: 'M5',
    name: 'image-set() and the other string-taking image functions are not checked',
    workspace: CLIENT,
    file: SOURCES,
    find: '    if (IMAGE_FUNCTIONS.has(name)) {',
    replace: '    if (IMAGE_FUNCTIONS.has(`${name}-unchecked`)) {',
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
    find: "    if (block.includes('\\\\') || YAML_INDIRECTION.test(block)) {",
    replace: '    if (block.length < 0) {',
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
    find: '    if (/[<&]/.test(text)) {',
    replace: '    if (text.length < 0) {',
    kills: [
      [
        SOURCES_SPEC,
        'sequence actor icons refuses to read text with markup, which mermaid would sanitize before parsing',
      ],
    ],
  },
  {
    id: 'M9',
    name: 'the preview treats a relative path as local',
    workspace: CLIENT,
    file: SOURCES,
    find: 'return /^[a-z][a-z\\d+.-]*:\\/\\//i.test(trimmed) && isInstallSource(trimmed);',
    replace: 'return isInstallSource(trimmed);',
    kills: [
      [
        MERMAID_FILES_SPEC,
        `${PREVIEW} refuses a relative image path, which the preview would request from its own origin`,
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
    find: '    if (remoteSources.length > 0) {\n      throw new RemoteDiagramSourcesError(remoteSources);\n    }\n',
    replace: '',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} makes no request to the other host for an image shape, and never calls mermaid`,
      ],
    ],
  },
  {
    id: 'G2',
    name: 'the chat passes mermaid no locks',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      ...MERMAID_LOCKS,\n',
    replace: '',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} locks the label sanitizer, HTML labels and CSS options against the diagram's own directives`,
      ],
    ],
  },
  {
    id: 'G3',
    name: 'the chat leaves HTML labels to the caller',
    workspace: CLIENT,
    file: USE_MERMAID,
    find: '      htmlLabels: false,\n',
    replace: '',
    kills: [
      [
        HOOK_SPEC,
        `${HOOK} locks the label sanitizer, HTML labels and CSS options against the diagram's own directives`,
      ],
    ],
  },
  {
    id: 'G4',
    name: 'the artifact preview renders a diagram without checking it',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: 'const remoteSources = findRemoteDiagramSources(content, isInstallSourceFromPreview);',
    replace: "const remoteSources = findRemoteDiagramSources('', isInstallSourceFromPreview);",
    kills: [
      [
        MERMAID_FILES_SPEC,
        `${PREVIEW} shows a notice instead of rendering an image shape, and keeps the source`,
      ],
    ],
  },
  {
    id: 'G5',
    name: 'the artifact preview passes mermaid no locks',
    workspace: CLIENT,
    file: MERMAID_UTILS,
    find: '      secure: ${JSON.stringify(MERMAID_LOCKS.secure)},\n',
    replace: '',
    kills: [
      [
        MERMAID_FILES_SPEC,
        `${PREVIEW} locks the preview's label sanitizer and the keys a diagram's directive may not set`,
      ],
    ],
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
    find: '    return url.host || null;',
    replace: '    return url.href || null;',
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

/** Runs every named test, grouped by spec; returns a map "spec\u0000name" -> result, or null if a spec didn't run. */
function runKills(workspace, kills) {
  const bySpec = new Map();
  for (const [spec, name] of kills) {
    bySpec.set(spec, [...(bySpec.get(spec) ?? []), name]);
  }
  const results = new Map();
  for (const [spec, names] of bySpec) {
    const run = runSpec(workspace, spec, names);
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
