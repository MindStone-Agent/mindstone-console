import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  QueryKeys,
  dataService,
  Permissions,
  EModelEndpoint,
  PermissionTypes,
} from 'librechat-data-provider';
import { AuthContext } from '~/hooks/AuthContext';
import useAgentsMap from '../useAgentsMap';

/** `dataService` methods are non-configurable, so the HTTP boundary is mocked
 *  at the module seam; everything else stays the real library. */
jest.mock('librechat-data-provider', () => {
  const actual =
    jest.requireActual<typeof import('librechat-data-provider')>('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      listAgents: jest.fn(),
    },
  };
});

/**
 * Root feeds this map straight into `AgentsMapContext.Provider`, so its
 * referential stability decides whether every consumer — message rows,
 * conversation icons, subagent cards — re-renders on unrelated Root renders
 * (e.g. the mobile drawer toggle). Real react-query; only HTTP is stubbed.
 */
describe('useAgentsMap', () => {
  const setup = () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData([QueryKeys.endpoints], {
      [EModelEndpoint.agents]: {},
    });
    (dataService.listAgents as jest.Mock).mockResolvedValue({
      object: 'list',
      data: [{ id: 'agent_1', name: 'Agent One' }],
      first_id: 'agent_1',
      last_id: 'agent_1',
      has_more: false,
      after: null,
    });
    /** The list is only requested for a person whose role may use agents. */
    const auth = {
      isAuthenticated: true,
      user: { role: 'USER' },
      roles: { USER: { permissions: { [PermissionTypes.AGENTS]: { [Permissions.USE]: true } } } },
    } as unknown as React.ContextType<typeof AuthContext>;
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AuthContext.Provider value={auth}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </AuthContext.Provider>
    );
    return renderHook(() => useAgentsMap({ isAuthenticated: true }), { wrapper });
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('keeps the agents map referentially stable across unrelated re-renders', async () => {
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current?.agent_1).toBeDefined());

    const first = result.current;
    rerender();

    expect(result.current).toBe(first);
  });
});
