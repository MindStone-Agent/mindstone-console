/**
 * Every agents route that names an existing generation answers someone else's generation
 * (another user's or another tenant's) exactly as it answers a missing one, and acts on and
 * returns nothing of it. Runs the real agents router against the real generation job manager
 * with its in-memory stores; the chat router and the database are stubs.
 */
const express = require('express');
const request = require('supertest');

const mockLogger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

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
  captureAgentCheckpointGeneration: jest.fn(async () => undefined),
  deleteAgentCheckpoint: jest.fn(async () => undefined),
}));

jest.mock('~/models', () => ({
  saveMessage: jest.fn(async (_context, message) => message),
  getFiles: jest.fn(async () => []),
  updateFilesUsage: jest.fn(async () => []),
  getAgent: jest.fn(async () => null),
  getRoleByName: jest.fn(async () => null),
}));

jest.mock('~/server/services/Schedules', () => ({
  recordScheduleOutcome: jest.fn(async () => true),
  beginScheduledStop: jest.fn(async () => true),
  acknowledgeScheduledStopPersistence: jest.fn(async () => undefined),
}));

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
  configMiddleware: (_req, _res, next) => next(),
  messageUserLimiter: (_req, _res, next) => next(),
}));

jest.mock('~/server/routes/agents/chat', () => require('express').Router());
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
/** A's own user id, signed in to another tenant. */
const A_ELSEWHERE = { user: 'user-a', tenant: 'tenant-b' };

let app;
let seq = 0;
const nextId = (name) => `${name}-${(seq += 1)}`;

/** A running generation of A's (in A's tenant) at a fresh id, with a partial reply on it. */
async function startGeneration(name, initialMetadata = {}) {
  const id = nextId(name);
  const job = await tenantStorage.run({ tenantId: A.tenant }, async () =>
    GenerationJobManager.createJob(id, A.user, id, { initialMetadata }),
  );
  GenerationJobManager.setContentParts(id, REPLY, job.createdAt);
  return { id, job };
}

function call(method, path, who, body) {
  let req = request(app)[method](`/api/agents${path}`).set('x-test-user', who.user);
  if (who.tenant) {
    req = req.set('x-test-tenant', who.tenant);
  }
  return body === undefined ? req : req.send(body);
}

/** What a caller learns from an answer: its status, protocol header and body bytes. */
const answerOf = (response) => ({
  status: response.status,
  protocol: response.headers['x-librechat-generation-protocol'] ?? null,
  contentType: response.headers['content-type'] ?? null,
  body: response.text,
});

/** The answer for `path(id)` sent by `who` for an id where nothing runs. */
async function missingAnswer(method, path, who, body) {
  const missingId = nextId('nothing-here');
  return answerOf(await call(method, path(missingId), who, body?.(missingId)));
}

async function expectUntouched(id, job) {
  const after = await GenerationJobManager.getJob(id);
  expect(after.status).toBe('running');
  expect(after.createdAt).toBe(job.createdAt);
  await expect(GenerationJobManager.steering.peek(id)).resolves.toEqual([]);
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
});

describe.each([
  ['another user', B],
  ["A's user id in another tenant", A_ELSEWHERE],
])("a route naming A's generation, called by %s", (_who, caller) => {
  it('GET /chat/stream/:id answers as a missing stream and attaches nothing', async () => {
    const { id, job } = await startGeneration('stream');
    const subscribe = jest.spyOn(GenerationJobManager, 'subscribe');
    const subscribeWithResume = jest.spyOn(GenerationJobManager, 'subscribeWithResume');

    /** A stream that attached would never end: bound it, so that reads as a wrong answer. */
    const bounded = (path) =>
      call('get', path, caller)
        .timeout({ deadline: 5000 })
        .catch((error) => ({
          status: 'attached (no answer in 5 s)',
          headers: {},
          text: error.message,
        }));
    const other = answerOf(await bounded(`/chat/stream/${id}`));
    const missing = answerOf(await bounded(`/chat/stream/${nextId('nothing-here')}`));

    expect(other).toEqual(missing);
    expect(other.status).toBe(404);
    expect(other.body).not.toContain("A's reply");
    expect(subscribe).not.toHaveBeenCalled();
    expect(subscribeWithResume).not.toHaveBeenCalled();
    await expectUntouched(id, job);
  });

  it('GET /chat/stream/:id with a stale epoch still answers as a missing stream', async () => {
    const { id, job } = await startGeneration('stream-epoch');
    const query = `?generationCreatedAt=${job.createdAt - 1}`;

    const other = answerOf(await call('get', `/chat/stream/${id}${query}`, caller));
    const missing = await missingAnswer('get', (m) => `/chat/stream/${m}${query}`, caller);

    expect(other).toEqual(missing);
    expect(other.status).toBe(404);
  });

  it('GET /chat/status/:id answers as no generation and reads none of its content', async () => {
    const { id, job } = await startGeneration('status');
    const getResumeState = jest.spyOn(GenerationJobManager, 'getResumeState');

    const other = answerOf(await call('get', `/chat/status/${id}`, caller));
    const missing = await missingAnswer('get', (m) => `/chat/status/${m}`, caller);

    expect(other).toEqual(missing);
    expect(JSON.parse(other.body)).toEqual({ active: false, generationProtocolVersion: 1 });
    expect(getResumeState).not.toHaveBeenCalled();
    await expectUntouched(id, job);
  });

  it('POST /chat/abort answers as a missing job and stops nothing', async () => {
    const { id, job } = await startGeneration('abort');
    const abortJob = jest.spyOn(GenerationJobManager, 'abortJob');

    const other = answerOf(await call('post', '/chat/abort', caller, { conversationId: id }));
    const missing = await missingAnswer(
      'post',
      () => '/chat/abort',
      caller,
      (m) => ({
        conversationId: m,
      }),
    );

    expect(JSON.parse(other.body)).toEqual({
      error: 'Job not found',
      streamId: id,
      generationProtocolVersion: 1,
    });
    expect({ ...other, body: other.body.replace(id, '<id>') }).toEqual({
      ...missing,
      body: missing.body.replace(/nothing-here-\d+/, '<id>'),
    });
    expect(abortJob).not.toHaveBeenCalled();
    await expectUntouched(id, job);
  });

  it("POST /chat/abort for the 'new' placeholder never resolves to A's generation or names it", async () => {
    const { id, job } = await startGeneration('placeholder');
    const abortJob = jest.spyOn(GenerationJobManager, 'abortJob');
    /** Even a listing that wrongly offered A's run would not let it through. */
    jest.spyOn(GenerationJobManager, 'getActiveJobIdsForUser').mockResolvedValue([id]);
    const other = answerOf(await call('post', '/chat/abort', caller, { conversationId: 'new' }));
    GenerationJobManager.getActiveJobIdsForUser.mockResolvedValue([]);
    const missing = answerOf(await call('post', '/chat/abort', caller, { conversationId: 'new' }));

    expect(other).toEqual(missing);
    expect(other.body).not.toContain(id);
    expect(abortJob).not.toHaveBeenCalled();
    await expectUntouched(id, job);
  });

  it.each([
    ['POST /chat/steer', '/chat/steer', false],
    ['POST /chat/steer with an interrupt', '/chat/steer', true],
  ])('%s answers as no active run and queues nothing', async (_name, path, preempt) => {
    const { id, job } = await startGeneration('steer', { preemptCapable: true });
    const body = (conversationId) => ({ conversationId, text: 'from someone else', preempt });

    const other = answerOf(await call('post', path, caller, body(id)));
    const missing = await missingAnswer('post', () => path, caller, body);

    expect(other).toEqual(missing);
    expect(JSON.parse(other.body)).toEqual({ code: 'NO_ACTIVE_RUN', generationProtocolVersion: 1 });
    await expectUntouched(id, job);
  });

  it('POST /chat/steer with a stale epoch still answers as no active run', async () => {
    const { id, job } = await startGeneration('steer-epoch');
    const body = (conversationId) => ({
      conversationId,
      text: 'from someone else',
      generationCreatedAt: job.createdAt - 1,
    });

    const other = answerOf(await call('post', '/chat/steer', caller, body(id)));
    const missing = await missingAnswer('post', () => '/chat/steer', caller, body);

    expect(other).toEqual(missing);
    expect(other.status).toBe(404);
  });

  it('POST /chat/steer on a finished generation answers as no active run, as a running one does', async () => {
    const { id, job } = await startGeneration('steer-done');
    await GenerationJobManager.completeJob(id, undefined, job.createdAt);
    const body = (conversationId) => ({ conversationId, text: 'from someone else' });

    const other = answerOf(await call('post', '/chat/steer', caller, body(id)));
    const missing = await missingAnswer('post', () => '/chat/steer', caller, body);

    expect(other).toEqual(missing);
  });

  it('POST /chat/steer/deliver answers as no active run and queues nothing', async () => {
    const { id, job } = await startGeneration('deliver');
    const body = (conversationId) => ({
      conversationId,
      clientSteerId: 'client-steer-1',
      text: 'from someone else',
    });

    const other = answerOf(await call('post', '/chat/steer/deliver', caller, body(id)));
    const missing = await missingAnswer('post', () => '/chat/steer/deliver', caller, body);

    expect(other).toEqual(missing);
    await expectUntouched(id, job);
  });

  it("POST /chat/steer/cancel answers as no steer removed and leaves A's steer queued", async () => {
    const { id, job } = await startGeneration('cancel');
    const queued = await call('post', '/chat/steer', A, { conversationId: id, text: "A's steer" });
    expect(queued.status).toBe(202);
    const { steerId } = queued.body;

    const other = answerOf(
      await call('post', '/chat/steer/cancel', caller, { conversationId: id, steerId }),
    );
    const missing = await missingAnswer(
      'post',
      () => '/chat/steer/cancel',
      caller,
      (m) => ({
        conversationId: m,
        steerId,
      }),
    );

    expect(other).toEqual(missing);
    expect(JSON.parse(other.body)).toEqual({ removed: false, generationProtocolVersion: 1 });
    const queue = await GenerationJobManager.steering.peek(id);
    expect(queue.map((item) => item.steerId)).toEqual([steerId]);
    expect((await GenerationJobManager.getJob(id)).createdAt).toBe(job.createdAt);
  });

  it.each([
    ['POST /chat/abort', '/chat/abort', (c) => ({ conversationId: c, generationCreatedAt: 1 })],
    [
      'POST /chat/steer/cancel',
      '/chat/steer/cancel',
      (c) => ({ conversationId: c, steerId: 's', generationCreatedAt: 1 }),
    ],
    [
      'POST /chat/steer/arm',
      '/chat/steer/arm',
      (c) => ({ conversationId: c, steerId: 's', generationCreatedAt: 1 }),
    ],
  ])('%s with a stale epoch still answers as a missing one', async (_name, path, body) => {
    const { id } = await startGeneration('epoch', {
      generationProtocolVersion: 2,
      preemptCapable: true,
    });
    const other = answerOf(await call('post', path, caller, body(id)));
    const missing = await missingAnswer('post', () => path, caller, body);
    expect({ ...other, body: other.body.replace(id, '<id>') }).toEqual({
      ...missing,
      body: missing.body.replace(/nothing-here-\d+/, '<id>'),
    });
  });

  it('POST /chat/steer on a finished v2 generation, from a v2 client, answers as no active run', async () => {
    const { id, job } = await startGeneration('steer-done-v2', { generationProtocolVersion: 2 });
    await GenerationJobManager.completeJob(id, undefined, job.createdAt);
    const v2 = (body) => {
      let req = request(app).post('/api/agents/chat/steer').set('x-test-user', caller.user);
      if (caller.tenant) {
        req = req.set('x-test-tenant', caller.tenant);
      }
      return req.set('x-librechat-generation-protocol', '2').send(body);
    };
    const other = answerOf(await v2({ conversationId: id, text: 'from someone else' }));
    const missing = answerOf(
      await v2({ conversationId: nextId('nothing-here'), text: 'from someone else' }),
    );
    expect(other).toEqual(missing);
  });

  it("POST /chat/steer/arm answers as not armed and leaves A's steer unarmed", async () => {
    const { id } = await startGeneration('arm', { preemptCapable: true });
    const queued = await call('post', '/chat/steer', A, { conversationId: id, text: "A's steer" });
    expect(queued.status).toBe(202);
    const { steerId } = queued.body;

    const other = answerOf(
      await call('post', '/chat/steer/arm', caller, { conversationId: id, steerId }),
    );
    const missing = await missingAnswer(
      'post',
      () => '/chat/steer/arm',
      caller,
      (m) => ({
        conversationId: m,
        steerId,
      }),
    );

    expect(other).toEqual(missing);
    expect(JSON.parse(other.body)).toEqual({ armed: false, generationProtocolVersion: 1 });
    const [item] = await GenerationJobManager.steering.peek(id);
    expect(item.preempt).toBeUndefined();
  });
});

describe('the owner still uses each route', () => {
  it('GET /chat/stream/:id: a stale epoch gets the replaced answer, not the missing one', async () => {
    const { id, job } = await startGeneration('own-stream');
    const res = await call('get', `/chat/stream/${id}?generationCreatedAt=${job.createdAt - 1}`, A);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('GENERATION_REPLACED');
  });

  it('GET /chat/status/:id: active, with its content', async () => {
    const { id, job } = await startGeneration('own-status');
    const res = await call('get', `/chat/status/${id}`, A);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ active: true, streamId: id, createdAt: job.createdAt });
  });

  it('POST /chat/abort: stops it', async () => {
    const { id } = await startGeneration('own-abort');
    const res = await call('post', '/chat/abort', A, { conversationId: id });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, aborted: id });
    expect((await GenerationJobManager.getJob(id)).status).toBe('aborted');
  });

  it("POST /chat/abort for the 'new' placeholder: resolves to the owner's own run", async () => {
    const { id } = await startGeneration('own-placeholder');
    jest.spyOn(GenerationJobManager, 'getActiveJobIdsForUser').mockResolvedValue([id]);
    const res = await call('post', '/chat/abort', A, { conversationId: 'new' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, aborted: id });
  });

  it('POST /chat/steer, with and without an interrupt: queued', async () => {
    const { id } = await startGeneration('own-steer', { preemptCapable: true });
    const plain = await call('post', '/chat/steer', A, { conversationId: id, text: 'one' });
    const interrupt = await call('post', '/chat/steer', A, {
      conversationId: id,
      text: 'two',
      preempt: true,
    });
    expect(plain.status).toBe(202);
    expect(interrupt.status).toBe(202);
    expect(interrupt.body.preempt).toBe(true);
    await expect(GenerationJobManager.steering.peek(id)).resolves.toHaveLength(2);
  });

  it("POST /chat/steer/deliver: past the owner check, to the delivery's own agent rule", async () => {
    const { id } = await startGeneration('own-deliver');
    const res = await call('post', '/chat/steer/deliver', A, {
      conversationId: id,
      clientSteerId: 'client-steer-own',
      text: 'own',
    });
    /** A delivery must name the run's agent; this run has none, so it stops there. */
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('POST /chat/steer/cancel: removed', async () => {
    const { id } = await startGeneration('own-cancel');
    const queued = await call('post', '/chat/steer', A, { conversationId: id, text: 'own' });
    const res = await call('post', '/chat/steer/cancel', A, {
      conversationId: id,
      steerId: queued.body.steerId,
    });
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(true);
    await expect(GenerationJobManager.steering.peek(id)).resolves.toEqual([]);
  });

  it('POST /chat/steer/arm: armed', async () => {
    const { id } = await startGeneration('own-arm', { preemptCapable: true });
    const queued = await call('post', '/chat/steer', A, { conversationId: id, text: 'own' });
    const res = await call('post', '/chat/steer/arm', A, {
      conversationId: id,
      steerId: queued.body.steerId,
    });
    expect(res.status).toBe(200);
    expect(res.body.armed).toBe(true);
  });
});

describe('a refused read is logged on the server', () => {
  it("names the generation and the caller, and nothing of A's run reaches the caller", async () => {
    const { id } = await startGeneration('logged');
    mockLogger.warn.mockClear();
    const res = await call('post', '/chat/abort', B, { conversationId: id });
    expect(res.status).toBe(404);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      `[getOwnedGeneration] Refused generation ${id} for user ${B.user}: not its owner`,
    );
  });
});
