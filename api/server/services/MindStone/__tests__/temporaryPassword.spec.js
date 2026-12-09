/** console #160: a temporary password is always one sign-in's own rule accepts. */
jest.mock('~/models', () => ({}));

describe('temporaryPassword', () => {
  afterEach(() => {
    delete process.env.MIN_PASSWORD_LENGTH;
    jest.resetModules();
  });

  const load = (min) => {
    if (min) process.env.MIN_PASSWORD_LENGTH = String(min);
    let mod;
    jest.isolateModules(() => {
      mod = {
        users: require('../users'),
        validators: require('~/strategies/validators'),
      };
    });
    return mod;
  };

  it.each([undefined, 8, 18, 24, 64])(
    'is accepted by the sign-in rule when MIN_PASSWORD_LENGTH is %p',
    (min) => {
      const { users, validators } = load(min);
      const seen = new Set();
      for (let i = 0; i < 50; i++) {
        const password = users.temporaryPassword();
        expect(password).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(password.length).toBe(Math.max(18, min ?? 8));
        expect(validators.passwordSchema.safeParse(password).success).toBe(true);
        seen.add(password);
      }
      expect(seen.size).toBe(50);
    },
  );
});
