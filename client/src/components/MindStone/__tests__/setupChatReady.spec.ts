/**
 * `setupChatReady` reads the query cache: a chat is ready for setup's first hello only when every list the chat
 * route waits for is loaded. Each row leaves one of them out.
 */
import { QueryClient } from '@tanstack/react-query';
import { PermissionBits, QueryKeys, SystemRoles } from 'librechat-data-provider';
import { setupChatReady } from '../setupChatReady';
import { startupConfigKey } from '~/data-provider';

/** Whether the default model spec needs the agent list, as each row sets it. */
let mockAwaitsAgents = false;
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils'),
  defaultSpecAwaitsAgents: () => mockAwaitsAgents,
}));

const AGENTS_KEY = [QueryKeys.agents, { requiredPermission: PermissionBits.VIEW }];

/** A query cache holding every list, less the ones named in `without`. */
function cacheWithout(...without: string[]) {
  const queryClient = new QueryClient();
  const put = (name: string, key: readonly unknown[], data: unknown) => {
    if (!without.includes(name)) queryClient.setQueryData(key, data);
  };
  put('startupConfig', startupConfigKey(true), { interface: {} });
  put('endpoints', [QueryKeys.endpoints], { MindStone: {} });
  put('models', [QueryKeys.models], { MindStone: ['mindstone/default'] });
  put('role', [QueryKeys.roles, SystemRoles.USER], { name: SystemRoles.USER });
  put('agents', AGENTS_KEY, { data: [] });
  return queryClient;
}

beforeEach(() => {
  mockAwaitsAgents = false;
});

describe('setupChatReady: every list the chat route waits for is loaded', () => {
  it('is ready when the startup config, endpoints, models and role are loaded', () => {
    expect(setupChatReady(cacheWithout('agents'))).toBe(true);
  });

  it.each(['startupConfig', 'endpoints', 'models', 'role'])('is not ready without %s', (name) => {
    expect(setupChatReady(cacheWithout(name))).toBe(false);
  });

  it("is not ready while the models are still the query's placeholder (initial)", () => {
    const queryClient = cacheWithout();
    queryClient.setQueryData([QueryKeys.models], { initial: [], MindStone: ['mindstone/default'] });
    expect(setupChatReady(queryClient)).toBe(false);
  });

  it('is not ready without the agent list when the default model spec needs it, and ready with it', () => {
    mockAwaitsAgents = true;
    expect(setupChatReady(cacheWithout('agents'))).toBe(false);
    expect(setupChatReady(cacheWithout())).toBe(true);
  });
});
