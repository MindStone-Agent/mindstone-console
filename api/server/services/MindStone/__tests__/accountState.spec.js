const { ErrorTypes } = jest.requireActual('librechat-data-provider');
const {
  isDisabled,
  ACCOUNT_DISABLED_CODE,
  PASSWORD_CHANGE_REQUIRED_CODE,
  mayUseWithTemporaryPassword,
} = require('../accountState');

describe('accountState (console #160)', () => {
  it('sends the codes the client reads', () => {
    expect(ACCOUNT_DISABLED_CODE).toBe(ErrorTypes.ACCOUNT_DISABLED);
    expect(PASSWORD_CHANGE_REQUIRED_CODE).toBe(ErrorTypes.PASSWORD_CHANGE_REQUIRED);
  });

  it("the OpenID doors in packages/api throw a banned account's error with the code the API tests (console #316)", () => {
    const { AccountBannedError } = jest.requireActual('@librechat/api');
    const {
      ACCOUNT_BANNED_CODE,
      AccountBannedError: Local,
      isAccountBannedError,
    } = require('../accountState');
    expect(new AccountBannedError().code).toBe(ACCOUNT_BANNED_CODE);
    expect(isAccountBannedError(new AccountBannedError())).toBe(true);
    expect(isAccountBannedError(new Local())).toBe(true);
    expect(isAccountBannedError(new Error('other'))).toBe(false);
  });

  it('the agent-API auth in packages/api refuses with the same codes and words', () => {
    const { accountRefusal } = jest.requireActual('@librechat/api');
    const {
      ACCOUNT_DISABLED_MESSAGE,
      PASSWORD_CHANGE_REQUIRED_MESSAGE,
    } = require('../accountState');
    expect(accountRefusal({ disabledAt: new Date() })).toEqual({
      code: ACCOUNT_DISABLED_CODE,
      message: ACCOUNT_DISABLED_MESSAGE,
    });
    expect(accountRefusal({ mustChangePassword: true })).toEqual({
      code: PASSWORD_CHANGE_REQUIRED_CODE,
      message: PASSWORD_CHANGE_REQUIRED_MESSAGE,
    });
    expect(accountRefusal({ disabledAt: null, mustChangePassword: false })).toBeNull();
  });

  it('an account is disabled only when disabledAt is set', () => {
    expect(isDisabled({ disabledAt: new Date() })).toBe(true);
    expect(isDisabled({ disabledAt: null })).toBe(false);
    expect(isDisabled({})).toBe(false);
    expect(isDisabled(null)).toBe(false);
  });

  it('a temporary password allows only who-am-I, changing it, signing out, refresh and config', () => {
    for (const path of [
      '/api/user',
      '/api/user/',
      '/api/user/password',
      '/api/auth/logout',
      '/api/auth/refresh?retry=1',
      '/api/config',
    ]) {
      expect([path, mayUseWithTemporaryPassword(path)]).toEqual([path, true]);
    }
    for (const path of [
      '/api/convos',
      '/api/user/terms',
      '/api/user/delete',
      '/api/userx',
      '/api/mindstone-users',
      '/api/agents/chat',
      '/api/user/password/../../convos',
    ]) {
      expect([path, mayUseWithTemporaryPassword(path)]).toEqual([path, false]);
    }
  });
});
