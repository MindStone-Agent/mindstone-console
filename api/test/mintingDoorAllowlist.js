/**
 * The files that may import or use the signing library, the `Session` model or a minting function,
 * and the helpers only named callers may call (console #316). The static row
 * (`api/server/services/__tests__/mintingDoor.static.spec.js`) fails on a use in a file not listed
 * here for that name, on a call of a door-only helper from any other function, and on any entry
 * here that no longer matches the code. Each entry carries its reason.
 *
 * The doors are `setAuthTokens` (local sessions), `sendOpenIDAuthResponse` (OpenID session
 * publication) and `performIdpRefreshGrant` (in-request provider refresh).
 */

const JWT = 'jsonwebtoken';

module.exports = {
  /** Minting functions by name, besides those the check finds (a function that signs or writes a session itself). */
  helpers: [
    'generateToken',
    'signPayload',
    'createSession',
    'generateRefreshToken',
    'rotateRefreshToken',
    'upsertSession',
    'refreshLocalSession',
    'setOpenIDAuthTokens',
    'storeOpenIdSession',
    'storeOpenIDSession',
    'syncRefreshTokenCookie',
    'publishResolvedSessionTokens',
    'setOpenIDMarkerCookies',
    'setRefreshTokenCookie',
    'generate2FATempToken',
    'generateShortLivedToken',
    'generateAgentTriggerToken',
  ],

  imports: [
    {
      file: 'api/server/services/AuthService.js',
      names: [
        JWT,
        'createSession',
        'generateRefreshToken',
        'generateToken',
        'rotateRefreshToken',
        'upsertSession',
        'storeOpenIdSession',
        'setRefreshTokenCookie',
        'setOpenIDMarkerCookies',
      ],
      reason:
        'Holds the local door (setAuthTokens), the local refresh (refreshLocalSession, called only by refreshController after its ban-aware read), and setOpenIDAuthTokens and storeOpenIDSession, which only the OpenID publication door calls. The signing library is used to verify tokens.',
    },
    {
      file: 'api/server/controllers/AuthController.js',
      names: [JWT, 'refreshLocalSession'],
      reason:
        'The refresh controller: it calls refreshLocalSession after the ban-aware read (getRefreshUser), and verifies refresh and marker tokens with the signing library.',
    },
    {
      file: 'api/server/controllers/auth/LoginController.js',
      names: ['generate2FATempToken'],
      reason:
        "The two-factor step's temporary token, not a session: for an email sign-in the route runs checkBan first, and the token is only accepted by verify-temp, which reads the ban and makes the session through setAuthTokens.",
    },
    {
      file: 'api/server/controllers/auth/TwoFactorAuthController.js',
      names: [JWT],
      reason: 'Verifies the two-factor temporary token; it signs nothing.',
    },
    {
      file: 'api/server/controllers/auth/oauth.js',
      names: ['generateToken'],
      reason:
        "The admin panel's sign-in token: the same handler runs checkBan with the signed-in account first and returns when it is banned.",
    },
    {
      file: 'api/server/routes/admin/auth.js',
      names: ['generateToken'],
      reason:
        'The admin panel refresh token, signed in memory: both refresh branches run checkBan with the resolved account before anything is sent.',
    },
    {
      file: 'api/server/services/OpenIDRefreshRecovery.js',
      names: [JWT, 'setOpenIDAuthTokens', 'storeOpenIDSession'],
      reason:
        'Builds the OpenID publication service (the door sendOpenIDAuthResponse) and hands it these functions and the ban read; the signing library is handed over for verification.',
    },
    {
      file: 'api/server/services/OpenIDSessionRefresh.js',
      names: [
        JWT,
        'upsertSession',
        'setRefreshTokenCookie',
        'setOpenIDMarkerCookies',
        'storeOpenIdSession',
      ],
      reason:
        'Builds the in-request refresh service (the door performIdpRefreshGrant) and hands it these functions and the ban read.',
    },
    {
      file: 'packages/api/src/auth/openid/recovery.ts',
      names: ['setOpenIDAuthTokens', 'storeOpenIDSession'],
      reason: 'The OpenID publication door: sendOpenIDAuthResponse calls both after its ban read.',
    },
    {
      file: 'packages/api/src/auth/openid/session.ts',
      names: [
        'upsertSession',
        'setRefreshTokenCookie',
        'setOpenIDMarkerCookies',
        'storeOpenIdSession',
      ],
      reason:
        'The in-request refresh door: syncRefreshTokenCookie writes these only for performIdpRefreshGrant after its ban reads, and for a flight publication after the joiner reads the ban.',
    },
    {
      file: 'packages/api/src/crypto/jwt.ts',
      names: [JWT],
      reason:
        'Defines generateShortLivedToken and generateAgentTriggerToken: tokens the server sends to its own services, never to the account.',
    },
    {
      file: 'packages/api/src/oauth/csrf.ts',
      names: [JWT],
      reason:
        'Defines setOpenIDMarkerCookies (the signed account-id marker), called only by the two OpenID doors.',
    },
    {
      file: 'api/server/services/twoFactorService.js',
      names: [JWT],
      reason: 'Defines generate2FATempToken, called only by loginController.',
    },
    {
      file: 'api/app/clients/prompts/createContextHandlers.js',
      names: ['generateShortLivedToken'],
      reason:
        'A short-lived token the server sends to the file search service, never to the account; it runs inside an agent chat request, which runs checkBan.',
    },
    {
      file: 'api/app/clients/tools/util/fileSearch.js',
      names: ['generateShortLivedToken'],
      reason:
        'A short-lived token the server sends to the file search service, never to the account; it runs inside an agent chat request, which runs checkBan.',
    },
    {
      file: 'api/server/services/Files/VectorDB/crud.js',
      names: ['generateShortLivedToken'],
      reason:
        'A short-lived token the server sends to the file search service, never to the account; it runs inside a files request, which runs checkBan.',
    },
    {
      file: 'packages/api/src/files/rag.ts',
      names: ['generateShortLivedToken'],
      reason:
        'A short-lived token the server sends to the file search service, never to the account; it runs inside a files or agent chat request, both of which run checkBan.',
    },
    {
      file: 'packages/api/src/files/text.ts',
      names: ['generateShortLivedToken'],
      reason:
        'A short-lived token the server sends to the text extraction service, never to the account; it runs inside a files request, which runs checkBan.',
    },
    {
      file: 'packages/api/src/agents/triggers/service.ts',
      names: ['generateAgentTriggerToken'],
      reason:
        'The server-only identity a durable trigger is admitted with, never sent to the account; admission goes through /api/agents, which runs requireJwtAuth and then checkBan with the owner.',
    },
    {
      file: 'api/server/services/ActionService.js',
      names: [JWT],
      reason:
        "Signs the OAuth state for a third-party action's sign-in, which names no session and is accepted only by that action's callback; it runs inside an agent chat request, which runs checkBan.",
    },
    {
      file: 'api/server/routes/actions.js',
      names: [JWT],
      reason: "Verifies a third-party action's OAuth state; it signs nothing.",
    },
    {
      file: 'api/server/middleware/limiters/twoFactorTempLimiter.js',
      names: [JWT],
      reason: 'Reads the two-factor temporary token to key its limit; it signs nothing.',
    },
    {
      file: 'api/server/middleware/optionalShareFileAuth.js',
      names: [JWT],
      reason: 'Verifies a share-file token; it signs nothing.',
    },
    {
      file: 'api/server/middleware/setTwoFactorTempUser.js',
      names: [JWT],
      reason:
        'Verifies the two-factor temporary token to name the account for checkBan; it signs nothing.',
    },
    {
      file: 'api/strategies/appleStrategy.js',
      names: [JWT],
      reason: "Decodes Apple's identity token at sign-in; it signs nothing.",
    },
    {
      file: 'packages/api/src/auth/oidc.ts',
      names: [JWT],
      reason: "Decodes the provider's tokens; it signs nothing.",
    },
    {
      file: 'packages/api/src/auth/reuse.ts',
      names: [JWT],
      reason: 'Verifies the OpenID marker cookie; it signs nothing.',
    },
    {
      file: 'packages/api/src/images/authorization.ts',
      names: [JWT],
      reason: 'Verifies image access tokens; it signs nothing.',
    },
    {
      file: 'packages/api/src/mcp/oauth/tokens.ts',
      names: [JWT],
      reason: "Decodes an MCP server's OAuth tokens; it signs nothing for the account.",
    },
    {
      file: 'packages/api/src/middleware/management.ts',
      names: [JWT],
      reason: 'Imports a type only.',
    },
    {
      file: 'packages/api/src/middleware/remoteAgentAuth.ts',
      names: [JWT],
      reason: 'Imports a type only.',
    },
  ],

  /** Helpers only the named functions may call (file#function, or file#outer>inner). */
  calledOnlyFrom: {
    refreshLocalSession: {
      callers: ['api/server/controllers/AuthController.js#refreshController'],
      reason: 'The local refresh: refreshController calls it after the ban-aware read.',
    },
    rotateRefreshToken: {
      callers: ['api/server/services/AuthService.js#refreshLocalSession'],
      reason: 'Rotation happens only inside the local refresh.',
    },
    createSession: {
      callers: [
        'api/server/services/AuthService.js#setAuthTokens',
        'packages/api/src/agents/initialize.ts#assertResolvedSkillContentAllowed',
        'packages/api/src/middleware/modelBoundContent.ts#inspectModelBoundContent',
      ],
      reason:
        "A local session is made only by the door setAuthTokens. The other two are a content inspector's own createSession, not an account's session.",
    },
    generateRefreshToken: {
      callers: ['api/server/services/AuthService.js#setAuthTokens'],
      reason: 'A refresh token is signed only by the door setAuthTokens.',
    },
    generateToken: {
      callers: [
        'api/server/services/AuthService.js#setAuthTokens',
        'api/server/services/AuthService.js#refreshLocalSession>issueAccessToken',
        'api/server/controllers/auth/oauth.js#createOAuthHandler',
        'api/server/routes/admin/auth.js#buildAdminRefreshClosures>mintToken',
      ],
      reason:
        "The local door, the local refresh, and the two admin panel tokens, each behind its ban check (see the imports' reasons).",
    },
    generate2FATempToken: {
      callers: ['api/server/controllers/auth/LoginController.js#loginController'],
      reason: 'Only sign-in issues the two-factor temporary token.',
    },
    setOpenIDAuthTokens: {
      callers: ['packages/api/src/auth/openid/recovery.ts#sendOpenIDAuthResponse'],
      reason: 'OpenID session tokens are published only by the publication door.',
    },
    storeOpenIDSession: {
      callers: ['packages/api/src/auth/openid/recovery.ts#sendOpenIDAuthResponse'],
      reason: 'The durable OpenID session is stored only by the publication door.',
    },
    storeOpenIdSession: {
      callers: [
        'api/server/services/AuthService.js#storeOpenIDSession',
        'packages/api/src/auth/openid/session.ts#syncRefreshTokenCookie',
      ],
      reason: 'Only the two OpenID doors store a session, through these two.',
    },
    upsertSession: {
      callers: ['packages/api/src/images/session.ts#storeOpenIdSession'],
      reason: 'The OpenID session write, only through storeOpenIdSession.',
    },
    syncRefreshTokenCookie: {
      callers: [
        'packages/api/src/auth/openid/session.ts#performIdpRefreshGrant',
        'packages/api/src/auth/openid/session.ts#publishResolvedSessionTokens',
      ],
      reason:
        'The in-request refresh writes the session and cookies only from the door, or from a flight publication.',
    },
    publishResolvedSessionTokens: {
      callers: [
        'packages/api/src/auth/openid/session.ts#publishCompletedFlightTokens',
        'packages/api/src/auth/openid/session.ts#performIdpRefresh>operation',
      ],
      reason:
        "A flight's tokens are published by a joiner after its own ban read, or by the leader's lease after the door's reads.",
    },
    setOpenIDMarkerCookies: {
      callers: [
        'api/server/services/AuthService.js#setOpenIDAuthTokens',
        'packages/api/src/auth/openid/session.ts#syncRefreshTokenCookie',
      ],
      reason: 'The signed account-id marker is set only by the two OpenID doors.',
    },
    setRefreshTokenCookie: {
      callers: [
        'api/server/services/AuthService.js#setOpenIDAuthTokens',
        'packages/api/src/auth/openid/session.ts#syncRefreshTokenCookie',
      ],
      reason: 'The OpenID refresh cookie is set only by the two OpenID doors.',
    },
  },
};
