const { webcrypto, timingSafeEqual } = require('node:crypto');
const { decryptV3, decryptV2 } = require('@librechat/data-schemas');
const {
  generateTOTPSecret,
  generateBackupCodes,
  createBackupCodeVerifier,
} = require('@librechat/api');
const { consumeBackupCode, consumeTOTPStep, updateUser } = require('~/models');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Verifies a backup code (either format) and, if valid, marks it used in one atomic write.
 * Pass `persist: false` when the caller will immediately overwrite `backupCodes`.
 */
const verifyBackupCode = createBackupCodeVerifier(consumeBackupCode);

/**
 * Decodes a Base32 string into a Buffer.
 * @param {string} base32Str
 * @returns {Buffer}
 */
const decodeBase32 = (base32Str) => {
  const cleaned = base32Str.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const output = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      continue;
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
};

/**
 * Generates a TOTP code based on the secret and time.
 * Uses a 30-second time step and produces a 6-digit code.
 * @param {string} secret
 * @param {number} [forTime=Date.now()]
 * @returns {Promise<string>}
 */
const generateTOTP = async (secret, forTime = Date.now()) => {
  const timeStep = 30; // seconds
  const counter = Math.floor(forTime / 1000 / timeStep);
  const counterBuffer = new ArrayBuffer(8);
  const counterView = new DataView(counterBuffer);
  counterView.setUint32(4, counter, false);

  const keyBuffer = decodeBase32(secret);
  const keyArrayBuffer = keyBuffer.buffer.slice(
    keyBuffer.byteOffset,
    keyBuffer.byteOffset + keyBuffer.byteLength,
  );

  const cryptoKey = await webcrypto.subtle.importKey(
    'raw',
    keyArrayBuffer,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const signatureBuffer = await webcrypto.subtle.sign('HMAC', cryptoKey, counterBuffer);
  const hmac = new Uint8Array(signatureBuffer);

  // Dynamic truncation per RFC 4226.
  const offset = hmac[hmac.length - 1] & 0xf;
  const slice = hmac.slice(offset, offset + 4);
  const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  const binaryCode = view.getUint32(0, false) & 0x7fffffff;
  const code = (binaryCode % 1000000).toString().padStart(6, '0');
  return code;
};

/**
 * Constant-time comparison of a candidate 2FA code against the expected value.
 * A plain `===` comparison short-circuits at the first differing character, so
 * an attacker submitting codes to the 2FA verification endpoint could, in
 * principle, learn how many leading digits are correct from the response time.
 * Codes are of a fixed, public length, so returning early on a length mismatch
 * (or a non-string input) leaks nothing secret while keeping the match path
 * timing-independent. Mirrors the `crypto.timingSafeEqual(Buffer.from(...))`
 * pattern already used for CSRF token checks in `packages/api`.
 * @param {string} expected
 * @param {string} candidate
 * @returns {boolean}
 */
const constantTimeEqual = (expected, candidate) => {
  if (typeof expected !== 'string' || typeof candidate !== 'string') {
    return false;
  }
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const candidateBuffer = Buffer.from(candidate, 'utf8');
  if (expectedBuffer.length !== candidateBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, candidateBuffer);
};

/** The length of one authenticator time step. */
const STEP_MS = 30 * 1000;

/**
 * Ported from upstream LibreChat df57fb0c627777493fe32b22aaddfc56604c7d82 (createTOTPStepMatcher).
 * The time step a code belongs to, within one step either side of now, or null. It does not mark
 * the code used: `acceptTOTP` is how a code is accepted.
 * @param {string|null} secret
 * @param {string} token
 * @returns {Promise<number|null>}
 */
const matchTOTPStep = async (secret, token) => {
  if (!secret || typeof token !== 'string') {
    return null;
  }
  const now = Date.now();
  for (let offset = -1; offset <= 1; offset++) {
    const time = now + offset * STEP_MS;
    if (constantTimeEqual(await generateTOTP(secret, time), token)) {
      return Math.floor(time / STEP_MS);
    }
  }
  return null;
};

/**
 * Ported from upstream LibreChat df57fb0c627777493fe32b22aaddfc56604c7d82 (acceptTOTP).
 * A code for the account's live secret is accepted only when its time step is later than the last
 * one accepted, and the step is recorded in the same atomic write. So a code is accepted once, and
 * two requests with one code admit one.
 * @param {Object} params
 * @param {Object} params.user - The account (must include totpSecret).
 * @param {string|null} params.secret - The decrypted live secret.
 * @param {string} params.token
 * @returns {Promise<boolean>}
 */
const acceptTOTP = async ({ user, secret, token }) => {
  const step = await matchTOTPStep(secret, token);
  if (step === null || !user?.totpSecret) {
    return false;
  }
  return consumeTOTPStep(String(user._id), user.totpSecret, step);
};

/**
 * Setup only: whether a code matches a staged secret, without recording it. The setup flow sends
 * one code to verify and then to confirm, and confirm records the staged secret's first step.
 * @param {string|null} secret - The decrypted staged secret.
 * @param {string} token
 * @returns {Promise<boolean>}
 */
const matchesStagedTOTP = async (secret, token) => (await matchTOTPStep(secret, token)) !== null;

/**
 * Confirm only: makes the staged secret live and records the confirming code's step, in one write
 * that applies only while that secret is still the staged one. Two confirms with one code admit one.
 * @param {Object} params
 * @param {Object} params.user - The account (must include pendingTotpSecret).
 * @param {string|null} params.secret - The decrypted staged secret.
 * @param {string} params.token
 * @param {Object} params.update - The promotion write.
 * @returns {Promise<boolean>}
 */
const promoteStagedTOTP = async ({ user, secret, token, update }) => {
  const step = await matchTOTPStep(secret, token);
  if (step === null || !user?.pendingTotpSecret) {
    return false;
  }
  const promoted = await updateUser(
    String(user._id),
    { ...update, totpLastStep: step },
    { pendingTotpSecret: user.pendingTotpSecret },
  );
  return promoted !== null;
};

/**
 * Verifies a user's identity via TOTP token or backup code. A token is accepted once (`acceptTOTP`);
 * when both are sent the token decides and the backup code is not looked at.
 * @param {Object} params
 * @param {Object} params.user - The user document (must include totpSecret and backupCodes).
 * @param {string} [params.token] - A 6-digit TOTP token.
 * @param {string} [params.backupCode] - A backup code (either format).
 * @param {boolean} [params.persistBackupUse=true] - Whether to mark the backup code as used in the DB.
 * @returns {Promise<{ verified: boolean, status?: number, message?: string }>}
 */
const verifyOTPOrBackupCode = async ({ user, token, backupCode, persistBackupUse = true }) => {
  if (!token && !backupCode) {
    return { verified: false, status: 400 };
  }

  if (token) {
    const secret = await getTOTPSecret(user.totpSecret);
    if (!secret) {
      return { verified: false, status: 400, message: '2FA secret is missing or corrupted' };
    }
    const ok = await acceptTOTP({ user, secret, token });
    return ok
      ? { verified: true }
      : { verified: false, status: 401, message: 'Invalid token or backup code' };
  }

  const ok = await verifyBackupCode({ user, backupCode, persist: persistBackupUse });
  return ok
    ? { verified: true }
    : { verified: false, status: 401, message: 'Invalid token or backup code' };
};

/**
 * Retrieves and decrypts a stored TOTP secret.
 * - Uses decryptV3 if the secret has a "v3:" prefix.
 * - Falls back to decryptV2 for colon-delimited values.
 * - Assumes a 16-character secret is already plain.
 * @param {string|null} storedSecret
 * @returns {Promise<string|null>}
 */
const getTOTPSecret = async (storedSecret) => {
  if (!storedSecret) {
    return null;
  }
  if (storedSecret.startsWith('v3:')) {
    return decryptV3(storedSecret);
  }
  if (storedSecret.includes(':')) {
    return await decryptV2(storedSecret);
  }
  if (storedSecret.length === 16) {
    return storedSecret;
  }
  return storedSecret;
};

/**
 * Generates a temporary JWT token for 2FA verification that expires in 5 minutes.
 * @param {string} userId
 * @returns {string}
 */
const generate2FATempToken = (userId) => {
  const { sign } = require('jsonwebtoken');
  return sign({ userId, twoFAPending: true }, process.env.JWT_SECRET, { expiresIn: '5m' });
};

module.exports = {
  verifyOTPOrBackupCode,
  generate2FATempToken,
  generateBackupCodes,
  generateTOTPSecret,
  promoteStagedTOTP,
  matchesStagedTOTP,
  verifyBackupCode,
  matchTOTPStep,
  getTOTPSecret,
  generateTOTP,
  acceptTOTP,
};
