#!/usr/bin/env node
/**
 * Mutation check for a User's own agents through the Console (console #267): routes/mindstoneUserAgents.js and
 * its mount (routes/mindstoneMounts.js), and the Admin pages' proxy that must not reach /user. Each mutant
 * breaks one guarantee in the real code; the test named for that guarantee must then fail on an assertion. A
 * mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check`);
 * - the spec loads and runs with it (a suite that failed to run is NOT a kill, and the table says so);
 * - one of its named tests fails with an assertion (jest's matcher result); a test that died on an error is
 *   NOT a kill;
 * - the same named tests pass on the unmutated code (the control run, done first).
 * Every file is restored after its mutant, and also when the run stops early: on SIGINT (Ctrl-C) or
 * SIGTERM, on a thrown error, or on any other exit. The api workspace's specs load @librechat/api from
 * packages/api/dist: build it first (`npm run build:api`).
 *
 *   node scripts/mindstone-user-agents-mutation.mjs               # every mutant
 *   node scripts/mindstone-user-agents-mutation.mjs --only M4,M7  # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed". A mutant whose text isn't
 * found exactly once is NOT APPLIED and fails the run too (exit 1): a mutant that can't be applied is a check that
 * can't fail.
 *
 *   node scripts/mindstone-user-agents-mutation.mjs --self-test  # shows that: a planted stale anchor fails a run
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = join(ROOT, 'api');
const ROUTER = 'api/server/routes/mindstoneUserAgents.js';
const MOUNTS = 'api/server/routes/mindstoneMounts.js';
const PROXY = 'api/server/routes/mindstone.js';
const SPEC = 'server/routes/__tests__/mindstoneUserAgents.spec.js';
/** The entry points' own spec: the mount order is read from index.js and experimental.js. */
const ENTRY_SPEC = 'server/experimental.spec.js';
const INDEX_JS = 'api/server/index.js';
const EXPERIMENTAL_JS = 'api/server/experimental.js';

const TABLE = 'the route table';
const WHO = 'who the gateway is told';
const IDS = 'the id rule and what is not forwarded';
const IF_MATCH = 'If-Match';
const CACHE = 'cache and limiter';
const LIMITER = `${CACHE} the per-user limiter`;
const MAPPING = 'the answer mapping';
const ENTRY = 'MindStone mount order (#267)';

const T = {
  MT1: `${TABLE} MT1 a User reaches the router: it is mounted ahead of the Admin pages`,
  F_OPTIONS: `${TABLE} F forwards: GET /options`,
  F_PATCH: `${TABLE} F forwards: PATCH /${'ua-aaaaaaaaaaaa'}`,
  T1: `${TABLE} T1 a DELETE waits 45 s for the gateway, every other forward 15 s`,
  W1: `${WHO} W1 a User is sent with their own id and role USER, never admin, signed over exactly what was received`,
  W4: `${WHO} W4 a custom role with every admin capability is sent as its own role, never admin`,
  FG1: `${WHO} FG1 forged identity from the browser is replaced: headers, signature, query and body owner`,
  W5: `${WHO} W5 a refusal of the signed identity is a 502 with the gateway's own sentence and code, never a 401 or 403`,
  ID1: `${IDS} ID1 a 61-character id after ua- reaches the gateway, on PATCH and DELETE`,
  ID2: `${IDS} ID2 an id outside the gateway's check gets its not-found answer, and nothing reaches the gateway`,
  ID3: `${IDS} ID3 the router's refusal has the same bytes as the gateway's not-found passed through`,
  ID4: `${IDS} ID4 the approvals routes and every other path get the gateway's plain not-found, never forwarded`,
  AP1: `${IDS} AP1 the Admin pages' proxy never reaches the gateway's /user routes`,
  IM1: `${IF_MATCH} IM1 PATCH and DELETE carry ?ifMatch= to the gateway as If-Match`,
  IM3: `${IF_MATCH} IM3 a weak, wildcard or malformed ifMatch is refused with 400, never sent on or dropped`,
  C1: `${CACHE} C1 Cache-Control: private, no-store on every answer, refusals included`,
  L1: `${LIMITER} L1 the 11th request in a second from one user is 429, and the gateway saw 10`,
  L2: `${LIMITER} L2 the count is shared with the plan route, and one user's count never holds back another`,
  X2: `${MAPPING} X2 any other 5xx is a generic 502, with none of the gateway text`,
  X3: `${MAPPING} X3 503 no_models and 503 busy are shown as sent; anything else in them is the generic 502`,
  X4: `${MAPPING} X4 a gateway 401 for the Console's credentials is a 502, never a 401`,
  W7: `${WHO} W7 the gateway not configured: 503, and nothing is sent`,
  W8: `${WHO} W8 a 401 with a code the Console does not know, or a known code with other text, is the generic 502`,
  LT1: `${IDS} LT1 a percent-encoded literal segment is an id, as at the gateway: GET and PATCH on /option%73 get its own answers`,
  RS1: `${IDS} RS1 each spelling of a route is read as the gateway reads its own path, on every method and under any Host: anything it doesn't take as that route gets its own answer, and nothing else is sent`,
  LG1: `${MAPPING} LG1 the log names the route, method, status and code, never a body, an etag, a user or a token`,
  O_INDEX: `${ENTRY} index.js mounts a User's own agents ahead of the Admin pages, only through mindstoneMounts.js`,
  O_EXPERIMENTAL: `${ENTRY} experimental.js mounts a User's own agents ahead of the Admin pages, only through mindstoneMounts.js`,
  X4B: `${MAPPING} X4b a create answered 401 by the gateway: the browser gets 502, and exactly one create reached the gateway`,
};

const CACHE_FIRST = `router.use((_req, res, next) => {
  // Every answer, the sign-in and limiter refusals included: each user's agents are their own.
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(requireJwtAuth);
// Each signed-in user: at most 10 requests a second, shared with usage, plan and model names.
router.use(mindStoneUserLimiter);
`;
const CACHE_LAST = `router.use(requireJwtAuth);
// Each signed-in user: at most 10 requests a second, shared with usage, plan and model names.
router.use(mindStoneUserLimiter);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
`;
const OPTIONS_ROW = `  {
    name: 'options',
    segments: ['options'],
    methods: { GET: {} },
    notAllowed: 'This route takes GET.',
    gatewayPath: () => '/user/agents/options',
  },
`;
const AGENT_ROW_START = `  {
    name: 'agent',
`;
const APPROVALS_ROW = `  {
    name: 'approvals',
    segments: [{ param: 'agentId', check: (id) => USER_AGENT_ID.test(id) }, 'approvals'],
    methods: { GET: {} },
    notAllowed: 'This route takes GET.',
    gatewayPath: ({ agentId }) => \`/user/agents/\${encodeURIComponent(agentId)}/approvals\`,
  },
`;

/** Each mutant: the guarantee it breaks, one exact replacement, and the tests (full names in SPEC) any of which must kill it. */
const MUTANTS = [
  {
    id: 'M1',
    name: 'mounted after the Admin pages (a User never reaches the router)',
    file: MOUNTS,
    find: "  app.use('/api/mindstone/agents', routes.mindstoneUserAgents);\n  app.use('/api/mindstone', routes.mindstone);\n",
    replace:
      "  app.use('/api/mindstone', routes.mindstone);\n  app.use('/api/mindstone/agents', routes.mindstoneUserAgents);\n",
    kills: [T.MT1],
  },
  {
    id: 'M2',
    name: 'the options row left out (options not forwarded)',
    file: ROUTER,
    find: OPTIONS_ROW,
    replace: '',
    kills: [T.F_OPTIONS],
  },
  {
    id: 'M3',
    name: 'PATCH left out of the agent row (a change not forwarded)',
    file: ROUTER,
    find: '      PATCH: { body: true, ifMatch: true },\n',
    replace: '',
    kills: [T.F_PATCH],
  },
  {
    id: 'M4',
    name: 'the id rule one short at the top ({1,60}: a 61-character id refused)',
    file: ROUTER,
    find: 'const USER_AGENT_ID = /^ua-[a-z0-9]{1,61}$/;',
    replace: 'const USER_AGENT_ID = /^ua-[a-z0-9]{1,60}$/;',
    kills: [T.ID1],
  },
  {
    id: 'M5',
    name: 'the id rule one long at the top ({1,62}: a 62-character id forwarded)',
    file: ROUTER,
    find: 'const USER_AGENT_ID = /^ua-[a-z0-9]{1,61}$/;',
    replace: 'const USER_AGENT_ID = /^ua-[a-z0-9]{1,62}$/;',
    kills: [T.ID2],
  },
  {
    id: 'M6',
    name: 'the id rule made case-insensitive (UA-abc forwarded)',
    file: ROUTER,
    find: 'const USER_AGENT_ID = /^ua-[a-z0-9]{1,61}$/;',
    replace: 'const USER_AGENT_ID = /^ua-[a-z0-9]{1,61}$/i;',
    kills: [T.ID2],
  },
  {
    id: 'M7',
    name: "the refusal not the gateway's bytes (its own sentence)",
    file: ROUTER,
    find: "  error: 'there is no agent with that id that this request can use',\n",
    replace: "  error: 'not an agent id',\n",
    kills: [T.ID3],
  },
  {
    id: 'M8',
    name: 'every caller sent as role admin',
    file: ROUTER,
    find: "role: String(req.user?.role ?? '')",
    replace: "role: 'admin'",
    kills: [T.W1, T.W4],
  },
  {
    id: 'M9',
    name: "the browser's x-mindstone-user-id taken over the session's",
    file: ROUTER,
    find: '  const userId = req.user?.id ?? req.user?._id;\n',
    replace:
      "  const userId = req.headers['x-mindstone-user-id'] ?? req.user?.id ?? req.user?._id;\n",
    kills: [T.FG1],
  },
  {
    id: 'M10',
    name: "the browser's query string sent on to the gateway",
    file: ROUTER,
    find: '      path: row.gatewayPath(params),\n',
    replace:
      "      path: row.gatewayPath(params),\n      query: req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '',\n",
    kills: [T.FG1],
  },
  {
    id: 'M11',
    name: 'a refusal of the signed identity not turned into a 502',
    file: ROUTER,
    find: '    const refusal = identityRefusal(response.status, json);\n',
    replace: '    const refusal = undefined;\n',
    kills: [T.W5],
  },
  {
    id: 'M12',
    name: 'ifMatch not sent as If-Match',
    file: ROUTER,
    find: "      headers['if-match'] = ifMatch;\n",
    replace: '',
    kills: [T.IM1],
  },
  {
    id: 'M13',
    name: 'a malformed ifMatch sent on, not refused',
    file: ROUTER,
    find: '      if (typeof ifMatch !== \'string\' || ifMatch.length > 100 || !/^"[0-9a-f]+"$/.test(ifMatch)) {\n',
    replace: '      if (false) {\n',
    kills: [T.IM3],
  },
  {
    id: 'M14',
    name: 'Cache-Control set after sign-in and the limiter (their refusals lack it)',
    file: ROUTER,
    find: CACHE_FIRST,
    replace: CACHE_LAST,
    kills: [T.C1],
  },
  {
    id: 'M15',
    name: 'the per-user limiter left out',
    file: ROUTER,
    find: 'router.use(mindStoneUserLimiter);\n',
    replace: '',
    kills: [T.L1, T.L2],
  },
  {
    id: 'M16',
    name: 'every 5xx passed through',
    file: ROUTER,
    find: '    if (response.status >= 500) {\n',
    replace: '    if (false) {\n',
    kills: [T.X2],
  },
  {
    id: 'M17',
    name: '503 no_models not shown',
    file: ROUTER,
    find: "const SHOWN_503 = new Set(['no_models', 'busy']);",
    replace: "const SHOWN_503 = new Set(['busy']);",
    kills: [T.X3],
  },
  {
    id: 'M18',
    name: '503 busy not shown',
    file: ROUTER,
    find: "const SHOWN_503 = new Set(['no_models', 'busy']);",
    replace: "const SHOWN_503 = new Set(['no_models']);",
    kills: [T.X3],
  },
  {
    id: 'M19',
    name: "a gateway 401 for the Console's credentials passed through",
    file: ROUTER,
    find: '    if (response.status === 401) {\n',
    replace: '    if (false) {\n',
    kills: [T.X4, T.X4B, T.W8],
  },
  {
    id: 'M20',
    name: 'an approvals row added (the approvals list forwarded)',
    file: ROUTER,
    find: AGENT_ROW_START,
    replace: APPROVALS_ROW + AGENT_ROW_START,
    kills: [T.ID4],
  },
  {
    id: 'M21',
    name: "the Admin pages' allowlist given a user/agents row",
    file: PROXY,
    find: "  { method: 'GET', path: /^status$/ },\n",
    replace:
      "  { method: 'GET', path: /^status$/ },\n  { method: 'GET', path: /^user\\/agents$/ },\n",
    kills: [T.AP1],
  },
  {
    id: 'M22',
    name: 'a DELETE waits 15 s, not 45',
    file: ROUTER,
    find: 'const DELETE_TIMEOUT_MS = 45_000;',
    replace: 'const DELETE_TIMEOUT_MS = 15_000;',
    kills: [T.T1],
  },
  {
    id: 'M23',
    name: 'index.js mounts the Admin pages first, bypassing the helper (a User gets the Admin 403)',
    file: INDEX_JS,
    spec: ENTRY_SPEC,
    find: '  mountMindStoneRoutes(app, routes);\n',
    replace:
      "  app.use('/api/mindstone', routes.mindstone);\n  app.use('/api/mindstone/agents', routes.mindstoneUserAgents);\n",
    kills: [T.O_INDEX],
  },
  {
    id: 'M24',
    name: "index.js back to the single Admin mount (a User's agents not mounted)",
    file: INDEX_JS,
    spec: ENTRY_SPEC,
    find: '  mountMindStoneRoutes(app, routes);\n',
    replace: "  app.use('/api/mindstone', routes.mindstone);\n",
    kills: [T.O_INDEX],
  },
  {
    id: 'M25',
    name: 'experimental.js adds an Admin mount before the helper',
    file: EXPERIMENTAL_JS,
    spec: ENTRY_SPEC,
    find: '    mountMindStoneRoutes(app, routes);\n',
    replace:
      "    app.use('/api/mindstone', routes.mindstone);\n    mountMindStoneRoutes(app, routes);\n",
    kills: [T.O_EXPERIMENTAL],
  },
  {
    id: 'M26',
    name: "the role taken from the request body over the session's",
    file: ROUTER,
    find: "role: String(req.user?.role ?? '')",
    replace: "role: String(req.body?.role ?? req.user?.role ?? '')",
    kills: [T.FG1],
  },
  {
    id: 'M27',
    name: "the user id taken from the request body over the session's",
    file: ROUTER,
    find: '  const userId = req.user?.id ?? req.user?._id;\n',
    replace: '  const userId = req.body?.userId ?? req.user?.id ?? req.user?._id;\n',
    kills: [T.FG1],
  },
  {
    id: 'M28',
    name: "the role taken from a cookie over the session's",
    file: ROUTER,
    find: "role: String(req.user?.role ?? '')",
    replace: "role: String(req.cookies?.role ?? req.user?.role ?? '')",
    kills: [T.FG1],
  },
  {
    id: 'M29',
    name: "the browser's cookie and x-forwarded-for sent on to the gateway",
    file: ROUTER,
    find: '  const headers = {};\n',
    replace:
      "  const headers = { cookie: req.headers.cookie, 'x-forwarded-for': req.headers['x-forwarded-for'] };\n",
    kills: [T.FG1],
  },
  {
    id: 'M30',
    name: 'every browser x-mindstone-* header sent on to the gateway',
    file: ROUTER,
    find: '  const headers = {};\n',
    replace:
      "  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => name.startsWith('x-mindstone-')));\n",
    kills: [T.FG1],
  },
  {
    id: 'M31',
    name: 'Cache-Control dropped on the credentials 502',
    file: ROUTER,
    find: `      logger.error(logLine(row, method, "the gateway refused the Console's credentials (401)"));\n`,
    replace: `      logger.error(logLine(row, method, "the gateway refused the Console's credentials (401)"));\n      res.removeHeader('Cache-Control');\n`,
    kills: [T.C1],
  },
  {
    id: 'M32',
    name: 'Cache-Control dropped on the signed-identity 502',
    file: ROUTER,
    find: '      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === json.error;\n',
    replace:
      "      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === json.error;\n      res.removeHeader('Cache-Control');\n",
    kills: [T.C1],
  },
  {
    id: 'M33',
    name: 'Cache-Control dropped on the fetch-error 502',
    file: ROUTER,
    find: '    logger.warn(logLine(row, method, `the gateway could not be reached (${error?.name})`));\n',
    replace:
      "    logger.warn(logLine(row, method, `the gateway could not be reached (${error?.name})`));\n    res.removeHeader('Cache-Control');\n",
    kills: [T.C1],
  },
  {
    id: 'M34',
    name: 'a fetch error logged with its message and cause (the gateway host and port)',
    file: ROUTER,
    find: '    logger.warn(logLine(row, method, `the gateway could not be reached (${error?.name})`));\n',
    replace:
      '    logger.warn(logLine(row, method, `the gateway could not be reached (${error?.message} ${error?.cause?.message})`));\n',
    kills: [T.LG1],
  },
  {
    id: 'M35',
    name: 'the not-configured check left out of the admin token (nothing refuses a missing token)',
    file: ROUTER,
    find: '    !process.env.MINDSTONE_ADMIN_TOKEN\n',
    replace: '    false\n',
    kills: [T.W7],
  },
  {
    id: 'M36',
    name: 'an identity refusal passed through with whatever text the gateway sent',
    file: ROUTER,
    find: '      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === json.error;\n',
    replace: '      const fixed = true;\n',
    kills: [T.W8],
  },
  {
    id: 'M37',
    name: 'a 401 with a code the Console does not know given the credentials sentence, not the generic 502',
    file: ROUTER,
    find: '      if (json.code !== undefined) {\n',
    replace: '      if (false) {\n',
    kills: [T.W8],
  },
  {
    id: 'M38',
    name: 'any other 401 body passed through as a 502, its text and code as sent',
    file: ROUTER,
    find: '    if (response.status === 401) {\n      if (json.code !== undefined) {\n',
    replace:
      '    if (response.status === 401) {\n      return res.status(502).json(json);\n      if (json.code !== undefined) {\n',
    kills: [T.W8],
  },
  {
    id: 'M39',
    name: 'the id checked on the decoded segment only (ua-%61bc forwarded as ua-abc)',
    file: ROUTER,
    find: '        params[part.param] === raw[i] &&\n',
    replace: '',
    kills: [T.ID2],
  },
  {
    id: 'M40',
    name: 'an extra gateway field spread into the fixed identity refusal (a path reaches the browser)',
    file: ROUTER,
    find: '        ? res.status(refusal.status).json(refusal.body)\n',
    replace: '        ? res.status(refusal.status).json({ ...json, ...refusal.body })\n',
    kills: [T.W5],
  },
  {
    id: 'M41',
    name: "a code shown with any other code's fixed sentence",
    file: ROUTER,
    find: '      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === json.error;\n',
    replace: '      const fixed = Object.values(IDENTITY_REFUSAL_TEXT).includes(json.error);\n',
    kills: [T.W8],
  },
  {
    id: 'M42',
    name: 'the sentence compared after trim() (padded text passes as sent)',
    file: ROUTER,
    find: '      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === json.error;\n',
    replace:
      "      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === (typeof json.error === 'string' ? json.error.trim() : json.error);\n",
    kills: [T.W8],
  },
  {
    id: 'M43',
    name: 'the sentence compared after NFKC folding (compatibility characters pass as sent)',
    file: ROUTER,
    find: '      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === json.error;\n',
    replace:
      "      const fixed = IDENTITY_REFUSAL_TEXT[refusal.body.code] === (typeof json.error === 'string' ? json.error.normalize('NFKC') : json.error);\n",
    kills: [T.W8],
  },
  {
    id: 'M44',
    name: 'Cache-Control dropped on the 502 for a 401 with a code the Console does not know',
    file: ROUTER,
    find: "        // A code this router doesn't know: nothing of it reaches the browser.\n",
    replace:
      "        // A code this router doesn't know: nothing of it reaches the browser.\n        res.removeHeader('Cache-Control');\n",
    kills: [T.C1],
  },
  {
    id: 'M45',
    name: 'Cache-Control dropped on the generic arm of the identity refusal',
    file: ROUTER,
    find: '        : res.status(502).json(GENERIC_502);\n',
    replace: "        : (res.removeHeader('Cache-Control'), res.status(502).json(GENERIC_502));\n",
    kills: [T.C1],
  },
  {
    id: 'M46',
    name: 'the not-configured check left out of the gateway token (Bearer undefined is sent)',
    file: ROUTER,
    find: '    !process.env.MINDSTONE_GATEWAY_TOKEN ||\n',
    replace: '    false ||\n',
    kills: [T.W7],
  },
  {
    id: 'M47',
    name: 'the not-configured check left out of the gateway URL (a fetch error answers instead of the 503)',
    file: ROUTER,
    find: '    !gatewayBase() ||\n',
    replace: '    false ||\n',
    kills: [T.W7],
  },
  {
    id: 'M48',
    name: 'a percent-encoded literal segment matched on its decoded form (option%73 reaches the options row)',
    file: ROUTER,
    find: '        return segments[i] === part && raw[i] === part;\n',
    replace: '        return segments[i] === part;\n',
    kills: [T.LT1],
  },
  {
    id: 'M49',
    name: 'req.path read again instead of the path as the gateway reads it',
    file: ROUTER,
    find: '  const path = pathAfterMount(req);\n',
    replace: "  const path = req.path === '/' ? '' : req.path;\n",
    kills: [T.RS1],
  },
  {
    id: 'M50',
    name: 'an empty segment no longer refused (a trailing slash on the list is the list)',
    file: ROUTER,
    find: "path === undefined || raw.includes('') ?",
    replace: 'path === undefined ?',
    kills: [T.RS1],
  },
  {
    id: 'M51',
    name: 'the mount compared in any case',
    file: ROUTER,
    find: "    ({ pathname } = new URL(req.originalUrl, 'http://console.invalid'));\n",
    replace:
      "    ({ pathname } = new URL(req.originalUrl.toLowerCase(), 'http://console.invalid'));\n",
    kills: [T.RS1],
  },
  {
    id: 'M52',
    name: 'dot segments left unresolved',
    file: ROUTER,
    find: "    ({ pathname } = new URL(req.originalUrl, 'http://console.invalid'));\n",
    replace: "    pathname = req.originalUrl.split('?')[0];\n",
    kills: [T.RS1],
  },
  {
    id: 'M53',
    name: "a ';' path parameter cut off before matching",
    file: ROUTER,
    find: '  const path = pathAfterMount(req);\n',
    replace: "  const path = pathAfterMount(req)?.replace(/;[^/]*/g, '');\n",
    kills: [T.RS1],
  },
  {
    id: 'M54',
    name: "the Express path used again whole (req.path, its '/' for the list and for a trailing slash)",
    file: ROUTER,
    find: `  const path = pathAfterMount(req);
  const raw = path ? path.slice(1).split('/') : [];
  // An empty segment (a trailing or a double slash) is no route at the gateway: its path is compared exactly.
  const found =
    path === undefined || raw.includes('') ? undefined : matchRoute(segmentsOf(path), raw);
`,
    replace: `  const raw = req.path.slice(1).split('/');
  const found = matchRoute(segmentsOf(req.path === '/' ? '' : req.path), raw);
`,
    kills: [T.RS1],
  },
  {
    id: 'M55',
    name: "the URL base built from the request's Host header instead of a fixed constant",
    file: ROUTER,
    find: "    ({ pathname } = new URL(req.originalUrl, 'http://console.invalid'));\n",
    replace: '    ({ pathname } = new URL(req.originalUrl, `http://${req.headers.host}`));\n',
    kills: [T.RS1],
  },
  {
    id: 'M56',
    name: 'dot segments resolved by hand, raw only (an encoded dot and a backslash are left as sent)',
    file: ROUTER,
    find: "    ({ pathname } = new URL(req.originalUrl, 'http://console.invalid'));\n",
    replace:
      "    pathname = req.originalUrl.split(/[?#]/)[0].split('/').reduce((acc, s, i, all) => { const last = i === all.length - 1; if (s === '.') { if (last) acc.push(''); return acc; } if (s === '..') { if (acc.length > 1) acc.pop(); if (last) acc.push(''); return acc; } acc.push(s); return acc; }, []).join('/');\n",
    kills: [T.RS1],
  },
  {
    id: 'M57',
    name: 'a base whose scheme is not special (a backslash is no longer a slash)',
    file: ROUTER,
    find: "    ({ pathname } = new URL(req.originalUrl, 'http://console.invalid'));\n",
    replace: "    ({ pathname } = new URL(req.originalUrl, 'console://invalid'));\n",
    kills: [T.RS1],
  },
  {
    id: 'M58',
    name: 'the URL base built from X-Forwarded-Host instead of a fixed constant',
    file: ROUTER,
    find: "    ({ pathname } = new URL(req.originalUrl, 'http://console.invalid'));\n",
    replace:
      "    ({ pathname } = new URL(req.originalUrl, `http://${req.headers['x-forwarded-host'] ?? 'console.invalid'}`));\n",
    kills: [T.RS1],
  },
];

const args = process.argv.slice(2);
let only;
let plantStale = false;
let selfTest = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--plant-stale') {
    plantStale = true;
  } else if (arg === '--self-test') {
    selfTest = true;
  } else if (arg.startsWith('--only=')) {
    only = arg.slice('--only='.length);
  } else if (arg === '--only' && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
    only = args[i + 1];
    i += 1;
  } else {
    console.log(
      `FAIL usage: node scripts/mindstone-user-agents-mutation.mjs [--only <ids>] [--plant-stale] [--self-test] (got ${JSON.stringify(arg)})`,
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

if (selfTest) {
  // The check can fail: a run that includes a mutant whose text is in no file must exit non-zero, with that mutant
  // NOT APPLIED, while the real mutant beside it is still killed.
  const first = MUTANTS[0];
  const run = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--only', first.id, '--plant-stale'],
    { encoding: 'utf8', env: process.env },
  );
  const out = run.stdout ?? '';
  const ok =
    run.status !== 0 &&
    /\| STALE \| [^|\n]* \| NOT APPLIED \|/.test(out) &&
    new RegExp(`\\| ${first.id} \\| [^|\\n]* \\| KILLED \\|`).test(out);
  console.log(
    ok
      ? `ok self-test: a planted stale anchor fails the run (exit ${run.status}; STALE NOT APPLIED, ${first.id} KILLED)`
      : `FAIL self-test: a planted stale anchor did not fail the run as it must (exit ${run.status})\n${out}`,
  );
  process.exit(ok ? 0 : 1);
}
if (plantStale) {
  // For the self-test: one more mutant, whose text is in no file, beside the first one selected.
  selected.push({
    ...selected[0],
    id: 'STALE',
    name: 'a planted stale anchor (its text is in no file)',
    find: '\u0000a planted stale anchor: this text is in no file\u0000',
    replace: '',
  });
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-user-agents-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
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

/** Stops the run at once: every file restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  restoreAll();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}: every mutated file restored`);
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restoreAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a spec ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Runs one spec file; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec(spec, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync('npx', ['jest', spec, '--json', `--outputFile=${out}`, '--silent'], {
    cwd: API,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
  });
  // A Ctrl-C reaches jest too (the whole process group): stop here rather than read its death as a result.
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

let problems = 0;
const rows = [];

console.log('-- control run (unmutated)');
for (const spec of new Set(selected.map((m) => m.spec ?? SPEC))) {
  const controlNames = [
    ...new Set(selected.filter((m) => (m.spec ?? SPEC) === spec).flatMap((m) => m.kills)),
  ];
  const control = runSpec(spec, controlNames);
  await tick();
  for (const name of controlNames) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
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
    rows.push([mutant.id, mutant.name, 'NOT APPLIED', 'no']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  let loaded = 'no';
  try {
    execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    const spec = mutant.spec ?? SPEC;
    const { ran, results } = runSpec(spec, mutant.kills);
    loaded = ran ? 'yes' : 'no';
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${spec} did not run (crash, not a kill)`);
    }
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(`"${name}"`);
      else if (result.status === 'failed')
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
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    writeFileSync(path, original);
    mutated.delete(path);
  }
  rows.push([mutant.id, mutant.name, verdict, loaded]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result | Suite loaded |\n|---|---|---|---|');
for (const [id, name, verdict, loaded] of rows) {
  console.log(`| ${id} | ${name} | ${verdict} | ${loaded} |`);
}
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
