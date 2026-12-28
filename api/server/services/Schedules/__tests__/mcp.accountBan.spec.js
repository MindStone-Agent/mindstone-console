/**
 * The schedules' MCP preflight and the owner's ban (console #333). The preflight is the one entry
 * shared by a schedule's create or edit and by each run, and the only place a stored MCP token is
 * refreshed outside a request: a banned owner reads as missing, so no MCP connection is made (a
 * connection is where a stored token is refreshed and an on-behalf-of token is exchanged). An
 * ordinary owner's agent is connected.
 *
 * Runs the real `createMCPPreflight` wiring from `Schedules/mcp.js`, with the real owner lookup,
 * ban read and ban store on an in-memory MongoDB. The agent graph, role, models and server
 * configs are stand-ins for an agent with one MCP tool, and the MCP manager's connect is a stub
 * that records its calls.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ViolationTypes } = require('librechat-data-provider');

const mockConnect = jest.fn(async () => ({
  fetchToolsSnapshot: async () => ({
    tools: [{ name: 'search', inputSchema: { type: 'object' } }],
    complete: true,
  }),
}));

jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  getRoleByName: jest.fn(async () => ({ permissions: { MCP_SERVERS: { USE: true } } })),
  resolveAgentGraphAccess: jest.fn(async () => ({})),
  getAgentGraphNodes: jest.fn(async (ids) =>
    ids.map((id) => ({ id, provider: 'openAI', model: 'gpt-test', tools: ['search_mcp_docs'] })),
  ),
  findPluginAuthsByKeys: jest.fn(async () => []),
}));

jest.mock('~/config', () => ({
  getMCPManager: jest.fn(() => ({ getConnection: mockConnect })),
  getMCPServersRegistry: jest.fn(() => ({
    ensureConfigServers: jest.fn(async () => ({})),
    getAllServerConfigs: jest.fn(async () => ({
      docs: { type: 'streamable-http', url: 'https://mcp.example.test/mcp' },
    })),
  })),
  getFlowStateManager: jest.fn(() => ({})),
}));

jest.mock('~/server/services/Config/app', () => ({
  getAppConfig: jest.fn(async () => ({
    endpoints: { agents: { capabilities: ['tools'] } },
  })),
}));

jest.mock('~/server/controllers/ModelController', () => ({
  getModelsConfig: jest.fn(async () => ({ openAI: ['gpt-test'] })),
}));

const { ScheduleMCPError } = require('@librechat/api');
const { getLogStores } = require('~/cache');
const { User } = require('~/db/models');
const { createMCPPreflight } = require('~/server/services/Schedules/mcp');

let mongoServer;

const ban = (userId) =>
  getLogStores(ViolationTypes.BAN).set(String(userId), {
    type: 'concurrent',
    violation_count: 20,
    duration: 60 * 60 * 1000,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

const owner = async (email) => {
  const user = await User.create({
    email,
    name: email,
    username: email.split('@')[0],
    provider: 'local',
    emailVerified: true,
    role: 'USER',
  });
  return { id: user._id.toString(), role: 'USER' };
};

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  process.env.BAN_VIOLATIONS = 'true';
  mockConnect.mockClear();
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  await Promise.all(names.map((name) => mongoose.connection.db.collection(name).deleteMany({})));
});

describe('the schedules MCP preflight (console #333)', () => {
  it("SP0: an ordinary owner's agent with an MCP tool is connected", async () => {
    const principal = await owner('sched-ok@example.com');
    const outcomes = await createMCPPreflight()('agent', principal, { concurrency: 1 });
    expect(outcomes).toEqual([{ server: 'docs', status: 'ready' }]);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(mockConnect.mock.calls[0][0].user.id).toBe(principal.id);
  });

  it('SP1: a banned owner reads as missing: the preflight stops before any connection', async () => {
    const principal = await owner('sched-banned@example.com');
    await ban(principal.id);
    const refused = await createMCPPreflight()('agent', principal, { concurrency: 1 }).catch(
      (error) => error,
    );
    expect(refused).toBeInstanceOf(ScheduleMCPError);
    expect(refused.outcomes).toEqual([]);
    expect(refused.code).toBe('mcp_unavailable');
    expect(mockConnect).not.toHaveBeenCalled();

    /** The same answer the preflight gives an owner it can't find. */
    const ghost = { id: new mongoose.Types.ObjectId().toString(), role: 'USER' };
    const unknown = await createMCPPreflight()('agent', ghost, { concurrency: 1 }).catch(
      (error) => error,
    );
    expect(unknown).toBeInstanceOf(ScheduleMCPError);
    expect({ message: refused.message, outcomes: refused.outcomes }).toEqual({
      message: unknown.message,
      outcomes: unknown.outcomes,
    });
  });

  it("SP-SD: the owner's ban can't be read from the store: the preflight stops before any connection (console #378)", async () => {
    const { breakBanStore, mendBanStore, storeDetailsLogged } = require('~/test/banStoreDown');
    const { logger } = require('@librechat/data-schemas');
    const principal = await owner('sched-down@example.com');
    breakBanStore();
    const refused = await createMCPPreflight()('agent', principal, { concurrency: 1 }).then(
      (outcomes) => ({ outcomes }),
      (error) => error,
    );
    mendBanStore();
    /** The error leaves the ban store with the store error's kind only. */
    expect(refused.name).toBe('BanStoreError');
    expect(refused.errorType).toBe('MongoNetworkError');
    expect(mockConnect).not.toHaveBeenCalled();
    expect(storeDetailsLogged(logger)).toEqual([]);
  });
});
