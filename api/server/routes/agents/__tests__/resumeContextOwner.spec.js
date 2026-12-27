/**
 * Resume restores a paused generation's settings onto the request only from the caller's own
 * generation (the same user, in the same tenant). Someone else's paused generation reads as no
 * generation, so every later check on the resume route (agent access, conversation access, the
 * resume itself) answers exactly as it would for a missing one, with nothing of that generation
 * in it. Runs the real chat router and its real access checks; the job store read, the database,
 * the permission lookup and the resume controller (as its own missing-id answer) are stubs.
 */
const express = require('express');
const request = require('supertest');

const mockGetJob = jest.fn();
const mockSearchConversation = jest.fn();
const mockGetAgent = jest.fn();
const mockCheckPermission = jest.fn();
const mockResume = jest.fn();

jest.mock('@librechat/api', () => {
  const actual = jest.requireActual('@librechat/api');
  return {
    ...actual,
    createMessageFilterPii: () => (_req, _res, next) => next(),
    generateCheckAccess: () => (_req, _res, next) => next(),
    GenerationJobManager: { getJob: (...a) => mockGetJob(...a) },
  };
});

jest.mock('~/models', () => ({
  searchConversation: (...a) => mockSearchConversation(...a),
  saveMessage: jest.fn(),
  getMessages: jest.fn().mockResolvedValue([]),
  getConvo: jest.fn().mockResolvedValue(null),
  getFiles: jest.fn(),
  getRoleByName: jest.fn().mockResolvedValue(null),
  getAgent: (...a) => mockGetAgent(...a),
}));
jest.mock('~/cache', () => ({ getLogStores: () => null, logViolation: jest.fn() }));
jest.mock('~/server/services/PermissionService', () => ({
  checkPermission: (...a) => mockCheckPermission(...a),
}));

jest.mock('~/server/middleware', () => ({
  moderateText: (_req, _res, next) => next(),
  validateConvoAccess: jest.requireActual('~/server/middleware/validate/convoAccess'),
  buildEndpointOption: (_req, _res, next) => next(),
  canAccessAgentFromBody: jest.requireActual(
    '~/server/middleware/accessResources/canAccessAgentFromBody',
  ).canAccessAgentFromBody,
}));
jest.mock('~/server/middleware/validate/subagentThreadTurn', () => (_req, _res, next) => next());
jest.mock('~/server/services/Endpoints/agents', () => ({ initializeClient: jest.fn() }));
jest.mock('~/server/controllers/agents/request', () => jest.fn());
jest.mock(
  '~/server/controllers/agents/resume',
  () =>
    (...a) =>
      mockResume(...a),
);
jest.mock('~/server/services/Endpoints/agents/title', () => jest.fn());

const CONVO = '11111111-1111-4111-8111-111111111111';

function app(user = { id: 'user-b', role: 'USER' }) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    req.user = user;
    req.config = {};
    next();
  });
  a.use('/api/agents/chat', require('../chat'));
  return a;
}

const bBody = { conversationId: CONVO, endpoint: 'agents', agent_id: 'agent_b', text: 'x' };

describe("resume context comes only from the caller's own paused generation", () => {
  beforeEach(() => {
    mockResume.mockImplementation((req, res) =>
      res.status(404).json({ error: 'No paused generation for this conversation' }),
    );
    mockGetAgent.mockImplementation(async ({ id }) =>
      id === 'agent_b' || id === 'agent_a_private' ? { _id: `oid_${id}`, id, author: id } : null,
    );
    mockCheckPermission.mockImplementation(async ({ resourceId }) => resourceId === 'oid_agent_b');
  });

  async function send(reqBody, user) {
    const res = await request(app(user)).post('/api/agents/chat/resume').send(reqBody);
    const body = res.text.replace(
      /"messageId":"[0-9a-f-]{36}"|"parentMessageId":"[0-9a-f-]{36}"/g,
      (m) => m.replace(/"[0-9a-f-]{36}"/, '"<id>"'),
    );
    return { status: res.status, ct: res.headers['content-type'], body };
  }

  it('A conversation exists: no job vs A paused job with an ephemeral custom label', async () => {
    mockSearchConversation.mockResolvedValue({ conversationId: CONVO, user: 'user-a' });
    mockGetJob.mockResolvedValue(undefined);
    const missing = await send(bBody);
    mockGetJob.mockResolvedValue({
      createdAt: 1,
      status: 'requires_action',
      metadata: {
        userId: 'user-a',
        pendingAction: {
          resumeContext: { endpoint: 'custom', model: 'm', modelLabel: 'A-PRIVATE-LABEL' },
        },
      },
    });
    const someoneElses = await send(bBody);
    expect(someoneElses.body).not.toContain('A-PRIVATE-LABEL');
    expect(someoneElses).toEqual(missing);
  });

  it('A conversation exists: no job vs A paused job on a private agent', async () => {
    mockSearchConversation.mockResolvedValue({ conversationId: CONVO, user: 'user-a' });
    mockGetJob.mockResolvedValue(undefined);
    const missing = await send(bBody);
    mockGetJob.mockResolvedValue({
      createdAt: 1,
      status: 'requires_action',
      metadata: {
        userId: 'user-a',
        pendingAction: { resumeContext: { endpoint: 'agents', agent_id: 'agent_a_private' } },
      },
    });
    const someoneElses = await send(bBody);
    expect(someoneElses).toEqual(missing);
    expect(someoneElses.body).not.toContain('agent_a_private');
  });

  it('No conversation row (job only): no job vs A paused job on a private agent', async () => {
    mockSearchConversation.mockResolvedValue(null);
    mockGetJob.mockResolvedValue(undefined);
    const missing = await send(bBody);
    mockGetJob.mockResolvedValue({
      createdAt: 1,
      status: 'requires_action',
      metadata: {
        userId: 'user-a',
        pendingAction: { resumeContext: { endpoint: 'agents', agent_id: 'agent_a_private' } },
      },
    });
    const someoneElses = await send(bBody);
    expect(someoneElses).toEqual(missing);
  });

  it('same user id in another tenant: answered as no job', async () => {
    mockSearchConversation.mockResolvedValue(null);
    const user = { id: 'user-b', role: 'USER', tenantId: 't-b' };
    mockGetJob.mockResolvedValue(undefined);
    const missing = await send(bBody, user);
    mockGetJob.mockResolvedValue({
      createdAt: 1,
      status: 'requires_action',
      metadata: {
        userId: 'user-b',
        tenantId: 't-a',
        pendingAction: { resumeContext: { endpoint: 'agents', agent_id: 'agent_a_private' } },
      },
    });
    expect(await send(bBody, user)).toEqual(missing);
  });

  it("the owner's own paused job still restores its context", async () => {
    mockSearchConversation.mockResolvedValue(null);
    mockGetJob.mockResolvedValue({
      createdAt: 1,
      status: 'requires_action',
      metadata: {
        userId: 'user-b',
        pendingAction: { resumeContext: { endpoint: 'custom', modelLabel: 'OWN-LABEL' } },
      },
    });
    await send({ conversationId: CONVO, endpoint: 'agents', agent_id: 'agent_b' });
    const reqSeen = mockResume.mock.calls.at(-1)[0];
    expect(reqSeen.body).toMatchObject({ endpoint: 'custom', modelLabel: 'OWN-LABEL' });
    expect(reqSeen.body.agent_id).toBeUndefined();
  });
});
