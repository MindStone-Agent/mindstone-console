const mockRecordScheduleOutcome = jest.fn();
let mockServiceDeps;
const mockCreateSchedulesService = jest.fn((deps) => {
  mockServiceDeps = deps;
  return { recordScheduleOutcome: mockRecordScheduleOutcome };
});

jest.mock('@librechat/api', () => ({
  createSchedulesService: (...args) => mockCreateSchedulesService(...args),
}));
jest.mock('mongoose', () => ({ models: {} }));
jest.mock('~/server/services/Config/app', () => ({ getAppConfig: jest.fn() }));
jest.mock('~/server/services/Agents/triggers', () => ({ enqueueAgentTrigger: jest.fn() }));
jest.mock('./mcp', () => jest.fn());
jest.mock('./access', () => ({ resolveAgentFireAccess: jest.fn() }));
jest.mock('~/models', () => ({ isAgentTriggerPrincipalActive: jest.fn() }));

const { recordExpiredScheduleApproval } = require('./index');

describe('recordExpiredScheduleApproval', () => {
  beforeEach(() => {
    mockRecordScheduleOutcome.mockReset().mockResolvedValue(true);
  });

  it('ignores ordinary generation approvals', async () => {
    await expect(
      recordExpiredScheduleApproval('conversation-1', { createdAt: 1000 }),
    ).resolves.toBeUndefined();

    expect(mockRecordScheduleOutcome).not.toHaveBeenCalled();
  });

  it('settles the exact scheduled generation as interrupted', async () => {
    await recordExpiredScheduleApproval('conversation-1', {
      createdAt: 1000,
      conversationId: 'conversation-1',
      scheduleId: 'schedule-1',
      scheduledFor: '2026-08-17T12:00:00.000Z',
    });

    expect(mockRecordScheduleOutcome).toHaveBeenCalledWith({
      scheduleId: 'schedule-1',
      scheduledFor: '2026-08-17T12:00:00.000Z',
      streamId: 'conversation-1',
      jobCreatedAt: 1000,
      status: 'interrupted',
      conversationId: 'conversation-1',
      error: 'Approval expired before a decision was made',
    });
  });

  it('surfaces a failed durable settlement instead of reporting false success', async () => {
    mockRecordScheduleOutcome.mockResolvedValue(false);

    await expect(
      recordExpiredScheduleApproval('conversation-1', {
        createdAt: 1000,
        scheduleId: 'schedule-1',
        scheduledFor: '2026-08-17T12:00:00.000Z',
      }),
    ).rejects.toThrow('Failed to settle expired scheduled approval schedule-1');
  });
});

describe('the schedule owner lookup (MindStone Console #160)', () => {
  it('reads whether an Admin disabled the owner, so a disabled owner runs nothing', async () => {
    mockRecordScheduleOutcome.mockResolvedValue(true);
    await recordExpiredScheduleApproval('conversation-1', {
      createdAt: 1000,
      scheduleId: 'schedule-1',
      scheduledFor: '2026-08-17T12:00:00.000Z',
    });
    const stored = {
      _id: 'user-1',
      tenantId: 't1',
      role: 'USER',
      disabledAt: new Date(0),
      name: 'x',
    };
    const mongoose = require('mongoose');
    mongoose.models.User = {
      findById: () => ({
        select: (fields) => ({
          lean: async () =>
            Object.fromEntries(fields.split(' ').map((field) => [field, stored[field]])),
        }),
      }),
    };

    const owner = await mockServiceDeps.findUserById('user-1');

    expect(owner.disabledAt).toEqual(new Date(0));
  });
});
