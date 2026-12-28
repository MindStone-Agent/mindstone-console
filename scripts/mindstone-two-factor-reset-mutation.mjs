#!/usr/bin/env node
/**
 * Mutation check for console #302's rules:
 * - a new two-factor secret is 160 bits; backup codes are 128-bit, each stored with its own salt; a
 *   code admits one request; current secrets and 8-character codes keep verifying until replaced;
 *   the regenerate answer carries only the new codes;
 * - signed-in two-factor management (enable, verify, confirm, disable, regenerate, and the code check
 *   on deleting one's own account) shares one budget per user, and successes count;
 * - a reset link is only sent by e-mail and never returned; with no e-mail both reset routes refuse;
 *   the pages' e-mail flag is the server's own test;
 * - a reset link is bound to the account's e-mail, and a reset writes only to that account, only
 *   while its e-mail and last credential change are what the link was issued against; a link with
 *   no e-mail is refused; an account that signs in elsewhere is never given a password by a reset;
 * - console #318: every reset answer follows the same work, whether or not the account exists. A
 *   request's answer is written after one token is minted and hashed, and before the lookup, the
 *   deletes, the store and the send, which run for every account and for none; a submission runs
 *   both token reads and one compare at a link's cost, with or without a link; both e-mails are
 *   sent after the answer; a reset link is accepted only before it expires;
 * - console #347: an e-mail verification link is accepted only before it expires, on the typed and
 *   legacy reads; one at the instant it expires, or with an unreadable expiry, is refused, on an
 *   already verified account too; an expired latest link is not passed over for an older one;
 * - console #317: an authenticator code is accepted once, on every route that checks one. Its time
 *   step is recorded in the same atomic write that accepts it, only when later than the last one for
 *   the same secret; a second use gets the route's wrong-code answer; the stored step is not
 *   selected by default, and no answer that returns an account includes it.
 * Each mutant breaks one part in the real code; a row named for it must then fail on an assertion. A
 * mutant counts as killed only when all of this holds:
 * - its text is found exactly once and replaced (otherwise the harness fails: the mutant is stale);
 * - it parses (`node --check` for a .js file, a TypeScript transpile for a .ts or .tsx file);
 * - one of its named rows fails with an assertion (jest's matcher result), in a suite that ran; a suite
 *   that failed to run, or a test that died on an error, is NOT a kill;
 * - the same named rows pass on the unmutated code (the control run, done first).
 * The api workspace's specs load @librechat/api and @librechat/data-schemas from their builds, so the
 * harness rebuilds the package a mutant is in (with the mutant in) when an api spec must kill it, and
 * again once the file is restored. Every file is restored after its mutant, and also when the run
 * stops early: on SIGINT (Ctrl-C) or SIGTERM, on a thrown error, or on any other exit.
 *
 *   node scripts/mindstone-two-factor-reset-mutation.mjs              # every mutant
 *   node scripts/mindstone-two-factor-reset-mutation.mjs --only T1    # mutants with these ids (or names containing them)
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

const RECOVERY = 'packages/api/src/auth/recovery.ts';
const USER_METHODS = 'packages/data-schemas/src/methods/user.ts';
const CONTROLLER = 'api/server/controllers/TwoFactorController.js';
const AUTH_ROUTES = 'api/server/routes/auth.js';
const USER_ROUTES = 'api/server/routes/user.js';
const LIMITER = 'packages/api/src/middleware/twoFactor.ts';
const GATE = 'api/server/middleware/validatePasswordReset.js';
const CONFIG = 'api/server/routes/config.js';
const RESET_REQUEST = 'packages/api/src/auth/resetRequest.ts';
const RESET_COMMIT = 'packages/api/src/auth/passwordReset.ts';
const AUTH_SERVICE = 'api/server/services/AuthService.js';
const CHANGE_PASSWORD = 'api/server/services/MindStone/changePassword.js';
const ADMIN_USERS = 'api/server/routes/mindstoneUsers.js';
const CODE_INPUT = 'client/src/components/Auth/BackupCodeInput.tsx';
const RESET_PAGE = 'client/src/components/Auth/RequestPasswordReset.tsx';
const LOCAL_STRATEGY = 'api/strategies/localStrategy.js';
const PASSWORD = 'packages/api/src/auth/password.ts';
const RESET_SCRIPT = 'config/reset-password.js';
const SERVICE = 'api/server/services/twoFactorService.js';
const SIGN_IN = 'api/server/controllers/auth/TwoFactorAuthController.js';
const USER_CONTROLLER = 'api/server/controllers/UserController.js';
const USER_SCHEMA = 'packages/data-schemas/src/schema/user.ts';

const apiSpec = (spec) => ({ cwd: join(ROOT, 'api'), spec });
const clientSpec = (spec) => ({
  cwd: join(ROOT, 'client'),
  spec,
  args: ['--ci', '--coverage=false'],
});
const RECOVERY_SPEC = apiSpec('server/routes/auth.twoFactor.recovery.test.js');
const LIMIT_SPEC = apiSpec('server/routes/auth.twoFactor.limit.test.js');
const DELIVERY_SPEC = apiSpec('server/routes/auth.passwordReset.delivery.test.js');
const BINDING_SPEC = apiSpec('server/routes/auth.passwordReset.binding.test.js');
const LOCAL_SPEC = apiSpec('server/routes/auth.localPassword.test.js');
const SAME_WORK_SPEC = apiSpec('server/routes/auth.passwordReset.sameWork.test.js');
const CONFIG_SPEC = apiSpec('server/routes/__tests__/config.spec.js');
const CODE_INPUT_SPEC = clientSpec('src/components/Auth/__tests__/BackupCodeInput.spec.tsx');
const RESET_PAGE_SPEC = clientSpec('src/components/Auth/__tests__/RequestPasswordReset.spec.tsx');
const ONCE_SPEC = apiSpec('server/routes/auth.twoFactor.once.test.js');
const FIELD_SPEC = apiSpec('server/routes/auth.twoFactor.field.test.js');
const VERIFY_EXPIRY_SPEC = apiSpec('server/routes/user.verifyEmail.expiry.test.js');

const R1 = (row) => `two-factor credentials through the real auth router ${row}`;
const R1A = R1('R1a: a new secret is 160 bits, and the stored one is that secret');
const R1B = R1(
  'R1b: new backup codes are 128-bit, each stored with its own salt, and sign in once',
);
const R1C = R1('R1c: regenerated codes are 128-bit and salted, and sign in');
const R1F = R1('R1f: the regenerate answer carries the new codes once, and nothing stored');
const R1D = R1('R1d: a current secret and current 8-character codes keep working until replaced');
const R1E = R1('R1e: one backup code admits one of two sign-ins sent at once');
const R1G = R1('R1g: a backup code used to re-enroll is spent, and signs in no more');
const R2 = (row) => `signed-in two-factor management is limited per user ${row}`;
const R2A = (route) =>
  R2(
    `R2a: ${route} refuses the request after the budget, even with a correct code, and changes nothing`,
  );
const R2B = R2('R2b: the routes share one budget per user, and another user keeps theirs');
const R2C = R2('R2c: a setup completes within the budget, and its successful requests count');
const R3 = (row) => `a password-reset link only goes by e-mail ${row}`;
const R3A = R3(
  'R3a: with no e-mail configured both reset routes are refused, the same for every account',
);
const R3B = R3(
  'R3b: with e-mail configured the link goes only by e-mail, and the answer is the generic one',
);
const R3C = R3('R3c: a failed send leaves no usable link, and the answer is still the generic one');
const R3D = R3(
  'R3d: the reset service mints and returns nothing without e-mail, even past the gate',
);
const R3I = R3('R3i: an account that signs in through an identity provider is sent no link');
const R3J = (shape) =>
  R3(`R3j: an e-mail given as ${shape} gets the unknown-address answer and sends nothing`);
const CFG = (row) => `GET /api/config: e-mail and password reset (console #302) ${row}`;
const R3E = CFG('R3e: with no e-mail configured, e-mail and password reset are both off');
const R3F = CFG('R3f: Mailgun counts as e-mail configured, the same as the server decides');
const R3G = CFG('R3g: SMTP without a username and password counts as e-mail configured');
const R4 = (row) => `a reset link is bound to its account ${row}`;
const R4A = R4("R4a: a fresh link stores the account's e-mail, and redeems");
const R4B = R4("R4b: a link is refused once the account's e-mail has changed");
const R4C = R4('R4c: a link is refused once the person has changed their own password');
const R4C2 = R4("R4c': a link is refused once an Admin has reset the password");
const R4D = R4('R4d: a credential change committed between the reset read and its write wins');
const R4E1 = R4('R4e: a typed link with no e-mail is refused');
const R4E2 = R4('R4e: an untyped link with no e-mail is refused');
const R4F = R4(
  'R4f: an account that signs in through an identity provider is never given a password',
);
const R4G = R4('R4g: a reset writes only to its account and records the credential change');
const R4H = R4('R4h: an account an Admin creates starts with its credential change recorded');
const R4I = R4("R4i: a link is refused once the operator's reset script has set the password");
const R4K = R4('R4k: a reset link is accepted only before it expires');
const R4J = R4(
  "R4j: the operator's reset script refuses an account that signs in with single sign-on",
);
const VERIFY = (row) => `an e-mail verification link is accepted only before it expires ${row}`;
const VERIFY_R3 = VERIFY(
  'R3: a link redeemed a second after it expires gets the invalid-link answer',
);
const VERIFY_R4 = VERIFY(
  'R4: a link redeemed at the instant it expires gets the invalid-link answer',
);
const VERIFY_R5 = VERIFY('R5: a link with no expiry gets the invalid-link answer');
const VERIFY_R6 = VERIFY(
  'R6: a link with an expiry that is not a date gets the invalid-link answer',
);
const VERIFY_R8 = VERIFY('R8: an expired latest link is not passed over for an older live one');
const VERIFY_R9 = VERIFY(
  'R9: an expired link gets the invalid-link answer on an already verified account',
);
const VERIFY_R10 = VERIFY(
  'R10: a legacy link redeemed a second after it expires gets the invalid-link answer',
);
/** The verification link's expiry check, as the fix writes it. */
const VERIFY_EXPIRY_CHECK =
  '  if (!(new Date(verificationToken.expiresAt).getTime() > Date.now())) {';
const R5 = (row) => `a password signs in only an account that signs in with a password ${row}`;
const R5A = (provider) =>
  R5(`R5a: a ${provider} account holding a password gets the answer an unknown e-mail gets`);
const R5B = R5(
  'R5b: an account that signs in with single sign-on then signs in only with single sign-on',
);
const WORK = (row) => `every password-reset answer follows the same work ${row}`;
const W1 = (account) =>
  WORK(`W1: a reset request for ${account} mints one token, hashes it once and runs both deletes`);
const W2 = (link) =>
  WORK(`W2: a reset submission with ${link} runs both token reads and one compare at a link cost`);
const W3 = WORK(
  'W3: a reset request is answered before its e-mail is sent, and the e-mail carries the link',
);
const W4 = WORK(
  'W4: a reset is answered before its notice is sent, and the link is gone by the answer',
);
const W6 = (account) =>
  WORK(`W6: a reset request for ${account} is answered before any lookup, write or send starts`);
const ONCE = (row) => `an authenticator code is accepted once ${row}`;
const P = {
  signIn: 'P1 sign-in',
  enable: 'P2 enable (re-enroll)',
  verify: 'P3 verify (live secret)',
  confirm: 'P4 confirm (live secret)',
  staged: 'P5 confirm (staged secret)',
  disable: 'P6 disable',
  regenerate: 'P7 regenerate backup codes',
  remove: 'P8 delete account',
};
const AA = (path) => ONCE(`A-a: ${path} accepts a fresh code and records its step`);
const AB = (path) =>
  ONCE(`A-b: ${path} refuses the same code again with its wrong-code answer, and changes nothing`);
const AC = (path) => ONCE(`A-c: ${path} admits one of two requests sent at once with one code`);
const Z1 = (path) =>
  ONCE(
    `Z1: ${path} refuses a code for an earlier step than the stored one with its wrong-code answer, and changes nothing`,
  );
const EVERY_AB = Object.values(P).map(AB);
const X1 = (route) =>
  ONCE(`X1: a code accepted at sign-in is refused at ${route} with its wrong-code answer`);
const D1 = ONCE(
  'D1: a code one step behind is accepted, then the current one, then not the behind one again',
);
const D3 = ONCE('D3: the window stays one step either side, and a refused code records nothing');
const V1 = ONCE(
  'V1: a setup verifies and confirms with one code, and records its step once, at confirm',
);
const E1 = ONCE('E1: the code that confirmed a first setup does not then sign in');
const E2 = ONCE(
  "E2: re-enrolling keeps the live step until confirm, which replaces it with the confirming code's step",
);
const E3 = ONCE(
  'E3: a sign-in that read the old secret before a re-enroll confirmed is refused after it',
);
const B1 = (route) =>
  ONCE(
    `B1: at ${route} a used code sent with a good backup code is refused, and the backup code stays unspent`,
  );
const K1 = (shape) =>
  ONCE(`K1: a sign-in with a ${shape} secret gets the wrong-code answer, not a server error`);
const FIELD = (row) =>
  `the stored step of the last accepted code is absent from every answer that returns an account ${row}`;
const F1 = [
  FIELD('F1a: the two-factor sign-in answer does not carry the step'),
  FIELD(
    'F1b: a password sign-in answer does not carry the step, with two-factor on or after it is turned off',
  ),
  FIELD('F1c: the refresh answer does not carry the step'),
  FIELD('F1d: GET /api/user does not carry the step'),
  FIELD("F1e: the admin account reads do not carry the step, nor an Admin's own sign-in check"),
  FIELD('F1f: no two-factor route answer carries the step'),
];
/** A route's own code check made to check without recording: its token is only matched. */
const checkOnly = (account, service = '') =>
  `token ? { verified: await ${service}matchesStagedTOTP(await ${service}getTOTPSecret(${account}.totpSecret), token) } : `;
const SERVICE_REQUIRE = "require('~/server/services/twoFactorService').";
const CODE = (row) => `backup-code form validation ${row}`;
const PAGE = (row) => `RequestPasswordReset ${row}`;

/** Whether a file is in a package whose build the api workspace's specs load, and its build script. */
function buildFor(path) {
  const rel = relative(ROOT, path);
  if (rel.startsWith('packages/api/')) return 'build:api';
  if (rel.startsWith('packages/data-schemas/')) return 'build:data-schemas';
  return null;
}

/** Builds a package the api workspace loads (it reads @librechat/api and data-schemas from their dist). */
function build(script) {
  const result = spawnSync('npm', ['run', script], { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`npm run ${script} failed: ${(result.stderr || result.stdout).slice(-400)}`);
  }
}
function buildApi() {
  build('build:data-schemas');
  build('build:api');
}

/** The request answer, written out for the mutants that return it early from AuthService. */
const GENERIC_RESET_ANSWER =
  "'If an account with that email exists, a password reset link has been sent to it.'";
const route2fa = (path, controller) => ({
  find: `router.post('${path}', middleware.requireJwtAuth, twoFactorManagementLimiter, ${controller});`,
  replace: `router.post('${path}', middleware.requireJwtAuth, ${controller});`,
});

/** Each mutant: one exact replacement, the spec that must kill it, and the rows (full names) any of which must. */
const MUTANTS = [
  // Rule 1: secrets, backup codes, one code one request, current credentials keep working.
  {
    id: 'T1',
    name: 'a new secret is under 128 bits',
    file: RECOVERY,
    find: 'for (const byte of randomBytes(20)) {',
    replace: 'for (const byte of randomBytes(10)) {',
    run: RECOVERY_SPEC,
    kills: [R1A],
  },
  {
    id: 'T2',
    name: 'a new backup code is under 128 bits',
    file: RECOVERY,
    find: "const code = randomBytes(16).toString('hex');",
    replace: "const code = randomBytes(4).toString('hex');",
    run: RECOVERY_SPEC,
    kills: [R1B, R1C],
  },
  {
    id: 'T3',
    name: 'a backup code is stored as an unsalted digest',
    file: RECOVERY,
    find: 'codeHash: `sha256:${salt}:${digest(code, salt)}`,',
    replace: 'codeHash: digest(code),',
    run: RECOVERY_SPEC,
    kills: [R1B, R1C],
  },
  {
    id: 'T4',
    name: 'every backup code shares one salt',
    file: RECOVERY,
    find: "const salt = randomBytes(16).toString('hex');",
    replace: "const salt = 'a'.repeat(32);",
    run: RECOVERY_SPEC,
    kills: [R1B],
  },
  {
    id: 'T5',
    name: 'a current unsalted backup code does not verify',
    file: RECOVERY,
    find: 'const legacy = /^[a-f0-9]{64}$/.test(storedHash);',
    replace: 'const legacy = false;',
    run: RECOVERY_SPEC,
    kills: [R1D],
  },
  {
    id: 'T6',
    name: 'an 8-character backup code is not accepted as input',
    file: RECOVERY,
    find: 'if (!/^(?:[a-f0-9]{8}|[a-f0-9]{32})$/.test(code)) {',
    replace: 'if (!/^[a-f0-9]{32}$/.test(code)) {',
    run: RECOVERY_SPEC,
    kills: [R1D],
  },
  {
    id: 'T7',
    name: 'a used backup code can be consumed a second time',
    file: USER_METHODS,
    find: '{ _id: userId, backupCodes: { $elemMatch: { codeHash, used: false } } },',
    replace: "{ _id: userId, 'backupCodes.codeHash': codeHash },",
    run: RECOVERY_SPEC,
    kills: [R1E],
  },
  {
    id: 'T7b',
    name: 'a request that loses the consume of its code is admitted',
    file: USER_METHODS,
    find: '    if (result.modifiedCount !== 1) {\n      return false;\n    }\n',
    replace: '',
    run: RECOVERY_SPEC,
    kills: [R1E],
  },
  {
    id: 'T7c',
    name: "the backup-code check ignores the consume's result",
    file: RECOVERY,
    find: 'return consumeBackupCode(String(user._id), matching.codeHash);',
    replace: 'await consumeBackupCode(String(user._id), matching.codeHash);\n      return true;',
    run: RECOVERY_SPEC,
    kills: [R1E],
  },
  {
    id: 'T8',
    name: 'the regenerate answer carries the stored digests and salts',
    file: CONTROLLER,
    find: 'return res.status(200).json({ backupCodes: plainCodes });',
    replace:
      'return res.status(200).json({ backupCodes: plainCodes, backupCodesHash: codeObjects });',
    run: RECOVERY_SPEC,
    kills: [R1F],
  },
  {
    id: 'T9',
    name: 'the backup-code input takes only 8 characters',
    file: CODE_INPUT,
    find: '/^(?:[a-f0-9]{8}|[a-f0-9]{32})$/.test(code.trim())',
    replace: '/^[a-f0-9]{8}$/.test(code.trim())',
    run: CODE_INPUT_SPEC,
    kills: [
      CODE('allows disabling 2FA with either backup-code format: 0123456789abcdef0123456789abcdef'),
      CODE('accepts legacy and current codes: 0123456789abcdef0123456789abcdef'),
    ],
  },
  // Rule 2: one per-user budget across the signed-in two-factor checks.
  {
    id: 'L1',
    name: 'enable is not limited',
    file: AUTH_ROUTES,
    ...route2fa('/2fa/enable', 'enable2FA'),
    run: LIMIT_SPEC,
    kills: [R2A('POST /api/auth/2fa/enable (re-enroll)')],
  },
  {
    id: 'L2',
    name: 'verify is not limited',
    file: AUTH_ROUTES,
    ...route2fa('/2fa/verify', 'verify2FA'),
    run: LIMIT_SPEC,
    kills: [R2A('POST /api/auth/2fa/verify'), R2B],
  },
  {
    id: 'L3',
    name: 'confirm is not limited',
    file: AUTH_ROUTES,
    ...route2fa('/2fa/confirm', 'confirm2FA'),
    run: LIMIT_SPEC,
    kills: [R2A('POST /api/auth/2fa/confirm')],
  },
  {
    id: 'L4',
    name: 'disable is not limited',
    file: AUTH_ROUTES,
    ...route2fa('/2fa/disable', 'disable2FA'),
    run: LIMIT_SPEC,
    kills: [R2A('POST /api/auth/2fa/disable'), R2C],
  },
  {
    id: 'L5',
    name: 'regenerate is not limited',
    file: AUTH_ROUTES,
    find: `  middleware.requireJwtAuth,
  twoFactorManagementLimiter,
  regenerateBackupCodes,`,
    replace: `  middleware.requireJwtAuth,
  regenerateBackupCodes,`,
    run: LIMIT_SPEC,
    kills: [R2A('POST /api/auth/2fa/backup/regenerate')],
  },
  {
    id: 'L6',
    name: "deleting one's own account is not limited",
    file: USER_ROUTES,
    find: `  twoFactorManagementLimiter,
  deleteUserController,`,
    replace: '  deleteUserController,',
    run: LIMIT_SPEC,
    kills: [R2A('DELETE /api/user/delete'), R2B],
  },
  {
    id: 'L7',
    name: 'each route keeps its own budget',
    file: LIMITER,
    find: 'return JSON.stringify([user?.tenantId ?? null, user?.id ?? user?._id?.toString()]);',
    replace:
      'return JSON.stringify([req.path, user?.tenantId ?? null, user?.id ?? user?._id?.toString()]);',
    run: LIMIT_SPEC,
    kills: [R2B],
  },
  {
    id: 'L8',
    name: 'successful requests do not count',
    file: LIMITER,
    find: '    legacyHeaders: false,\n',
    replace: '    legacyHeaders: false,\n    skipSuccessfulRequests: true,\n',
    run: LIMIT_SPEC,
    kills: [R2C],
  },
  // Rule 3: a link only by e-mail; no e-mail, no reset.
  {
    id: 'E1',
    name: 'the reset routes run without e-mail',
    file: GATE,
    find: 'if (isEnabled(process.env.ALLOW_PASSWORD_RESET) && checkEmailConfig()) {',
    replace: 'if (isEnabled(process.env.ALLOW_PASSWORD_RESET)) {',
    run: DELIVERY_SPEC,
    kills: [R3A],
  },
  {
    id: 'E2',
    name: 'the pages offer password reset without e-mail',
    file: CONFIG,
    find: 'passwordResetEnabled: isEnabled(process.env.ALLOW_PASSWORD_RESET) && emailEnabled,',
    replace: 'passwordResetEnabled: isEnabled(process.env.ALLOW_PASSWORD_RESET),',
    run: CONFIG_SPEC,
    kills: [R3E],
  },
  {
    id: 'E3',
    name: "the pages' e-mail flag requires an SMTP username and password",
    file: CONFIG,
    find: 'const emailEnabled = checkEmailConfig();',
    replace:
      'const emailEnabled = (!!process.env.EMAIL_SERVICE || !!process.env.EMAIL_HOST) && !!process.env.EMAIL_USERNAME && !!process.env.EMAIL_PASSWORD && !!process.env.EMAIL_FROM;',
    run: CONFIG_SPEC,
    kills: [R3F, R3G],
  },
  {
    id: 'E4',
    name: 'the answer carries the link',
    file: RESET_REQUEST,
    find: '  deps.trackDelivery?.(delivery);\n  return { message: PASSWORD_RESET_REQUEST_MESSAGE };',
    replace:
      '  deps.trackDelivery?.(delivery);\n  return { message: PASSWORD_RESET_REQUEST_MESSAGE, link: `${clientUrl}/reset-password?token=${resetToken}` } as { message: string };',
    run: DELIVERY_SPEC,
    kills: [R3B],
  },
  {
    id: 'E5',
    name: 'an undelivered link is kept',
    file: RESET_REQUEST,
    find: "await deps.deleteTokens({ userId: user._id, type: 'password_reset', token: hash });",
    replace: 'void hash;',
    run: DELIVERY_SPEC,
    kills: [R3C],
  },
  {
    id: 'E6',
    name: 'the service mints a link without e-mail',
    file: RESET_REQUEST,
    find: '  if (!emailEnabled) {\n',
    replace: '  if (!emailEnabled && process.env.NEVER_SET_318) {\n',
    run: DELIVERY_SPEC,
    kills: [R3D],
  },
  {
    id: 'E7',
    name: 'the reset page offers the form without e-mail',
    file: RESET_PAGE,
    find: 'if (!startupConfig.emailEnabled) {',
    replace: 'if (startupConfig.emailEnabled === null) {',
    run: RESET_PAGE_SPEC,
    kills: [
      PAGE('offers administrator recovery without accepting an address when email is disabled'),
    ],
  },
  // Rule 4: a link bound to its account's e-mail and last credential change; local accounts only.
  {
    id: 'B1',
    name: "a fresh link does not store the account's e-mail",
    file: RESET_REQUEST,
    find: '      email: recipient.email.toLowerCase(),\n',
    replace: '',
    run: BINDING_SPEC,
    kills: [R4A],
  },
  {
    id: 'B2',
    name: "the link is not checked against the account's e-mail",
    file: RESET_COMMIT,
    find: 'if (!account || !resetTokenBindsToAccount(resetToken, account)) {',
    replace: 'if (!account) {',
    run: BINDING_SPEC,
    kills: [R4B],
  },
  {
    id: 'B3',
    name: 'a link with no e-mail is accepted',
    file: RESET_COMMIT,
    find: "  if (typeof resetToken.email !== 'string' || resetToken.email === '') {\n    return false;\n  }",
    replace:
      "  if (typeof resetToken.email !== 'string' || resetToken.email === '') {\n    return true;\n  }",
    run: BINDING_SPEC,
    kills: [R4E1, R4E2],
  },
  {
    id: 'B4',
    name: 'a link issued before the last credential change is accepted',
    file: RESET_COMMIT,
    find: 'if (!isLocalAccount(account) || isResetTokenSpent(resetToken, account)) {',
    replace: 'if (!isLocalAccount(account)) {',
    run: BINDING_SPEC,
    kills: [R4C, R4C2, R4G],
  },
  {
    id: 'B5',
    name: 'an account that signs in elsewhere can be given a password',
    file: RESET_COMMIT,
    find: 'if (!isLocalAccount(account) || isResetTokenSpent(resetToken, account)) {',
    replace: 'if (isResetTokenSpent(resetToken, account)) {',
    run: BINDING_SPEC,
    kills: [R4F],
  },
  {
    id: 'B6',
    name: 'the reset does not record its credential change',
    file: RESET_COMMIT,
    find: '      credentialsChangedAt: deps.now?.() ?? new Date(),\n',
    replace: '',
    run: BINDING_SPEC,
    kills: [R4G],
  },
  {
    id: 'B7',
    name: 'the reset write is not conditioned on what it read',
    file: AUTH_SERVICE,
    find: 'updateUser(id, { ...update, mustChangePassword: false }, expectedState),',
    replace: 'updateUser(id, { ...update, mustChangePassword: false }),',
    run: BINDING_SPEC,
    kills: [R4D],
  },
  {
    id: 'B8',
    name: 'updateUser ignores the expected state',
    file: USER_METHODS,
    find: '    if (expectedState) {\n',
    replace: '    if (expectedState && process.env.NEVER_SET_302) {\n',
    run: BINDING_SPEC,
    kills: [R4D],
  },
  {
    id: 'B9',
    name: 'a self change does not record its credential change',
    file: CHANGE_PASSWORD,
    find: '      mustChangePassword: false,\n      credentialsChangedAt: new Date(),\n',
    replace: '      mustChangePassword: false,\n',
    run: BINDING_SPEC,
    kills: [R4C],
  },
  {
    id: 'B10',
    name: "an Admin's reset does not record its credential change",
    file: ADMIN_USERS,
    find: '      mustChangePassword: true,\n      credentialsChangedAt: new Date(),\n    });',
    replace: '      mustChangePassword: true,\n    });',
    run: BINDING_SPEC,
    kills: [R4C2, R4D],
  },
  {
    id: 'B11',
    name: 'an Admin-created account does not record its credential change',
    file: ADMIN_USERS,
    find: '          mustChangePassword: true,\n          credentialsChangedAt: new Date(),\n',
    replace: '          mustChangePassword: true,\n',
    run: BINDING_SPEC,
    kills: [R4H],
  },
  {
    id: 'T10',
    name: 'a backup code used to re-enroll is not spent',
    file: CONTROLLER,
    find: 'const result = await verifyOTPOrBackupCode({ user: existingUser, token, backupCode });',
    replace:
      'const result = await verifyOTPOrBackupCode({ user: existingUser, token, backupCode, persistBackupUse: false });',
    run: RECOVERY_SPEC,
    kills: [R1G],
  },
  {
    id: 'E8',
    name: 'an account that signs in elsewhere is sent a reset link',
    file: RESET_REQUEST,
    find: 'const recipient = user && isLocalAccount(user) ? user : null;',
    replace: 'const recipient = user;',
    run: DELIVERY_SPEC,
    kills: [R3I],
  },
  {
    id: 'E9',
    name: 'the reset request reads the account without its provider',
    file: AUTH_SERVICE,
    find: "await findUser({ email: address }, 'email _id role tenantId provider');",
    replace: "await findUser({ email: address }, 'email _id role tenantId');",
    run: DELIVERY_SPEC,
    kills: [R3I],
  },
  {
    id: 'E10',
    name: "the reset request's e-mail need not be one string",
    file: AUTH_SERVICE,
    find: "const address = typeof email === 'string' ? email : null;",
    replace: 'const address = email;',
    run: DELIVERY_SPEC,
    kills: [R3J('an array of addresses'), R3J('an operator object'), R3J('an object')],
  },
  {
    id: 'B12',
    name: "the operator's reset script does not record its credential change",
    file: RESET_SCRIPT,
    find: '      credentialsChangedAt: new Date(),\n',
    replace: '',
    run: BINDING_SPEC,
    kills: [R4I],
  },
  {
    id: 'B13',
    name: "the operator's reset script sets a password on a single sign-on account",
    file: RESET_SCRIPT,
    find: '  if (!isLocalAccount(user)) {',
    replace: '  if (false && !isLocalAccount(user)) {',
    run: BINDING_SPEC,
    kills: [R4J],
  },
  // Console #318: every reset answer follows the same work, whether or not the account exists.
  {
    id: 'M1',
    name: 'a reset request looks up the account first and skips the work for an unknown one',
    file: RESET_REQUEST,
    find: '  const [resetToken, hash] = await deps.createTokenHash();\n  const stored',
    replace:
      '  if (!(await findAccount())) {\n    return { message: PASSWORD_RESET_REQUEST_MESSAGE };\n  }\n  const [resetToken, hash] = await deps.createTokenHash();\n  const stored',
    run: SAME_WORK_SPEC,
    kills: [W1('no account')],
  },
  {
    id: 'M2',
    name: 'a reset request looks up the account first and skips the work for one that signs in elsewhere',
    file: RESET_REQUEST,
    find: '  const [resetToken, hash] = await deps.createTokenHash();\n  const stored',
    replace:
      '  const found = await findAccount();\n  if (found && !isLocalAccount(found)) {\n    return { message: PASSWORD_RESET_REQUEST_MESSAGE };\n  }\n  const [resetToken, hash] = await deps.createTokenHash();\n  const stored',
    run: SAME_WORK_SPEC,
    kills: [W1('an account that signs in elsewhere')],
  },
  {
    id: 'M3',
    name: 'a reset request skips the work for a non-string address',
    file: AUTH_SERVICE,
    find: "  const address = typeof email === 'string' ? email : null;\n",
    replace:
      "  const address = typeof email === 'string' ? email : null;\n  if (address === null) {\n" +
      `    return { message: ${GENERIC_RESET_ANSWER} };\n  }\n`,
    run: SAME_WORK_SPEC,
    kills: [W1('a non-string address')],
  },
  {
    id: 'M4',
    name: 'a reset request with no recipient skips the deletes',
    file: RESET_REQUEST,
    find: '    const userId = recipient ? recipient._id : new Types.ObjectId();\n',
    replace:
      '    const userId = recipient ? recipient._id : new Types.ObjectId();\n    if (!recipient) {\n      return null;\n    }\n',
    run: SAME_WORK_SPEC,
    kills: [W1('no account'), W1('an account that signs in elsewhere')],
  },
  {
    id: 'M4b',
    name: "a reset link's hash is made at a lower cost",
    file: AUTH_SERVICE,
    find: '  const hash = bcrypt.hashSync(token, 10);\n  return [token, hash];',
    replace: '  const hash = bcrypt.hashSync(token, 4);\n  return [token, hash];',
    run: SAME_WORK_SPEC,
    kills: [W1('an account'), W1('no account')],
  },
  {
    id: 'M5',
    name: 'a reset request waits for its e-mail before answering',
    file: RESET_REQUEST,
    find: '  deps.trackDelivery?.(delivery);\n',
    replace: '  deps.trackDelivery?.(delivery);\n  await delivery;\n',
    run: SAME_WORK_SPEC,
    kills: [W3, W6('an account')],
  },
  {
    id: 'M6',
    name: 'a reset submission with no link skips the compare',
    file: RESET_COMMIT,
    find: '  const matched = await deps.compareToken(\n    input.token,\n    resetToken?.token ?? deps.unmatchedTokenHash,\n  );\n  if (!resetToken || !matched) {',
    replace: '  if (!resetToken || !(await deps.compareToken(input.token, resetToken.token))) {',
    run: SAME_WORK_SPEC,
    kills: [W2('no link'), W2('no account'), W2('an expired link')],
  },
  {
    id: 'M7',
    name: 'a reset submission for no account skips the compare',
    file: RESET_COMMIT,
    find: '  const matched = await deps.compareToken(\n',
    replace:
      '  if (!account && !resetToken) {\n    return { ok: false };\n  }\n  const matched = await deps.compareToken(\n',
    run: SAME_WORK_SPEC,
    kills: [W2('no account')],
  },
  {
    id: 'M8',
    name: "the hash compared when there is no link is cheaper than a link's",
    file: AUTH_SERVICE,
    find: "  Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('hex'),\n  10,\n);",
    replace:
      "  Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('hex'),\n  4,\n);",
    run: SAME_WORK_SPEC,
    kills: [W2('no link'), W2('no account')],
  },
  {
    id: 'M9',
    name: 'a reset waits for its notice before answering',
    file: AUTH_SERVICE,
    find: '    trackResetEmail(sendPasswordChangedNotice(user));',
    replace: '    await sendPasswordChangedNotice(user);',
    run: SAME_WORK_SPEC,
    kills: [W4],
  },
  {
    id: 'M11',
    name: "a reset request its tenant's domain rule blocks skips the deletes",
    file: AUTH_SERVICE,
    find: '    return null;\n  }\n  return user;\n};',
    replace: "    throw new Error('blocked');\n  }\n  return user;\n};",
    run: SAME_WORK_SPEC,
    kills: [W1("a tenant account its tenant's domain rule blocks")],
  },
  {
    id: 'M12',
    name: 'a reset submission reads a legacy link only when no typed one is found',
    file: AUTH_SERVICE,
    find: '  const [typedToken, legacyToken] = await Promise.all([\n    findToken({ userId, type: AuthTokenTypes.PASSWORD_RESET }, latestAuthTokenOptions),\n    findToken({ userId, email: null, identifier: null, type: null }, latestAuthTokenOptions),\n  ]);',
    replace:
      '  const typedToken = await findToken({ userId, type: AuthTokenTypes.PASSWORD_RESET }, latestAuthTokenOptions);\n  const legacyToken = typedToken ? null : await findToken({ userId, email: null, identifier: null, type: null }, latestAuthTokenOptions);',
    run: SAME_WORK_SPEC,
    kills: [W2('a valid link'), W2('a wrong token'), W2('a spent link')],
  },
  {
    id: 'M13',
    name: 'a reset link is accepted after it expires',
    file: AUTH_SERVICE,
    find: '  if (!resetToken || !(new Date(resetToken.expiresAt).getTime() > Date.now())) {',
    replace: '  if (!resetToken) {',
    run: BINDING_SPEC,
    kills: [R4K],
  },
  // Console #347: an e-mail verification link is accepted only before it expires.
  {
    id: 'M17',
    name: 'a verification link is accepted after it expires',
    file: AUTH_SERVICE,
    find: VERIFY_EXPIRY_CHECK,
    replace: '  if (false) {',
    run: VERIFY_EXPIRY_SPEC,
    kills: [VERIFY_R3],
  },
  {
    id: 'M18',
    name: 'a legacy verification link is accepted after it expires',
    file: AUTH_SERVICE,
    find: '  if (!verificationToken) {\n    verificationToken = await findToken(',
    replace:
      '  if (verificationToken && !(new Date(verificationToken.expiresAt).getTime() > Date.now())) {\n' +
      '    return null;\n  }\n  if (!verificationToken) {\n    return await findToken(',
    run: VERIFY_EXPIRY_SPEC,
    kills: [VERIFY_R10],
  },
  {
    id: 'M19',
    name: 'an expired latest verification link is passed over for an older live one',
    file: AUTH_SERVICE,
    find: '    latestAuthTokenOptions,\n  );\n\n  if (!verificationToken) {',
    replace: '    { sort: { expiresAt: -1 } },\n  );\n\n  if (!verificationToken) {',
    run: VERIFY_EXPIRY_SPEC,
    kills: [VERIFY_R8],
  },
  {
    id: 'M20',
    name: 'a verification link is accepted at the instant it expires',
    file: AUTH_SERVICE,
    find: VERIFY_EXPIRY_CHECK,
    replace: '  if (!(new Date(verificationToken.expiresAt).getTime() >= Date.now())) {',
    run: VERIFY_EXPIRY_SPEC,
    kills: [VERIFY_R4],
  },
  {
    id: 'M21',
    name: 'a verification link with an unreadable expiry is accepted',
    file: AUTH_SERVICE,
    find: VERIFY_EXPIRY_CHECK,
    replace: '  if (new Date(verificationToken.expiresAt).getTime() <= Date.now()) {',
    run: VERIFY_EXPIRY_SPEC,
    kills: [VERIFY_R5, VERIFY_R6],
  },
  {
    id: 'M22',
    name: 'an expired verification link is accepted on an already verified account',
    file: AUTH_SERVICE,
    find: VERIFY_EXPIRY_CHECK,
    replace:
      '  if (!user.emailVerified && !(new Date(verificationToken.expiresAt).getTime() > Date.now())) {',
    run: VERIFY_EXPIRY_SPEC,
    kills: [VERIFY_R9],
  },
  // Console #318, continued.
  {
    id: 'M14',
    name: 'a reset request waits for the account lookup before answering',
    file: RESET_REQUEST,
    find: '  const [resetToken, hash] = await deps.createTokenHash();\n  const stored',
    replace:
      '  await findAccount();\n  const [resetToken, hash] = await deps.createTokenHash();\n  const stored',
    run: SAME_WORK_SPEC,
    kills: [W6('an account'), W6('no account')],
  },
  {
    id: 'M15',
    name: 'a reset request waits for the token store before answering',
    file: RESET_REQUEST,
    find: '  const stored = storeResetLink(deps, findAccount, hash);',
    replace: '  const stored = Promise.resolve(await storeResetLink(deps, findAccount, hash));',
    run: SAME_WORK_SPEC,
    kills: [W6('an account'), W6('a tenant account')],
  },
  {
    id: 'M16',
    name: 'the work after a reset answer starts in the same turn as the answer',
    file: RESET_REQUEST,
    find: 'new Promise((resolve) => setImmediate(resolve));',
    replace: 'Promise.resolve();',
    run: SAME_WORK_SPEC,
    kills: [W6('an account'), W6('no account')],
  },
  // A password signs in only an account that signs in with a password.
  {
    id: 'S1',
    name: 'local sign-in accepts any account holding a password',
    file: LOCAL_STRATEGY,
    find: 'if (!hasLocalPassword(user)) {',
    replace: 'if (!user.password) {',
    run: LOCAL_SPEC,
    kills: [R5A('openid'), R5A('saml'), R5A('google'), R5A('ldap'), R5B],
  },
  {
    id: 'S2',
    name: 'a stored password counts as local whatever the provider',
    file: PASSWORD,
    find: 'return !!user.password && isLocalAccount(user);',
    replace: 'return !!user.password;',
    run: LOCAL_SPEC,
    kills: [R5A('openid'), R5B],
  },
  {
    id: 'S3',
    name: 'every provider counts as local',
    file: PASSWORD,
    find: "return !user.provider || user.provider === 'local';",
    replace: 'return true;',
    run: LOCAL_SPEC,
    kills: [R5A('openid'), R5A('ldap'), R5B],
  },
  // Console #317: an authenticator code is accepted once, on every route that checks one.
  {
    id: 'O1',
    name: 'sign-in accepts a code without recording its step',
    file: SIGN_IN,
    find: 'isVerified = await acceptTOTP({ user, secret, token });',
    replace: `isVerified = await ${SERVICE_REQUIRE}matchesStagedTOTP(secret, token);`,
    run: ONCE_SPEC,
    kills: [AB(P.signIn), AC(P.signIn), X1('disable')],
  },
  {
    id: 'O2',
    name: 're-enrolling accepts a code without recording its step',
    file: CONTROLLER,
    find: 'const result = await verifyOTPOrBackupCode({ user: existingUser, token, backupCode });',
    replace: `const result = ${checkOnly('existingUser')}await verifyOTPOrBackupCode({ user: existingUser, token, backupCode });`,
    run: ONCE_SPEC,
    kills: [AB(P.enable), AC(P.enable)],
  },
  {
    id: 'O3',
    name: 'verify accepts a live-secret code without recording its step',
    file: CONTROLLER,
    find: '? await matchesStagedTOTP(secret, token)\n        : await acceptTOTP({ user, secret, token });',
    replace:
      '? await matchesStagedTOTP(secret, token)\n        : await matchesStagedTOTP(secret, token);',
    run: ONCE_SPEC,
    kills: [AB(P.verify), AC(P.verify)],
  },
  {
    id: 'O4',
    name: 'confirm accepts a live-secret code without recording its step',
    file: CONTROLLER,
    find: '? await promoteStagedTOTP({ user, secret, token, update })\n      : await acceptTOTP({ user, secret, token });',
    replace:
      '? await promoteStagedTOTP({ user, secret, token, update })\n      : await matchesStagedTOTP(secret, token);',
    run: ONCE_SPEC,
    kills: [AB(P.confirm), AC(P.confirm)],
  },
  {
    id: 'O5',
    name: 'two confirms of one staged secret both make it live',
    file: SERVICE,
    find: '    { pendingTotpSecret: user.pendingTotpSecret },\n',
    replace: '',
    run: ONCE_SPEC,
    kills: [AC(P.staged)],
  },
  {
    id: 'O6',
    name: "confirm does not record the confirming code's step",
    file: SERVICE,
    find: '{ ...update, totpLastStep: step },',
    replace: '{ ...update },',
    run: ONCE_SPEC,
    kills: [AA(P.staged), E1, E2],
  },
  {
    id: 'O7',
    name: 'disable accepts a code without recording its step',
    file: CONTROLLER,
    find: "const result = await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg = result.message ?? 'Either token",
    replace: `const result = ${checkOnly('user')}await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg = result.message ?? 'Either token`,
    run: ONCE_SPEC,
    kills: [AB(P.disable), AC(P.disable)],
  },
  {
    id: 'O8',
    name: 'regenerating backup codes accepts a code without recording its step',
    file: CONTROLLER,
    find: 'const result = await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg =\n',
    replace: `const result = ${checkOnly('user')}await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg =\n`,
    run: ONCE_SPEC,
    kills: [AB(P.regenerate), AC(P.regenerate)],
  },
  {
    id: 'O9',
    name: "deleting one's own account accepts a code without recording its step",
    file: USER_CONTROLLER,
    find: 'const result = await verifyOTPOrBackupCode({ user: existingUser, token, backupCode });',
    replace: `const result = ${checkOnly('existingUser', SERVICE_REQUIRE)}await verifyOTPOrBackupCode({ user: existingUser, token, backupCode });`,
    run: ONCE_SPEC,
    kills: [AB(P.remove), AC(P.remove)],
  },
  {
    id: 'O10',
    name: 'a recorded step is ignored',
    file: USER_METHODS,
    find: '        $or: [{ totpLastStep: null }, { totpLastStep: { $lt: step } }],\n',
    replace: '',
    run: ONCE_SPEC,
    kills: EVERY_AB,
  },
  {
    id: 'O11',
    name: 'a code for the recorded step is accepted again',
    file: USER_METHODS,
    find: '{ totpLastStep: { $lt: step } }',
    replace: '{ totpLastStep: { $lte: step } }',
    run: ONCE_SPEC,
    kills: EVERY_AB,
  },
  {
    id: 'O12',
    name: 'a step is recorded whatever secret it was matched against',
    file: USER_METHODS,
    find: '        _id: userId,\n        totpSecret,\n',
    replace: '        _id: userId,\n',
    run: ONCE_SPEC,
    kills: [E3],
  },
  {
    id: 'O13',
    name: 'a request whose step write matched nothing is admitted',
    file: USER_METHODS,
    find: 'const recorded = result.modifiedCount === 1;',
    replace: 'const recorded = true;',
    run: ONCE_SPEC,
    kills: EVERY_AB,
  },
  {
    id: 'O14',
    name: 'the step is read, then written in a separate write',
    file: SERVICE,
    find: '  return consumeTOTPStep(String(user._id), user.totpSecret, step);',
    replace: [
      "  const models = require('~/models');",
      "  const current = await models.getUserById(String(user._id), '+totpSecret +totpLastStep');",
      '  if (current?.totpSecret !== user.totpSecret || (current.totpLastStep != null && current.totpLastStep >= step)) {',
      '    return false;',
      '  }',
      '  await models.updateUser(String(user._id), { totpLastStep: step });',
      '  return true;',
    ].join('\n'),
    run: ONCE_SPEC,
    kills: [P.signIn, P.enable, P.verify, P.confirm, P.disable, P.regenerate, P.remove].map(AC),
  },
  {
    id: 'O15',
    name: "the helper ignores the step write's result",
    file: SERVICE,
    find: '  return consumeTOTPStep(String(user._id), user.totpSecret, step);',
    replace: '  await consumeTOTPStep(String(user._id), user.totpSecret, step);\n  return true;',
    run: ONCE_SPEC,
    kills: EVERY_AB,
  },
  {
    id: 'O16',
    name: "the recorded step is the current step, not the code's",
    file: SERVICE,
    find: '      return Math.floor(time / STEP_MS);',
    replace: '      return Math.floor(now / STEP_MS);',
    run: ONCE_SPEC,
    kills: [D1],
  },
  {
    id: 'O17',
    name: 'the window widens to two steps either side',
    file: SERVICE,
    find: '  for (let offset = -1; offset <= 1; offset++) {',
    replace: '  for (let offset = -2; offset <= 2; offset++) {',
    run: ONCE_SPEC,
    kills: [D3],
  },
  {
    id: 'O18',
    name: 'the stored step is selected by default',
    file: USER_SCHEMA,
    find: '    totpLastStep: {\n      type: Number,\n      select: false,\n    },',
    replace: '    totpLastStep: {\n      type: Number,\n      select: true,\n    },',
    run: FIELD_SPEC,
    kills: F1,
  },
  {
    id: 'O19',
    name: "verify records a staged secret's code, so the setup's confirm is refused",
    file: CONTROLLER,
    find: '? await matchesStagedTOTP(secret, token)\n        : await acceptTOTP({ user, secret, token });',
    replace:
      '? await acceptTOTP({ user, secret, token })\n        : await acceptTOTP({ user, secret, token });',
    run: ONCE_SPEC,
    kills: [V1],
  },
  {
    id: 'O20',
    name: 'at sign-in a refused code falls back to the backup code sent with it',
    file: SIGN_IN,
    find: 'isVerified = await acceptTOTP({ user, secret, token });',
    replace:
      'isVerified = (await acceptTOTP({ user, secret, token })) || (backupCode ? await verifyBackupCode({ user, backupCode }) : false);',
    run: ONCE_SPEC,
    kills: [B1('sign-in')],
  },
  {
    id: 'O21',
    name: 'a refused code falls back to the backup code sent with it',
    file: SERVICE,
    find: '    const ok = await acceptTOTP({ user, secret, token });',
    replace:
      '    const ok = (await acceptTOTP({ user, secret, token })) || (backupCode ? await verifyBackupCode({ user, backupCode, persist: persistBackupUse }) : false);',
    run: ONCE_SPEC,
    kills: [B1('disable')],
  },
  {
    id: 'O22',
    name: 'a sign-in with an unreadable secret is a server error',
    file: SIGN_IN,
    find: 'const secret = await getTOTPSecret(user.totpSecret).catch(() => null);',
    replace: 'const secret = await getTOTPSecret(user.totpSecret);',
    run: ONCE_SPEC,
    kills: [K1('unreadable')],
  },
  {
    id: 'O23',
    name: 'a sign-in with no secret is a server error',
    file: SERVICE,
    find: "  if (!secret || typeof token !== 'string') {\n    return null;\n  }\n",
    replace: '',
    run: ONCE_SPEC,
    kills: [K1('missing')],
  },
  {
    id: 'O24',
    name: 'disable checks its code with its own compare that refuses only the same step',
    file: CONTROLLER,
    find: "const result = await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg = result.message ?? 'Either token",
    replace:
      "const result = token ? await (async () => { const step = await require('~/server/services/twoFactorService').matchTOTPStep(await getTOTPSecret(user.totpSecret), token); const ok = step !== null && (await updateUser(String(user._id), { totpLastStep: step }, { totpSecret: user.totpSecret, totpLastStep: { $ne: step } })) !== null; return ok ? { verified: true } : { verified: false, status: 401, message: 'Invalid token or backup code' }; })() : await verifyOTPOrBackupCode({ user, token, backupCode });\n\n      if (!result.verified) {\n        const msg = result.message ?? 'Either token",
    run: ONCE_SPEC,
    kills: [Z1(P.disable)],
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
      `FAIL usage: node scripts/mindstone-two-factor-reset-mutation.mjs [--only <ids>] (got ${JSON.stringify(arg)})`,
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

const scratch = mkdtempSync(join(tmpdir(), 'mindstone-two-factor-reset-mutation-'));

/** Each file mutated and not yet restored, with its original text. */
const mutated = new Map();

/** Writes every mutated file back; a file that can't be written is named, with the command that restores it. */
function restoreAll() {
  let rebuild = false;
  for (const [path, original] of mutated) {
    try {
      writeFileSync(path, original);
      mutated.delete(path);
      rebuild ||= buildFor(path) != null;
    } catch (error) {
      console.log(
        `FAIL could not restore ${path} (${error.message}); run: git checkout -- ${path}`,
      );
    }
  }
  if (rebuild) buildApi();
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

/** Throws when a .ts or .tsx file does not parse as TypeScript. */
function checkParses(path) {
  const result = ts.transpileModule(readFileSync(path, 'utf8'), {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length) {
    throw new Error(ts.flattenDiagnosticMessageText(errors[0].messageText, ' '));
  }
}

/** Runs one spec ({ cwd, spec, args }); returns { name -> { status, assertion } } and whether the suite ran. */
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

console.log('-- build @librechat/data-schemas and @librechat/api from the unmutated source');
buildApi();
console.log('-- control run (unmutated)');
for (const run of [...new Set(selected.map((m) => m.run))]) {
  const controlNames = [...new Set(selected.filter((m) => m.run === run).flatMap((m) => m.kills))];
  const control = runSpec(run, controlNames);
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
    rows.push([mutant.id, mutant.name, 'NOT APPLIED']);
    continue;
  }
  mutated.set(path, original);
  writeFileSync(path, original.replace(mutant.find, mutant.replace));
  let verdict = 'SURVIVED';
  try {
    if (path.endsWith('.js')) execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' });
    if (/\.tsx?$/.test(path)) checkParses(path);
    // The api workspace reads @librechat/api and data-schemas from their builds: rebuild with the mutant in.
    if (buildFor(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
    const { ran, results } = runSpec(mutant.run, mutant.kills);
    const killedBy = [];
    if (!ran) {
      console.log(`   ${mutant.id}: ${mutant.run.spec} did not run (crash, not a kill)`);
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
    if (buildFor(path) && mutant.run.cwd === join(ROOT, 'api')) buildApi();
  }
  rows.push([mutant.id, mutant.name, verdict]);
  await tick();
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n| Mutant | What it changes | Result |\n|---|---|---|');
for (const [id, name, verdict] of rows) console.log(`| ${id} | ${name} | ${verdict} |`);
console.log(
  problems
    ? `\nmutation check: ${problems} problem(s)`
    : `\nmutation check: all ${rows.length} mutants killed`,
);
process.exit(problems ? 1 : 0);
