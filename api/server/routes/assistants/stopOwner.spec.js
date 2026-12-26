/**
 * Only a generation's owner (the same user, in the same tenant) can stop it, on the assistants
 * v1 and v2 stop routes. These run the real assistants router and the real abort middleware
 * against the real generation job manager with its in-memory stores; the model is a fixed
 * partial reply placed on the job, and the database is an in-memory stub.
 */
const express = require('express');
const request = require('supertest');

const mockSavedMessages = [];

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  countTokens: jest.fn(async (text) => String(text ?? '').length),
  createMessageFilterPii: () => (_req, _res, next) => next(),
}));

jest.mock('~/server/middleware', () => ({
  uaParser: (_req, _res, next) => next(),
  checkBan: (_req, _res, next) => next(),
  configMiddleware: (_req, _res, next) => next(),
  validateModel: (_req, _res, next) => next(),
  buildEndpointOption: (_req, _res, next) => next(),
  /** The signed-in user comes from the test's own headers. */
  requireJwtAuth: (req, _res, next) => {
    req.user = {
      id: req.get('x-test-user'),
      email: `${req.get('x-test-user')}@example.com`,
      ...(req.get('x-test-tenant') && { tenantId: req.get('x-test-tenant') }),
    };
    next();
  },
  handleAbort: jest.requireActual('~/server/middleware/abortMiddleware').handleAbort,
}));

jest.mock('~/server/middleware/abortRun', () => ({ abortRun: jest.fn() }));
jest.mock('~/server/middleware/error', () => ({ sendError: jest.fn() }));
jest.mock('~/cache/clearPendingReq', () => jest.fn());
jest.mock('~/app/clients/prompts', () => ({
  truncateText: (text) => text,
  smartTruncateText: (text) => text,
}));
jest.mock('~/server/middleware/validate/convoAccess', () => (_req, _res, next) => next());
jest.mock('~/server/middleware/validate/subagentThreadTurn', () => (_req, _res, next) => next());
jest.mock('~/server/middleware/assistants/validate', () => (_req, _res, next) => next());
jest.mock('~/server/controllers/assistants/chatV1', () => jest.fn());
jest.mock('~/server/controllers/assistants/chatV2', () => jest.fn());
jest.mock('~/server/routes/assistants/v1', () => ({ v1: require('express').Router() }));
jest.mock('~/server/routes/assistants/v2', () => require('express').Router());
jest.mock('~/models', () => ({
  getFiles: jest.fn(async () => []),
  getConvo: jest.fn(async (user, conversationId) => ({ user, conversationId, title: 'A chat' })),
  saveMessage: jest.fn(async (_context, message) => {
    mockSavedMessages.push(message);
    return message;
  }),
}));

const { tenantStorage } = require('@librechat/data-schemas');
const {
  GenerationJobManager,
  InMemoryJobStore,
  InMemoryEventTransport,
} = require('@librechat/api');
const assistantsRouter = require('~/server/routes/assistants');

const REPLY = [{ type: 'text', text: "A's reply so far" }];

/** A running generation of `userId` (in `tenantId` when given), with a partial reply on it. */
async function startGeneration(streamId, userId, tenantId) {
  const create = async () => GenerationJobManager.createJob(streamId, userId, streamId);
  const job = tenantId ? await tenantStorage.run({ tenantId }, create) : await create();
  GenerationJobManager.setContentParts(streamId, REPLY, job.createdAt);
  return job;
}

function sendStop(app, version, user, conversationId, tenantId) {
  const call = request(app)
    .post(`/api/assistants/${version}/chat/abort`)
    .set('x-test-user', user)
    .send({ abortKey: `${conversationId}:parent-1`, endpoint: 'openAI' });
  return tenantId ? call.set('x-test-tenant', tenantId) : call;
}

/** What a caller learns from an answer: its status, its content type and its body. */
const answerOf = (response) => ({
  status: response.status,
  contentType: response.headers['content-type'] ?? null,
  body: response.text ?? '',
});

describe('assistants stop routes: only the generation owner can stop it', () => {
  let app;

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
    app.use('/api/assistants', assistantsRouter);
  });

  afterAll(async () => {
    await GenerationJobManager.destroy();
  });

  beforeEach(() => {
    mockSavedMessages.length = 0;
  });

  describe.each(['v1', 'v2'])('POST /api/assistants/%s/chat/abort', (version) => {
    it("B's stop of A's generation answers as a missing id, stops nothing and leaves A's reply untouched", async () => {
      const conversationId = `convo-a-${version}`;
      const job = await startGeneration(conversationId, 'user-a');

      const other = await sendStop(app, version, 'user-b', conversationId);
      const missing = await sendStop(app, version, 'user-b', `no-such-convo-${version}`);

      expect(answerOf(other)).toEqual(answerOf(missing));
      expect(other.status).toBe(204);
      expect(other.text).toBe('');
      expect(other.text).not.toContain("A's reply");
      expect(mockSavedMessages).toEqual([]);
      const after = await GenerationJobManager.getJob(conversationId);
      expect(after.status).toBe('running');
      expect(after.createdAt).toBe(job.createdAt);

      /** A's reply is still there for A: A's own stop gets it back whole. */
      const own = await sendStop(app, version, 'user-a', conversationId);
      expect(own.status).toBe(200);
      expect(JSON.parse(own.text).responseMessage.content).toEqual(REPLY);
    });

    it("a stop from A's user id in another tenant answers as a missing id and stops nothing", async () => {
      const conversationId = `convo-tenant-${version}`;
      await startGeneration(conversationId, 'user-a', 'tenant-a');

      const other = await sendStop(app, version, 'user-a', conversationId, 'tenant-b');
      const missing = await sendStop(app, version, 'user-a', `no-such-${version}`, 'tenant-b');

      expect(answerOf(other)).toEqual(answerOf(missing));
      expect(other.status).toBe(204);
      expect(mockSavedMessages).toEqual([]);
      expect((await GenerationJobManager.getJob(conversationId)).status).toBe('running');
    });

    it('a refused stop is logged on the server, naming the generation and the caller', async () => {
      const { logger } = require('@librechat/data-schemas');
      const conversationId = `convo-logged-${version}`;
      await startGeneration(conversationId, 'user-a');
      logger.warn.mockClear();

      const other = await sendStop(app, version, 'user-b', conversationId);

      expect(other.status).toBe(204);
      expect(logger.warn).toHaveBeenCalledWith(
        `[getOwnedGeneration] Refused generation ${conversationId} for user user-b: not its owner`,
      );
    });

    it('the owner can still stop their own generation and gets its reply', async () => {
      const conversationId = `convo-own-${version}`;
      await startGeneration(conversationId, 'user-a', 'tenant-a');

      const own = await sendStop(app, version, 'user-a', conversationId, 'tenant-a');

      expect(own.status).toBe(200);
      const finalEvent = JSON.parse(own.text);
      expect(finalEvent.final).toBe(true);
      expect(finalEvent.responseMessage.content).toEqual(REPLY);
      expect(mockSavedMessages).toHaveLength(1);
      expect(mockSavedMessages[0]).toMatchObject({ user: 'user-a', content: REPLY });
      expect((await GenerationJobManager.getJob(conversationId)).status).toBe('aborted');
    });
  });
});
