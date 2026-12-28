/**
 * `PATCH /api/code-environments/conversations/:conversationId/decision` names a generation by its
 * conversation id: a move is held while that generation is still running. Only the caller's own
 * generation holds it; someone else's generation at that id reads exactly as none. Runs the real
 * code-environments router and handler; the job manager, the config, the registry and the
 * database are stubs.
 */
const express = require('express');
const request = require('supertest');

const mockGetJob = jest.fn();
const mockReplaceDecision = jest.fn();

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  GenerationJobManager: {
    getJob: (...args) => mockGetJob(...args),
    getCleanupBlockingJobIdsForConversations: jest.fn(async () => []),
  },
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

const answerOf = (response) => ({
  status: response.status,
  contentType: response.headers['content-type'] ?? null,
  body: response.text,
});

describe("the code-environment move: only the caller's own generation holds it", () => {
  beforeEach(() => {
    mockGetJob.mockReset();
    mockReplaceDecision.mockReset();
  });

  it.each([
    ['another user', { userId: 'user-a', tenantId: 'tenant-a' }],
    ["the caller's own id in another tenant", { userId: 'user-b', tenantId: 'tenant-b' }],
  ])(
    'a running generation of %s at the id answers exactly as no generation',
    async (_case, owner) => {
      mockGetJob.mockResolvedValue({ status: 'running', metadata: owner });
      const other = answerOf(await move(B));
      mockGetJob.mockResolvedValue(null);
      const missing = answerOf(await move(B));

      expect(other).toEqual(missing);
      /** Past the generation check, to the move's own answer for this body. */
      expect(JSON.parse(other.body).code).toBe('code_workspace_unavailable');
      expect(other.body).not.toContain('Wait for the current response');
    },
  );

  it("the caller's own running generation still holds the move", async () => {
    mockGetJob.mockResolvedValue({
      status: 'running',
      metadata: { userId: B.user, tenantId: B.tenant },
    });

    const res = await move(B);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe(
      'Wait for the current response to finish before moving this conversation',
    );
    expect(mockReplaceDecision).not.toHaveBeenCalled();
  });
});
