import type { PasswordResetCommitDeps, PasswordResetToken } from './passwordReset';
import { isResetTokenSpent, commitPasswordReset, resetTokenBindsToAccount } from './passwordReset';
import { isLocalAccount, hasLocalPassword } from './password';

const account = { _id: 'user', email: 'person@example.com', provider: 'local' };
const issuedAt = new Date('2026-01-01T00:00:00Z');
const token: PasswordResetToken = {
  token: 'hash',
  email: 'person@example.com',
  type: 'password_reset',
  createdAt: issuedAt,
};

function deps(overrides: Partial<PasswordResetCommitDeps> = {}): PasswordResetCommitDeps {
  return {
    findResetToken: jest.fn().mockResolvedValue(token),
    getUserById: jest.fn().mockResolvedValue(account),
    compareToken: jest.fn((candidate: string) => candidate === 'right'),
    hashPassword: jest.fn(() => 'new-hash'),
    updateUser: jest.fn().mockResolvedValue(account),
    unmatchedTokenHash: 'unmatched-hash',
    now: () => new Date('2026-01-01T00:05:00Z'),
    ...overrides,
  };
}

const input = { userId: 'user', token: 'right', password: 'new-password-1' };

describe('resetTokenBindsToAccount', () => {
  it("binds a token to the account's e-mail, ignoring case", () => {
    expect(resetTokenBindsToAccount(token, { email: 'Person@Example.com' })).toBe(true);
    expect(resetTokenBindsToAccount(token, { email: 'moved@example.com' })).toBe(false);
  });

  it.each([null, undefined, ''])('refuses a token that stores no e-mail: %p', (email) => {
    expect(resetTokenBindsToAccount({ ...token, email }, account)).toBe(false);
  });

  it('refuses when there is no account', () => {
    expect(resetTokenBindsToAccount(token, null)).toBe(false);
  });
});

describe('isResetTokenSpent', () => {
  it('is not spent while no credential change is recorded', () => {
    expect(isResetTokenSpent(token, account)).toBe(false);
  });

  it('is spent by a change at or after the time it was issued', () => {
    expect(isResetTokenSpent(token, { ...account, credentialsChangedAt: issuedAt })).toBe(true);
    expect(
      isResetTokenSpent(token, { ...account, credentialsChangedAt: new Date('2026-01-02') }),
    ).toBe(true);
    expect(
      isResetTokenSpent(token, { ...account, credentialsChangedAt: new Date('2025-12-31') }),
    ).toBe(false);
  });

  it('treats an undatable token as spent once any change is recorded', () => {
    expect(
      isResetTokenSpent(
        { ...token, createdAt: null },
        { ...account, credentialsChangedAt: issuedAt },
      ),
    ).toBe(true);
  });
});

describe('isLocalAccount', () => {
  it.each([
    [undefined, true],
    [null, true],
    ['local', true],
    ['openid', false],
    ['saml', false],
  ])('provider %p is local: %p', (provider, expected) => {
    expect(isLocalAccount({ provider })).toBe(expected);
  });
});

describe('hasLocalPassword', () => {
  it.each([
    [{ password: 'hash', provider: 'local' }, true],
    [{ password: 'hash' }, true],
    [{ password: 'hash', provider: null }, true],
    [{ password: 'hash', provider: 'openid' }, false],
    [{ password: 'hash', provider: 'ldap' }, false],
    [{ provider: 'local' }, false],
    [{ password: '', provider: 'local' }, false],
  ])('%p has a local password: %p', (user, expected) => {
    expect(hasLocalPassword(user)).toBe(expected);
  });
});

describe('commitPasswordReset', () => {
  it('writes the new password conditioned on the e-mail and the last change it read', async () => {
    const d = deps();
    await expect(commitPasswordReset(d, input)).resolves.toEqual({
      ok: true,
      user: account,
      resetToken: token,
    });
    expect(d.updateUser).toHaveBeenCalledWith(
      'user',
      { password: 'new-hash', credentialsChangedAt: new Date('2026-01-01T00:05:00Z') },
      { email: 'person@example.com', credentialsChangedAt: null },
    );
  });

  it.each([
    ['a wrong token', deps(), { ...input, token: 'wrong' }],
    ['no token', deps({ findResetToken: jest.fn().mockResolvedValue(null) }), input],
    ['no account', deps({ getUserById: jest.fn().mockResolvedValue(null) }), input],
    [
      'an account that signs in elsewhere',
      deps({ getUserById: jest.fn().mockResolvedValue({ ...account, provider: 'openid' }) }),
      input,
    ],
    [
      'a spent token',
      deps({
        getUserById: jest.fn().mockResolvedValue({ ...account, credentialsChangedAt: issuedAt }),
      }),
      input,
    ],
    [
      'an account changed before the write',
      deps({ updateUser: jest.fn().mockResolvedValue(null) }),
      input,
    ],
  ])('refuses %s', async (_label, d, attempt) => {
    await expect(commitPasswordReset(d, attempt)).resolves.toEqual({ ok: false });
  });

  it('compares a submission with no link against the unmatched hash, and refuses it', async () => {
    const d = deps({
      findResetToken: jest.fn().mockResolvedValue(null),
      compareToken: jest.fn(() => true),
    });
    await expect(commitPasswordReset(d, input)).resolves.toEqual({ ok: false });
    expect(d.compareToken).toHaveBeenCalledTimes(1);
    expect(d.compareToken).toHaveBeenCalledWith('right', 'unmatched-hash');
    expect(d.updateUser).not.toHaveBeenCalled();
  });

  it('writes nothing when the token is refused', async () => {
    const d = deps({
      getUserById: jest.fn().mockResolvedValue({ ...account, email: 'moved@example.com' }),
    });
    await expect(commitPasswordReset(d, input)).resolves.toEqual({ ok: false });
    expect(d.updateUser).not.toHaveBeenCalled();
    expect(d.hashPassword).not.toHaveBeenCalled();
  });
});
