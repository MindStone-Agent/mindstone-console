/**
 * A MindStone chat whose agent left the model list (console #263): the chat, or a link, keeps the
 * agent's `mindstone/<id>` so the gateway answers it, instead of moving to the list's first model.
 */
import { EModelEndpoint } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';
import { getLocalStorageItems } from '../localStorage';
import buildDefaultConvo from '../buildDefaultConvo';

jest.mock('../localStorage', () => ({
  getLocalStorageItems: jest.fn(() => ({
    lastSelectedModel: {},
    lastSelectedTools: [],
    lastConversationSetup: {},
  })),
}));

const MINDSTONE = 'MindStone' as EModelEndpoint;
/** The list after Scout was removed: the default agent is not first, so a fallback shows as Aria. */
const LISTED = ['mindstone/aria', 'mindstone/default'];

const chat = (model: string, endpoint: string = 'MindStone'): TConversation =>
  ({
    conversationId: 'c-263',
    title: 'Scout chat',
    createdAt: '2026-12-22T00:00:00Z',
    updatedAt: '2026-12-22T00:00:00Z',
    endpoint: endpoint as EModelEndpoint,
    endpointType: EModelEndpoint.custom,
    model,
  }) as TConversation;

const build = (
  setup: TConversation | null,
  endpoint: EModelEndpoint = MINDSTONE,
  models = LISTED,
) =>
  buildDefaultConvo({
    models,
    conversation: chat('', endpoint),
    endpoint,
    lastConversationSetup: setup,
  });

describe('buildDefaultConvo: a MindStone chat names its own agent (console #263)', () => {
  it("a chat's own removed agent is kept, not the list's first model", () => {
    expect(build(chat('mindstone/scout')).model).toBe('mindstone/scout');
  });

  it("a User agent's ua- id is kept the same way", () => {
    expect(build(chat('mindstone/ua-abc123def456')).model).toBe('mindstone/ua-abc123def456');
  });

  it('a listed agent is still kept (control)', () => {
    expect(build(chat('mindstone/default')).model).toBe('mindstone/default');
  });

  it("the gateway's title and summary models are not kept: the list's first model", () => {
    expect(build(chat('mindstone/title')).model).toBe('mindstone/aria');
    expect(build(chat('mindstone/summary')).model).toBe('mindstone/aria');
  });

  it("another endpoint's unlisted model still falls back to its first model", () => {
    const other = 'OpenRouter' as EModelEndpoint;
    expect(build(chat('mindstone/scout', 'OpenRouter'), other, ['x/one', 'x/two']).model).toBe(
      'x/one',
    );
  });

  it('a model remembered from an earlier chat is not kept: a new chat takes the first model', () => {
    (getLocalStorageItems as jest.Mock).mockReturnValueOnce({
      lastSelectedModel: { MindStone: 'mindstone/scout' },
      lastSelectedTools: [],
      lastConversationSetup: {},
    });
    expect(build(null).model).toBe('mindstone/aria');
  });
});
