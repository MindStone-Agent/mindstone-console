/**
 * The code-environment move with the real generation job manager and its in-memory stores: a
 * running generation of someone else's at the conversation id the caller owns reads exactly as no
 * generation (every header except `date`, and the body), and the caller's own still holds the
 * move. The config, the registry and the database are stubs.
 */
const express = require('express');
const request = require('supertest');

const mockReplaceDecision = jest.fn();

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  codeEnvironmentPairingLimiter: (_req, _res, next) => next(),
  codeEnvironmentStatusIpLimiter: (_req, _res, next) => next(),
  codeEnvironmentStatusLimiter: (_req, _res, next) => next(),
}));

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('~/server/middleware/roles/capabilities', () => ({
  requireCapability: () => (_req, _res, next) => next(),
}));

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => ({
    endpoints: {
      agents: {
        statefulCodeSessions: {
          environments: [
            {
              id: 'self-service',
              name: 'Self service',
              type: 'attached',
              baseURL: 'https://code.example.com/v1',
              owner: 'deployment',
            },
          ],
          conversationMoves: { enabled: true },
        },
      },
    },
  })),
  getCodeEnvironmentRegistry: () => ({
    register: jest.fn(),
    listAccessible: jest.fn(async () => []),
    listAccessibleConfigurations: jest.fn(async () => []),
    remove: jest.fn(),
  }),
}));

jest.mock('~/server/middleware', () => ({
  /** The signed-in user comes from the test's own headers. */
  requireJwtAuth: (req, _res, next) => {
    req.user = {
      id: req.get('x-test-user'),
      role: 'USER',
      ...(req.get('x-test-tenant') && { tenantId: req.get('x-test-tenant') }),
    };
    next();
  },
}));

jest.mock('~/models', () => ({
  /** Every caller owns a conversation at this id: the move's answer depends only on the job. */
  getConvo: jest.fn(async (user, conversationId) => ({
    user,
    conversationId,
    codeEnvironmentMode: 'attached',
    codeWorkspaces: [{ environmentId: 'self-service', workspaceId: 'project-a' }],
  })),
  replaceConvoCodeEnvironmentDecision: (...args) => mockReplaceDecision(...args),
  isAgentTriggerPrincipalActive: jest.fn(async () => true),
}));

const router = require('../code-environments');

const CONVO = 'conversation-x';
const B = { user: 'user-b', tenant: 'tenant-a' };

function app() {
  const server = express();
  server.use(express.json());
  server.use('/api/code-environments', router);
  return server;
}

function move(who, body = { from: [], to: [] }) {
  let req = request(app())
    .patch(`/api/code-environments/conversations/${CONVO}/decision`)
    .set('x-test-user', who.user);
  if (who.tenant) {
    req = req.set('x-test-tenant', who.tenant);
  }
  return req.send(body);
}

const { tenantStorage } = require('@librechat/data-schemas');
const {
  GenerationJobManager,
  InMemoryJobStore,
  InMemoryEventTransport,
} = require('@librechat/api');

/** Everything a caller learns from an answer, except the clock. */
const fullAnswer = (response) => {
  const headers = { ...response.headers };
  delete headers.date;
  return { status: response.status, headers, body: response.text };
};

describe('the code-environment move with the real job manager', () => {
  beforeAll(() => {
    GenerationJobManager.configure({
      jobStore: new InMemoryJobStore(),
      eventTransport: new InMemoryEventTransport(),
      isRedis: false,
      cleanupOnComplete: false,
    });
    GenerationJobManager.initialize();
  });

  afterAll(async () => {
    await GenerationJobManager.destroy();
  });

  beforeEach(() => {
    mockReplaceDecision.mockReset();
  });

  it.each([
    ['another user, same tenant', { user: 'user-a', tenant: 'tenant-a' }],
    ["the caller's own id in another tenant", { user: 'user-b', tenant: 'tenant-b' }],
    ['another user, no tenant', { user: 'user-a', tenant: undefined }],
  ])(
    'a running generation of %s at the id answers exactly as no generation',
    async (_case, owner) => {
      const missing = fullAnswer(await move(B));
      const job = await tenantStorage.run({ tenantId: owner.tenant }, async () =>
        GenerationJobManager.createJob(CONVO, owner.user, CONVO),
      );
      try {
        expect((await GenerationJobManager.getJob(CONVO)).status).toBe('running');

        const other = fullAnswer(await move(B));

        expect(other).toEqual(missing);
        expect(mockReplaceDecision).not.toHaveBeenCalled();
        expect((await GenerationJobManager.getJob(CONVO)).status).toBe('running');
      } finally {
        await GenerationJobManager.getJobStore().deleteJob(CONVO, job.createdAt);
      }
    },
  );

  it("the caller's own running generation still holds the move", async () => {
    const job = await tenantStorage.run({ tenantId: B.tenant }, async () =>
      GenerationJobManager.createJob(CONVO, B.user, CONVO),
    );
    try {
      const res = await move(B);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(
        'Wait for the current response to finish before moving this conversation',
      );
    } finally {
      await GenerationJobManager.getJobStore().deleteJob(CONVO, job.createdAt);
    }
  });
});
