/**
 * Every call that creates a session or signs a token in `api/` and `packages/api/src` outside a
 * ban-checked door (console #316). The static row
 * (`api/server/services/__tests__/mintingDoor.static.spec.js`) fails on any such call that is not
 * listed here with the same count, and on any entry here that no longer matches the code.
 *
 * One group per file: the exact source lines (trimmed) where each call starts, how many times each
 * appears, and one reason (why it needs no door of its own). The doors are `setAuthTokens`,
 * `sendOpenIDAuthResponse` and `performIdpRefreshGrant`.
 */
module.exports = [
  {
    file: 'api/server/services/AuthService.js',
    reason:
      "refreshLocalSession's access token and rotation: its only caller is refreshController, after the ban-aware read (getRefreshUser) that answers a banned account as an unknown session. setOpenIDMarkerCookies is called by setOpenIDAuthTokens, which only the publication door (sendOpenIDAuthResponse) calls, after its ban read.",
    mints: {
      'const token = await generateToken(user, sessionExpiry);': 1,
      'const rotated = await rotateRefreshToken(session, refreshToken, { graceMs, userAgent });': 1,
      'setOpenIDMarkerCookies(res, {': 1,
    },
  },
  {
    file: 'packages/api/src/auth/openid/session.ts',
    reason:
      "syncRefreshTokenCookie's marker cookie: it is called by performIdpRefreshGrant after that door's ban read, and by publishResolvedSessionTokens, which publishes the result of a shared refresh flight whose grant went through that door.",
    mints: {
      'setOpenIDMarkerCookies(res, {': 1,
    },
  },
  {
    file: 'packages/api/src/images/session.ts',
    reason:
      "storeOpenIdSession's session write: it is called by storeOpenIDSession inside the publication door (sendOpenIDAuthResponse) after its ban read, and by syncRefreshTokenCookie (see session.ts).",
    mints: {
      'deps.upsertSession(params.userId, refreshToken, {': 1,
    },
  },
  {
    file: 'api/server/controllers/auth/LoginController.js',
    reason:
      "The two-factor step's temporary token, not a session: the sign-in route runs checkBan first, and the token is only accepted by /api/auth/2fa/verify-temp, which runs checkBan again and makes the session through setAuthTokens.",
    mints: {
      'const tempToken = generate2FATempToken(req.user._id);': 1,
    },
  },
  {
    file: 'api/server/controllers/auth/oauth.js',
    reason:
      "The admin panel's sign-in token: the same handler runs checkBan with the signed-in account first and returns when it is banned.",
    mints: {
      'const token = await generateToken(req.user, sessionExpiry);': 1,
    },
  },
  {
    file: 'api/server/routes/admin/auth.js',
    reason:
      'The admin panel refresh token, signed in memory: both refresh branches run checkBan with the resolved account before anything is sent, so a banned account never receives it.',
    mints: {
      'token: await generateToken(user, sessionExpiry),': 1,
    },
  },
  {
    file: 'api/app/clients/prompts/createContextHandlers.js',
    reason:
      'A short-lived token the server sends to the file search service, never to the account; it runs inside an agent chat request, which runs checkBan.',
    mints: {
      'const jwtToken = generateShortLivedToken(req.user.id);': 1,
    },
  },
  {
    file: 'api/app/clients/tools/util/fileSearch.js',
    reason:
      'A short-lived token the server sends to the file search service, never to the account; it runs inside an agent chat request, which runs checkBan.',
    mints: {
      'const jwtToken = generateShortLivedToken(userId);': 1,
    },
  },
  {
    file: 'api/server/services/Files/VectorDB/crud.js',
    reason:
      'A short-lived token the server sends to the file search service, never to the account; it runs inside a files request, which runs checkBan.',
    mints: {
      'const jwtToken = generateShortLivedToken(req.user.id);': 2,
    },
  },
  {
    file: 'packages/api/src/files/rag.ts',
    reason:
      'A short-lived token the server sends to the file search service, never to the account; it runs inside a files or agent chat request, both of which run checkBan.',
    mints: {
      'const jwtToken = generateShortLivedToken(userId);': 1,
    },
  },
  {
    file: 'packages/api/src/files/text.ts',
    reason:
      'A short-lived token the server sends to the text extraction service, never to the account; it runs inside a files request, which runs checkBan.',
    mints: {
      'const jwtToken = generateShortLivedToken(userId);': 1,
    },
  },
  {
    file: 'packages/api/src/agents/triggers/service.ts',
    reason:
      "The server-only identity a durable trigger is admitted with, never sent to the account; admission goes through /api/agents, which runs requireJwtAuth and then checkBan with the owner, so a banned owner's trigger is refused there.",
    mints: {
      '((principal) => generateAgentTriggerToken(principal.userId, AGENT_TRIGGER_TOKEN_TTL)),': 1,
    },
  },
  {
    file: 'api/server/services/ActionService.js',
    reason:
      "requestLogin signs the OAuth state for a third-party action's sign-in, which names no session and is accepted only by that action's callback; it runs inside an agent chat request, which runs checkBan.",
    mints: {
      'await requestLogin();': 3,
    },
  },
  {
    file: 'packages/api/src/agents/initialize.ts',
    reason:
      "A content inspection session (the inspector's createSession), not an account's session.",
    mints: {
      'const inspectionSession = createConfiguredContentInspector({ filters })?.createSession();': 1,
    },
  },
  {
    file: 'packages/api/src/middleware/modelBoundContent.ts',
    reason:
      "A content inspection session (the inspector's createSession), not an account's session.",
    mints: {
      'const inspectionSession = inspector?.createSession();': 1,
    },
  },
];
