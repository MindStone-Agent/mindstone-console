/**
 * MindStone-Agent #786: the ban-user CLI removes the banned account's Teams link, as the account itself,
 * and pushes the Teams Admin list once. The ban stands either way; the script ends non-zero when the
 * link's removal isn't confirmed, or when the gateway's settings are missing without --no-gateway.
 */
const mockFindOne = jest.fn();
const mockBanViolation = jest.fn();
const mockSilentExit = jest.fn();
const mockAskQuestion = jest.fn();
const mockRevokeTeamsLink = jest.fn();
const mockTeamsGatewayConfigured = jest.fn();
const mockPushTeamsAdmins = jest.fn();

jest.mock('../connect', () => jest.fn(async () => undefined));
jest.mock('mongoose', () => ({ disconnect: jest.fn(async () => undefined) }));
jest.mock('@librechat/data-schemas', () => ({
  createModels: () => ({ User: { findOne: (...args) => mockFindOne(...args) } }),
}));
jest.mock(
  '~/cache/banViolation',
  () =>
    (...args) =>
      mockBanViolation(...args),
);
jest.mock('~/server/services/MindStone/teamsLinks', () => ({
  revokeTeamsLink: (...args) => mockRevokeTeamsLink(...args),
  teamsGatewayConfigured: (...args) => mockTeamsGatewayConfigured(...args),
}));
jest.mock('~/server/services/MindStone/teamsAdmins', () => ({
  pushTeamsAdmins: (...args) => mockPushTeamsAdmins(...args),
}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: mockAskQuestion,
  silentExit: mockSilentExit,
}));

const USER_ID = '6650f1c2a9b3e4d5f6a7b8c9';

/** Runs the CLI and resolves with the first exit code it gives. */
const runCli = () =>
  new Promise((resolve, reject) => {
    let exited = false;
    const exit = (code = 0) => {
      if (!exited) {
        exited = true;
        resolve(code);
      }
    };
    mockSilentExit.mockImplementation(exit);
    jest.spyOn(process, 'exit').mockImplementation(exit);
    jest.isolateModules(() => {
      try {
        require('../ban-user');
      } catch (error) {
        reject(error);
      }
    });
  });

describe('Ban user CLI and the Teams link (MindStone-Agent #786)', () => {
  const originalArgv = process.argv;
  const listeners = process.listeners('uncaughtException');

  beforeEach(() => {
    process.argv = ['node', 'ban-user.js', 'banned@example.com', '600000'];
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFindOne.mockReset().mockReturnValue({
      lean: async () => ({
        _id: { toString: () => USER_ID },
        email: 'banned@example.com',
        role: 'ADMIN',
      }),
    });
    // A ban decided and written, as banViolation answers then (its other answers are in the rows below).
    mockBanViolation.mockReset().mockResolvedValue('written');
    mockAskQuestion.mockReset();
    mockRevokeTeamsLink.mockReset().mockResolvedValue(true);
    mockTeamsGatewayConfigured.mockReset().mockReturnValue(true);
    mockPushTeamsAdmins.mockReset().mockResolvedValue('pushed');
  });

  afterEach(() => {
    process.argv = originalArgv;
    for (const listener of process.listeners('uncaughtException')) {
      if (!listeners.includes(listener)) process.off('uncaughtException', listener);
    }
    jest.restoreAllMocks();
  });

  it('bans, then removes the link as the account itself, pushes the list once, and exits 0', async () => {
    expect(await runCli()).toBe(0);
    expect(mockBanViolation).toHaveBeenCalledTimes(1);
    expect(mockBanViolation.mock.calls[0][2]).toMatchObject({ duration: 600000 });
    expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(1);
    expect(mockRevokeTeamsLink).toHaveBeenCalledWith({ targetId: USER_ID, targetRole: 'ADMIN' });
    expect(mockRevokeTeamsLink.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockBanViolation.mock.invocationCallOrder[0],
    );
    expect(mockPushTeamsAdmins).toHaveBeenCalledTimes(1);
    expect(mockPushTeamsAdmins).toHaveBeenCalledWith({ requireLeader: false });
  });

  it('exits non-zero when the gateway does not confirm the revoke; the ban stands and the list is still pushed', async () => {
    mockRevokeTeamsLink.mockResolvedValueOnce(false);
    expect(await runCli()).toBe(1);
    expect(mockBanViolation).toHaveBeenCalledTimes(1);
    expect(mockPushTeamsAdmins).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(console.log.mock.calls)).toContain(
      `remove it as an Admin: DELETE /admin/teams/links/${USER_ID}`,
    );
  });

  it("exits non-zero without the gateway's settings, unless --no-gateway is passed", async () => {
    mockTeamsGatewayConfigured.mockReturnValue(false);
    expect(await runCli()).toBe(1);
    expect(mockBanViolation).toHaveBeenCalledTimes(1);
    expect(mockRevokeTeamsLink).not.toHaveBeenCalled();
    expect(mockPushTeamsAdmins).not.toHaveBeenCalled();
  });

  it('--no-gateway skips the link, wherever it is, and the email and duration are still read', async () => {
    mockTeamsGatewayConfigured.mockReturnValue(false);
    process.argv = ['node', 'ban-user.js', '--no-gateway', 'banned@example.com', '600000'];
    expect(await runCli()).toBe(0);
    expect(mockFindOne).toHaveBeenCalledWith({ email: 'banned@example.com' });
    expect(mockBanViolation.mock.calls[0][2]).toMatchObject({ duration: 600000 });
    expect(mockRevokeTeamsLink).not.toHaveBeenCalled();
    expect(mockAskQuestion).not.toHaveBeenCalled();
  });

  it('without BAN_VIOLATIONS no ban is recorded, says so, and the link and the list still go', async () => {
    const saved = process.env.BAN_VIOLATIONS;
    delete process.env.BAN_VIOLATIONS;
    mockBanViolation.mockResolvedValueOnce(undefined);
    try {
      expect(await runCli()).toBe(0);
    } finally {
      if (saved === undefined) delete process.env.BAN_VIOLATIONS;
      else process.env.BAN_VIOLATIONS = saved;
    }
    expect(mockRevokeTeamsLink).toHaveBeenCalledWith({ targetId: USER_ID, targetRole: 'ADMIN' });
    expect(mockPushTeamsAdmins).toHaveBeenCalledWith({ requireLeader: false });
    expect(JSON.stringify(console.log.mock.calls)).toContain(
      'BAN_VIOLATIONS is not true, so no ban was recorded',
    );
  });

  it('with BAN_VIOLATIONS on, no such note', async () => {
    const saved = process.env.BAN_VIOLATIONS;
    process.env.BAN_VIOLATIONS = 'true';
    try {
      expect(await runCli()).toBe(0);
    } finally {
      if (saved === undefined) delete process.env.BAN_VIOLATIONS;
      else process.env.BAN_VIOLATIONS = saved;
    }
    expect(JSON.stringify(console.log.mock.calls)).not.toContain('BAN_VIOLATIONS is not true');
  });

  it('"The account is banned" is said only when a ban was written', async () => {
    mockTeamsGatewayConfigured.mockReturnValue(false);
    expect(await runCli()).toBe(1);
    expect(JSON.stringify(console.log.mock.calls)).toContain('The account is banned, but');
    console.log.mockClear();
    mockBanViolation.mockResolvedValueOnce(undefined);
    expect(await runCli()).toBe(1);
    const said = JSON.stringify(console.log.mock.calls);
    expect([
      said.includes('The account is banned'),
      said.includes('No ban was recorded, and'),
    ]).toEqual([false, true]);
  });

  it('DR2: a ban that could not be recorded still removes the Teams link and pushes the list, then exits non-zero', async () => {
    mockBanViolation.mockResolvedValueOnce('failed');
    expect(await runCli()).toBe(1);
    expect(mockRevokeTeamsLink).toHaveBeenCalledWith({ targetId: USER_ID, targetRole: 'ADMIN' });
    expect(mockPushTeamsAdmins).toHaveBeenCalledTimes(1);
    const said = JSON.stringify(console.log.mock.calls);
    expect([
      said.includes("The ban couldn't be recorded"),
      said.includes('The account is banned'),
    ]).toEqual([true, false]);
  });

  it('a list push that fails says so, and does not fail a ban whose link was removed', async () => {
    mockPushTeamsAdmins.mockResolvedValueOnce('failed');
    expect(await runCli()).toBe(0);
    expect(JSON.stringify(console.log.mock.calls)).toContain(
      "The Teams Admin list couldn't be sent to the gateway now",
    );
  });

  /** Runs the CLI with BAN_VIOLATIONS set to `value` (undefined: unset), then puts it back. */
  const withBans = async (value) => {
    const saved = process.env.BAN_VIOLATIONS;
    if (value === undefined) delete process.env.BAN_VIOLATIONS;
    else process.env.BAN_VIOLATIONS = value;
    try {
      return await runCli();
    } finally {
      if (saved === undefined) delete process.env.BAN_VIOLATIONS;
      else process.env.BAN_VIOLATIONS = saved;
    }
  };

  it('BI6: with bans on, a ban that was not decided says so plainly, still removes the Teams link, and exits non-zero', async () => {
    mockBanViolation.mockResolvedValueOnce(undefined);
    expect(await withBans('true')).toBe(1);
    expect(mockRevokeTeamsLink).toHaveBeenCalledWith({ targetId: USER_ID, targetRole: 'ADMIN' });
    const said = JSON.stringify(console.log.mock.calls);
    expect([
      said.includes("The ban wasn't recorded: no ban was decided for this account"),
      said.includes(
        'No ban was recorded, so the account keeps its Console access; the gateway confirmed its Teams link is removed.',
      ),
      said.includes('The account is banned'),
    ]).toEqual([true, true, false]);
  });

  it('BI7: a written ban whose Teams link the gateway confirmed removed ends with one line saying both, and exits 0', async () => {
    expect(await withBans('true')).toBe(0);
    expect(JSON.stringify(console.log.mock.calls)).toContain(
      'The account is banned for 10 minutes, and the gateway confirmed its Teams link is removed.',
    );
  });

  it('BI10: a command-line duration under a minute is said in milliseconds, not as 0 minutes', async () => {
    process.argv = ['node', 'ban-user.js', 'banned@example.com', '60'];
    expect(await withBans('true')).toBe(0);
    expect(mockBanViolation.mock.calls[0][2]).toMatchObject({ duration: 60 });
    expect(JSON.stringify(console.log.mock.calls)).toContain(
      'The account is banned for 60 ms, and the gateway confirmed its Teams link is removed.',
    );
  });

  it('BI11: a ban of exactly one minute is said as "1 minute"', async () => {
    process.argv = ['node', 'ban-user.js', 'banned@example.com', '60000'];
    expect(await withBans('true')).toBe(0);
    expect(JSON.stringify(console.log.mock.calls)).toContain(
      'The account is banned for 1 minute, and the gateway confirmed its Teams link is removed.',
    );
  });

  it('BI8: with bans off, the last line says plainly that no ban was recorded because bans are off, and the script exits 0', async () => {
    mockBanViolation.mockResolvedValueOnce(undefined);
    expect(await withBans(undefined)).toBe(0);
    const said = JSON.stringify(console.log.mock.calls);
    expect([
      said.includes(
        'No ban was recorded: bans are off (BAN_VIOLATIONS), so the account keeps its Console access; the gateway confirmed its Teams link is removed.',
      ),
      said.includes('The account is banned'),
    ]).toEqual([true, false]);
  });

  it('BI9: with bans off and --no-gateway, the last line says no ban was recorded and no Teams link was removed, and the script exits 0', async () => {
    mockTeamsGatewayConfigured.mockReturnValue(false);
    process.argv = ['node', 'ban-user.js', 'banned@example.com', '600000', '--no-gateway'];
    mockBanViolation.mockResolvedValueOnce(undefined);
    expect(await withBans(undefined)).toBe(0);
    expect(mockRevokeTeamsLink).not.toHaveBeenCalled();
    expect(JSON.stringify(console.log.mock.calls)).toContain(
      'No ban was recorded: bans are off (BAN_VIOLATIONS), so the account keeps its Console access; no Teams link was removed (--no-gateway).',
    );
  });
});
