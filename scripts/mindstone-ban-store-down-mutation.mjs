#!/usr/bin/env node
/**
 * Mutation check for console #376 and #378's rules:
 * - every ban read treats a ban store that can't be read as an error: the request is refused, or
 *   no cookie or token is written;
 * - the OAuth and OpenID sign-in callbacks and the Admin session refresh refuse when the ban check
 *   can't complete (upstream LibreChat ddbec7227ec0cec7d882fac80c70868938b01ab1's `runBanCheck` and
 *   `passSignInBanCheck`);
 * - the ban check reads the account id as a string, so an IP ban only in the ban log refuses
 *   OAuth and OpenID sign-in;
 * - a ban write that fails is logged by its kind and status, and the request goes on; so is a
 *   delete that fails during a read (the store's removal of an expired record);
 * - a ban store error leaves the ban store with its kind and status only, so no handler downstream
 *   logs or answers with the store's message, stack or details.
 *
 * Each mutant breaks one part in the real code: a read that continues on an unreadable store, the
 * string id reverted, or a #376 helper taken out. A row named for it must then fail on an
 * assertion. A mutant counts as killed only when all of this holds:
 * - its text is found exactly once in its file and replaced (otherwise the mutant is stale: FAIL);
 * - it parses: `node --check` for a .js file; for a packages/api file the package build must pass
 *   (a build failure is INVALID, not a kill);
 * - one of its named rows fails with an assertion (jest's matcher result), in a suite that ran; a
 *   suite that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first, once per spec);
 * - a mutant with rows in more than one spec (`also`) is killed in each of those specs.
 *
 * The api workspace's specs load @librechat/api from packages/api/dist, so the harness builds it
 * from the unmutated source first, rebuilds it with a packages/api mutant in, and rebuilds it again
 * once the file is restored. Every file is restored after its mutant, and also when the run stops
 * early: on SIGINT (Ctrl-C) or SIGTERM, on a thrown error, or on any other exit. At the end each file
 * must be byte for byte what it was at the start, and if git saw it unchanged at the start, git must
 * see it unchanged at the end.
 *
 *   node scripts/mindstone-ban-store-down-mutation.mjs              # every mutant
 *   node scripts/mindstone-ban-store-down-mutation.mjs --only M1,M3 # mutants with these ids (or names containing them)
 * A filter that matches no mutant fails (exit 1), so a typo can't pass as "all killed".
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = join(ROOT, 'api');

const spec = (path) => ({ cwd: API, spec: path });
const OAUTH = spec('server/routes/oauth.banStoreDown.test.js');
const AUTH = spec('server/routes/auth.banStoreDown.test.js');
const TOKENS = spec('server/routes/__tests__/providerTokens.accountBan.spec.js');
const KEYS = spec('server/routes/__tests__/apiKeys.accountBan.spec.js');
const SCHEDULES = spec('server/services/Schedules/__tests__/mcp.accountBan.spec.js');
const OPENID_SIGN_IN = spec('strategies/openidStrategy.accountBan.spec.js');
const OPENID_REFRESH = spec('server/routes/auth.accountBan.openid.test.js');
const CLOUDFRONT = spec('server/routes/__tests__/cloudFrontCookies.accountBan.spec.js');

const O_UP = 'OAuth and OpenID sign-in with the ban store working (console #376, #378)';
const O_IP = 'an IP ban refuses OAuth and OpenID sign-in (console #376)';
const O_SD = 'OAuth and OpenID sign-in with the ban store failing (console #376, #378)';
const O_RF = 'POST /api/admin/oauth/refresh with the account ban unreadable (console #376)';
const A_SD = 'the ban store failing: each ban read refuses (console #378)';
const A_W = 'ban writes that fail are logged and the request goes on (console #378)';

const O_SD_1 = (route) =>
  `${O_SD} O-SD-1 ${route}: the ban store failing sends a user to the login error page, with no session`;
const O_SD_2 = (route) =>
  `${O_SD} O-SD-2 ${route}: the ban store failing gives an admin no exchange code: the login error page`;
const O_SD_34 = (provider) =>
  `${O_RF} O-SD-3/4 ${provider}: the refreshed account's ban unreadable withholds the tokens: 500 INTERNAL_ERROR`;
const O_IP_1 = (route) =>
  `${O_IP} O-IP-1 ${route}: an IP ban only in the ban log refuses a user: the login page with the ban error, no session`;
const O_IP_2 = (route) =>
  `${O_IP} O-IP-2 ${route}: an IP ban only in the ban log refuses an admin: checkBan's 403, no exchange code`;
const U_1 = (route) => `${O_UP} U-1 ${route}: an ordinary sign-in logs no ban check error`;
const USER_ROUTES = ['google', 'openid', 'saml'];
const ADMIN_ROUTES = ['googleAdmin', 'openidAdmin'];

const SD_CB_1 = `${A_SD} SD-CB-1: sign-in's ban check can't read the store: refused by the error controller, no session`;
const SD_CB_2 = `${A_SD} SD-CB-2: only checkBan's cache failing refuses a request behind checkBan`;
const SD_LOCAL = `${A_SD} SD-SH-local-sign-in: the account's ban read after the password can't read the store: no session`;
const SD_TFA_PENDING = `${A_SD} SD-SH-2fa-pending: the two-factor step gets no temporary token when its ban read fails`;
const SD_TFA_VERIFY = `${A_SD} SD-SH-2fa-verify: the two-factor verify's own ban read fails: no session, and a backup code is not spent`;
const RF_SD = `${A_SD} RF-SD: a refresh whose account ban read fails gets no token and no new cookie`;
const SD_GRAPH = `${A_SD} SD-SH-graph-token: the shared refusal (#345) can't read the store: no Graph token`;
const SD_CF_ROUTE = `${A_SD} SD-SH-cloudfront-refresh: the CloudFront refresh route's ban read fails: refused, no cookie`;
const SD_PASSWORD = `${A_SD} SD-SH-password: the password change's ban read fails: nothing is written and no session is made`;
const W_1 = `${A_W} W-1: removing an expired ban fails: the sign-in goes on`;
const W_2 = `${A_W} W-2: writing a new ban fails: the violation is answered as before, and the failure is logged by kind`;
const W_3 = `${A_W} W-3: the store's own removal of an expired record fails during a read: the sign-in goes on`;
const SD_CB_3 = `${A_SD} SD-CB-3: only the IP's ban log record failing refuses sign-in's ban check`;
const SD_CB_4 = `${A_SD} SD-CB-4: only the IP's ban cache record failing refuses sign-in's ban check`;
const O_SD_6 = (route) =>
  `${O_SD} O-SD-6 ${route}: the session door's ban read fails after checkBan's: no session, the error controller's answer`;

const OR_REFRESH = 'POST /api/auth/refresh, OpenID (console #316)';
const OR_IN_REQUEST =
  'In-request provider refresh (MCP and tools): the minting door (console #316)';
const B2_SD = `${OR_REFRESH} B2-SD: the ban store failing, the session token is not reused; the unknown session answer`;
const B3_SD = `${OR_REFRESH} B3-SD: the ban store failing, the provider is not called; the unknown session answer`;
const B4_SD = `${OR_REFRESH} B4-SD: the ban store failing once the provider refuses, the bridge is not read; the unknown session answer`;
const I_SD2 = `${OR_IN_REQUEST} I-SD2: the ban read after the provider's grant can't read the store: nothing is written and no token is returned (console #378)`;
const I_SD3 = `${OR_IN_REQUEST} I-SD3: a request that joins another's refresh can't read the ban store: nothing is published into its session (console #378)`;
const A3_SD =
  "OpenID sign-in callback: the publication door (console #316) A3-SD: the publication door's ban read fails after checkBan's: nothing is published, the error controller's answer (console #378)";
const PT_SD_O =
  'provider tokens with the ban store failing (console #378) PT-SD-O: MCP on-behalf-of: no exchange, and no connection is made';
const CF_C8_SD =
  'an ordinary account and the cost of the ban read (console #364) C8-SD: the ban store itself failing, the cookie step writes no cookie, and the request is answered (console #378)';
const RA_SD =
  "createRemoteAgentAuth when OIDC verification succeeds RA-SD: an OIDC principal's ban can't be read from the ban store: refused, and the store's details stay out of the log (console #378)";
const REMOTE_AGENT = {
  cwd: join(ROOT, 'packages/api'),
  spec: 'src/middleware/remoteAgentAuth.spec.ts',
};

const BAN_STORE = { cwd: join(ROOT, 'packages/api'), spec: 'src/auth/ban.spec.ts' };

/** The Teams Admin list (MindStone-Agent #786): a ban read that can't be made fails the push. */
const TEAMS_ADMINS = spec('server/services/MindStone/__tests__/teamsAdmins.spec.js');
const CHECKBAN_UNIT = spec('test/server/middleware/checkBan.test.js');
const TA_SD =
  'the push (MindStone-Agent #786) a ban store that cannot be read fails the push and sends nothing, for the ban cache and the ban log (console #376, #378)';
const IUB_SD =
  'isUserBanned (MindStone-Agent #786) a ban store that cannot be read raises, from the ban cache or the ban log, never "not banned" (console #376, #378)';
const BAN_EMIT =
  'runBanCheck and passSignInBanCheck (console #376) the error event of a ban store carries the store error kind only';

const PT_SD_C =
  "provider tokens with the ban store failing (console #378) PT-SD-C: an MCP server's OAuth callback exchanges nothing and stores nothing";
const PT_SD_AC =
  "GET /api/actions/:action_id/oauth/callback (console #333) PT-SD-AC: the account's ban can't be read from the store: the code is not exchanged and nothing is stored (console #378)";
const K_SD2 =
  "agent API keys and the ban (console #316) K-SD2: the owner's ban can't be read from the store: an existing key is refused (console #378)";
const SP_SD =
  "the schedules MCP preflight (console #333) SP-SD: the owner's ban can't be read from the store: the preflight stops before any connection (console #378)";
const SI_SD =
  "OpenID sign-in on-behalf-of exchanges (console #333) SI-SD: the account's ban can't be read from the store: no exchange at all, and no session (console #378)";
const I_SD =
  "In-request provider refresh (MCP and tools): the minting door (console #316) I-SD: the account's ban can't be read from the store: the provider is not asked, nothing is written and no token is returned (console #378)";
const CF_C8 =
  'an ordinary account and the cost of the ban read (console #364) C8: when the ban read raises an error, no cookie is written, the failure is logged by kind and status only, and the request is answered';

/** Each mutant: one exact replacement in one file, the spec that runs its rows, and those rows. */
const MUTANTS = [
  {
    id: 'M1',
    name: 'a ban store reads as empty when its store fails (no throwOnErrors)',
    file: 'packages/api/src/auth/ban.ts',
    find: `    ttl,
    throwOnErrors: true,`,
    replace: `    ttl,
    throwOnErrors: false,`,
    run: AUTH,
    kills: [SD_CB_1, SD_GRAPH, SD_PASSWORD],
  },
  {
    id: 'M2',
    name: "checkBan's cache is a plain Keyv that reads as empty when its store fails",
    file: 'api/server/middleware/checkBan.js',
    find: `  (banCacheStore ??= createBanStore({ store: keyvMongo, namespace: 'ban-cache-v2', ttl: 0 }));`,
    replace: `  (banCacheStore ??= new (require('keyv').Keyv)({ store: keyvMongo, namespace: 'ban-cache-v2', ttl: 0 }));`,
    run: AUTH,
    kills: [SD_CB_2, SD_CB_4],
  },
  {
    id: 'M-RAW',
    name: "the ban store passes the store's own error through, with its message, stack and cause",
    file: 'packages/api/src/auth/ban.ts',
    find: `        throw new BanStoreError(describeBanStoreError(error));`,
    replace: `        throw error;`,
    run: AUTH,
    kills: [SD_CB_1, RF_SD, SD_TFA_PENDING, SD_PASSWORD],
    also: [
      { run: OAUTH, kills: [...['google', 'openid'].map(O_SD_6), O_SD_34('google')] },
      { run: TOKENS, kills: [PT_SD_C, PT_SD_AC, PT_SD_O] },
      { run: KEYS, kills: [K_SD2] },
      { run: OPENID_SIGN_IN, kills: [SI_SD] },
      { run: OPENID_REFRESH, kills: [B2_SD, I_SD, A3_SD] },
      { run: REMOTE_AGENT, kills: [RA_SD] },
    ],
  },
  {
    id: 'M-EMIT',
    name: "the ban store's error event carries the store's own error",
    file: 'packages/api/src/auth/ban.ts',
    find: `      ? emit('error', new BanStoreError(describeBanStoreError(args[0])))`,
    replace: `      ? emit('error', args[0])`,
    run: BAN_STORE,
    kills: [BAN_EMIT],
  },
  {
    id: 'M-F1',
    name: "a failed delete during a read refuses the read (the ban store's delete raises)",
    file: 'packages/api/src/auth/ban.ts',
    find: `      logger.warn('[BAN] Failed to remove an expired ban:', describeBanStoreError(error));
      return false;`,
    replace: `      throw error;`,
    run: AUTH,
    kills: [W_1, W_3],
  },
  {
    id: 'M3',
    name: 'the OAuth callback continues when the ban check could not complete',
    file: 'api/server/controllers/auth/oauth.js',
    find: `      if (!(await passSignInBanCheck(checkBan, req, res, process.env.DOMAIN_CLIENT))) {
        return;
      }`,
    replace: `      await checkBan(req, res);
      if (req.banned) {
        return;
      }`,
    run: OAUTH,
    kills: [...USER_ROUTES.map(O_SD_1), ...ADMIN_ROUTES.map(O_SD_2)],
  },
  {
    id: 'M4g',
    name: "the Admin Google refresh drops the ban check's error",
    file: 'api/server/routes/admin/auth.js',
    find: `\n          await runBanCheck(middleware.checkBan, req, res);`,
    replace: `\n          await middleware.checkBan(req, res, () => {});`,
    run: OAUTH,
    kills: [O_SD_34('google')],
  },
  {
    id: 'M4o',
    name: "the Admin OpenID refresh drops the ban check's error",
    file: 'api/server/routes/admin/auth.js',
    find: `\n        await runBanCheck(middleware.checkBan, req, res);`,
    replace: `\n        await middleware.checkBan(req, res, () => {});`,
    run: OAUTH,
    kills: [O_SD_34('openid')],
  },
  {
    id: 'M5',
    name: 'the ban check reads the account id as given, not as a string (C2 reverted)',
    file: 'api/server/middleware/checkBan.js',
    find: `    let userId = accountId != null ? String(accountId) : null;`,
    replace: `    let userId = accountId ?? null;`,
    run: OAUTH,
    kills: [...USER_ROUTES.map(O_IP_1), ...ADMIN_ROUTES.map(O_IP_2), ...USER_ROUTES.map(U_1)],
  },
  {
    id: 'M6',
    name: 'the shared refusal (#345) lets the request on when the read fails',
    file: 'api/server/middleware/refuseBannedAccount.js',
    find: `  } catch (error) {
    return next(error);
  }`,
    replace: `  } catch (error) {
    return next();
  }`,
    run: AUTH,
    kills: [SD_GRAPH, SD_CF_ROUTE],
  },
  {
    id: 'M7',
    name: 'the shared account read answers "not banned" when the store fails',
    file: 'packages/api/src/auth/ban.ts',
    find: `  return enabled && isActiveBan(await getStore().get(id.toString()));`,
    replace: `  return enabled && isActiveBan(await getStore().get(id.toString()).catch(() => undefined));`,
    run: AUTH,
    kills: [SD_LOCAL, RF_SD, SD_PASSWORD],
  },
  {
    id: 'M8',
    name: 'the CloudFront cookie step writes cookies when the ban read fails',
    file: 'packages/api/src/cdn/cloudfront-cookies.ts',
    find: `      banned = Boolean(await isAccountBanned(String(plan.write.scope.userId)));`,
    replace: `      banned = Boolean(
        await Promise.resolve(isAccountBanned(String(plan.write.scope.userId))).catch(() => false),
      );`,
    run: CLOUDFRONT,
    kills: [CF_C8, CF_C8_SD],
  },
  {
    id: 'M9',
    name: 'passSignInBanCheck lets a sign-in on when the ban check could not complete',
    file: 'packages/api/src/oauth/callback.ts',
    find: `    if (!res.headersSent) {
      redirectToAuthFailure(res, { clientDomain, authFailedError: ErrorTypes.AUTH_FAILED });
    }
    return false;`,
    replace: `    return true;`,
    run: OAUTH,
    kills: [...USER_ROUTES.map(O_SD_1), ...ADMIN_ROUTES.map(O_SD_2)],
  },
  {
    id: 'M10',
    name: 'runBanCheck drops the error the ban check hands to next',
    file: 'packages/api/src/auth/ban.ts',
    find: `  if (failure) {
    throw failure;
  }`,
    replace: `  void failure;`,
    run: OAUTH,
    kills: [O_SD_34('google'), O_SD_34('openid'), ...USER_ROUTES.map(O_SD_1)],
  },
  {
    id: 'M11',
    name: "sign-in's two-factor step continues when its ban read fails",
    file: 'api/server/controllers/auth/LoginController.js',
    find: `      if (await accountIsBanned(req.user._id)) {`,
    replace: `      if (await accountIsBanned(req.user._id).catch(() => false)) {`,
    run: AUTH,
    kills: [SD_TFA_PENDING],
  },
  {
    id: 'M12',
    name: 'the two-factor verify continues when its ban read fails',
    file: 'api/server/controllers/auth/TwoFactorAuthController.js',
    find: `      accountIsBanned(payload.userId),`,
    replace: `      accountIsBanned(payload.userId).catch(() => false),`,
    run: AUTH,
    kills: [SD_TFA_VERIFY],
  },
  {
    id: 'M13',
    name: 'the password change continues when its ban read fails',
    file: 'api/server/services/MindStone/changePassword.js',
    find: `      accountIsBanned(userId),`,
    replace: `      accountIsBanned(userId).catch(() => false),`,
    run: AUTH,
    kills: [SD_PASSWORD],
  },
  {
    id: 'M14',
    name: 'local sign-in continues when its ban read after the password fails',
    file: 'api/strategies/localStrategy.js',
    find: `    if (await accountIsBanned(user._id)) {`,
    replace: `    if (await accountIsBanned(user._id).catch(() => false)) {`,
    run: AUTH,
    kills: [SD_LOCAL],
  },
  {
    id: 'M15',
    name: "an action's OAuth callback continues when its ban read fails",
    file: 'api/server/routes/actions.js',
    find: `    if (await accountIsBanned(decodedState.user)) {`,
    replace: `    if (await accountIsBanned(decodedState.user).catch(() => false)) {`,
    run: TOKENS,
    kills: [PT_SD_AC],
  },
  {
    id: 'M16',
    name: "an MCP server's OAuth callback continues when its ban read fails",
    file: 'api/server/routes/mcp.js',
    find: `    if (flowState.userId !== 'system' && (await accountIsBanned(flowState.userId))) {`,
    replace: `    if (flowState.userId !== 'system' && (await accountIsBanned(flowState.userId).catch(() => false))) {`,
    run: TOKENS,
    kills: [PT_SD_C],
  },
  {
    id: 'M17',
    name: "the schedules preflight continues when the owner's ban read fails",
    file: 'api/server/services/Schedules/mcp.js',
    find: `      isBanned: accountIsBanned,`,
    replace: `      isBanned: (id) => accountIsBanned(id).catch(() => false),`,
    run: SCHEDULES,
    kills: [SP_SD],
  },
  {
    id: 'M18',
    name: "an agent API key works when its owner's ban read fails",
    file: 'packages/api/src/apiKeys/middleware.ts',
    find: `        deps.isAccountBanned ? deps.isAccountBanned(userId) : false,`,
    replace: `        deps.isAccountBanned ? deps.isAccountBanned(userId).catch(() => false) : false,`,
    run: KEYS,
    kills: [K_SD2],
  },
  {
    id: 'M19',
    name: 'OpenID sign-in continues when its ban read before the exchanges fails',
    file: 'api/strategies/openidStrategy.js',
    find: `  if (user?._id != null && (await accountIsBanned(user._id))) {`,
    replace: `  if (user?._id != null && (await accountIsBanned(user._id).catch(() => false))) {`,
    run: OPENID_SIGN_IN,
    kills: [SI_SD],
  },
  {
    id: 'M20',
    name: 'the in-request provider refresh asks the provider when the ban read before the grant fails',
    file: 'packages/api/src/auth/openid/session.ts',
    find: `    const banUserId = user?._id ?? sessionTokens?.appUserId;
    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)))) {`,
    replace: `    const banUserId = user?._id ?? sessionTokens?.appUserId;
    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)).catch(() => false))) {`,
    run: OPENID_REFRESH,
    kills: [I_SD],
  },
  {
    id: 'M21',
    name: 'the session door (setAuthTokens) answers "not banned" when its ban read fails',
    file: 'api/server/services/AuthService.js',
    find: `accountIsBanned(userId)]);`,
    replace: `accountIsBanned(userId).catch(() => false)]);`,
    run: OAUTH,
    kills: ['google', 'openid'].map(O_SD_6),
  },
  {
    id: 'M24',
    name: 'checkBan\'s IP ban log read answers "no ban" when it fails',
    file: 'api/server/middleware/checkBan.js',
    find: `      req.ip ? banLogs.get(req.ip) : undefined,`,
    replace: `      req.ip ? banLogs.get(req.ip).catch(() => undefined) : undefined,`,
    run: AUTH,
    kills: [SD_CB_3],
  },
  {
    id: 'M25',
    name: 'checkBan\'s IP ban cache read answers "no ban" when it fails',
    file: 'api/server/middleware/checkBan.js',
    find: `      ipKey ? banCache.get(ipKey) : undefined,`,
    replace: `      ipKey ? banCache.get(ipKey).catch(() => undefined) : undefined,`,
    run: AUTH,
    kills: [SD_CB_4],
  },
  {
    id: 'M26',
    name: 'the in-request provider refresh publishes when the ban read after the grant fails',
    file: 'packages/api/src/auth/openid/session.ts',
    find: `     * the account's session, cookies, bridge or durable session, and nothing is returned.
     */
    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)))) {`,
    replace: `     * the account's session, cookies, bridge or durable session, and nothing is returned.
     */
    if (isAccountBanned && banUserId != null && (await isAccountBanned(String(banUserId)).catch(() => false))) {`,
    run: OPENID_REFRESH,
    kills: [I_SD2],
  },
  {
    id: 'M27',
    name: "a request joining another's refresh publishes when its ban read fails",
    file: 'packages/api/src/auth/openid/session.ts',
    find: `(await isAccountBanned(String(joinerUserId)))`,
    replace: `(await isAccountBanned(String(joinerUserId)).catch(() => false))`,
    run: OPENID_REFRESH,
    kills: [I_SD3],
  },
  {
    id: 'M28',
    name: 'the OpenID publication door (sendOpenIDAuthResponse) publishes when its ban read fails',
    file: 'packages/api/src/auth/openid/recovery.ts',
    find: `    if (isAccountBanned && (await isAccountBanned(userId))) {`,
    replace: `    if (isAccountBanned && (await isAccountBanned(userId).catch(() => false))) {`,
    run: OPENID_REFRESH,
    kills: [A3_SD],
  },
  {
    id: 'M29',
    name: "the remote agent's OIDC bearer is accepted when the owner's ban read fails",
    file: 'packages/api/src/middleware/remoteAgentAuth.ts',
    find: `(await isAccountBanned(String(bannedUserId)))`,
    replace: `(await isAccountBanned(String(bannedUserId)).catch(() => false))`,
    run: REMOTE_AGENT,
    kills: [RA_SD],
  },
  {
    id: 'M30',
    name: 'the OpenID refresh reuses the session token when the ban read fails',
    file: 'api/server/controllers/AuthController.js',
    find: `                getRefreshUser(reuseUserId, AUTH_REFRESH_USER_PROJECTION),`,
    replace: `                getRefreshUser(reuseUserId, AUTH_REFRESH_USER_PROJECTION).catch(() =>
                  getUserById(reuseUserId, AUTH_REFRESH_USER_PROJECTION),
                ),`,
    run: OPENID_REFRESH,
    kills: [B2_SD],
  },
  {
    id: 'M31',
    name: 'the OpenID refresh asks the provider when the ban read fails',
    file: 'api/server/controllers/AuthController.js',
    find: `        getRefreshUser(refreshUserId, AUTH_REFRESH_USER_PROJECTION),`,
    replace: `        getRefreshUser(refreshUserId, AUTH_REFRESH_USER_PROJECTION).catch(() =>
          getUserById(refreshUserId, AUTH_REFRESH_USER_PROJECTION),
        ),`,
    run: OPENID_REFRESH,
    kills: [B3_SD],
  },
  {
    id: 'M32',
    name: 'the OpenID refresh reads the bridge when the ban read fails',
    file: 'api/server/controllers/AuthController.js',
    find: `              getRefreshUser(userId, AUTH_REFRESH_USER_PROJECTION),`,
    replace: `              getRefreshUser(userId, AUTH_REFRESH_USER_PROJECTION).catch(() =>
                getUserById(userId, AUTH_REFRESH_USER_PROJECTION),
              ),`,
    run: OPENID_REFRESH,
    kills: [B4_SD],
  },
  {
    id: 'M22',
    name: "a failed ban write throws into the violation's caller (C4's catch taken out)",
    file: 'api/cache/banViolation.js',
    find: `    banLogs
      .set(key, record)
      .catch((error) => logger.warn('[BAN] Failed to write a ban:', describeBanStoreError(error)));`,
    replace: `    banLogs.set(key, record);`,
    run: AUTH,
    kills: [W_2],
  },
  {
    id: 'M23',
    name: 'checkBan logs the whole store error, not its kind and status (C5 reverted)',
    file: 'api/server/middleware/checkBan.js',
    find: `    logger.error('Error in checkBan middleware:', describeBanStoreError(error));`,
    replace: `    logger.error('Error in checkBan middleware:', error);`,
    run: AUTH,
    kills: [SD_CB_1],
  },
  {
    id: 'M-TA1',
    name: "isUserBanned reads an unreadable ban cache as no ban (the Teams Admin list, MindStone-Agent #786)",
    file: 'api/server/middleware/checkBan.js',
    find: `  if (userKey && (await getBanCache().get(userKey))) {`,
    replace: `  if (userKey && (await getBanCache().get(userKey).catch(() => undefined))) {`,
    run: TEAMS_ADMINS,
    kills: [TA_SD],
    also: [{ run: CHECKBAN_UNIT, kills: [IUB_SD] }],
  },
  {
    id: 'M-TA2',
    name: "isUserBanned reads an unreadable ban log as no ban (the Teams Admin list, MindStone-Agent #786)",
    file: 'api/server/middleware/checkBan.js',
    find: `  const banData = await banLogs.get(id);`,
    replace: `  const banData = await banLogs.get(id).catch(() => undefined);`,
    run: TEAMS_ADMINS,
    kills: [TA_SD],
    also: [{ run: CHECKBAN_UNIT, kills: [IUB_SD] }],
  },
  {
    id: 'M-TA3',
    name: 'the Teams Admin list counts an Admin whose ban check failed as not banned (MindStone-Agent #786)',
    file: 'api/server/services/MindStone/teamsAdmins.js',
    find: `    if (await isUserBanned(id)) continue;`,
    replace: `    if (await isUserBanned(id).catch(() => false)) continue;`,
    run: TEAMS_ADMINS,
    kills: [TA_SD],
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
      `FAIL usage: node scripts/mindstone-ban-store-down-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const files = [...new Set(selected.map((m) => m.file))];
const originals = new Map(files.map((file) => [file, readFileSync(join(ROOT, file), 'utf8')]));
/** Whether git sees a file unchanged at the start (then it must see it unchanged at the end). */
const gitClean = (file) =>
  spawnSync('git', ['diff', '--quiet', 'HEAD', '--', file], { cwd: ROOT }).status === 0;
const cleanAtStart = new Map(files.map((file) => [file, gitClean(file)]));
const scratch = mkdtempSync(join(tmpdir(), 'mindstone-ban-store-down-mutation-'));
/** The file a mutant is in while it is applied. */
let mutatedFile = null;

const inPackagesApi = (file) => relative(ROOT, join(ROOT, file)).startsWith('packages/api/');

/** Writes the mutated file back; if it can't be written, names the command that restores it. */
function restore() {
  if (!mutatedFile) return;
  try {
    writeFileSync(join(ROOT, mutatedFile), originals.get(mutatedFile));
    mutatedFile = null;
  } catch (error) {
    console.log(
      `FAIL could not restore ${mutatedFile} (${error.message}); run: git checkout -- ${mutatedFile}`,
    );
  }
}

/** Stops the run at once: the file restored, the scratch folder removed, exit 130 (SIGINT) or 143 (SIGTERM). */
function stop(signal) {
  const file = mutatedFile;
  restore();
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\nstopped by ${signal}${file ? `: ${file} restored` : ''}`);
  if (file && inPackagesApi(file)) {
    console.log('packages/api/dist may hold the mutant: run npm run build:api');
  }
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

// A thrown error, or any exit not through stop(), still restores (the exit handler runs synchronously).
process.on('exit', restore);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));

/** Lets a signal that arrived while a step ran be handled before the next step. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

function buildApi() {
  const build = spawnSync('npm', ['run', 'build:api'], { cwd: ROOT, encoding: 'utf8' });
  if (build.signal === 'SIGINT' || build.signal === 'SIGTERM') stop(build.signal);
  if (build.status !== 0) {
    throw new Error(`npm run build:api failed: ${(build.stderr || build.stdout).slice(-400)}`);
  }
}

/** Runs the spec; returns { name -> { status, assertion } } and whether the suite ran. */
function runSpec({ cwd, spec: path }, names) {
  const out = join(scratch, `jest-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const run = spawnSync(
    'npx',
    ['jest', path, '--ci', '--json', `--outputFile=${out}`, '--silent'],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
    },
  );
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

console.log('-- build @librechat/api from the unmutated source');
buildApi();

/**
 * A mutant's targets: its spec and rows, and any further specs and rows (`also`). A mutant with
 * further targets counts as killed only when every target kills it: each of those specs' rows
 * catches it on its own.
 */
const targetsOf = (mutant) => [{ run: mutant.run, kills: mutant.kills }, ...(mutant.also ?? [])];

console.log('-- control run (unmutated)');
const specs = [...new Set(selected.flatMap((m) => targetsOf(m).map((t) => t.run)))];
let controlCount = 0;
for (const run of specs) {
  const controlNames = [
    ...new Set(
      selected.flatMap((m) =>
        targetsOf(m)
          .filter((t) => t.run === run)
          .flatMap((t) => t.kills),
      ),
    ),
  ];
  const control = runSpec(run, controlNames);
  await tick();
  for (const name of controlNames) {
    if (!control.ran || control.results[name].status !== 'passed') {
      problems += 1;
      console.log(
        `FAIL control: ${run.spec} "${name}" is ${control.ran ? control.results[name].status : 'not run'} on the unmutated code`,
      );
    }
  }
  controlCount += controlNames.length;
}
if (problems) {
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
console.log(`ok control: all ${controlCount} named tests pass on the unmutated code`);

for (const mutant of selected) {
  const original = originals.get(mutant.file);
  const count = original.split(mutant.find).length - 1;
  if (count !== 1) {
    problems += 1;
    console.log(
      `FAIL ${mutant.id} ${mutant.name}: its text is found ${count} times in ${mutant.file}`,
    );
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  const path = join(ROOT, mutant.file);
  const rebuild = inPackagesApi(mutant.file);
  mutatedFile = mutant.file;
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    if (rebuild) {
      buildApi();
    } else {
      execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    }
    const targets = targetsOf(mutant);
    let killedTargets = 0;
    let killedRows = 0;
    let namedRows = 0;
    for (const target of targets) {
      const { ran, results } = runSpec(target.run, target.kills);
      await tick();
      namedRows += target.kills.length;
      if (!ran) {
        console.log(`   ${mutant.id}: ${target.run.spec} did not run (crash, not a kill)`);
      }
      let killedHere = 0;
      for (const name of ran ? target.kills : []) {
        const result = results[name];
        if (result.status === 'failed' && result.assertion) killedHere += 1;
        else if (result.status === 'failed')
          console.log(
            `   ${mutant.id}: "${name}" failed without an assertion (an error, not a kill)`,
          );
      }
      if (killedHere) {
        killedTargets += 1;
        killedRows += killedHere;
      } else if (targets.length > 1) {
        console.log(`   ${mutant.id}: no named row in ${target.run.spec} killed it`);
      }
    }
    if (killedTargets === targets.length) {
      verdict = 'KILLED';
      console.log(
        `ok ${mutant.id} ${mutant.name}: killed by ${killedRows} of ${namedRows} named rows` +
          (targets.length > 1 ? `, in each of ${targets.length} specs` : ''),
      );
    } else {
      problems += 1;
      console.log(`FAIL ${mutant.id} ${mutant.name}: survived`);
    }
  } catch (error) {
    problems += 1;
    verdict = 'INVALID';
    console.log(`FAIL ${mutant.id} ${mutant.name}: ${error.message.split('\n')[0]} (not a kill)`);
  } finally {
    restore();
    if (rebuild) {
      try {
        buildApi();
      } catch (error) {
        problems += 1;
        console.log(`FAIL rebuild after ${mutant.id}: ${error.message.split('\n')[0]}`);
      }
    }
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
for (const file of files) {
  if (readFileSync(join(ROOT, file), 'utf8') !== originals.get(file)) {
    problems += 1;
    console.log(`FAIL ${file} is not what it was at the start; run: git checkout -- ${file}`);
  }
  if (cleanAtStart.get(file) && !gitClean(file)) {
    problems += 1;
    console.log(`FAIL git diff shows ${file} changed by the run`);
  }
}
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
