/**
 * The model selector offers every agent the person can use. The removed marketplace
 * framed it as "my agents" (editable only) for anyone with marketplace access, which
 * admins have by default; without the marketplace that framing only hid shared agents.
 */
import { ModelSelectorProvider } from '../ModelSelectorContext';
import { renderWithQueryClient } from 'test/queryClient';

const mockUseEndpoints = jest.fn((_args: unknown) => ({
  mappedEndpoints: [],
  endpointRequiresUserKey: () => false,
}));
const mockAgents = [
  { id: 'agent_mine', name: 'Mine', isEditable: true },
  { id: 'agent_shared', name: 'Shared with me', isEditable: false },
];

jest.mock('~/hooks', () => ({
  useSelectorEffects: () => undefined,
  useKeyDialog: () => ({}),
  useEndpoints: (args: unknown) => mockUseEndpoints(args),
  useLocalize: () => (key: string) => key,
  /** An admin's level (EDIT): the case where the old selector kept editable agents only. */
  useAgentDefaultPermissionLevel: () => 2,
}));
jest.mock('~/Providers', () => ({
  useAgentsMapContext: () => undefined,
  useAssistantsMapContext: () => undefined,
  useLiveAnnouncer: () => ({ announcePolite: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: {} }),
  useListAgentsQuery: (
    _params: unknown,
    options?: { select?: (data: { data: typeof mockAgents }) => unknown },
  ) => {
    const data = { data: mockAgents };
    return { data: options?.select ? options.select(data) : data };
  },
}));
jest.mock('../ModelSelectorChatContext', () => ({
  useModelSelectorChatContext: () => ({
    endpoint: null,
    model: null,
    spec: null,
    agent_id: null,
    assistant_id: null,
    getConversation: () => null,
    newConversation: jest.fn(),
  }),
}));
jest.mock('~/hooks/Input/useSelectMention', () => () => ({
  onSelectEndpoint: jest.fn(),
  onSelectSpec: jest.fn(),
}));

describe('model selector agents', () => {
  it('offers agents shared with the person, not only the ones they can edit', () => {
    renderWithQueryClient(
      <ModelSelectorProvider startupConfig={undefined}>
        <div />
      </ModelSelectorProvider>,
    );
    const { agents } = mockUseEndpoints.mock.calls[0][0] as { agents: typeof mockAgents };
    expect(agents.map((agent) => agent.id)).toEqual(['agent_mine', 'agent_shared']);
  });
});
