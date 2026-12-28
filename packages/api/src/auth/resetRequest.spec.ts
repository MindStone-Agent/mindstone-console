import { logger } from '@librechat/data-schemas';
import type { PasswordResetRequestDeps, PasswordResetRequestInput } from './resetRequest';
import { issuePasswordReset, PASSWORD_RESET_REQUEST_MESSAGE } from './resetRequest';

jest.mock('@librechat/data-schemas', () => ({
  logger: { info: jest.fn(), error: jest.fn() },
}));

type Account = Awaited<ReturnType<PasswordResetRequestInput['findAccount']>>;

const secret = 'private-reset-secret';
const hash = 'private-reset-hash';
const account: Account = { _id: 'user-reset', email: 'User@example.com', name: 'User' };
const lookup = (user: Account) => jest.fn(async () => user);
const input: PasswordResetRequestInput = {
  findAccount: lookup(account),
  emailEnabled: true,
  clientUrl: 'https://chat.example.com',
  appName: 'LibreChat',
};
const response = { message: PASSWORD_RESET_REQUEST_MESSAGE };

/** The work each request does after its answer, so a row can wait for it to settle. */
let deliveries: Promise<void>[] = [];
const settled = () => Promise.all(deliveries);

function createDeps(): jest.Mocked<PasswordResetRequestDeps> {
  return {
    deleteTokens: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    createToken: jest.fn().mockResolvedValue({}),
    createTokenHash: jest.fn().mockResolvedValue([secret, hash]),
    sendEmail: jest.fn().mockResolvedValue(undefined),
    trackDelivery: jest.fn((delivery: Promise<void>) => {
      deliveries.push(delivery);
    }),
  };
}

function loggedText(): string {
  return JSON.stringify([
    jest.mocked(logger.info).mock.calls,
    jest.mocked(logger.error).mock.calls,
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
  deliveries = [];
});

describe('issuePasswordReset', () => {
  // Unreachable from the routes: with no e-mail the reset gate answers first, the same for all.
  it.each([account, null])('does nothing without email delivery (account: %p)', async (user) => {
    const deps = createDeps();
    const findAccount = lookup(user);

    await expect(
      issuePasswordReset(deps, { ...input, findAccount, emailEnabled: false }),
    ).resolves.toEqual(response);
    await settled();

    expect(findAccount).not.toHaveBeenCalled();
    expect(deps.createTokenHash).not.toHaveBeenCalled();
    expect(deps.createToken).not.toHaveBeenCalled();
    expect(deps.deleteTokens).not.toHaveBeenCalled();
    expect(deps.sendEmail).not.toHaveBeenCalled();
    expect(loggedText()).not.toContain(secret);
    expect(loggedText()).not.toContain(hash);
  });

  it('answers after the mint and its hash, and before the account is looked up', async () => {
    const deps = createDeps();
    const findAccount = lookup(account);

    await expect(issuePasswordReset(deps, { ...input, findAccount })).resolves.toEqual(response);

    expect(deps.createTokenHash).toHaveBeenCalledTimes(1);
    expect(findAccount).not.toHaveBeenCalled();
    expect(deps.deleteTokens).not.toHaveBeenCalled();
    expect(deps.createToken).not.toHaveBeenCalled();
    expect(deps.sendEmail).not.toHaveBeenCalled();
    await settled();
    expect(findAccount).toHaveBeenCalledTimes(1);
    expect(deps.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('does the same work for an unknown account, and issues it no credential', async () => {
    const deps = createDeps();

    await expect(
      issuePasswordReset(deps, { ...input, findAccount: lookup(null) }),
    ).resolves.toEqual(response);
    await settled();

    expect(deps.createTokenHash).toHaveBeenCalledTimes(1);
    expect(deps.deleteTokens).toHaveBeenCalledTimes(2);
    const [[typed], [legacy]] = deps.deleteTokens.mock.calls;
    expect(typed).toEqual({ userId: expect.anything(), type: 'password_reset' });
    expect(legacy).toEqual({ userId: typed.userId, email: null, identifier: null, type: null });
    expect(String(typed.userId)).toMatch(/^[a-f\d]{24}$/);
    expect(String(typed.userId)).not.toBe('user-reset');
    expect(deps.createToken).not.toHaveBeenCalled();
    expect(deps.sendEmail).not.toHaveBeenCalled();
  });

  it.each(['openid', 'saml', 'google', 'ldap'])(
    'answers a %s account identically without sending a link',
    async (provider) => {
      const deps = createDeps();
      const findAccount = lookup({ _id: 'user-reset', email: 'User@example.com', provider });

      await expect(issuePasswordReset(deps, { ...input, findAccount })).resolves.toEqual(response);
      await settled();

      expect(deps.createToken).not.toHaveBeenCalled();
      expect(deps.sendEmail).not.toHaveBeenCalled();
    },
  );

  it.each(['local', null, undefined])(
    'sends a link to an account whose provider is %p',
    async (provider) => {
      const deps = createDeps();
      const findAccount = lookup({ _id: 'user-reset', email: 'User@example.com', provider });

      await expect(issuePasswordReset(deps, { ...input, findAccount })).resolves.toEqual(response);
      await settled();

      expect(deps.sendEmail).toHaveBeenCalled();
    },
  );

  it('stores only a hash and sends the link exclusively by email', async () => {
    const deps = createDeps();

    await expect(issuePasswordReset(deps, input)).resolves.toEqual(response);
    await settled();

    expect(deps.createToken).toHaveBeenCalledWith({
      userId: 'user-reset',
      email: 'user@example.com',
      type: 'password_reset',
      token: hash,
      createdAt: expect.any(Number),
      expiresIn: 900,
    });
    expect(deps.sendEmail).toHaveBeenCalledWith({
      email: 'User@example.com',
      subject: 'Password Reset Request',
      payload: {
        appName: 'LibreChat',
        name: 'User',
        link: `https://chat.example.com/reset-password?token=${secret}&userId=user-reset`,
        year: new Date().getFullYear(),
      },
      template: 'requestPasswordReset.handlebars',
    });
    expect(deps.createToken.mock.invocationCallOrder[0]).toBeLessThan(
      deps.sendEmail.mock.invocationCallOrder[0],
    );
    expect(deps.deleteTokens.mock.calls).toEqual([
      [{ userId: 'user-reset', type: 'password_reset' }],
      [{ userId: 'user-reset', email: null, identifier: null, type: null }],
    ]);
    expect(loggedText()).not.toContain(secret);
    expect(loggedText()).not.toContain(hash);
  });

  it.each([
    ['the lookup', 'findAccount'],
    ['a delete', 'deleteTokens'],
    ['the store', 'createToken'],
  ])(
    'logs a failure of %s after the answer and issues no link, without its content',
    async (_label, step) => {
      const deps = createDeps();
      const failure = Object.assign(new Error(`database said token=${secret} hash=${hash}`), {
        code: 11000,
      });
      const findAccount =
        step === 'findAccount' ? jest.fn(async () => Promise.reject(failure)) : lookup(account);
      if (step === 'deleteTokens') deps.deleteTokens.mockRejectedValueOnce(failure);
      if (step === 'createToken') deps.createToken.mockRejectedValueOnce(failure);

      await expect(issuePasswordReset(deps, { ...input, findAccount })).resolves.toEqual(response);
      await settled();

      expect(deps.sendEmail).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        '[requestPasswordReset] Reset link not issued',
        expect.objectContaining({ type: 'Error' }),
      );
      expect(loggedText()).not.toContain(secret);
      expect(loggedText()).not.toContain(hash);
    },
  );

  it('revokes only the undelivered token and hides provider error content', async () => {
    const deps = createDeps();
    deps.sendEmail.mockRejectedValue(
      Object.assign(new Error(`SMTP rejected token=${secret}`), {
        response: { status: 503, data: { secret, hash } },
        config: { headers: { Authorization: secret } },
      }),
    );

    await expect(issuePasswordReset(deps, input)).resolves.toEqual(response);
    await settled();

    expect(deps.deleteTokens).toHaveBeenLastCalledWith({
      userId: 'user-reset',
      type: 'password_reset',
      token: hash,
    });
    expect(logger.error).toHaveBeenCalledWith('[requestPasswordReset] Email delivery failed', {
      type: 'Error',
      status: 503,
    });
    expect(logger.info).not.toHaveBeenCalled();
    expect(loggedText()).not.toContain(secret);
    expect(loggedText()).not.toContain(hash);
  });

  it('does not enumerate accounts or log secrets when delivery cleanup also fails', async () => {
    const deps = createDeps();
    deps.sendEmail.mockRejectedValue(new Error(secret));
    deps.deleteTokens
      .mockResolvedValueOnce({ deletedCount: 0 })
      .mockResolvedValueOnce({ deletedCount: 0 })
      .mockRejectedValueOnce(new Error(hash));

    await expect(issuePasswordReset(deps, input)).resolves.toEqual(response);
    await settled();

    expect(logger.error).toHaveBeenCalledWith(
      '[requestPasswordReset] Undelivered token cleanup failed',
      { type: 'Error' },
    );
    expect(loggedText()).not.toContain(secret);
    expect(loggedText()).not.toContain(hash);
  });
});
