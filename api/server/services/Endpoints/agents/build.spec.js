const mockLoadAgent = jest.fn();

jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));
jest.mock('@librechat/api', () => ({
  loadAgent: (...args) => mockLoadAgent(...args),
}));
jest.mock('~/server/services/Config', () => ({ getMCPServerTools: jest.fn() }));
jest.mock('~/server/services/MCP', () => ({ getAccessibleMCPServers: jest.fn() }));
jest.mock('~/models', () => ({ getAgent: jest.fn() }));

const { Constants, EModelEndpoint } = require('librechat-data-provider');
const { buildOptions } = require('./build');

describe('agents buildOptions: a request sets no run instructions', () => {
  beforeEach(() => {
    mockLoadAgent.mockReset().mockResolvedValue({ id: 'agent' });
  });

  it.each([
    ['the agents endpoint', EModelEndpoint.agents, 'agent_from_request'],
    ['the agents endpoint with an ephemeral agent', EModelEndpoint.agents, undefined],
    ['a custom endpoint', 'MindStone', undefined],
  ])(
    "leaves a request's instructions out of the model parameters on %s",
    async (_name, endpoint, agent_id) => {
      const options = buildOptions({ body: {} }, endpoint, {
        endpoint,
        agent_id,
        model: 'mock-model-a',
        temperature: 0.5,
        instructions: 'REQUEST-INSTRUCTIONS',
      });

      expect(mockLoadAgent).toHaveBeenCalledTimes(1);
      const [{ model_parameters: agentParameters, agent_id: loadedId }] =
        mockLoadAgent.mock.calls[0];
      expect(loadedId).toBe(
        endpoint === EModelEndpoint.agents ? agent_id : Constants.EPHEMERAL_AGENT_ID,
      );
      expect('instructions' in agentParameters).toBe(false);
      expect('instructions' in options.model_parameters).toBe(false);
      expect(JSON.stringify([agentParameters, options.model_parameters])).not.toContain(
        'REQUEST-INSTRUCTIONS',
      );
      expect(agentParameters).toEqual(
        expect.objectContaining({ model: 'mock-model-a', temperature: 0.5 }),
      );
      expect(options.model_parameters).toEqual(
        expect.objectContaining({ model: 'mock-model-a', temperature: 0.5 }),
      );
      await options.agent;
    },
  );
});
