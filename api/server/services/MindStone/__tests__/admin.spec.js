/**
 * Who counts as an Admin for the MindStone routes (#391, C-1): the system Admin role, exactly. A capability
 * never makes someone an Admin here, and neither does a role name that only looks like it.
 */
const { isMindStoneAdmin, requireMindStoneAdmin } = require('../admin');

describe('isMindStoneAdmin', () => {
  it('is true for the system Admin role', () => {
    expect(isMindStoneAdmin({ role: 'ADMIN' })).toBe(true);
  });

  it.each([
    ['a User', { role: 'USER' }],
    ['a custom role', { role: 'OPERATORS' }],
    ['a role spelled "admin"', { role: 'admin' }],
    ['a role spelled "Admin"', { role: 'Admin' }],
    ['no role', {}],
    ['no user', undefined],
  ])('is false for %s, whatever its capabilities', (_name, user) => {
    expect(isMindStoneAdmin(user && { ...user, capabilities: ['access:admin'] })).toBe(false);
  });
});

describe('requireMindStoneAdmin', () => {
  const run = (user) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const next = jest.fn();
    requireMindStoneAdmin({ ok: false, error: 'for Admins' })({ user }, res, next);
    return { res, next };
  };

  it('lets an Admin through', () => {
    const { res, next } = run({ role: 'ADMIN' });
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('refuses anyone else with 403 and the body it was given', () => {
    const { res, next } = run({ role: 'USER' });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ ok: false, error: 'for Admins' });
  });
});
