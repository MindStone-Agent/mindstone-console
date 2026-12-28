#!/usr/bin/env node
/**
 * Mutation check for console #316: a banned account can't refresh its session, and no session or
 * token is minted for it. Every refresh path reads the ban with the account and answers a banned one
 * as an unknown session; each minting door (`setAuthTokens`, `sendOpenIDAuthResponse`,
 * `performIdpRefreshGrant`) reads the ban before it writes; a disabled account keeps its own answer.
 * Console #333 adds the provider-token exchanges: the graph token, every signed-in /api/mcp route,
 * the MCP and action OAuth callbacks, the schedules' MCP preflight and OpenID sign-in's exchanges.
 * Console #364 adds CloudFront signed cookies: the sign-in check's cookie step and the cookie
 * refresh route read the ban before they write, and a banned account gets no new cookie.
 * Console #345 puts the agent API key route on the shared ban refusal, and every ban refusal, account
 * and IP, the password change's included, sends no CloudFront cookie set before it.
 * Each mutant breaks one part in the real code; a row named for it must then fail on an assertion.
 * A mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file, a TypeScript transpile for a .ts file);
 * - one of its named rows fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a row that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first).
 * Rows are named by their id (the text before the colon in the row's title).
 * The api workspace's specs load @librechat/api from packages/api/dist, so the harness builds it from
 * the unmutated source first, rebuilds it with a packages/api mutant in when an api spec must kill
 * that mutant, and rebuilds it again once the file is restored. Every file is restored after its
 * mutant, and also when the run stops early: on SIGINT or SIGTERM, on a thrown error, or on exit.
 *
 *   node scripts/mindstone-refresh-ban-mutation.mjs              # every mutant
 *   node scripts/mindstone-refresh-ban-mutation.mjs --only MB1   # mutants with these ids
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const CONTROLLER = 'api/server/controllers/AuthController.js';
const SERVICE = 'api/server/services/AuthService.js';
const LOGIN = 'api/server/controllers/auth/LoginController.js';
const TWO_FACTOR = 'api/server/controllers/auth/TwoFactorAuthController.js';
const OAUTH = 'api/server/controllers/auth/oauth.js';
const PASSWORD = 'api/server/services/MindStone/changePassword.js';
const ADMIN = 'api/server/routes/admin/auth.js';
const ACCOUNT_BAN = 'api/cache/accountBan.js';
const BAN = 'packages/api/src/auth/ban.ts';
const RECOVERY = 'packages/api/src/auth/openid/recovery.ts';
const SESSION = 'packages/api/src/auth/openid/session.ts';
const RECOVERY_WIRING = 'api/server/services/OpenIDRefreshRecovery.js';
const SESSION_WIRING = 'api/server/services/OpenIDSessionRefresh.js';
const API_KEYS = 'api/server/routes/apiKeys.js';
const KEY_AUTH = 'packages/api/src/apiKeys/middleware.ts';
const KEY_WIRING = 'api/server/routes/agents/middleware.js';
const REMOTE_AUTH = 'packages/api/src/middleware/remoteAgentAuth.ts';
const AUTH_ROUTES = 'api/server/routes/auth.js';
const MCP_ROUTES = 'api/server/routes/mcp.js';
const ACTION_ROUTES = 'api/server/routes/actions.js';
const REFUSE = 'api/server/middleware/refuseBannedAccount.js';
const CHECK_BAN = 'api/server/middleware/checkBan.js';
const SCHEDULE_WIRING = 'api/server/services/Schedules/mcp.js';
const OPENID_STRATEGY = 'api/strategies/openidStrategy.js';
const OPENID_CALLBACK = 'packages/api/src/oauth/callback.ts';
const CDN = 'packages/api/src/cdn/cloudfront-cookies.ts';
const JWT_AUTH = 'api/server/middleware/requireJwtAuth.js';

const apiSpec = (spec) => ({ cwd: join(ROOT, 'api'), spec });
const LOCAL = apiSpec('server/routes/auth.accountBan.test.js');
const OPENID = apiSpec('server/routes/auth.accountBan.openid.test.js');
const MCP = apiSpec('server/routes/__tests__/mcp.accountBan.spec.js');
const FLIGHT = apiSpec('server/services/OpenIDSessionRefresh.spec.js');
const KEYS = apiSpec('server/routes/__tests__/apiKeys.accountBan.spec.js');
const PROVIDER = apiSpec('server/routes/__tests__/providerTokens.accountBan.spec.js');
const SCHEDULE = apiSpec('server/services/Schedules/__tests__/mcp.accountBan.spec.js');
const SIGN_IN = apiSpec('strategies/openidStrategy.accountBan.spec.js');
const CLOUDFRONT = apiSpec('server/routes/__tests__/cloudFrontCookies.accountBan.spec.js');
const MCP_READ = {
  find: 'const requireJwtAuth = [verifyJwt, refuseBannedAccount];',
  replace: 'const requireJwtAuth = [verifyJwt];',
};
const JOINER_ROW =
  "console #316: a joiner whose account is banned after the leader's ban reads gets nothing published";
const UNIT = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/auth/ban.spec.ts',
  args: ['--ci', '--coverage=false'],
};
const REMOTE_UNIT = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/middleware/remoteAgentAuth.spec.ts',
  args: ['--ci', '--coverage=false'],
};

const MUTANTS = [
  // Every refresh path reads the ban with the account.
  {
    id: 'MB1',
    name: 'local refresh reads the account without its ban',
    file: CONTROLLER,
    find: 'const user = await getRefreshUser(payload.id, AUTH_REFRESH_USER_PROJECTION);',
    replace: 'const user = await getUserById(payload.id, AUTH_REFRESH_USER_PROJECTION);',
    run: LOCAL,
    kills: ['B1', 'B1r', 'C1'],
  },
  {
    id: 'MB2',
    name: 'OpenID session-token reuse reads the account without its ban',
    file: CONTROLLER,
    find: 'getRefreshUser(reuseUserId, AUTH_REFRESH_USER_PROJECTION),',
    replace: 'getUserById(reuseUserId, AUTH_REFRESH_USER_PROJECTION),',
    run: OPENID,
    kills: ['B2'],
  },
  {
    id: 'MB3',
    name: 'the OpenID provider refresh reads the account without its ban',
    file: CONTROLLER,
    find: 'getRefreshUser(refreshUserId, AUTH_REFRESH_USER_PROJECTION),',
    replace: 'getUserById(refreshUserId, AUTH_REFRESH_USER_PROJECTION),',
    run: OPENID,
    kills: ['B3'],
  },
  {
    id: 'MB4',
    name: 'the refresh-token bridge reads the account without its ban',
    file: CONTROLLER,
    find: 'getRefreshUser(userId, AUTH_REFRESH_USER_PROJECTION),',
    replace: 'getUserById(userId, AUTH_REFRESH_USER_PROJECTION),',
    run: OPENID,
    kills: ['B4'],
  },
  {
    id: 'MB5',
    name: 'the refresh lookup returns a banned account',
    file: BAN,
    find: 'return banned ? null : user;',
    replace: 'return user;',
    run: LOCAL,
    kills: ['B1'],
  },
  {
    id: 'MB6',
    name: 'a ban never expires',
    file: BAN,
    find: 'return (getBanDeadline(record) ?? 0) > now;',
    replace: 'return getBanDeadline(record) != null;',
    run: LOCAL,
    kills: ['B5'],
  },
  {
    id: 'MB7',
    name: 'the ban read ignores BAN_VIOLATIONS',
    file: ACCOUNT_BAN,
    find: 'isEnabled(process.env.BAN_VIOLATIONS),',
    replace: 'true,',
    run: LOCAL,
    kills: ['B6'],
  },
  // The refused answer reads as an unknown session.
  {
    id: 'MS1',
    name: 'a banned or missing local account answers 403 "Invalid refresh token"',
    file: CONTROLLER,
    find: "logRefusedRefresh('user not found or banned');\n      return sendUnknownLocalSession(req, res);",
    replace:
      "logRefusedRefresh('user not found or banned');\n      return res.status(403).send('Invalid refresh token');",
    run: LOCAL,
    kills: ['B1', 'M1'],
  },
  {
    id: 'MS2',
    name: 'a banned or missing local account is redirected to /login (the old answer)',
    file: CONTROLLER,
    find: "logRefusedRefresh('user not found or banned');\n      return sendUnknownLocalSession(req, res);",
    replace:
      "logRefusedRefresh('user not found or banned');\n      return res.status(401).redirect('/login');",
    run: LOCAL,
    kills: ['B1', 'M1'],
  },
  {
    id: 'MS3',
    name: "an OpenID refresh banned mid-way answers the disabled account's refusal",
    file: CONTROLLER,
    find: "if (isAccountBannedError(error)) {\n        return res.status(403).send('Invalid OpenID refresh token');",
    replace:
      'if (isAccountBannedError(error)) {\n        return res.status(403).json(DISABLED_REFUSAL);',
    run: OPENID,
    kills: ['B3d'],
  },
  // The minting doors read the ban before they write.
  {
    id: 'MD-A',
    name: 'setAuthTokens mints for a banned account',
    file: SERVICE,
    find: 'if (banned) {\n      throw new AccountBannedError();',
    replace: 'if (false) {\n      throw new AccountBannedError();',
    run: LOCAL,
    kills: ['L2', 'T2', 'A2', 'W2'],
  },
  {
    id: 'MD-B',
    name: 'sendOpenIDAuthResponse publishes for a banned account',
    file: RECOVERY,
    find: 'if (isAccountBanned && (await isAccountBanned(userId))) {',
    replace: 'if (false) {',
    run: OPENID,
    kills: ['A3'],
  },
  {
    id: 'MD-C-before',
    name: "the in-request provider refresh asks a banned account's provider",
    file: SESSION,
    find: 'again after it (below).\n     */\n    const banUserId = user?._id ?? sessionTokens?.appUserId;\n    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)))) {',
    replace:
      'again after it (below).\n     */\n    const banUserId = user?._id ?? sessionTokens?.appUserId;\n    if (false) {',
    run: OPENID,
    kills: ['I1'],
  },
  {
    id: 'MD-C-before-mcp',
    name: "the in-request provider refresh asks a banned account's provider (MCP route)",
    file: SESSION,
    find: 'again after it (below).\n     */\n    const banUserId = user?._id ?? sessionTokens?.appUserId;\n    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)))) {',
    replace:
      'again after it (below).\n     */\n    const banUserId = user?._id ?? sessionTokens?.appUserId;\n    if (false) {',
    run: MCP,
    kills: ['MC1'],
  },
  {
    id: 'MD-C-after',
    name: 'the in-request provider refresh writes for an account banned during the grant',
    file: SESSION,
    find: 'and nothing is returned.\n     */\n    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)))) {',
    replace: 'and nothing is returned.\n     */\n    if (false) {',
    run: OPENID,
    kills: ['I2'],
  },
  {
    id: 'MD-C-after-mcp',
    name: 'the in-request provider refresh writes for an account banned during the grant (MCP route)',
    file: SESSION,
    find: 'and nothing is returned.\n     */\n    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)))) {',
    replace: 'and nothing is returned.\n     */\n    if (false) {',
    run: MCP,
    kills: ['MC2'],
  },
  {
    id: 'MN1',
    name: 'a flight joiner publishes for an account banned after the leader read',
    file: SESSION,
    find: 'if (isAccountBanned && joinerUserId != null && (await isAccountBanned(String(joinerUserId)))) {',
    replace: 'if (false) {',
    run: FLIGHT,
    kills: [JOINER_ROW],
  },
  {
    id: 'MN4',
    name: 'sign-in issues a two-factor temporary token to a banned account',
    file: LOGIN,
    find: 'if (await accountIsBanned(req.user._id)) {',
    replace: 'if (false) {',
    run: LOCAL,
    kills: ['L3'],
  },
  {
    id: 'MN3',
    name: "two-factor sign-in spends a banned account's backup code",
    file: TWO_FACTOR,
    find: 'if (!user || banned || !user.twoFactorEnabled) {',
    replace: 'if (!user || !user.twoFactorEnabled) {',
    run: LOCAL,
    kills: ['T3'],
  },
  {
    id: 'MD-B-wire',
    name: 'the OpenID publication service is built without the ban read',
    file: RECOVERY_WIRING,
    find: '  isAccountBanned: accountIsBanned,\n});',
    replace: '});',
    run: OPENID,
    kills: ['A3'],
  },
  {
    id: 'MD-C-wire',
    name: 'the in-request refresh service is built without the ban read',
    file: SESSION_WIRING,
    find: '  isAccountBanned: accountIsBanned,\n',
    replace: '',
    run: OPENID,
    kills: ['I1', 'I2'],
  },
  {
    id: 'MW1',
    name: 'a password change reads the account without its ban',
    file: PASSWORD,
    find: 'if (!user || banned) {',
    replace: 'if (!user) {',
    run: LOCAL,
    kills: ['W1'],
  },
  // A door's refusal reads as missing.
  {
    id: 'MA-L',
    name: "sign-in answers a door's refusal as an error, not as an unknown email",
    file: LOGIN,
    find: 'if (isAccountBannedError(err)) {\n      return res.status(404).send({ message: SIGN_IN_REFUSED_MESSAGE });\n    }',
    replace: '',
    run: LOCAL,
    kills: ['L2'],
  },
  {
    id: 'MA-T',
    name: "two-factor sign-in answers a door's refusal as an error",
    file: TWO_FACTOR,
    find: "if (isAccountBannedError(err)) {\n      return res.status(400).json({ message: '2FA is not enabled for this user' });\n    }",
    replace: '',
    run: LOCAL,
    kills: ['T2'],
  },
  {
    id: 'MA-O',
    name: "the OAuth callback answers a door's refusal as an error",
    file: OAUTH,
    find: 'if (isAccountBannedError(err) && !res.headersSent) {',
    replace: 'if (false) {',
    run: LOCAL,
    kills: ['A2'],
  },
  // A disabled account keeps #160's answer on every path (these checks existed; the rows can fail).
  {
    id: 'MX1',
    name: 'local refresh lets a disabled account through',
    file: CONTROLLER,
    find: "if (user.disabledAt) {\n      logRefusedRefresh('account disabled');",
    replace: "if (false) {\n      logRefusedRefresh('account disabled');",
    run: LOCAL,
    kills: ['D1'],
  },
  {
    id: 'MX2',
    name: 'OpenID session-token reuse lets a disabled account through',
    file: CONTROLLER,
    find: '                user.disabledAt ||\n',
    replace: '',
    run: OPENID,
    kills: ['D2'],
  },
  {
    id: 'MX3',
    name: 'the OpenID provider refresh lets a disabled account through',
    file: CONTROLLER,
    find: 'if (refreshUser.disabledAt) {',
    replace: 'if (false) {',
    run: OPENID,
    kills: ['D3'],
  },
  {
    id: 'MX4',
    name: 'the refresh-token bridge lets a disabled account through',
    file: CONTROLLER,
    find: 'if (bridgeUser.disabledAt) {',
    replace: 'if (false) {',
    run: OPENID,
    kills: ['D4'],
  },
  // The admin panel refresh (already met; no code change).
  {
    id: 'MR1',
    name: 'the admin OpenID refresh skips the ban check on the resolved account',
    file: ADMIN,
    find: "        req.user = { id: result.user._id };\n        /** Console #376: a ban check that can't complete withholds the tokens. */\n        await runBanCheck(middleware.checkBan, req, res);",
    replace: '        req.user = { id: result.user._id };',
    run: LOCAL,
    kills: ['R1'],
  },
  // Agent API keys: making one reads the account's ban; using one reads the owner's ban.
  {
    id: 'MK-a',
    name: 'a banned account makes an agent API key',
    file: API_KEYS,
    find: "router.post('/', requireJwtAuth, refuseBannedAccount, checkRemoteAgentsUse, handlers.createApiKey);",
    replace: "router.post('/', requireJwtAuth, checkRemoteAgentsUse, handlers.createApiKey);",
    run: KEYS,
    kills: ['K1'],
  },
  {
    id: 'MK-b',
    name: "a banned owner's agent API key keeps working",
    file: KEY_AUTH,
    find: 'if (banned) {\n        return res.status(401).json(INVALID_API_KEY);',
    replace: 'if (false) {\n        return res.status(401).json(INVALID_API_KEY);',
    run: KEYS,
    kills: ['K3'],
  },
  {
    id: 'MK-b-wire',
    name: 'the agent API key check is built without the ban read',
    file: KEY_WIRING,
    find: "  /** Console #316: a banned owner's key stops working. */\n  isAccountBanned: accountIsBanned,\n",
    replace: '',
    run: KEYS,
    kills: ['K3'],
  },
  {
    id: 'MK-c',
    name: "a banned account's provider token keeps working on the agent API",
    file: REMOTE_AUTH,
    find: 'if (\n        isAccountBanned &&\n        bannedUserId != null &&\n        (await isAccountBanned(String(bannedUserId)))\n      ) {',
    replace: 'if (false) {',
    run: REMOTE_UNIT,
    kills: ['refuses a banned OIDC principal as a rejected token (console #316)'],
  },
  {
    id: 'MX5',
    name: "a disabled owner's agent API key keeps working",
    file: KEY_AUTH,
    find: '      const refusal = accountRefusal(user);\n      if (refusal) {',
    replace: '      const refusal = accountRefusal(user);\n      if (false) {',
    run: KEYS,
    kills: ['K4'],
  },
  {
    id: 'MT2',
    name: 'the unit rule: a banned account reads as missing',
    file: BAN,
    find: 'return banned ? null : user;',
    replace: 'return user;',
    run: UNIT,
    kills: ['reads a banned account as missing'],
  },
  // Console #333: a banned account gets no provider token from the Console, cached or fresh.
  {
    id: 'MP-G',
    name: 'the graph-token route skips the ban read',
    file: AUTH_ROUTES,
    find: "router.get('/graph-token', middleware.requireJwtAuth, refuseBannedAccount, graphTokenController);",
    replace: "router.get('/graph-token', middleware.requireJwtAuth, graphTokenController);",
    run: PROVIDER,
    kills: ['G1'],
  },
  {
    id: 'MP-R-obo',
    name: 'the /api/mcp routes skip the ban read (on-behalf-of)',
    file: MCP_ROUTES,
    ...MCP_READ,
    run: PROVIDER,
    kills: ['O1'],
  },
  {
    id: 'MP-R-initiate',
    name: 'the /api/mcp routes skip the ban read (OAuth initiate)',
    file: MCP_ROUTES,
    ...MCP_READ,
    run: PROVIDER,
    kills: ['I1'],
  },
  {
    id: 'MP-R-tokens',
    name: 'the /api/mcp routes skip the ban read (token answer)',
    file: MCP_ROUTES,
    ...MCP_READ,
    run: PROVIDER,
    kills: ['T1'],
  },
  {
    id: 'MP-R-refresh',
    name: 'the /api/mcp routes skip the ban read (stored-token refresh)',
    file: MCP_ROUTES,
    ...MCP_READ,
    run: PROVIDER,
    kills: ['F1', 'F2'],
  },
  {
    id: 'MP-R-status',
    name: 'the /api/mcp routes skip the ban read (connection status)',
    file: MCP_ROUTES,
    ...MCP_READ,
    run: PROVIDER,
    kills: ['ST1'],
  },
  {
    id: 'MP-C',
    name: "the MCP OAuth callback exchanges a banned account's code",
    file: MCP_ROUTES,
    find: "if (flowState.userId !== 'system' && (await accountIsBanned(flowState.userId))) {",
    replace: 'if (false) {',
    run: PROVIDER,
    kills: ['C1'],
  },
  {
    id: 'MP-C-fail',
    name: 'a refused MCP OAuth callback leaves the flow and its state in place',
    file: MCP_ROUTES,
    find: "await MCPOAuthHandler.failFlowAndDeleteStateMapping(\n          flowId,\n          currentFlowState,\n          flowManager,\n          'Authorization refused',\n        );",
    replace: 'void currentFlowState;',
    run: PROVIDER,
    kills: ['C1'],
  },
  {
    id: 'MP-AC',
    name: "the action OAuth callback exchanges a banned account's code",
    file: ACTION_ROUTES,
    find: 'if (await accountIsBanned(decodedState.user)) {',
    replace: 'if (false) {',
    run: PROVIDER,
    kills: ['AC1'],
  },
  {
    id: 'MP-M',
    name: 'the route ban read lets a banned account through',
    file: REFUSE,
    find: 'if (await accountIsBanned(req.user?.id ?? req.user?._id)) {',
    replace: 'if (false) {',
    run: PROVIDER,
    kills: ['G1', 'O1', 'I1', 'T1', 'F1', 'ST1'],
  },
  {
    id: 'MP-S',
    name: 'the schedules MCP preflight reads the owner without its ban',
    file: SCHEDULE_WIRING,
    find: 'getUser: createRefreshUserLookup({\n      getUserById: (id) => methods.findUser({ _id: id }),\n      isBanned: accountIsBanned,\n    }),',
    replace: 'getUser: (id) => methods.findUser({ _id: id }),',
    run: SCHEDULE,
    kills: ['SP1'],
  },
  {
    id: 'MP-SI-pre',
    name: 'OpenID sign-in runs the userinfo exchange before reading the ban',
    file: OPENID_STRATEGY,
    find: 'await refuseBannedSignIn(named.found.user);',
    replace: '',
    run: SIGN_IN,
    kills: ['SI1'],
  },
  {
    id: 'MP-SI-post',
    name: 'OpenID sign-in runs the group exchange for a banned account',
    file: OPENID_STRATEGY,
    find: 'await refuseBannedSignIn(user);',
    replace: '',
    run: SIGN_IN,
    kills: ['SI2'],
  },
  {
    id: 'MP-SI-read',
    name: 'the OpenID sign-in ban read lets a banned account through',
    file: OPENID_STRATEGY,
    find: 'if (user?._id != null && (await accountIsBanned(user._id))) {',
    replace: 'if (false) {',
    run: SIGN_IN,
    kills: ['SI1', 'SI2'],
  },
  {
    id: 'MP-SI-answer',
    name: 'a banned OpenID sign-in is answered as a server error',
    file: OPENID_CALLBACK,
    find: 'if (err instanceof AccountBannedError) {',
    replace: 'if (false) {',
    run: SIGN_IN,
    kills: ['SI1', 'SI2'],
  },
  {
    id: 'MP-SI-once',
    name: 'OpenID sign-in looks the account up again with the same inputs',
    file: OPENID_STRATEGY,
    find: 'named && Object.keys(lookup).every((key) => lookup[key] === named.lookup[key])',
    replace: 'false',
    run: SIGN_IN,
    kills: ['SI3'],
  },
  {
    id: 'MP-SI-rerun',
    name: 'OpenID sign-in keeps the account it read before the userinfo answer changed the lookup',
    file: OPENID_STRATEGY,
    find: 'named && Object.keys(lookup).every((key) => lookup[key] === named.lookup[key])',
    replace: 'named',
    run: SIGN_IN,
    kills: ['SI4'],
  },
  {
    id: 'MP-SA',
    name: 'a banned admin panel OpenID sign-in is answered as a server error',
    file: ADMIN,
    find: 'if (!isAccountBannedError(err) || res.headersSent) {',
    replace: 'if (true) {',
    run: SIGN_IN,
    kills: ['SA1', 'SA2'],
  },
  {
    id: 'MP-SA-session',
    name: 'a banned admin panel OpenID sign-in does not record the failure in the session',
    file: ADMIN,
    find: "      req.session.messages = [...(req.session.messages ?? []), 'Authentication failed'];\n",
    replace: '',
    run: SIGN_IN,
    kills: ['SA2'],
  },
  /**
   * Since #364 the sign-in check sets no CloudFront cookie for a banned account, unless the ban
   * lands after the cookie step read it: C11 sets that up through the routers, and C9 sets a cookie
   * below them.
   */
  {
    id: 'MP-M-cookie',
    name: 'the route ban read answers with the cookies set before it',
    file: REFUSE,
    find: "      res.removeHeader('Set-Cookie');\n",
    replace: '',
    run: CLOUDFRONT,
    kills: ['C9', 'C11'],
  },
  // Console #345: one shared ban refusal, and no CloudFront cookie on any ban refusal.
  {
    id: 'MK-copy',
    name: 'the agent API key route refuses a ban through the shared refusal',
    file: API_KEYS,
    find: "const refuseBannedAccount = require('~/server/middleware/refuseBannedAccount');",
    replace:
      "const accountIsBanned = require('~/cache/accountBan');\nconst refuseBannedAccount = async (req, res, next) => {\n  try {\n    if (await accountIsBanned(req.user?.id ?? req.user?._id)) {\n      return res.status(401).json({ message: 'Unauthorized' });\n    }\n    return next();\n  } catch (error) {\n    return next(error);\n  }\n};",
    run: CLOUDFRONT,
    kills: ['C11'],
  },
  {
    id: 'MB-cookie',
    name: "checkBan's ban refusal sends no cookie set before it",
    file: CHECK_BAN,
    find: "  res.removeHeader('Set-Cookie');\n  if (isOAuthNavigation(req)) {",
    replace: '  if (isOAuthNavigation(req)) {',
    run: CLOUDFRONT,
    kills: ['C11', 'C12'],
  },
  {
    id: 'MR-shared-keys',
    name: 'the shared ban refusal refuses a banned account an agent API key',
    file: REFUSE,
    find: 'if (await accountIsBanned(req.user?.id ?? req.user?._id)) {',
    replace: 'if (false) {',
    run: KEYS,
    kills: ['K1'],
  },
  {
    id: 'MR-shared-cf',
    name: 'the shared ban refusal gives a banned agent API key maker the deleted-account answer',
    file: REFUSE,
    find: 'if (await accountIsBanned(req.user?.id ?? req.user?._id)) {',
    replace: 'if (false) {',
    run: CLOUDFRONT,
    kills: ['C4'],
  },
  {
    id: 'MW-cookie',
    name: "the password change's ban refusal sends no cookie set before it",
    file: PASSWORD,
    find: "  res.removeHeader('Set-Cookie');\n  return res.status(404)",
    replace: '  return res.status(404)',
    run: CLOUDFRONT,
    kills: ['C13'],
  },
  {
    id: 'MW-cookie-door',
    name: "the password change's refusal of the new session sends no cookie set before it",
    file: PASSWORD,
    find: 'if (isAccountBannedError(error)) {\n      return answerAccountNotFound(res);',
    replace:
      'if (isAccountBannedError(error)) {\n      return res.status(404).json({ message: ACCOUNT_NOT_FOUND });',
    run: CLOUDFRONT,
    kills: ['C14'],
  },
  // CloudFront signed cookies (console #364).
  {
    id: 'MC1',
    name: 'the sign-in check sets CloudFront cookies before the ban read',
    file: CDN,
    find: '    let banned: boolean;\n    try {\n      banned = Boolean(await isAccountBanned(',
    replace:
      '    writeCloudFrontAuthCookies(res, plan.write);\n    let banned: boolean;\n    try {\n      banned = Boolean(await isAccountBanned(',
    run: CLOUDFRONT,
    kills: ['C1', 'C2', 'C4'],
  },
  {
    id: 'MC2',
    name: 'the sign-in check sets CloudFront cookies with no ban read',
    file: JWT_AUTH,
    find: 'createCloudFrontAuthCookieRefreshMiddleware({ isAccountBanned: accountIsBanned })',
    replace: "require('@librechat/api').maybeRefreshCloudFrontAuthCookiesMiddleware",
    run: CLOUDFRONT,
    kills: ['C1'],
  },
  {
    id: 'MC3',
    name: 'the cookie refresh route forces new cookies with no ban read',
    file: AUTH_ROUTES,
    find: "router.post('/cloudfront/refresh', middleware.requireJwtAuth, refuseBannedAccount, ",
    replace: "router.post('/cloudfront/refresh', middleware.requireJwtAuth, ",
    run: CLOUDFRONT,
    kills: ['C5'],
  },
];

const only = process.argv.includes('--only')
  ? (process.argv[process.argv.indexOf('--only') + 1] ?? '')
  : undefined;
const wanted = only === undefined ? undefined : only.split(',').filter(Boolean);
if (wanted && wanted.length === 0) {
  console.log('FAIL --only names no mutant');
  process.exit(1);
}
const selected = wanted ? MUTANTS.filter((m) => wanted.includes(m.id)) : MUTANTS;
if (selected.length === 0) {
  console.log(`FAIL no mutant matches --only ${JSON.stringify(only)}`);
  process.exit(1);
}

function inPackagesApi(path) {
  return relative(ROOT, path).startsWith('packages/api/');
}

function buildApi() {
  const build = spawnSync('npm', ['run', 'build:api'], { cwd: ROOT, encoding: 'utf8' });
  if (build.status !== 0) {
    throw new Error(`npm run build:api failed: ${(build.stderr || build.stdout).slice(-400)}`);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-refresh-ban-mutation-'));
const mutated = new Map();

function restoreAll() {
  let rebuild = false;
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
      rebuild ||= inPackagesApi(path);
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
  if (rebuild) buildApi();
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

function checkParses(path) {
  const result = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length) {
    throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  }
}

/** A row is named by its id (its title up to the colon), or by its whole title. */
const matches = (result, name) => result.title === name || result.title.startsWith(`${name}:`);

function runSpec({ cwd, spec, args = [] }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', spec, ...args, '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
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
    const found = (suite?.assertionResults ?? []).filter((r) => matches(r, name));
    results[name] =
      found.length === 1
        ? {
            status: found[0].status,
            assertion: (found[0].failureDetails ?? []).some((d) => d && d.matcherResult),
          }
        : { status: found.length ? 'ambiguous' : 'missing', assertion: false };
  }
  return { ran, results };
}

let problems = 0;
const rows = [];

console.log('-- build @librechat/api from the unmutated source');
buildApi();
console.log('-- control run (unmutated)');
for (const run of [...new Set(selected.map((m) => m.run))]) {
  const names = [...new Set(selected.filter((m) => m.run === run).flatMap((m) => m.kills))];
  const control = runSpec(run, names);
  await tick();
  for (const name of names) {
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
console.log('ok control: every named row passes on the unmutated code');

for (const mutant of selected) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${mutant.file}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED', '']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  let by = '';
  try {
    if (path.endsWith('.js')) execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    if (/\.tsx?$/.test(path)) checkParses(path);
    if (inPackagesApi(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
    const { ran, results } = runSpec(mutant.run, mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
    }
    for (const name of ran ? mutant.kills : []) {
      const result = results[name];
      if (result.status === 'failed' && result.assertion) killedBy.push(name);
      else if (result.status === 'failed')
        console.log(
          `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
        );
    }
    if (killedBy.length) {
      verdict = 'KILLED';
      by = killedBy.join(', ');
      console.log(`ok ${mutant.id} ${mutant.name}: killed by ${by}`);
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
    if (inPackagesApi(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
  }
  rows.push([mutant.id, mutant.name, verdict, by]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result | Killed by |\n|---|---|---|---|');
for (const [id, name, verdict, by] of rows) console.log(`| ${id} | ${name} | ${verdict} | ${by} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
