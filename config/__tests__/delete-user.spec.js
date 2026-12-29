const mockModelRegistry = {};
const mockModelFor = (name) => {
  if (!mockModelRegistry[name]) {
    mockModelRegistry[name] = {
      findOne: jest.fn(async () => null),
      deleteMany: jest.fn(async () => ({ deletedCount: 0 })),
      updateMany: jest.fn(async () => ({ modifiedCount: 0 })),
    };
  }
  return mockModelRegistry[name];
};

const mockMethods = {
  beginAgentTriggerUserDeletion: jest.fn(),
  recoverStaleAgentTriggerUserDeletion: jest.fn(),
  prepareAgentTriggerUserPurge: jest.fn(),
  suspendUserSchedulesForDeletion: jest.fn(),
  restoreUserSchedulesFromDeletion: jest.fn(),
  countActiveAgentTriggerDeliveriesByUser: jest.fn(),
  deleteSchedulesByUser: jest.fn(),
  deleteUserCodeEnvironments: jest.fn(),
  deleteUserById: jest.fn(),
  deleteAgentTriggerDeliveriesByUser: jest.fn(),
  cancelAgentTriggerUserPurge: jest.fn(),
  cancelAgentTriggerUserDeletion: jest.fn(),
};
const mockGetCleanupBlockingJobIdsForUser = jest.fn();
const mockAbortJob = jest.fn();
const mockDestroy = jest.fn();
const mockSilentExit = jest.fn();
const mockAskQuestion = jest.fn();
const mockGetAppConfig = jest.fn();
const mockRevokeUserCodeEnvironmentWorkers = jest.fn();
// MindStone-Agent #491: the account's Teams link on the gateway, removed first and checked again after.
const mockRevokeTeamsLink = jest.fn();
const mockTeamsGatewayConfigured = jest.fn();
// MindStone-Agent #786: the Teams Admin list, pushed once at the end.
const mockPushTeamsAdmins = jest.fn();

jest.mock('../connect', () => jest.fn(async () => undefined));
jest.mock('mongoose', () => ({ disconnect: jest.fn(async () => undefined) }));
jest.mock('@librechat/data-schemas', () => ({
  createModels: () => new Proxy({}, { get: (_target, prop) => mockModelFor(prop) }),
  createMethods: () => mockMethods,
  runAsSystem: (operation) => operation(),
  // The real revoke (the TC rows) and its request signing log through it.
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('@librechat/api', () => {
  // The gateway client's signing (api/server/services/MindStone/gateway.js), real, for the TC rows.
  const identity = jest.requireActual('../../packages/api/src/utils/mindstoneIdentity');
  return {
    signMindStoneRequest: identity.signMindStoneRequest,
    isConsoleSystemUserId: identity.isConsoleSystemUserId,
    CONSOLE_SYSTEM_USER_ID: identity.CONSOLE_SYSTEM_USER_ID,
    IDENTITY_SIGNATURE_HEADER: identity.IDENTITY_SIGNATURE_HEADER,
    waitForKeyvRedisClient: jest.fn(async () => undefined),
    createStreamServices: jest.fn(() => ({ isRedis: true })),
    GenerationJobManager: {
      configure: jest.fn(),
      initialize: jest.fn(),
      getCleanupBlockingJobIdsForUser: (...args) => mockGetCleanupBlockingJobIdsForUser(...args),
      abortJob: (...args) => mockAbortJob(...args),
      destroy: (...args) => mockDestroy(...args),
    },
    revokeUserCodeEnvironmentWorkers: (...args) => mockRevokeUserCodeEnvironmentWorkers(...args),
  };
});
jest.mock('~/cache/getLogStores', () => jest.fn());
jest.mock('~/server/services/MindStone/teamsLinks', () => ({
  revokeTeamsLink: (...args) => mockRevokeTeamsLink(...args),
  teamsGatewayConfigured: (...args) => mockTeamsGatewayConfigured(...args),
}));
jest.mock('~/server/services/MindStone/teamsAdmins', () => ({
  pushTeamsAdmins: (...args) => mockPushTeamsAdmins(...args),
}));
jest.mock('~/server/services/Config', () => ({
  getAppConfig: (...args) => mockGetAppConfig(...args),
}));
jest.mock('../helpers', () => ({
  ...jest.requireActual('../helpers'),
  askQuestion: mockAskQuestion,
  silentExit: mockSilentExit,
}));

const USER_ID = 'user-being-deleted';

const runCli = () =>
  new Promise((resolve, reject) => {
    mockSilentExit.mockImplementation((code = 0) => resolve(code));
    jest.spyOn(process, 'exit').mockImplementation((code) => {
      resolve(code);
    });
    jest.isolateModules(() => {
      try {
        require('../delete-user');
      } catch (error) {
        reject(error);
      }
    });
  });

describe('Delete user CLI', () => {
  const originalArgv = process.argv;
  let logSpy;

  beforeEach(() => {
    process.argv = ['node', 'delete-user.js', 'deleted@example.com'];
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const model of Object.values(mockModelRegistry)) {
      for (const method of Object.values(model)) {
        method.mockClear();
      }
    }
    mockModelFor('User').findOne.mockResolvedValue({
      _id: { toString: () => USER_ID },
      email: 'deleted@example.com',
      tenantId: 'tenant-1',
    });
    mockMethods.beginAgentTriggerUserDeletion.mockReset().mockResolvedValue('acquired');
    mockMethods.recoverStaleAgentTriggerUserDeletion.mockReset().mockResolvedValue('acquired');
    mockMethods.prepareAgentTriggerUserPurge.mockReset().mockResolvedValue(undefined);
    mockMethods.suspendUserSchedulesForDeletion.mockReset().mockResolvedValue(undefined);
    mockMethods.restoreUserSchedulesFromDeletion.mockReset().mockResolvedValue(undefined);
    mockMethods.countActiveAgentTriggerDeliveriesByUser.mockReset().mockResolvedValue(0);
    mockMethods.deleteSchedulesByUser.mockReset().mockResolvedValue(undefined);
    mockMethods.deleteUserCodeEnvironments.mockReset().mockResolvedValue(0);
    mockMethods.deleteUserById.mockReset().mockResolvedValue({ deletedCount: 1 });
    mockMethods.deleteAgentTriggerDeliveriesByUser.mockReset().mockResolvedValue(undefined);
    mockMethods.cancelAgentTriggerUserPurge.mockReset().mockResolvedValue(true);
    mockMethods.cancelAgentTriggerUserDeletion.mockReset().mockResolvedValue(true);
    mockGetCleanupBlockingJobIdsForUser.mockReset().mockResolvedValue([]);
    mockAbortJob.mockReset().mockResolvedValue({ success: true });
    mockDestroy.mockReset().mockResolvedValue(undefined);
    mockGetAppConfig.mockReset().mockResolvedValue({});
    mockRevokeUserCodeEnvironmentWorkers.mockReset().mockResolvedValue(0);
    mockAskQuestion.mockReset().mockResolvedValueOnce('y').mockResolvedValueOnce('n');
    mockRevokeTeamsLink.mockReset().mockResolvedValue(true);
    mockTeamsGatewayConfigured.mockReset().mockReturnValue(true);
    mockPushTeamsAdmins.mockReset().mockResolvedValue('pushed');
  });

  afterEach(() => {
    process.argv = originalArgv;
    logSpy.mockRestore();
    jest.restoreAllMocks();
  });

  describe("the account's Teams link (MindStone-Agent #491)", () => {
    it('removes it after every question and before any fence, and checks again after the deletion', async () => {
      expect(await runCli()).toBe(0);
      expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(2);
      expect(mockRevokeTeamsLink.mock.calls[0][0]).toMatchObject({ targetId: USER_ID });
      expect(mockRevokeTeamsLink.mock.invocationCallOrder[0]).toBeGreaterThan(
        mockAskQuestion.mock.invocationCallOrder[
          mockAskQuestion.mock.invocationCallOrder.length - 1
        ],
      );
      expect(mockRevokeTeamsLink.mock.invocationCallOrder[0]).toBeLessThan(
        mockMethods.beginAgentTriggerUserDeletion.mock.invocationCallOrder[0],
      );
      expect(mockRevokeTeamsLink.mock.invocationCallOrder[1]).toBeGreaterThan(
        mockMethods.deleteUserById.mock.invocationCallOrder[0],
      );
    });

    it('pushes the Teams Admin list once at the end, outside the cluster, after the deletion (MindStone-Agent #786)', async () => {
      expect(await runCli()).toBe(0);
      expect(mockPushTeamsAdmins).toHaveBeenCalledTimes(1);
      expect(mockPushTeamsAdmins).toHaveBeenCalledWith({ requireLeader: false });
      expect(mockPushTeamsAdmins.mock.invocationCallOrder[0]).toBeGreaterThan(
        mockMethods.deleteUserById.mock.invocationCallOrder[0],
      );
      // A deletion that stops partway pushes too; one without a gateway pushes nothing.
      mockMethods.deleteUserById.mockRejectedValueOnce(new Error('store down'));
      mockAskQuestion.mockReset().mockResolvedValueOnce('y').mockResolvedValueOnce('n');
      expect(await runCli()).toBe(1);
      expect(mockPushTeamsAdmins).toHaveBeenCalledTimes(2);
      mockTeamsGatewayConfigured.mockReturnValue(false);
      process.argv = ['node', 'delete-user.js', '--no-gateway', 'deleted@example.com'];
      mockAskQuestion.mockReset().mockResolvedValueOnce('y').mockResolvedValueOnce('n');
      expect(await runCli()).toBe(0);
      expect(mockPushTeamsAdmins).toHaveBeenCalledTimes(2);
    });

    it('deletes nothing, and takes no fence, when the gateway does not confirm it', async () => {
      mockRevokeTeamsLink.mockResolvedValueOnce(false);
      expect(await runCli()).toBe(1);
      expect(mockMethods.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
      expect(mockMethods.deleteUserById).not.toHaveBeenCalled();
      expect(mockModelFor('Message').deleteMany).not.toHaveBeenCalled();
    });

    it("deletes nothing without the gateway's settings, unless --no-gateway is passed", async () => {
      mockTeamsGatewayConfigured.mockReturnValue(false);
      expect(await runCli()).toBe(1);
      expect(mockMethods.deleteUserById).not.toHaveBeenCalled();
      expect(mockRevokeTeamsLink).not.toHaveBeenCalled();
    });

    it('--no-gateway deletes without a gateway, and the email is still the first argument that is not a flag', async () => {
      mockTeamsGatewayConfigured.mockReturnValue(false);
      process.argv = ['node', 'delete-user.js', '--no-gateway', 'deleted@example.com'];
      expect(await runCli()).toBe(0);
      expect(mockModelFor('User').findOne).toHaveBeenCalledWith({ email: 'deleted@example.com' });
      expect(mockMethods.deleteUserById).toHaveBeenCalled();
      expect(mockRevokeTeamsLink).not.toHaveBeenCalled();
    });

    describe('on the wire, against a gateway that sends codes (Console #419)', () => {
      // The real revoke (services/MindStone/teamsLinks.js) against a stub gateway whose GET /health says
      // 0.3.24-beta (MIN_GATEWAY_WITH_CODES): from it nothing but a 200 confirms the link's removal.
      const http = require('http');
      const {
        testIdentityKey,
      } = require('../../packages/api/src/utils/__tests__/helpers/identity');
      const actual = jest.requireActual('~/server/services/MindStone/teamsLinks');
      const ENV = [
        'MINDSTONE_GATEWAY_URL',
        'MINDSTONE_GATEWAY_TOKEN',
        'MINDSTONE_ADMIN_TOKEN',
        'MINDSTONE_IDENTITY_SIGNING_KEY',
      ];
      /** 404s from a gateway that sends codes: no code, and its refusals that never reached a link. */
      const UNCONFIRMED = [
        '{"ok":false,"error":"not found"}',
        '{"ok":false,"error":"not found","code":"endpoint_not_found"}',
        '{"ok":false,"error":"Users\' agents are not enabled on this gateway","code":"user_api_disabled"}',
        '{"ok":false,"error":"the admin API is not enabled on this gateway","code":"admin_api_disabled"}',
      ];
      let gateway;
      let savedEnv;
      let asked;
      /** How the gateway answers the account's own unlink: { status, body }. */
      let unlinkAnswer;

      beforeAll(async () => {
        savedEnv = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
        gateway = http.createServer((req, res) => {
          req.resume();
          req.on('end', () => {
            if (req.method === 'GET' && req.url === '/health') {
              res.writeHead(200, { 'content-type': 'application/json' });
              return res.end(
                '{"ok":true,"service":"mindstone-agent-gateway","version":"0.3.24-beta","paths":{}}',
              );
            }
            asked.push([req.method, req.url]);
            res.writeHead(unlinkAnswer.status, { 'content-type': 'application/json' });
            res.end(unlinkAnswer.body);
          });
        });
        // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 62).
        const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
        const port = Number.isInteger(base) && base > 0 ? base + 62 : 0;
        await new Promise((resolve) => gateway.listen(port, '127.0.0.1', resolve));
        process.env.MINDSTONE_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/v1`;
        process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
        process.env.MINDSTONE_ADMIN_TOKEN = 'admin-token-synthetic';
        process.env.MINDSTONE_IDENTITY_SIGNING_KEY = testIdentityKey().privateKey;
      });

      afterAll(async () => {
        gateway.closeAllConnections?.();
        await new Promise((resolve) => gateway.close(resolve));
        for (const [name, value] of Object.entries(savedEnv)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      });

      beforeEach(() => {
        asked = [];
        mockRevokeTeamsLink.mockImplementation(actual.revokeTeamsLink);
        mockTeamsGatewayConfigured.mockImplementation(actual.teamsGatewayConfigured);
      });

      it('TC-delete-user: a revoke the gateway answers with a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled) deletes nothing and exits non-zero', async () => {
        for (const body of UNCONFIRMED) {
          unlinkAnswer = { status: 404, body };
          asked = [];
          mockAskQuestion.mockReset().mockResolvedValueOnce('y').mockResolvedValueOnce('n');
          expect([body, await runCli()]).toEqual([body, 1]);
          expect([body, asked]).toEqual([body, [['DELETE', '/user/teams/link']]]);
        }
        expect(mockMethods.beginAgentTriggerUserDeletion).not.toHaveBeenCalled();
        expect(mockMethods.deleteUserById).not.toHaveBeenCalled();
        expect(JSON.stringify(logSpy.mock.calls)).toContain(
          "The account's Teams link couldn't be removed on the gateway, so nothing was deleted.",
        );
      });

      it('TC-delete-user-done: a 200 with removed: 0 is done: the account is deleted, the link checked again after, and the script exits 0', async () => {
        unlinkAnswer = { status: 200, body: '{"ok":true,"removed":0}' };
        expect(await runCli()).toBe(0);
        expect(mockMethods.deleteUserById).toHaveBeenCalledTimes(1);
        expect(asked).toEqual([
          ['DELETE', '/user/teams/link'],
          ['DELETE', '/user/teams/link'],
        ]);
      });
    });
  });

  it('fences triggers and schedules before inspecting active work', async () => {
    expect(await runCli()).toBe(0);

    expect(mockMethods.beginAgentTriggerUserDeletion).toHaveBeenCalledWith(
      USER_ID,
      expect.any(Date),
    );
    expect(mockMethods.prepareAgentTriggerUserPurge).toHaveBeenCalledWith(
      USER_ID,
      expect.any(Date),
      'tenant-1',
    );
    expect(mockMethods.suspendUserSchedulesForDeletion).toHaveBeenCalledWith(
      USER_ID,
      expect.any(String),
    );
    expect(mockMethods.beginAgentTriggerUserDeletion.mock.invocationCallOrder[0]).toBeLessThan(
      mockMethods.prepareAgentTriggerUserPurge.mock.invocationCallOrder[0],
    );
    expect(mockMethods.prepareAgentTriggerUserPurge.mock.invocationCallOrder[0]).toBeLessThan(
      mockMethods.suspendUserSchedulesForDeletion.mock.invocationCallOrder[0],
    );
    expect(mockMethods.suspendUserSchedulesForDeletion.mock.invocationCallOrder[0]).toBeLessThan(
      mockMethods.countActiveAgentTriggerDeliveriesByUser.mock.invocationCallOrder[0],
    );
    expect(
      mockMethods.countActiveAgentTriggerDeliveriesByUser.mock.invocationCallOrder[0],
    ).toBeLessThan(mockGetCleanupBlockingJobIdsForUser.mock.invocationCallOrder[0]);
  });

  it('aborts provider work before deleting account-owned records', async () => {
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['stream-1']);

    expect(await runCli()).toBe(0);

    expect(mockGetCleanupBlockingJobIdsForUser).toHaveBeenCalledWith(USER_ID, 'tenant-1');
    expect(mockAbortJob).toHaveBeenCalledWith('stream-1', { awaitProviderDrain: true });
    expect(mockAbortJob.mock.invocationCallOrder[0]).toBeLessThan(
      mockModelFor('Message').deleteMany.mock.invocationCallOrder[0],
    );
    expect(mockMethods.deleteSchedulesByUser).toHaveBeenCalledWith(USER_ID);
    expect(mockMethods.deleteSchedulesByUser.mock.invocationCallOrder[0]).toBeLessThan(
      mockMethods.deleteUserById.mock.invocationCallOrder[0],
    );
  });

  it('deletes nothing and releases both fences when schedule quiescing fails', async () => {
    mockMethods.suspendUserSchedulesForDeletion.mockRejectedValueOnce(
      new Error('schedule write failed'),
    );

    expect(await runCli()).toBe(1);

    expect(mockModelFor('Message').deleteMany).not.toHaveBeenCalled();
    expect(mockMethods.deleteSchedulesByUser).not.toHaveBeenCalled();
    expect(mockMethods.deleteUserById).not.toHaveBeenCalled();
    const deletionFence = mockMethods.beginAgentTriggerUserDeletion.mock.calls[0][1];
    expect(mockMethods.cancelAgentTriggerUserPurge).toHaveBeenCalledWith(USER_ID, deletionFence);
    expect(mockMethods.cancelAgentTriggerUserDeletion).toHaveBeenCalledWith(USER_ID, deletionFence);
  });

  /**
   * The suspension is reversible, so a CLI attempt that does not commit must restore the
   * rows it suspended — and must do so while the user-deletion fence still refuses new
   * schedule writes, or an owner edit (or a second attempt re-suspending under a new token)
   * can race the restore and strand the disabled snapshot.
   */
  it('restores suspended schedules BEFORE releasing the deletion fence on failure', async () => {
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['stream-1']);
    mockAbortJob.mockRejectedValueOnce(new Error('provider drain failed'));

    expect(await runCli()).toBe(1);

    const token = mockMethods.suspendUserSchedulesForDeletion.mock.calls[0][1];
    expect(token).toEqual(expect.any(String));
    expect(mockMethods.restoreUserSchedulesFromDeletion).toHaveBeenCalledWith(USER_ID, token);
    expect(mockMethods.restoreUserSchedulesFromDeletion.mock.invocationCallOrder[0]).toBeLessThan(
      mockMethods.cancelAgentTriggerUserDeletion.mock.invocationCallOrder[0],
    );
  });

  it('never restores schedules after a committed deletion', async () => {
    expect(await runCli()).toBe(0);

    expect(mockMethods.deleteSchedulesByUser).toHaveBeenCalledWith(USER_ID);
    expect(mockMethods.restoreUserSchedulesFromDeletion).not.toHaveBeenCalled();
  });

  it('commits the account before revoking workers and removing environment records', async () => {
    expect(await runCli()).toBe(0);

    expect(mockGetAppConfig).toHaveBeenCalledWith({ baseOnly: true });
    expect(mockRevokeUserCodeEnvironmentWorkers).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID }),
    );
    expect(mockMethods.deleteUserCodeEnvironments).toHaveBeenCalledWith(USER_ID);
    expect(mockMethods.deleteUserById.mock.invocationCallOrder[0]).toBeLessThan(
      mockRevokeUserCodeEnvironmentWorkers.mock.invocationCallOrder[0],
    );
    expect(mockRevokeUserCodeEnvironmentWorkers.mock.invocationCallOrder[0]).toBeLessThan(
      mockMethods.deleteUserCodeEnvironments.mock.invocationCallOrder[0],
    );
  });

  it('preserves code environment records when revocation marking fails', async () => {
    mockRevokeUserCodeEnvironmentWorkers.mockRejectedValueOnce(new Error('mongo unavailable'));

    expect(await runCli()).toBe(0);

    expect(mockMethods.deleteUserCodeEnvironments).not.toHaveBeenCalled();
  });

  it('deletes nothing and releases both fences when provider drain fails', async () => {
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['stream-1']);
    mockAbortJob.mockRejectedValueOnce(new Error('provider drain failed'));

    expect(await runCli()).toBe(1);

    expect(mockModelFor('Message').deleteMany).not.toHaveBeenCalled();
    expect(mockMethods.deleteSchedulesByUser).not.toHaveBeenCalled();
    expect(mockMethods.deleteUserById).not.toHaveBeenCalled();
    const deletionFence = mockMethods.beginAgentTriggerUserDeletion.mock.calls[0][1];
    expect(mockMethods.cancelAgentTriggerUserPurge).toHaveBeenCalledWith(USER_ID, deletionFence);
    expect(mockMethods.cancelAgentTriggerUserDeletion).toHaveBeenCalledWith(USER_ID, deletionFence);
  });
});
