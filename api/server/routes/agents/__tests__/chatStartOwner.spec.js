/**
 * Chat start creates a generation; it doesn't name an existing one. For an id it can't start on
 * because the live generation there belongs to someone else, it gives exactly its
 * conversation-access refusal (the answer an id of someone else's saved conversation gets), with
 * nothing of that generation in it, and the generation is left as it was. Resume, through the
 * same router, answers someone else's paused generation exactly as a missing one.
 *
 * Runs the real agents router, the real chat router, the real conversation-access check, the real
 * chat start and resume controllers, and the real generation job manager with its in-memory
 * stores. The database, the model client and the schedule service are stubs.
 */
const express = require('express');
const request = require('supertest');

const mockLogger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const mockSearchConversation = jest.fn();
const mockSaveMessage = jest.fn(async (_context, message) => message);
const mockIsScheduleLive = jest.fn();
const mockRecordScheduleOutcome = jest.fn(async () => true);

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: mockLogger,
}));

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  isEnabled: jest.fn().mockReturnValue(false),
  isAgentTriggerRequest: jest.fn(() => false),
  captureScheduleFireContext: jest.fn((req) => {
    req._isScheduledFire = false;
    req._isManualScheduledFire = false;
  }),
  createMessageFilterPii: () => (_req, _res, next) => next(),
  generateCheckAccess: () => (_req, _res, next) => next(),
  checkAndIncrementPendingRequest: jest.fn(async () => ({ allowed: true })),
  decrementPendingRequest: jest.fn(async () => undefined),
  deleteAgentCheckpoint: jest.fn(async () => undefined),
  captureAgentCheckpointGeneration: jest.fn(async () => undefined),
}));

jest.mock('~/models', () => ({
  searchConversation: (...args) => mockSearchConversation(...args),
  saveMessage: (...args) => mockSaveMessage(...args),
  getConvo: jest.fn(async () => null),
  getMessages: jest.fn(async () => []),
  getFiles: jest.fn(async () => []),
  updateFilesUsage: jest.fn(async () => []),
  getAgent: jest.fn(async () => null),
  getRoleByName: jest.fn(async () => null),
  isAgentTriggerPrincipalActive: jest.fn(async () => true),
  isAccountDisabled: jest.fn(async () => false),
}));

jest.mock('~/cache', () => ({ getLogStores: () => null, logViolation: jest.fn() }));
jest.mock('~/server/cleanup', () => ({
  disposeClient: jest.fn(),
  clientRegistry: null,
  requestDataMap: { set: jest.fn() },
}));
jest.mock('~/server/services/Schedules', () => ({
  recordScheduleOutcome: (...args) => mockRecordScheduleOutcome(...args),
  isScheduleLive: (...args) => mockIsScheduleLive(...args),
  beginScheduledStop: jest.fn(async () => true),
  acknowledgeScheduledStopPersistence: jest.fn(async () => undefined),
  claimScheduleResume: jest.fn(),
  releaseScheduleResumeClaim: jest.fn(),
  finalizeScheduleResumeClaim: jest.fn(),
  releaseScheduleResumeFence: jest.fn(),
}));
jest.mock('~/server/services/Endpoints/agents', () => ({
  initializeClient: jest.fn(async () => {
    throw new Error('no model in this test');
  }),
}));
jest.mock('~/server/services/Endpoints/agents/title', () => jest.fn());

jest.mock('~/server/middleware', () => ({
  uaParser: (_req, _res, next) => next(),
  checkBan: (_req, _res, next) => next(),
  /** The signed-in user comes from the test's own headers. */
  requireJwtAuth: (req, _res, next) => {
    req.user = {
      id: req.get('x-test-user'),
      role: 'USER',
      ...(req.get('x-test-tenant') && { tenantId: req.get('x-test-tenant') }),
    };
    next();
  },
  moderateText: (_req, _res, next) => next(),
  messageIpLimiter: (_req, _res, next) => next(),
  messageUserLimiter: (_req, _res, next) => next(),
  configMiddleware: (req, _res, next) => {
    req.config = req.config ?? {};
    next();
  },
  validateConvoAccess: jest.requireActual('~/server/middleware/validate/convoAccess'),
  canAccessAgentFromBody: () => (_req, _res, next) => next(),
  buildEndpointOption: (req, _res, next) => {
    req.body.endpointOption = { endpoint: 'agents', modelOptions: { model: 'test-model' } };
    next();
  },
  handleAbortError: jest.fn(async () => undefined),
}));
jest.mock('~/server/middleware/validate/subagentThreadTurn', () => (_req, _res, next) => next());
jest.mock('~/server/routes/agents/v1', () => ({ v1: require('express').Router() }));
jest.mock('~/server/routes/agents/openai', () => require('express').Router());
jest.mock('~/server/routes/agents/responses', () => require('express').Router());
jest.mock('~/server/routes/agents/management', () => require('express').Router());

const { tenantStorage } = require('@librechat/data-schemas');
const {
  GenerationJobManager,
  InMemoryJobStore,
  InMemoryEventTransport,
} = require('@librechat/api');
const agentsRouter = require('~/server/routes/agents');

const REPLY = [{ type: 'text', text: "A's reply so far" }];
const A = { user: 'user-a', tenant: 'tenant-a' };
const B = { user: 'user-b', tenant: 'tenant-a' };

let app;
let seq = 0;
const nextId = (name) => `${name}-${(seq += 1)}`;

function call(method, path, who, body) {
  let req = request(app)[method](`/api/agents${path}`).set('x-test-user', who.user);
  if (who.tenant) {
    req = req.set('x-test-tenant', who.tenant);
  }
  return body === undefined ? req : req.send(body);
}

/** The refusal's error frame carries a fresh random message id; everything else must match. */
const answerOf = (response) => ({
  status: response.status,
  contentType: response.headers['content-type'] ?? null,
  body: response.text.replace(
    /"messageId":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/g,
    '"messageId":"<random>"',
  ),
});

/** A's live first turn at `id`: a running generation with a partial reply, no saved conversation. */
async function startAsFirstTurn(id) {
  const job = await tenantStorage.run({ tenantId: A.tenant }, async () =>
    GenerationJobManager.createJob(id, A.user, id),
  );
  GenerationJobManager.setContentParts(id, REPLY, job.createdAt);
  return job;
}

const startBody = (conversationId, text = 'from B') => ({
  conversationId,
  text,
  messageId: 'b-message-1',
  parentMessageId: 'b-parent-1',
  endpoint: 'agents',
});

/** The conversation-access refusal for `id`: the answer B gets when `id` is A's saved conversation. */
async function conversationAccessRefusal(path, id, body = startBody(id)) {
  mockSearchConversation.mockResolvedValueOnce({ conversationId: id, user: A.user });
  return answerOf(await call('post', path, B, body));
}

async function expectUntouched(id, job) {
  const after = await GenerationJobManager.getJob(id);
  expect(after.status).toBe('running');
  expect(after.createdAt).toBe(job.createdAt);
  expect(after.metadata.userId).toBe(A.user);
  const resume = await GenerationJobManager.getResumeState(id, job.createdAt);
  expect(resume?.aggregatedContent ?? REPLY).toEqual(REPLY);
}

beforeAll(() => {
  GenerationJobManager.configure({
    jobStore: new InMemoryJobStore(),
    eventTransport: new InMemoryEventTransport(),
    isRedis: false,
    cleanupOnComplete: false,
  });
  GenerationJobManager.initialize();
  app = express();
  app.use(express.json());
  app.use('/api/agents', agentsRouter);
});

afterAll(async () => {
  await GenerationJobManager.destroy();
});

beforeEach(() => {
  jest.restoreAllMocks();
  mockSearchConversation.mockReset();
  mockSearchConversation.mockResolvedValue(null);
  mockSaveMessage.mockClear();
});

describe.each(['/chat', '/chat/agents'])('chat start, POST /api/agents%s', (path) => {
  it("B starting on the id of A's live first turn gets exactly the conversation-access refusal", async () => {
    const id = nextId('first-turn');
    const job = await startAsFirstTurn(id);
    const abortJob = jest.spyOn(GenerationJobManager, 'abortJob');
    const completeJob = jest.spyOn(GenerationJobManager, 'completeJob');

    const started = answerOf(await call('post', path, B, startBody(id)));
    const refusal = await conversationAccessRefusal(path, id);

    expect(started).toEqual(refusal);
    expect(started.body).toContain('User not authorized for this conversation');
    expect(started.body).not.toContain("A's reply");
    expect(started.body).not.toContain(String(job.createdAt));
    expect(started.body).not.toContain(A.user);
    expect(abortJob).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
    await expectUntouched(id, job);
  });

  it("B's steer on A's run is no active run, and B's fallback send ends in the same refusal", async () => {
    const id = nextId('steer-fallback');
    const job = await startAsFirstTurn(id);

    const steered = await call('post', '/chat/steer', B, { conversationId: id, text: 'hold on' });
    expect(steered.status).toBe(404);
    expect(steered.body).toEqual({ code: 'NO_ACTIVE_RUN', generationProtocolVersion: 1 });

    /** The client's fallback (useSteering's NO_ACTIVE_RUN branch) sends the words as a message. */
    const fallback = answerOf(await call('post', path, B, startBody(id, 'hold on')));
    const refusal = await conversationAccessRefusal(path, id, startBody(id, 'hold on'));

    expect(fallback).toEqual(refusal);
    expect(fallback.body).not.toContain("A's reply");
    await expect(GenerationJobManager.steering.peek(id)).resolves.toEqual([]);
    await expectUntouched(id, job);
  });

  it.each([1, 2])(
    "a duplicate start, while B's own start at A's live id (v%s) holds the claim, gets the same refusal",
    async (protocol) => {
      const id = nextId('dup-first-turn');
      const job = await tenantStorage.run({ tenantId: A.tenant }, async () =>
        GenerationJobManager.createJob(id, A.user, id, {
          initialMetadata: protocol === 2 ? { generationProtocolVersion: 2 } : {},
        }),
      );
      GenerationJobManager.setContentParts(id, REPLY, job.createdAt);
      /** B's first start has claimed the request id and is still on its way to the store's refusal. */
      await tenantStorage.run({ tenantId: B.tenant }, async () =>
        GenerationJobManager.claimGeneration(B.user, `r-${id}`, id, id, 2),
      );

      const duplicate = answerOf(
        await call('post', path, B, { ...startBody(id), clientRequestId: `r-${id}` }).set(
          'x-librechat-generation-protocol',
          '2',
        ),
      );
      const refusal = await conversationAccessRefusal(path, id);

      expect(duplicate).toEqual(refusal);
      expect(duplicate.body).not.toContain("A's reply");
      await expectUntouched(id, job);
    },
  );

  it("two concurrent starts at A's live id, with one request id, both get the refusal", async () => {
    const { checkAndIncrementPendingRequest } = require('@librechat/api');
    /** A store round trip between the claim and createJob, as a shared store gives. */
    checkAndIncrementPendingRequest.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { allowed: true };
    });
    try {
      const id = nextId('race-first-turn');
      const job = await startAsFirstTurn(id);
      const body = { ...startBody(id), clientRequestId: `rr-${id}` };

      const answers = await Promise.all([call('post', path, B, body), call('post', path, B, body)]);
      const refusal = await conversationAccessRefusal(path, id);

      expect(answers.map(answerOf)).toEqual([refusal, refusal]);
      await expectUntouched(id, job);
    } finally {
      checkAndIncrementPendingRequest.mockImplementation(async () => ({ allowed: true }));
    }
  });
});

describe('resume through the router', () => {
  const ACTION_ID = 'action-1';
  const scheduledPausedJob = (id, owner) => ({
    status: 'requires_action',
    createdAt: 1000,
    metadata: {
      userId: owner.user,
      tenantId: owner.tenant,
      scheduleId: 'schedule-1',
      scheduledFor: '2026-12-26T12:00:00.000Z',
      scheduleConfigRevision: 3,
      conversationId: id,
      pendingAction: {
        actionId: ACTION_ID,
        expiresAt: Date.now() + 60_000,
        payload: {
          type: 'tool_approval',
          action_requests: [{ tool_call_id: 'tc1' }],
          review_configs: [{ tool_call_id: 'tc1', allowed_decisions: ['approve', 'reject'] }],
        },
      },
    },
  });
  const resumeBody = (conversationId) => ({
    conversationId,
    actionId: ACTION_ID,
    endpoint: 'agents',
    decisions: [{ tool_call_id: 'tc1', decision: 'approve' }],
  });

  it("B's resume of A's stale scheduled run answers as a missing one and stops nothing", async () => {
    const id = nextId('stale-run');
    const missingId = nextId('no-run');
    const realGetJob = GenerationJobManager.getJob.bind(GenerationJobManager);
    jest
      .spyOn(GenerationJobManager, 'getJob')
      .mockImplementation(async (streamId) =>
        streamId === id ? scheduledPausedJob(id, A) : realGetJob(streamId),
      );
    const abortJob = jest.spyOn(GenerationJobManager, 'abortJob');
    mockIsScheduleLive.mockResolvedValue(false);

    const other = answerOf(await call('post', '/chat/resume', B, resumeBody(id)));
    const missing = answerOf(await call('post', '/chat/resume', B, resumeBody(missingId)));

    expect(other).toEqual(missing);
    expect(other.status).toBe(404);
    expect(JSON.parse(other.body)).toEqual({
      error: 'No paused generation for this conversation',
      generationProtocolVersion: 1,
    });
    expect(mockIsScheduleLive).not.toHaveBeenCalled();
    expect(abortJob).not.toHaveBeenCalled();
    expect(mockRecordScheduleOutcome).not.toHaveBeenCalled();
  });

  it("B's resume with a stale epoch of A's run still answers as a missing one", async () => {
    const id = nextId('stale-epoch');
    const missingId = nextId('no-run');
    const realGetJob = GenerationJobManager.getJob.bind(GenerationJobManager);
    jest
      .spyOn(GenerationJobManager, 'getJob')
      .mockImplementation(async (streamId) =>
        streamId === id ? scheduledPausedJob(id, A) : realGetJob(streamId),
      );
    const body = (conversationId) => ({ ...resumeBody(conversationId), generationCreatedAt: 999 });

    const other = answerOf(await call('post', '/chat/resume', B, body(id)));
    const missing = answerOf(await call('post', '/chat/resume', B, body(missingId)));

    expect(other).toEqual(missing);
    expect(other.status).toBe(404);
  });

  it('the owner still stops their own stale scheduled run, fenced to the epoch it read', async () => {
    const id = nextId('own-stale-run');
    jest.spyOn(GenerationJobManager, 'getJob').mockResolvedValue(scheduledPausedJob(id, A));
    const abortJob = jest.spyOn(GenerationJobManager, 'abortJob').mockResolvedValue({
      success: true,
      jobData: null,
      content: [],
      text: '',
      finalEvent: null,
      collectedUsage: [],
    });
    mockIsScheduleLive.mockResolvedValue(false);

    const res = await call('post', '/chat/resume', A, resumeBody(id));

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'SCHEDULE_NO_LONGER_ACTIVE' });
    expect(abortJob).toHaveBeenCalledWith(id, {
      expectedCreatedAt: 1000,
      awaitProviderDrain: true,
    });
  });
});
