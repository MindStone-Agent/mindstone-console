/**
 * A chat request refused by a message limit saves the caller's message only into a stored
 * conversation the caller owns. The answer's bytes don't depend on it.
 *
 * Runs the real agents router with the real per-user message limiter (on, with a limit of zero so
 * every message is over it), the real denial and error senders and the real steer route. The
 * conversation store is an in-memory map; nothing leaves the machine.
 */
const express = require('express');
const request = require('supertest');

const mockLogger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const mockConversations = new Map();
const mockSearchConversation = jest.fn(async (id) => mockConversations.get(id) ?? null);
const mockSaveMessage = jest.fn(async (_context, message) => message);

process.env.LIMIT_MESSAGE_USER = 'true';
process.env.MESSAGE_USER_MAX = '0';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: mockLogger,
}));

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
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
  findUser: jest.fn(async () => null),
  isAgentTriggerPrincipalActive: jest.fn(async () => true),
  isAccountDisabled: jest.fn(async () => false),
}));

jest.mock('~/cache', () => ({
  getLogStores: () => ({
    opts: { ttl: 0 },
    get: jest.fn(async () => undefined),
    set: jest.fn(async () => true),
  }),
  logViolation: jest.fn(),
}));
jest.mock('~/server/cleanup', () => ({
  disposeClient: jest.fn(),
  clientRegistry: null,
  requestDataMap: { set: jest.fn() },
}));
jest.mock('~/server/services/Schedules', () => ({
  recordScheduleOutcome: jest.fn(async () => true),
  isScheduleLive: jest.fn(),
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
  requireJwtAuth: (req, _res, next) => {
    req.user = { id: req.get('x-test-user'), role: 'USER', tenantId: 'tenant-a' };
    next();
  },
  moderateText: (_req, _res, next) => next(),
  messageIpLimiter: (_req, _res, next) => next(),
  messageUserLimiter: jest.requireActual('~/server/middleware/limiters/messageLimiters')
    .messageUserLimiter,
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

const { ViolationTypes } = require('librechat-data-provider');
const {
  GenerationJobManager,
  InMemoryJobStore,
  InMemoryEventTransport,
} = require('@librechat/api');
const agentsRouter = require('~/server/routes/agents');

const A = 'user-a';
const B = 'user-b';
const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const RETENTION = { isTemporary: true, expiredAt: new Date('2030-01-01T00:00:00.000Z') };

let app;
let seq = 0;
const nextId = (name) => `${name}-${(seq += 1)}`;

const answerOf = (response) => ({
  status: response.status,
  contentType: response.headers['content-type'] ?? null,
  body: response.text.replace(
    /"messageId":"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/g,
    '"messageId":"<random>"',
  ),
});

const chatBody = (conversationId, text = 'hello there') => ({
  conversationId,
  text,
  messageId: 'b-message-1',
  parentMessageId: 'b-parent-1',
  endpoint: 'agents',
  isTemporary: false,
});

const send = (who, body, path = '/chat') =>
  request(app)
    .post(`/api/agents${path}`)
    .set('x-test-user', who)
    .set('user-agent', BROWSER)
    .send(body);

/**
 * The exact answer of a refusal, as main gives it: the user-message frame, then the error frame
 * (its fresh random message id normalized). Nothing in it depends on whether anything was saved.
 */
const refusalAnswer = (conversationId, errorText, text = 'hello there') => ({
  status: 200,
  contentType: null,
  body:
    `event: message\ndata: ${JSON.stringify({
      message: {
        sender: 'User',
        messageId: 'b-message-1',
        parentMessageId: 'b-parent-1',
        conversationId,
        isCreatedByUser: true,
        text,
      },
      created: true,
    })}\n\n` +
    `event: error\ndata: ${JSON.stringify({
      sender: '',
      messageId: '<random>',
      conversationId,
      parentMessageId: 'b-message-1',
      unfinished: false,
      error: true,
      final: true,
      text: errorText,
      isCreatedByUser: false,
    })}\n\n`,
});

const storedConversation = (conversationId, user) => {
  mockConversations.set(conversationId, { conversationId, user, ...RETENTION });
};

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
  /** The ban check reassigns `req.ip`; outside Jest's strict-mode transform that is a no-op on
   *  Express 5's getter, so make it writable here as it effectively is in the running server. */
  app.use((req, _res, next) => {
    Object.defineProperty(req, 'ip', { value: req.ip, writable: true, configurable: true });
    next();
  });
  app.use('/api/agents', agentsRouter);
});

afterAll(async () => {
  await GenerationJobManager.destroy();
});

beforeEach(async () => {
  jest.restoreAllMocks();
  mockConversations.clear();
  mockSearchConversation.mockClear();
  mockSaveMessage.mockClear();
});

const LIMIT_TEXT = (body) => {
  const { text } = JSON.parse(body.split('event: error\ndata: ')[1]);
  expect(JSON.parse(text)).toMatchObject({ type: ViolationTypes.MESSAGE_LIMIT, limiter: 'user' });
  return text;
};

describe('a message-limit refusal', () => {
  it("2a limit: the answer for someone else's conversation is byte-identical to main's", async () => {
    const id = nextId('limit-foreign-bytes');
    storedConversation(id, A);
    const answer = answerOf(await send(B, chatBody(id)));
    expect(answer).toEqual(refusalAnswer(id, LIMIT_TEXT(answer.body)));
  });

  it("2a limit: naming someone else's conversation saves nothing there", async () => {
    const id = nextId('limit-foreign');
    storedConversation(id, A);
    await send(B, chatBody(id));
    expect(mockSaveMessage).not.toHaveBeenCalled();
  });

  it("2b limit: naming a conversation that isn't stored saves nothing", async () => {
    const id = nextId('limit-unstored');
    await send(B, chatBody(id));
    expect(mockSaveMessage).not.toHaveBeenCalled();
  });

  it("2c limit: in the caller's own conversation the answer and both saved rows are as before", async () => {
    const id = nextId('limit-own');
    storedConversation(id, B);
    const answer = answerOf(await send(B, chatBody(id)));
    const text = LIMIT_TEXT(answer.body);
    expect(answer).toEqual(refusalAnswer(id, text));
    expect(mockSaveMessage).toHaveBeenCalledTimes(2);
    const [userRow, errorRow] = mockSaveMessage.mock.calls;
    expect(userRow[1]).toEqual({
      sender: 'User',
      messageId: 'b-message-1',
      parentMessageId: 'b-parent-1',
      conversationId: id,
      isCreatedByUser: true,
      text: 'hello there',
      user: B,
    });
    expect(errorRow[1]).toMatchObject({
      conversationId: id,
      parentMessageId: 'b-message-1',
      error: true,
      text,
      user: B,
    });
  });

  it("2c limit: both rows carry the stored conversation's retention, not the request's", async () => {
    const id = nextId('limit-own-retention');
    storedConversation(id, B);
    await send(B, chatBody(id));
    expect(mockSaveMessage).toHaveBeenCalledTimes(2);
    for (const [context] of mockSaveMessage.mock.calls) {
      expect(context).toMatchObject(RETENTION);
    }
  });

  it("2g limit on the steer route: the answer is byte-identical to main's", async () => {
    const id = nextId('limit-steer-bytes');
    storedConversation(id, A);
    const answer = answerOf(await send(B, chatBody(id), '/chat/steer'));
    expect(answer).toEqual(refusalAnswer(id, LIMIT_TEXT(answer.body)));
  });

  it("2g limit on the steer route: naming someone else's conversation saves nothing there", async () => {
    const id = nextId('limit-steer-foreign');
    storedConversation(id, A);
    await send(B, chatBody(id), '/chat/steer');
    expect(mockSaveMessage).not.toHaveBeenCalled();
  });
});
