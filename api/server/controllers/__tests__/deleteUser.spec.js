const mockGetUserById = jest.fn();
const mockDeleteMessages = jest.fn();
const mockDeleteAllUserSessions = jest.fn();
const mockDeleteUserById = jest.fn();
const mockDeleteAllSharedLinks = jest.fn();
const mockDeleteAllSharedLinksWithCleanup = jest.fn();
const mockDeletePresets = jest.fn();
const mockDeleteUserKey = jest.fn();
const mockDeleteConvos = jest.fn();
const mockDeleteFiles = jest.fn();
const mockGetFiles = jest.fn();
const mockUpdateUserPlugins = jest.fn();
const mockUpdateUser = jest.fn();
const mockFindToken = jest.fn();
const mockVerifyOTPOrBackupCode = jest.fn();
const mockDeleteUserPluginAuth = jest.fn();
const mockProcessDeleteRequest = jest.fn();
const mockDeleteToolCalls = jest.fn();
const mockDeleteUserAgents = jest.fn();
const mockDeleteUserPrompts = jest.fn();
const mockDeleteUserSkills = jest.fn();
const mockDeleteUserCodeEnvironments = jest.fn();
const mockInvalidateCodeEnvironmentConfigCache = jest.fn();
const mockGetCleanupBlockingJobIdsForUser = jest.fn();
const mockGetAgentJob = jest.fn();
const mockAbortJob = jest.fn();
const mockDrainAgentTriggerDeliveriesForUser = jest.fn();
const mockPrepareAgentTriggerUserPurge = jest.fn();
const mockCancelAgentTriggerUserPurge = jest.fn();
const mockPurgeAgentTriggerDeliveriesForUser = jest.fn();
const mockBeginAgentTriggerUserDeletion = jest.fn();
const mockCancelAgentTriggerUserDeletion = jest.fn();
const mockCancelAndDrainSubagentThreads = jest.fn();
const mockQuiesceUserSchedules = jest.fn();
const mockDeleteSchedulesByUser = jest.fn();
const mockRevokeUserCodeEnvironmentWorkers = jest.fn();

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
  webSearchKeys: [],
}));

jest.mock('librechat-data-provider', () => ({
  Tools: {},
  CacheKeys: {},
  Constants: { mcp_delimiter: '::', mcp_prefix: 'mcp_' },
  FileSources: {},
  SystemRoles: { ADMIN: 'ADMIN', USER: 'USER' },
}));

jest.mock('@librechat/api', () => {
  // The gateway client's signing (api/server/services/MindStone/gateway.js), real, for the TC rows.
  const identity = jest.requireActual('../../../../packages/api/src/utils/mindstoneIdentity.ts');
  return {
    signMindStoneRequest: identity.signMindStoneRequest,
    isConsoleSystemUserId: identity.isConsoleSystemUserId,
    CONSOLE_SYSTEM_USER_ID: identity.CONSOLE_SYSTEM_USER_ID,
    IDENTITY_SIGNATURE_HEADER: identity.IDENTITY_SIGNATURE_HEADER,
    MCPOAuthHandler: {},
    MCPTokenStorage: {},
    normalizeHttpError: jest.fn(),
    extractWebSearchEnvVars: jest.fn(),
    needsRefresh: jest.fn(),
    getNewS3URL: jest.fn(),
    deleteAllSharedLinksWithCleanup: (...args) => mockDeleteAllSharedLinksWithCleanup(...args),
    revokeUserCodeEnvironmentWorkers: (...args) => mockRevokeUserCodeEnvironmentWorkers(...args),
    GenerationJobManager: {
      getAccountCleanupJobIdsForUser: (...args) => mockGetCleanupBlockingJobIdsForUser(...args),
      getCleanupJob: (...args) => mockGetAgentJob(...args),
      abortJob: (...args) => mockAbortJob(...args),
    },
    getOwnedAgentCheckpointScope: jest.fn(() => undefined),
    isStopConfirmed: jest.fn(
      (result) => result?.success === true || result?.failureReason === 'already_settled',
    ),
    deleteOwnedAgentCheckpoints: jest.fn(),
    waitForGenerationPersistence: jest.requireActual(
      '../../../../packages/api/src/stream/persistence.ts',
    ).waitForGenerationPersistence,
    openCheckpointDeletion: jest.fn(async (userId, tenantId, _root, cfg) => ({
      remember: jest.fn(),
      cleanup: () =>
        jest
          .requireMock('@librechat/api')
          .deleteOwnedAgentCheckpoints(userId, tenantId, undefined, cfg),
      acknowledge: jest.fn(),
    })),
  };
});

jest.mock('~/models', () => ({
  deleteAllUserSessions: (...args) => mockDeleteAllUserSessions(...args),
  deleteAllSharedLinks: (...args) => mockDeleteAllSharedLinks(...args),
  updateUserPlugins: (...args) => mockUpdateUserPlugins(...args),
  deleteUserById: (...args) => mockDeleteUserById(...args),
  beginAgentTriggerUserDeletion: (...args) => mockBeginAgentTriggerUserDeletion(...args),
  cancelAgentTriggerUserDeletion: (...args) => mockCancelAgentTriggerUserDeletion(...args),
  deleteMessages: (...args) => mockDeleteMessages(...args),
  deletePresets: (...args) => mockDeletePresets(...args),
  deleteUserKey: (...args) => mockDeleteUserKey(...args),
  getUserById: (...args) => mockGetUserById(...args),
  deleteConvos: (...args) => mockDeleteConvos(...args),
  deleteFiles: (...args) => mockDeleteFiles(...args),
  updateUser: (...args) => mockUpdateUser(...args),
  findToken: (...args) => mockFindToken(...args),
  getFiles: (...args) => mockGetFiles(...args),
  deleteToolCalls: (...args) => mockDeleteToolCalls(...args),
  deleteUserAgents: (...args) => mockDeleteUserAgents(...args),
  deleteUserPrompts: (...args) => mockDeleteUserPrompts(...args),
  deleteUserSkills: (...args) => mockDeleteUserSkills(...args),
  deleteUserCodeEnvironments: (...args) => mockDeleteUserCodeEnvironments(...args),
  deleteTransactions: jest.fn(),
  deleteBalances: jest.fn(),
  deleteAllAgentApiKeys: jest.fn(),
  deleteAssistants: jest.fn(),
  deleteConversationTags: jest.fn(),
  deleteAllUserMemories: jest.fn(),
  deleteActions: jest.fn(),
  deleteTokens: jest.fn(),
  removeUserFromAllGroups: jest.fn(),
  deleteAclEntries: jest.fn(),
  deleteSchedulesByUser: (...args) => mockDeleteSchedulesByUser(...args),
  getSoleOwnedResourceIds: jest.fn().mockResolvedValue([]),
}));

jest.mock('~/server/services/PluginService', () => ({
  updateUserPluginAuth: jest.fn(),
  deleteUserPluginAuth: (...args) => mockDeleteUserPluginAuth(...args),
}));

jest.mock('~/server/services/twoFactorService', () => ({
  verifyOTPOrBackupCode: (...args) => mockVerifyOTPOrBackupCode(...args),
}));

jest.mock('~/server/services/AuthService', () => ({
  verifyEmail: jest.fn(),
  resendVerificationEmail: jest.fn(),
}));

jest.mock('~/config', () => ({
  getMCPManager: jest.fn(),
  getFlowStateManager: jest.fn(),
  getMCPServersRegistry: jest.fn(),
}));

jest.mock('~/server/services/Config/getCachedTools', () => ({
  invalidateCachedTools: jest.fn(),
}));

jest.mock('~/server/services/MCPAuthorizationFenceRetry', () => ({
  clearMCPAuthorizationFenceRetry: jest.fn(),
  persistMCPAuthorizationFenceRetry: jest.fn(),
}));

jest.mock('~/server/services/Files/process', () => ({
  processDeleteRequest: (...args) => mockProcessDeleteRequest(...args),
}));

jest.mock('~/server/services/Agents/triggers', () => ({
  drainAgentTriggerDeliveriesForUser: (...args) => mockDrainAgentTriggerDeliveriesForUser(...args),
  prepareAgentTriggerUserPurge: (...args) => mockPrepareAgentTriggerUserPurge(...args),
  cancelAgentTriggerUserPurge: (...args) => mockCancelAgentTriggerUserPurge(...args),
  purgeAgentTriggerDeliveriesForUser: (...args) => mockPurgeAgentTriggerDeliveriesForUser(...args),
}));

const mockAccountUsers = {
  withAdminChangeLock: (fn) => fn(),
  countOtherEnabledAdmins: jest.fn(async () => 1),
  auditAccountChange: jest.fn(async () => null),
  actorFromRequest: (req) => ({ type: 'user', id: String(req.user?.id) }),
};
jest.mock('~/server/services/MindStone/users', () => mockAccountUsers);

// MindStone-Agent #491: the person's Teams link goes before their account.
const mockRevokeTeamsLink = jest.fn(async () => true);
jest.mock('~/server/services/MindStone/teamsLinks', () => ({
  revokeTeamsLink: (...args) => mockRevokeTeamsLink(...args),
}));

// MindStone-Agent #786: the Teams Admin list is pushed once a self-delete has begun.
const mockRequestTeamsAdminsPush = jest.fn(async () => 'pushed');
jest.mock('~/server/services/MindStone/teamsAdmins', () => ({
  requestTeamsAdminsPush: (...args) => mockRequestTeamsAdminsPush(...args),
}));

jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () => ({
  cancelAndDrainForOwner: (...args) => mockCancelAndDrainSubagentThreads(...args),
}));

const mockRestoreUserSchedules = jest.fn();
jest.mock('~/server/services/Schedules', () => ({
  quiesceUserSchedules: (...args) => mockQuiesceUserSchedules(...args),
  restoreUserSchedulesFromDeletion: (...args) => mockRestoreUserSchedules(...args),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({}),
  invalidateCodeEnvironmentConfigCache: (...args) =>
    mockInvalidateCodeEnvironmentConfigCache(...args),
}));

jest.mock('~/cache', () => ({
  getLogStores: jest.fn(),
}));

const {
  deleteUserController,
  stopAccountWork,
  resumeAccountSchedules,
} = require('~/server/controllers/UserController');
const { deleteOwnedAgentCheckpoints } = require('@librechat/api');

function createRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
}

function stubDeletionMocks() {
  mockDeleteMessages.mockResolvedValue();
  mockDeleteAllUserSessions.mockResolvedValue();
  mockDeleteUserKey.mockResolvedValue();
  mockDeletePresets.mockResolvedValue();
  mockDeleteConvos.mockResolvedValue();
  mockDeleteUserPluginAuth.mockResolvedValue();
  mockDeleteUserById.mockResolvedValue({ deletedCount: 1 });
  mockDeleteAllSharedLinks.mockResolvedValue();
  mockDeleteAllSharedLinksWithCleanup.mockResolvedValue({ deletedCount: 0 });
  mockGetFiles.mockResolvedValue([]);
  mockProcessDeleteRequest.mockResolvedValue({ deletedFileIds: [], failedFileIds: [] });
  mockDeleteFiles.mockResolvedValue();
  mockDeleteToolCalls.mockResolvedValue();
  mockDeleteUserAgents.mockResolvedValue();
  mockDeleteUserPrompts.mockResolvedValue();
  mockDeleteUserSkills.mockResolvedValue(0);
  mockInvalidateCodeEnvironmentConfigCache.mockResolvedValue(undefined);
  mockGetCleanupBlockingJobIdsForUser.mockResolvedValue([]);
  mockGetAgentJob.mockResolvedValue(null);
  mockAbortJob.mockResolvedValue({ success: true });
  mockDrainAgentTriggerDeliveriesForUser.mockResolvedValue();
  mockPrepareAgentTriggerUserPurge.mockResolvedValue();
  mockCancelAgentTriggerUserPurge.mockResolvedValue(true);
  mockPurgeAgentTriggerDeliveriesForUser.mockResolvedValue();
  mockBeginAgentTriggerUserDeletion.mockResolvedValue('acquired');
  mockCancelAgentTriggerUserDeletion.mockResolvedValue(true);
  mockCancelAndDrainSubagentThreads.mockResolvedValue();
  mockQuiesceUserSchedules.mockResolvedValue(true);
  mockDeleteSchedulesByUser.mockResolvedValue();
  mockRevokeUserCodeEnvironmentWorkers.mockResolvedValue(0);
}

beforeEach(() => {
  jest.clearAllMocks();
  stubDeletionMocks();
});

describe("deleteUserController - the person's Teams link (MindStone-Agent #491)", () => {
  it('unlinks it as the person first, then deletes', async () => {
    const req = { user: { id: 'user1', _id: 'user1', email: 'a@b.com', role: 'USER' }, body: {} };
    const res = createRes();
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });
    await deleteUserController(req, res);
    expect(mockRevokeTeamsLink).toHaveBeenCalledWith({ targetId: 'user1', targetRole: 'USER' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockDeleteUserById).toHaveBeenCalled();
    // Once before the deletion and once after it, for a link made while it ran.
    expect(mockRevokeTeamsLink).toHaveBeenCalledTimes(2);
    expect(mockRevokeTeamsLink.mock.invocationCallOrder[1]).toBeGreaterThan(
      mockDeleteUserById.mock.invocationCallOrder[0],
    );
  });

  it('pushes the Teams Admin list once the deletion has run, finished or not (MindStone-Agent #786)', async () => {
    const req = { user: { id: 'user1', _id: 'user1', email: 'a@b.com', role: 'ADMIN' }, body: {} };
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });
    await deleteUserController(req, createRes());
    expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
    expect(mockRequestTeamsAdminsPush.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockDeleteUserById.mock.invocationCallOrder[0],
    );
    mockRevokeTeamsLink.mockResolvedValueOnce(false);
    await deleteUserController(req, createRes());
    expect(mockRequestTeamsAdminsPush).toHaveBeenCalledTimes(1);
  });

  it('an unlink the gateway does not confirm deletes nothing and records nothing', async () => {
    mockRevokeTeamsLink.mockResolvedValueOnce(false);
    const req = { user: { id: 'user1', _id: 'user1', email: 'a@b.com', role: 'USER' }, body: {} };
    const res = createRes();
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });
    await deleteUserController(req, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0].message).toMatch(/Teams link couldn't be removed/);
    expect(mockDeleteUserById).not.toHaveBeenCalled();
    expect(mockDeleteMessages).not.toHaveBeenCalled();
    expect(mockAccountUsers.auditAccountChange).not.toHaveBeenCalled();
  });
});

describe('deleteUserController - 2FA enforcement', () => {
  it('proceeds with deletion when 2FA is not enabled', async () => {
    const req = { user: { id: 'user1', _id: 'user1', email: 'a@b.com' }, body: {} };
    const res = createRes();
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });

    await deleteUserController(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ message: 'User deleted' });
    expect(mockDeleteMessages).toHaveBeenCalled();
    expect(mockDeleteUserAgents).toHaveBeenCalledWith('user1');
    expect(mockDeleteUserPrompts).toHaveBeenCalledWith('user1');
    expect(mockDeleteUserSkills).toHaveBeenCalledWith('user1');
    expect(mockInvalidateCodeEnvironmentConfigCache).toHaveBeenCalledWith(undefined);
    expect(mockRevokeUserCodeEnvironmentWorkers).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user1' }),
    );
    expect(mockVerifyOTPOrBackupCode).not.toHaveBeenCalled();
    expect(mockBeginAgentTriggerUserDeletion.mock.invocationCallOrder[0]).toBeLessThan(
      mockPrepareAgentTriggerUserPurge.mock.invocationCallOrder[0],
    );
    expect(mockPrepareAgentTriggerUserPurge.mock.invocationCallOrder[0]).toBeLessThan(
      mockDrainAgentTriggerDeliveriesForUser.mock.invocationCallOrder[0],
    );
    expect(mockDrainAgentTriggerDeliveriesForUser.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteMessages.mock.invocationCallOrder[0],
    );
    expect(mockDeleteMessages.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteUserById.mock.invocationCallOrder[0],
    );
    expect(mockDeleteUserById.mock.invocationCallOrder[0]).toBeLessThan(
      mockRevokeUserCodeEnvironmentWorkers.mock.invocationCallOrder[0],
    );
    expect(mockRevokeUserCodeEnvironmentWorkers.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteUserCodeEnvironments.mock.invocationCallOrder[0],
    );
    expect(mockCancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
    expect(mockCancelAgentTriggerUserPurge).not.toHaveBeenCalled();
  });

  it('aborts active generation jobs before deleting account-owned records', async () => {
    const req = {
      user: { id: 'user1', _id: 'user1', email: 'a@b.com', tenantId: 'tenant-1' },
      body: {},
    };
    const res = createRes();
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['stream-1']);
    mockGetAgentJob.mockResolvedValueOnce({
      metadata: { userId: 'user1', tenantId: 'tenant-1' },
      createdAt: 123,
    });
    mockAbortJob.mockResolvedValueOnce({ success: true });

    await deleteUserController(req, res);

    expect(mockGetCleanupBlockingJobIdsForUser).toHaveBeenCalledWith('user1', 'tenant-1');
    expect(mockAbortJob).toHaveBeenCalledWith('stream-1', {
      expectedCreatedAt: 123,
      awaitProviderDrain: true,
    });
    expect(mockAbortJob.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteMessages.mock.invocationCallOrder[0],
    );
  });

  it('deletes owner checkpoints before erasing the account after job records expire', async () => {
    const req = {
      user: { id: 'user1', _id: 'user1', email: 'a@b.com', tenantId: 'tenant-1' },
      body: {},
      config: { endpoints: { agents: { checkpointer: { ttl: 60 } } } },
    };
    const res = createRes();
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });

    await deleteUserController(req, res);

    expect(deleteOwnedAgentCheckpoints).toHaveBeenCalledWith('user1', 'tenant-1', undefined, {
      ttl: 60,
    });
    expect(deleteOwnedAgentCheckpoints.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteUserById.mock.invocationCallOrder[0],
    );
  });

  it('preserves code environment records when revocation marking fails after deletion', async () => {
    const req = { user: { id: 'user1', _id: 'user1', email: 'a@b.com' }, body: {} };
    const res = createRes();
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });
    mockRevokeUserCodeEnvironmentWorkers.mockRejectedValueOnce(new Error('worker unavailable'));

    await deleteUserController(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockBeginAgentTriggerUserDeletion).toHaveBeenCalledTimes(1);
    expect(mockDeleteMessages).toHaveBeenCalled();
    expect(mockDeleteUserById).toHaveBeenCalledWith('user1');
    expect(mockDeleteUserCodeEnvironments).not.toHaveBeenCalled();
    expect(mockCancelAgentTriggerUserPurge).not.toHaveBeenCalled();
    expect(mockCancelAgentTriggerUserDeletion).not.toHaveBeenCalled();
  });

  it('proceeds with deletion when user has no 2FA record', async () => {
    const req = { user: { id: 'user1', _id: 'user1', email: 'a@b.com' }, body: {} };
    const res = createRes();
    mockGetUserById.mockResolvedValue(null);
    mockBeginAgentTriggerUserDeletion.mockResolvedValueOnce('missing');

    await deleteUserController(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ message: 'User deleted' });
  });

  it('returns error when 2FA is enabled and verification fails with 400', async () => {
    const req = { user: { id: 'user1', _id: 'user1' }, body: {} };
    const res = createRes();
    mockGetUserById.mockResolvedValue({
      _id: 'user1',
      twoFactorEnabled: true,
      totpSecret: 'enc-secret',
    });
    mockVerifyOTPOrBackupCode.mockResolvedValue({ verified: false, status: 400 });

    await deleteUserController(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockDeleteMessages).not.toHaveBeenCalled();
  });

  it('returns 401 when 2FA is enabled and invalid TOTP token provided', async () => {
    const existingUser = {
      _id: 'user1',
      twoFactorEnabled: true,
      totpSecret: 'enc-secret',
    };
    const req = { user: { id: 'user1', _id: 'user1' }, body: { token: 'wrong' } };
    const res = createRes();
    mockGetUserById.mockResolvedValue(existingUser);
    mockVerifyOTPOrBackupCode.mockResolvedValue({
      verified: false,
      status: 401,
      message: 'Invalid token or backup code',
    });

    await deleteUserController(req, res);

    expect(mockVerifyOTPOrBackupCode).toHaveBeenCalledWith({
      user: existingUser,
      token: 'wrong',
      backupCode: undefined,
    });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ message: 'Invalid token or backup code' });
    expect(mockDeleteMessages).not.toHaveBeenCalled();
  });

  it('returns 401 when 2FA is enabled and invalid backup code provided', async () => {
    const existingUser = {
      _id: 'user1',
      twoFactorEnabled: true,
      totpSecret: 'enc-secret',
      backupCodes: [],
    };
    const req = { user: { id: 'user1', _id: 'user1' }, body: { backupCode: 'bad-code' } };
    const res = createRes();
    mockGetUserById.mockResolvedValue(existingUser);
    mockVerifyOTPOrBackupCode.mockResolvedValue({
      verified: false,
      status: 401,
      message: 'Invalid token or backup code',
    });

    await deleteUserController(req, res);

    expect(mockVerifyOTPOrBackupCode).toHaveBeenCalledWith({
      user: existingUser,
      token: undefined,
      backupCode: 'bad-code',
    });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockDeleteMessages).not.toHaveBeenCalled();
  });

  it('deletes account when valid TOTP token provided with 2FA enabled', async () => {
    const existingUser = {
      _id: 'user1',
      twoFactorEnabled: true,
      totpSecret: 'enc-secret',
    };
    const req = {
      user: { id: 'user1', _id: 'user1', email: 'a@b.com' },
      body: { token: '123456' },
    };
    const res = createRes();
    mockGetUserById.mockResolvedValue(existingUser);
    mockVerifyOTPOrBackupCode.mockResolvedValue({ verified: true });

    await deleteUserController(req, res);

    expect(mockVerifyOTPOrBackupCode).toHaveBeenCalledWith({
      user: existingUser,
      token: '123456',
      backupCode: undefined,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ message: 'User deleted' });
    expect(mockDeleteMessages).toHaveBeenCalled();
  });

  it('deletes account when valid backup code provided with 2FA enabled', async () => {
    const existingUser = {
      _id: 'user1',
      twoFactorEnabled: true,
      totpSecret: 'enc-secret',
      backupCodes: [{ codeHash: 'h1', used: false }],
    };
    const req = {
      user: { id: 'user1', _id: 'user1', email: 'a@b.com' },
      body: { backupCode: 'valid-code' },
    };
    const res = createRes();
    mockGetUserById.mockResolvedValue(existingUser);
    mockVerifyOTPOrBackupCode.mockResolvedValue({ verified: true });

    await deleteUserController(req, res);

    expect(mockVerifyOTPOrBackupCode).toHaveBeenCalledWith({
      user: existingUser,
      token: undefined,
      backupCode: 'valid-code',
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ message: 'User deleted' });
    expect(mockDeleteMessages).toHaveBeenCalled();
  });
});

describe('stopAccountWork (MindStone Console #164: disabling stops running work)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuiesceUserSchedules.mockResolvedValue(true);
  });

  it("pauses the account's schedules, stopping each scheduled run with its stamp, before stopping generations", async () => {
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['mine']);
    mockGetAgentJob.mockResolvedValue({
      metadata: { userId: 'user1', tenantId: 'tenant-1' },
      createdAt: 123,
    });
    mockAbortJob.mockResolvedValueOnce({ success: true });

    await stopAccountWork({ userId: 'user1', tenantId: 'tenant-1' });

    expect(mockQuiesceUserSchedules.mock.calls).toEqual([
      ['user1', 'account-disabled:user1', 'disabled'],
    ]);
    expect(mockQuiesceUserSchedules.mock.invocationCallOrder[0]).toBeLessThan(
      mockAbortJob.mock.invocationCallOrder[0],
    );
  });

  it('still stops generations when scheduled runs cannot be confirmed stopped, then says so', async () => {
    mockQuiesceUserSchedules.mockResolvedValueOnce(false);
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['mine']);
    mockGetAgentJob.mockResolvedValue({
      metadata: { userId: 'user1', tenantId: 'tenant-1' },
      createdAt: 123,
    });
    mockAbortJob.mockResolvedValueOnce({ success: true });

    await expect(stopAccountWork({ userId: 'user1', tenantId: 'tenant-1' })).rejects.toThrow(
      'Could not confirm these stopped: scheduled runs',
    );
    expect(mockAbortJob).toHaveBeenCalledTimes(1);
  });

  it('resumeAccountSchedules restores exactly the rows the Disable paused, and passes on a failure', async () => {
    mockRestoreUserSchedules.mockResolvedValueOnce(undefined);
    await resumeAccountSchedules('user1');
    expect(mockRestoreUserSchedules.mock.calls).toEqual([['user1', 'account-disabled:user1']]);
    mockRestoreUserSchedules.mockRejectedValueOnce(new Error('restore failed'));
    await expect(resumeAccountSchedules('user1')).rejects.toThrow('restore failed');
  });

  it("stops trigger deliveries, delegations, then only this account's generations, and waits for them", async () => {
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['mine', 'theirs']);
    mockGetAgentJob.mockImplementation(async (streamId) =>
      streamId === 'mine'
        ? { metadata: { userId: 'user1', tenantId: 'tenant-1' }, createdAt: 123 }
        : { metadata: { userId: 'someone-else', tenantId: 'tenant-1' }, createdAt: 456 },
    );
    mockAbortJob.mockResolvedValueOnce({ success: true });

    await stopAccountWork({ userId: 'user1', tenantId: 'tenant-1' });

    expect(mockDrainAgentTriggerDeliveriesForUser).toHaveBeenCalledWith('user1');
    expect(mockCancelAndDrainSubagentThreads).toHaveBeenCalledWith('user1', 'tenant-1');
    expect(mockAbortJob.mock.calls).toEqual([
      ['mine', { expectedCreatedAt: 123, awaitProviderDrain: true }],
    ]);
    expect(mockDrainAgentTriggerDeliveriesForUser.mock.invocationCallOrder[0]).toBeLessThan(
      mockAbortJob.mock.invocationCallOrder[0],
    );
    expect(mockCancelAndDrainSubagentThreads.mock.invocationCallOrder[0]).toBeLessThan(
      mockAbortJob.mock.invocationCallOrder[0],
    );
  });

  it('still stops delegations and generations when the trigger drain fails, then says what failed', async () => {
    mockDrainAgentTriggerDeliveriesForUser.mockRejectedValueOnce(new Error('drain timed out'));
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['mine']);
    mockGetAgentJob.mockResolvedValue({
      metadata: { userId: 'user1', tenantId: 'tenant-1' },
      createdAt: 123,
    });
    mockAbortJob.mockResolvedValueOnce({ success: true });

    await expect(stopAccountWork({ userId: 'user1', tenantId: 'tenant-1' })).rejects.toThrow(
      'Could not confirm these stopped: trigger deliveries',
    );
    expect(mockCancelAndDrainSubagentThreads).toHaveBeenCalledWith('user1', 'tenant-1');
    expect(mockAbortJob).toHaveBeenCalledWith('mine', {
      expectedCreatedAt: 123,
      awaitProviderDrain: true,
    });
  });

  it('cancels delegations once more after the generations stop, for a child admitted meanwhile', async () => {
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['mine']);
    mockGetAgentJob.mockResolvedValue({
      metadata: { userId: 'user1', tenantId: 'tenant-1' },
      createdAt: 123,
    });
    mockAbortJob.mockResolvedValueOnce({ success: true });

    await stopAccountWork({ userId: 'user1', tenantId: 'tenant-1' });

    expect(mockCancelAndDrainSubagentThreads).toHaveBeenCalledTimes(2);
    expect(mockCancelAndDrainSubagentThreads.mock.invocationCallOrder[1]).toBeGreaterThan(
      mockAbortJob.mock.invocationCallOrder[0],
    );
  });

  it('throws when a generation cannot be confirmed stopped', async () => {
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValueOnce(['mine']);
    mockGetAgentJob.mockResolvedValue({
      metadata: { userId: 'user1', tenantId: 'tenant-1' },
      createdAt: 123,
    });
    mockAbortJob.mockResolvedValueOnce({ success: false });

    await expect(stopAccountWork({ userId: 'user1', tenantId: 'tenant-1' })).rejects.toThrow(
      'Could not confirm these stopped: generations',
    );
  });
});

describe('deleting your own account, where that is allowed (MindStone Console #160)', () => {
  const selfReq = (role) => ({
    user: { id: 'user1', _id: 'user1', email: 'a@b.com', role, tenantId: 'tenant-1' },
    body: {},
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });
    mockGetCleanupBlockingJobIdsForUser.mockResolvedValue([]);
  });

  it('refuses the only active Admin, and deletes nothing', async () => {
    mockAccountUsers.countOtherEnabledAdmins.mockResolvedValueOnce(0);
    const res = createRes();
    await deleteUserController(selfReq('ADMIN'), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(mockAccountUsers.auditAccountChange).not.toHaveBeenCalled();
    expect(mockDeleteMessages).not.toHaveBeenCalled();
  });

  it('is recorded as started before anything is removed, then as finished', async () => {
    const res = createRes();
    await deleteUserController(selfReq('USER'), res);
    expect(res.status).toHaveBeenCalledWith(200);
    const calls = mockAccountUsers.auditAccountChange.mock.calls.map(([entry]) => [
      entry.action,
      entry.outcome,
      entry.failClosed,
    ]);
    expect(calls).toEqual([
      ['user.deleted', 'pending', true],
      ['user.deleted', 'success', false],
    ]);
    expect(mockAccountUsers.auditAccountChange.mock.invocationCallOrder[0]).toBeLessThan(
      mockDeleteMessages.mock.invocationCallOrder[0],
    );
  });

  it('removes nothing when the audit log cannot record it', async () => {
    mockAccountUsers.auditAccountChange.mockRejectedValueOnce(new Error('audit down'));
    const res = createRes();
    await deleteUserController(selfReq('USER'), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(mockDeleteMessages).not.toHaveBeenCalled();
  });
});

describe('deleteUserController - on the wire, against a gateway that sends codes (Console #419)', () => {
  // The real revoke (services/MindStone/teamsLinks.js) against a stub gateway whose GET /health says
  // 0.3.24-beta (MIN_GATEWAY_WITH_CODES): from it nothing but a 200 confirms the person's unlink.
  const http = require('http');
  const {
    testIdentityKey,
  } = require('../../../../packages/api/src/utils/__tests__/helpers/identity');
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
  const self = () => ({
    user: { id: 'user1', _id: 'user1', email: 'a@b.com', role: 'USER' },
    body: {},
  });
  let gateway;
  let savedEnv;
  let asked;
  /** How the gateway answers the person's own unlink: { status, body }. */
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
    // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 64).
    const base = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
    const port = Number.isInteger(base) && base > 0 ? base + 64 : 0;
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
    mockGetUserById.mockResolvedValue({ _id: 'user1', twoFactorEnabled: false });
    mockRevokeTeamsLink.mockImplementation(actual.revokeTeamsLink);
  });

  afterEach(() => {
    mockRevokeTeamsLink.mockImplementation(async () => true);
  });

  it('TC-self-delete: a person deleting their own account, whose unlink gets a 404 (no code, endpoint_not_found, user_api_disabled, admin_api_disabled), deletes nothing and records nothing', async () => {
    for (const body of UNCONFIRMED) {
      unlinkAnswer = { status: 404, body };
      asked = [];
      const res = createRes();
      await deleteUserController(self(), res);
      expect([body, res.status.mock.calls, res.json.mock.calls[0]?.[0]?.message]).toEqual([
        body,
        [[409]],
        "Your Teams link couldn't be removed, so your account wasn't deleted. Try again in a moment.",
      ]);
      expect([body, asked]).toEqual([body, [['DELETE', '/user/teams/link']]]);
    }
    expect(mockDeleteUserById).not.toHaveBeenCalled();
    expect(mockDeleteMessages).not.toHaveBeenCalled();
    expect(mockAccountUsers.auditAccountChange).not.toHaveBeenCalled();
  });

  it('TC-self-delete-done: a 200 with removed: 0 is done: the account is deleted, and the link checked again after', async () => {
    unlinkAnswer = { status: 200, body: '{"ok":true,"removed":0}' };
    const res = createRes();
    await deleteUserController(self(), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockDeleteUserById).toHaveBeenCalled();
    expect(asked).toEqual([
      ['DELETE', '/user/teams/link'],
      ['DELETE', '/user/teams/link'],
    ]);
  });
});
