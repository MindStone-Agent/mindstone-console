/**
 * The conversation list names a MindStone conversation's agent (MindStone-Agent #417): its icon
 * carries the agent's own name as its tooltip, from the names the model menu
 * already reads, as a plain attribute value, and follows a rename.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TConversation } from 'librechat-data-provider';
import ConversationEndpointIcon from '../ConversationEndpointIcon';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, request: { ...actual.request, get: (...a: unknown[]) => mockGet(...a) } };
});
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({
    data: { MindStone: { type: 'custom', order: 0 }, openAI: { order: 1 } },
  }),
}));
jest.mock('~/Providers', () => ({
  useAgentsMapContext: () => undefined,
  useAssistantsMapContext: () => undefined,
}));

/** A custom endpoint's value is its configured name, not an EModelEndpoint member. */
const conversation = {
  conversationId: 'c1',
  endpoint: 'MindStone' as TConversation['endpoint'],
  endpointType: 'custom',
  model: 'mindstone/default',
  title: 'Pump maintenance',
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
} as TConversation;

function renderIcon(names: Record<string, string> | undefined, convo = conversation) {
  mockGet.mockResolvedValue(names ? { names } : {});
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationEndpointIcon conversation={convo} />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

const icon = () => screen.getByTestId('convo-icon');

/** A User's names answer that carries the rule for who answered (#250). */
const USER_NAMES = { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' };
/**
 * What the names route sends a User (console #250): their own agents' names, and `answeredBy` over their own list,
 * which the chat no longer reads (console #263).
 */
const USER_ANSWERED_BY = {
  otherwise: 'mindstone/default',
  listed: ['mindstone/default', 'mindstone/analyst'],
};
/** Lets the names answer land, so a label that would change on it has changed. */
const namesSettled = async () => {
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 50));
};

beforeEach(() => mockGet.mockReset());

describe('the conversation list icon for a MindStone conversation', () => {
  it("never names default in the tooltip for an agent the names don't hold (console #263)", async () => {
    mockGet.mockResolvedValueOnce({ names: USER_NAMES, answeredBy: USER_ANSWERED_BY });
    renderIcon(USER_NAMES, { ...conversation, model: 'mindstone/ops' });
    await namesSettled();
    expect(icon()).not.toHaveAttribute('title', 'Juniper');
  });

  it('names the agent in its tooltip, not MindStone', async () => {
    renderIcon({ 'mindstone/default': 'Juniper' });
    await waitFor(() => expect(icon()).toHaveAttribute('title', 'Juniper'));
  });

  it("reads MindStone while the agent is on setup's placeholder", async () => {
    renderIcon({ 'mindstone/default': 'MindStone' });
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    await waitFor(() => expect(icon()).toHaveAttribute('title', 'MindStone'));
  });

  it('keeps a name with markup as the attribute text, making no element from it', async () => {
    const hostile = '"><img src=x onerror=alert(1)>';
    const { container } = renderIcon({ 'mindstone/default': hostile });
    await waitFor(() => expect(icon()).toHaveAttribute('title', hostile));
    expect(container.querySelector('[onerror]')).toBeNull();
    expect(container.querySelectorAll('img[src="x"]')).toHaveLength(0);
  });

  it('takes bidi overrides and zero-width characters out of the tooltip', async () => {
    renderIcon({ 'mindstone/default': '\u202EJu\u200Dni\u200Bper\u202C' });
    await waitFor(() => expect(icon()).toHaveAttribute('title', 'Juniper'));
  });

  it('gives an overlong name whole in the tooltip, where it is not laid out', async () => {
    const long = 'N'.repeat(80);
    renderIcon({ 'mindstone/default': long });
    await waitFor(() => expect(icon()).toHaveAttribute('title', long));
  });

  it('follows a rename when the names are read again', async () => {
    const { client } = renderIcon({ 'mindstone/default': 'Juniper' });
    await waitFor(() => expect(icon()).toHaveAttribute('title', 'Juniper'));
    mockGet.mockResolvedValue({ names: { 'mindstone/default': 'Sage' } });
    await act(async () => {
      await client.refetchQueries(['mindstoneModelNames']);
    });
    await waitFor(() => expect(icon()).toHaveAttribute('title', 'Sage'));
  });

  it('asks for no names for another endpoint', async () => {
    renderIcon({ 'mindstone/default': 'Juniper' }, {
      ...conversation,
      endpoint: 'openAI',
      endpointType: undefined,
      model: 'gpt-x',
    } as TConversation);
    await act(async () => undefined);
    expect(mockGet).not.toHaveBeenCalled();
    expect(icon().getAttribute('title')).not.toBe('Juniper');
  });
});
