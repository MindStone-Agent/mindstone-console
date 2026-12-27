const crypto = require('node:crypto');

jest.mock('node:crypto', () => {
  const actual = jest.requireActual('node:crypto');
  return {
    ...actual,
    timingSafeEqual: jest.fn((a, b) => actual.timingSafeEqual(a, b)),
  };
});

jest.mock('@librechat/data-schemas', () => ({
  decryptV3: jest.fn(),
  decryptV2: jest.fn(),
}));

const mockConsumeTOTPStep = jest.fn();
jest.mock('~/models', () => ({
  consumeBackupCode: jest.fn(),
  consumeTOTPStep: (...args) => mockConsumeTOTPStep(...args),
  updateUser: jest.fn(),
}));

jest.mock('@librechat/api', () => jest.requireActual('../../../packages/api/src/auth/recovery'));

const {
  generateTOTP,
  matchTOTPStep,
  acceptTOTP,
  generateTOTPSecret,
} = require('./twoFactorService');

const STEP_MS = 30 * 1000;
/** A fixed instant one second into a time step, so a row never straddles a step boundary. */
const NOW = 1_800_000_000 * 1000 + 1000;
const STEP = Math.floor(NOW / STEP_MS);

describe('matchTOTPStep', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps existing 80-bit TOTP enrollments valid', async () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    await expect(matchTOTPStep(secret, await generateTOTP(secret, NOW))).resolves.toBe(STEP);
  });

  it('produces a 160-bit secret for new enrollments', () => {
    expect(generateTOTPSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it('M1: returns the step a code belongs to, one step either side of now', async () => {
    const secret = generateTOTPSecret();
    for (const offset of [-1, 0, 1]) {
      const code = await generateTOTP(secret, NOW + offset * STEP_MS);
      await expect(matchTOTPStep(secret, code)).resolves.toBe(STEP + offset);
    }
  });

  it('M2: refuses a code two steps either side of now', async () => {
    const secret = generateTOTPSecret();
    const near = new Set();
    for (const offset of [-1, 0, 1]) {
      near.add(await generateTOTP(secret, NOW + offset * STEP_MS));
    }
    for (const offset of [-2, 2]) {
      const code = await generateTOTP(secret, NOW + offset * STEP_MS);
      if (!near.has(code)) {
        await expect(matchTOTPStep(secret, code)).resolves.toBeNull();
      }
    }
  });

  it('M3: refuses an invalid code of the same length, a missing secret and a non-string code', async () => {
    const secret = generateTOTPSecret();
    const code = await generateTOTP(secret, NOW);
    const wrong = code === '000000' ? '111111' : '000000';
    await expect(matchTOTPStep(secret, wrong)).resolves.toBeNull();
    await expect(matchTOTPStep(null, code)).resolves.toBeNull();
    await expect(matchTOTPStep(secret, Number(code))).resolves.toBeNull();
  });

  it('compares codes in constant time via crypto.timingSafeEqual', async () => {
    const secret = generateTOTPSecret();
    const code = await generateTOTP(secret, NOW);
    crypto.timingSafeEqual.mockClear();
    await matchTOTPStep(secret, code);
    expect(crypto.timingSafeEqual).toHaveBeenCalled();
  });
});

describe('acceptTOTP', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    mockConsumeTOTPStep.mockReset();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("A1: records the code's own step against the stored secret, and answers with that write", async () => {
    const secret = generateTOTPSecret();
    const user = { _id: 'user1', totpSecret: 'stored-secret' };
    const code = await generateTOTP(secret, NOW - STEP_MS);
    mockConsumeTOTPStep.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(acceptTOTP({ user, secret, token: code })).resolves.toBe(true);
    await expect(acceptTOTP({ user, secret, token: code })).resolves.toBe(false);
    expect(mockConsumeTOTPStep).toHaveBeenNthCalledWith(1, 'user1', 'stored-secret', STEP - 1);
  });

  it('A2: refuses without writing when the code does not match or nothing is stored', async () => {
    const secret = generateTOTPSecret();
    const code = await generateTOTP(secret, NOW);
    const wrong = code === '000000' ? '111111' : '000000';
    await expect(
      acceptTOTP({ user: { _id: 'u', totpSecret: 's' }, secret, token: wrong }),
    ).resolves.toBe(false);
    await expect(acceptTOTP({ user: { _id: 'u' }, secret, token: code })).resolves.toBe(false);
    expect(mockConsumeTOTPStep).not.toHaveBeenCalled();
  });
});
