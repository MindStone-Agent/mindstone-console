/**
 * A MindStone reply found by search is headed by its agent's own name, as in
 * the chat (MindStone-Agent #417): text, capped, and its mindstone/<id> is not revealed on
 * hover as if it were a model.
 */
import React from 'react';
import { RecoilRoot } from 'recoil';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TMessage } from 'librechat-data-provider';
import SearchMessage from '../SearchMessage';

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, request: { ...actual.request, get: (...a: unknown[]) => mockGet(...a) } };
});
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: undefined }),
}));
jest.mock('../Content/SearchContent', () => ({
  __esModule: true,
  default: () => <div data-testid="search-content" />,
  rendersMarkdownLite: () => false,
}));
jest.mock('~/components/Chat/Messages/MinimalHoverButtons', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../SearchButtons', () => ({ __esModule: true, default: () => null }));
jest.mock('~/components/Chat/Messages/MessageIcon', () => ({
  __esModule: true,
  default: () => <span data-testid="message-icon" />,
}));

const reply = {
  messageId: 'reply-1',
  conversationId: 'c1',
  endpoint: 'MindStone',
  model: 'mindstone/default',
  sender: 'MindStone',
  text: 'Hello.',
  isCreatedByUser: false,
} as TMessage;

function renderSearchReply(names: Record<string, string> | undefined, message = reply) {
  mockGet.mockResolvedValue(names ? { names } : {});
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return render(
    <QueryClientProvider client={client}>
      <RecoilRoot>
        <SearchMessage message={message} />
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

const label = () => screen.getByTestId('message-sender-label');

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

describe('a MindStone reply in search results', () => {
  it("a reply on an agent the names don't hold reads as the sender, never default's name (console #263)", async () => {
    mockGet.mockResolvedValueOnce({ names: USER_NAMES, answeredBy: USER_ANSWERED_BY });
    renderSearchReply(USER_NAMES, { ...reply, model: 'mindstone/ops' } as TMessage);
    await namesSettled();
    expect(label().textContent).toBe('MindStone');
    expect(screen.queryByText(/ops/)).toBeNull();
  });

  it("is headed by the agent's own name, with no model revealed on hover", async () => {
    renderSearchReply({ 'mindstone/default': 'Juniper' });
    await waitFor(() => expect(label().textContent).toBe('Juniper'));
    expect(screen.queryByText('mindstone/default')).toBeNull();
  });

  it('reads MindStone, the sender, while the name is unknown', async () => {
    renderSearchReply(undefined);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(label().textContent).toBe('MindStone');
  });

  it('renders HTML in a name as text, capped, with the whole name in its tooltip', async () => {
    const hostile = `<img src=x onerror=alert(1)>${'z'.repeat(40)}`;
    const { container } = renderSearchReply({ 'mindstone/default': hostile });
    await waitFor(() => expect(label().textContent?.startsWith('<img src=x')).toBe(true));
    expect(container.querySelector('img')).toBeNull();
    expect(Array.from(label().textContent ?? '')).toHaveLength(40);
    expect(screen.getByTitle(hostile)).toBeInTheDocument();
  });
});
