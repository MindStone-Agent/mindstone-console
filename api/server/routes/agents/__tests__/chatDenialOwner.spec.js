/**
 * A refused chat request (a ban, moderation, an access check, chat start's refusal) saves the
 * caller's message only into a stored conversation the caller owns, and an access refusal saves
 * nothing at all, even in a conversation of the caller's. The answer's bytes don't depend on it.
 *
 * Runs the real agents router, the real chat router, the real ban check, the real moderation
 * middleware, the real conversation-access check, the real denial and error senders, the real chat
 * start controller and the real in-memory generation job manager. The conversation store is an
 * in-memory map, the ban store an in-memory map, the moderation API a stub; nothing leaves the
 * machine.
 */
const express = require('express');
const request = require('supertest');

const mockLogger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const mockConversations = new Map();
const mockSearchConversation = jest.fn(async (id) => mockConversations.get(id) ?? null);
const mockSaveMessage = jest.fn(async (_context, message) => message);
const mockBanStore = new Map();

process.env.BAN_VIOLATIONS = 'true';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: mockLogger,
}));

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  keyvMongo: mockBanStore,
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
  checkBan: jest.requireActual('~/server/middleware/checkBan'),
  requireJwtAuth: (req, _res, next) => {
    req.user = { id: req.get('x-test-user'), role: 'USER', tenantId: 'tenant-a' };
    next();
  },
  moderateText: jest.requireActual('~/server/middleware/moderateText'),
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

const axios = require('axios');
const { Keyv } = require('keyv');
const { ViolationTypes } = require('librechat-data-provider');
const { tenantStorage } = require('@librechat/data-schemas');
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
const banCache = new Keyv({ store: mockBanStore, namespace: 'ban-cache-v2', ttl: 0 });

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
const ACCESS_TEXT = JSON.stringify({
  type: ViolationTypes.CONVO_ACCESS,
  error: 'User not authorized for this conversation',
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
  mockBanStore.clear();
  delete process.env.OPENAI_MODERATION;
});

const refusals = {
  ban: {
    arm: async () => {
      await banCache.set(`user:${B}`, {
        type: ViolationTypes.BAN,
        expiresAt: Date.now() + 60_000,
      });
    },
    text: JSON.stringify({ type: ViolationTypes.BAN }),
  },
  moderation: {
    arm: async () => {
      process.env.OPENAI_MODERATION = 'true';
      jest.spyOn(axios, 'post').mockResolvedValue({ data: { results: [{ flagged: true }] } });
    },
    text: JSON.stringify({ type: 'moderation' }),
  },
};

/** The two rows a refusal in the caller's own conversation saves, field for field as main saves them. */
const expectRowsAsBefore = (id, text) => {
  expect(mockSaveMessage).toHaveBeenCalledTimes(2);
  const [userRow, errorRow] = mockSaveMessage.mock.calls;
  expect(userRow[0]).toMatchObject({ userId: B });
  expect(userRow[1]).toEqual({
    sender: 'User',
    messageId: 'b-message-1',
    parentMessageId: 'b-parent-1',
    conversationId: id,
    isCreatedByUser: true,
    text: 'hello there',
    user: B,
  });
  expect(errorRow[0]).toMatchObject({ userId: B });
  expect(errorRow[1]).toMatchObject({
    sender: '',
    conversationId: id,
    parentMessageId: 'b-message-1',
    unfinished: false,
    error: true,
    final: true,
    text,
    isCreatedByUser: false,
    user: B,
  });
};

describe.each(Object.keys(refusals))('a %s refusal', (kind) => {
  const { arm, text } = refusals[kind];

  it(`2a ${kind}: the answer for someone else's conversation is byte-identical to main's`, async () => {
    const id = nextId(`${kind}-foreign-bytes`);
    storedConversation(id, A);
    await arm();
    expect(answerOf(await send(B, chatBody(id)))).toEqual(refusalAnswer(id, text));
  });

  it(`2a ${kind}: naming someone else's conversation saves nothing there`, async () => {
    const id = nextId(`${kind}-foreign`);
    storedConversation(id, A);
    await arm();
    await send(B, chatBody(id));
    expect(mockSaveMessage).not.toHaveBeenCalled();
  });

  it(`2b ${kind}: naming a conversation that isn't stored saves nothing`, async () => {
    const id = nextId(`${kind}-unstored`);
    await arm();
    await send(B, chatBody(id));
    expect(mockSaveMessage).not.toHaveBeenCalled();
  });

  it(`2c ${kind}: in the caller's own conversation the answer and both saved rows are as before`, async () => {
    const id = nextId(`${kind}-own`);
    storedConversation(id, B);
    await arm();
    expect(answerOf(await send(B, chatBody(id)))).toEqual(refusalAnswer(id, text));
    expectRowsAsBefore(id, text);
  });

  it(`2c ${kind}: both rows carry the stored conversation's retention, not the request's`, async () => {
    const id = nextId(`${kind}-own-retention`);
    storedConversation(id, B);
    await arm();
    await send(B, chatBody(id));
    expect(mockSaveMessage).toHaveBeenCalledTimes(2);
    for (const [context] of mockSaveMessage.mock.calls) {
      expect(context).toMatchObject(RETENTION);
    }
  });
});

describe('an access refusal saves nothing', () => {
  it("2d the conversation-access refusal for someone else's conversation is byte-identical to main's", async () => {
    const id = nextId('access-foreign-bytes');
    storedConversation(id, A);
    expect(answerOf(await send(B, chatBody(id)))).toEqual(refusalAnswer(id, ACCESS_TEXT));
  });

  it("2d the conversation-access refusal for someone else's conversation saves nothing", async () => {
    const id = nextId('access-foreign');
    storedConversation(id, A);
    await send(B, chatBody(id));
    expect(mockSaveMessage).not.toHaveBeenCalled();
    expect(mockSearchConversation).toHaveBeenCalledTimes(1);
  });

  const liveGenerationOfA = (id) =>
    tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      GenerationJobManager.createJob(id, A, id),
    );

  it("2e chat start's refusal at someone else's live generation is byte-identical to main's", async () => {
    const id = nextId('live-foreign-bytes');
    await liveGenerationOfA(id);
    expect(answerOf(await send(B, chatBody(id)))).toEqual(refusalAnswer(id, ACCESS_TEXT));
  });

  it("2e chat start's refusal at someone else's live generation saves nothing", async () => {
    const id = nextId('live-foreign');
    await liveGenerationOfA(id);
    await send(B, chatBody(id));
    expect(mockSaveMessage).not.toHaveBeenCalled();
  });

  it("2f chat start's refusal is byte-identical to main's when the stored conversation is the caller's own", async () => {
    const id = nextId('live-foreign-own-convo-bytes');
    storedConversation(id, B);
    await liveGenerationOfA(id);
    expect(answerOf(await send(B, chatBody(id)))).toEqual(refusalAnswer(id, ACCESS_TEXT));
  });

  it("2f chat start's refusal saves nothing even when the stored conversation is the caller's own", async () => {
    const id = nextId('live-foreign-own-convo');
    storedConversation(id, B);
    await liveGenerationOfA(id);
    await send(B, chatBody(id));
    expect(mockSaveMessage).not.toHaveBeenCalled();
  });
});
