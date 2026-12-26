/**
 * Guided setup after the persona (MindStone-Agent #102): memory is required
 * and passes a live embed check first, a connector is optional, what the
 * agent should know is sent once, and "Start a chat" sends the first hello.
 * The settings page links straight to a step with ?step=.
 */
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MindStoneOnboardingView from '../OnboardingView';
import english from '~/locales/en/translation.json';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();

jest.mock('librechat-data-provider', () => ({
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
  },
}));
const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key} ${Object.values(values).join(' ')}` : key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));
/** The chat's lists, as setup's Start a chat waits for them: ready at once here. */
const mockWaitForSetupChat = jest.fn(() => Promise.resolve());
jest.mock('../setupChatReady', () => ({
  useSetupChatLists: () => undefined,
  waitForSetupChat: () => mockWaitForSetupChat(),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
}));

const BASE = '/api/mindstone/admin';
const DONE = { done: true, detail: 'done' };
const NOT_DONE = { done: false, detail: 'not done' };
const CHECK_OK = { ok: true, providerId: 'ollama', model: 'nomic-embed-text', dimensions: 768 };
/** The gateway's 409 (name_folded) when storing a secret whose name another stored secret's name folds onto. */
const nameFolded = (name: string) =>
  `another stored secret's name differs from ${name} only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one`;

let steps: Record<string, { done: boolean; detail: string; skipped?: boolean }>;
let advancedSettings: boolean;
let onboarded: boolean;
let statusFails: boolean;

function ChatProbe() {
  const location = useLocation();
  return (
    <>
      <p data-testid="chat-page">{location.search}</p>
      <p data-testid="chat-state">{JSON.stringify(location.state ?? null)}</p>
    </>
  );
}

function renderAt(step?: string) {
  const entry = step ? `/mindstone/onboarding?step=${step}` : '/mindstone/onboarding';
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/mindstone/onboarding" element={<MindStoneOnboardingView />} />
        <Route path="/c/new" element={<ChatProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** Calls to one endpoint, by path. */
function postsTo(path: string) {
  return mockPost.mock.calls.filter(([url]) => url === `${BASE}/${path}`);
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPatch.mockReset();
  steps = { provider: DONE, persona: DONE, memory: NOT_DONE, connectors: NOT_DONE };
  advancedSettings = true;
  onboarded = true;
  statusFails = false;
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${BASE}/status` && statusFails) {
      throw { response: { status: 502, data: { ok: false, error: "the gateway didn't answer" } } };
    }
    if (url === `${BASE}/status`) return { ok: true, onboarded, profiles: [], steps };
    if (url === `${BASE}/permissions`) return { permissions: { advancedSettings } };
    if (url === `${BASE}/models`) return { presets: [], providers: [], models: [] };
    if (url === `${BASE}/config`) return { config: {}, etag: '"e1"' };
    throw new Error(`unexpected GET ${url}`);
  });
  mockPatch.mockResolvedValue({ ok: true, changed: ['x'], restartRequired: false });
});

describe('memory step', () => {
  it('keeps Save and continue off until a check of exactly this spec passes', async () => {
    mockPost.mockImplementation(async (url: string, body: { embeddingProvider: string }) =>
      body.embeddingProvider === 'ollama:mxbai-embed-large'
        ? { ok: false, error: 'the embedder answered 500' }
        : CHECK_OK,
    );
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    const next = button('com_mindstone_onb_save_next');
    expect(next).toBeDisabled();

    fireEvent.click(button('com_mindstone_onb_memory_test'));
    expect(await screen.findByText('com_mindstone_onb_memory_ok 768')).toBeInTheDocument();
    expect(postsTo('memory/check')).toEqual([
      [`${BASE}/memory/check`, { embeddingProvider: 'ollama:nomic-embed-text' }],
    ]);
    expect(next).toBeEnabled();

    // Another model: the passed check no longer counts.
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'mxbai-embed-large' } });
    expect(next).toBeDisabled();
    expect(screen.queryByText('com_mindstone_onb_memory_ok 768')).toBeNull();
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    expect(await screen.findByText('the embedder answered 500')).toBeInTheDocument();
    expect(next).toBeDisabled();

    // Back to the first model: the latest check was the failed one, so it still doesn't count.
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'nomic-embed-text' } });
    expect(next).toBeDisabled();
  });

  it('a new provider undoes the check, and a hosted one says where its key comes from', async () => {
    mockPost.mockResolvedValue(CHECK_OK);
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(screen.queryByText('com_mindstone_onb_embed_host_note')).toBeNull();
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());

    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_embed_openai' }));
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
    expect(screen.getByText('com_mindstone_onb_embed_host_note')).toBeInTheDocument();
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    expect(postsTo('memory/check').at(-1)).toEqual([
      `${BASE}/memory/check`,
      { embeddingProvider: 'openai:text-embedding-3-small' },
    ]);
  });

  it('an OpenAI-compatible endpoint takes a typed model, nomic-embed-text by default', async () => {
    mockPost.mockResolvedValue(CHECK_OK);
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_embed_compatible' }));
    const model = screen.getByLabelText('com_mindstone_onb_embed_custom_name');
    expect(model).toHaveValue('nomic-embed-text');
    fireEvent.change(model, { target: { value: 'bge-m3' } });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() =>
      expect(postsTo('memory/check').at(-1)?.[1]).toEqual({
        embeddingProvider: 'openai-compatible:bge-m3',
      }),
    );
  });

  it('saves the memory section with the checked spec, then moves on to connectors', async () => {
    mockPost.mockResolvedValue(CHECK_OK);
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' }),
    ).toBeInTheDocument();
    expect(mockPatch).toHaveBeenCalledWith(`${BASE}/config/memory?ifMatch=%22e1%22`, {
      vectorStore: 'sqlite-vec',
      embeddingProvider: 'ollama:nomic-embed-text',
      autoRecall: true,
    });
  });

  it('turns automatic recall on by default, as `mindstone onboard` does, and says whose chats it runs in', async () => {
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    const recall = screen.getByRole('checkbox', { name: 'com_mindstone_onb_auto_recall' });
    expect(recall).toBeChecked();
    expect(recall).toHaveAccessibleDescription('com_mindstone_onb_auto_recall_hint');
  });

  it('says in plain words that chats go to the embedding model with recall off too (MindStone-Agent #317)', () => {
    const strings = english as Record<string, string>;
    // The gateway indexes and embeds the owner's turns and their replies after each reply,
    // whatever automatic recall says.
    expect(strings.com_mindstone_onb_auto_recall_hint).toMatch(
      /whether recall is on or off, after each reply the owner's message and the reply are sent to this embedding model/i,
    );
    expect(strings.com_mindstone_onb_auto_recall_hint).not.toMatch(/each chat turn's text/i);
    // The note that said chats aren't embedded again with recall off is gone: they are.
    expect(strings).not.toHaveProperty('com_mindstone_onb_memory_reembed_off');
    expect(strings.com_mindstone_onb_memory_reembed).not.toMatch(/recall off/i);
  });

  it('keeps recall off on a rerun where the owner turned it off, and saves it off', async () => {
    const base = mockGet.getMockImplementation();
    mockGet.mockImplementation(async (url: string) =>
      url === `${BASE}/config`
        ? {
            config: {
              memory: {
                vectorStore: 'sqlite-vec',
                embeddingProvider: 'ollama:nomic-embed-text',
                autoRecall: false,
              },
            },
            etag: '"e1"',
          }
        : base?.(url),
    );
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(
      screen.getByRole('checkbox', { name: 'com_mindstone_onb_auto_recall' }),
    ).not.toBeChecked();
    mockPost.mockResolvedValue(CHECK_OK);
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(mockPatch.mock.calls[0][1]).toEqual({
      vectorStore: 'sqlite-vec',
      embeddingProvider: 'ollama:nomic-embed-text',
      autoRecall: false,
    });
  });

  it('uses sqlite-vec, the store the gateway builds recall for, without offering another', async () => {
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(screen.getByText('com_mindstone_onb_vector_store sqlite-vec')).toBeInTheDocument();
    expect(screen.queryByText(/lancedb/i)).toBeNull();
    const radios = screen.getAllByRole('radio').map((radio) => radio.getAttribute('name'));
    expect(new Set(radios)).toEqual(new Set(['ms-onb-embed-kind']));
  });

  it('offers to download a missing Ollama model, then checks again', async () => {
    let finishPull: (value: unknown) => void = () => undefined;
    let checks = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === `${BASE}/memory/pull`) return new Promise((resolve) => (finishPull = resolve));
      checks += 1;
      return Promise.resolve(
        checks === 1
          ? { ok: false, error: 'model "nomic-embed-text" not found', missingModel: true }
          : CHECK_OK,
      );
    });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    expect(await screen.findByText('model "nomic-embed-text" not found')).toBeInTheDocument();

    fireEvent.click(button('com_mindstone_onb_memory_download'));
    expect(await screen.findByText('com_mindstone_onb_memory_downloading')).toBeInTheDocument();
    expect(postsTo('memory/pull')).toEqual([
      [`${BASE}/memory/pull`, { model: 'nomic-embed-text' }],
    ]);
    for (const name of [
      'com_mindstone_onb_memory_test',
      'com_mindstone_onb_memory_download',
      'com_mindstone_onb_save_next',
      'com_mindstone_onb_back',
    ]) {
      expect(button(name)).toBeDisabled();
    }
    expect(screen.getByRole('combobox')).toBeDisabled();

    await act(async () => finishPull({ ok: true }));
    expect(await screen.findByText('com_mindstone_onb_memory_ok 768')).toBeInTheDocument();
    expect(postsTo('memory/check')).toHaveLength(2);
    expect(button('com_mindstone_onb_save_next')).toBeEnabled();
  });

  it('shows a failed download, and the download stays on offer', async () => {
    mockPost.mockImplementation(async (url: string) =>
      url === `${BASE}/memory/pull`
        ? { ok: false, error: 'no space left on the gateway host' }
        : { ok: false, error: 'model not found', missingModel: true },
    );
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_onb_memory_download' }),
    );
    expect(await screen.findByText('no space left on the gateway host')).toBeInTheDocument();
    expect(postsTo('memory/check')).toHaveLength(1);
    expect(button('com_mindstone_onb_memory_download')).toBeEnabled();
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
  });

  it('never offers a download for a hosted provider', async () => {
    mockPost.mockResolvedValue({ ok: false, error: 'model not found', missingModel: true });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_embed_openai' }));
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    expect(await screen.findByText('model not found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_mindstone_onb_memory_download' })).toBeNull();
  });

  it("shows the gateway's refusal of a check", async () => {
    mockPost.mockRejectedValue({
      response: { status: 400, data: { ok: false, error: 'embeddingProvider is not valid' } },
    });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    expect(await screen.findByText('embeddingProvider is not valid')).toBeInTheDocument();
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
  });

  it('starts a rerun from the memory settings already saved', async () => {
    const base = mockGet.getMockImplementation();
    mockGet.mockImplementation(async (url: string) =>
      url === `${BASE}/config`
        ? {
            config: {
              memory: {
                vectorStore: 'lancedb',
                embeddingProvider: 'ollama:all-minilm',
                autoRecall: true,
              },
            },
            etag: '"e1"',
          }
        : base?.(url),
    );
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(screen.getByRole('combobox')).toHaveValue('custom');
    expect(screen.getByLabelText('com_mindstone_onb_embed_custom_name')).toHaveValue('all-minilm');
    expect(screen.getByRole('checkbox', { name: 'com_mindstone_onb_auto_recall' })).toBeChecked();
    // A saved LanceDB store still becomes sqlite-vec: setup offers nothing else.
    mockPost.mockResolvedValue(CHECK_OK);
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(mockPatch.mock.calls[0][1]).toEqual({
      vectorStore: 'sqlite-vec',
      embeddingProvider: 'ollama:all-minilm',
      autoRecall: true,
    });
  });
});

describe('connectors step', () => {
  beforeEach(() => {
    steps.memory = DONE;
  });

  /** Open the step (unless already there), pick a connector, and fill its token and owner. */
  async function fillConnector(id: string, token: string, ownerIds: string, open = true) {
    if (open) renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    fireEvent.click(screen.getByRole('radio', { name: `com_mindstone_onb_connector_${id}` }));
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_bot_token'), {
      target: { value: token },
    });
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_owner_ids'), {
      target: { value: ownerIds },
    });
  }

  async function openTelegram() {
    renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_connector_telegram' }));
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_bot_token'), {
      target: { value: '123456:FAKE-token' },
    });
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_owner_ids'), {
      target: { value: '111, 222' },
    });
  }

  it('stores the token as a secret and points the connector at it', async () => {
    mockPost.mockResolvedValue({ ok: true, name: 'telegram-bot.token' });
    mockPatch.mockResolvedValue({
      ok: true,
      changed: ['channels.telegram'],
      restartRequired: true,
    });
    await openTelegram();
    const allowed = screen.getByLabelText('com_mindstone_onb_allowed_ids');
    expect(allowed).toHaveValue('111, 222');
    // The owners always get in, even when left out of the allowed list.
    fireEvent.change(allowed, { target: { value: '222, 333' } });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' }),
    ).toBeInTheDocument();
    expect(mockPost.mock.calls).toEqual([
      [`${BASE}/secrets/telegram-bot.token`, { value: '123456:FAKE-token' }],
    ]);
    expect(mockPatch).toHaveBeenCalledWith(`${BASE}/config/channels?ifMatch=%22e1%22`, {
      telegram: {
        enabled: true,
        tokenFile: 'secrets/telegram-bot.token',
        tokenEnv: null,
        ownerSenders: ['111', '222'],
        allowedSenders: ['222', '333', '111'],
      },
    });
    expect(
      screen.getByText(
        'com_mindstone_onb_connector_saved_restart com_mindstone_onb_connector_telegram',
      ),
    ).toBeInTheDocument();

    // Back on the step, the token is gone from the page.
    fireEvent.click(button('com_mindstone_onb_back'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(screen.getByLabelText('com_mindstone_onb_bot_token')).toHaveValue('');
  });

  it('clears typed tokens whenever the step is left, not only on save', async () => {
    mockPost.mockResolvedValue(CHECK_OK);
    await openTelegram();
    fireEvent.click(button('com_mindstone_onb_skip'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_back'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(screen.getByLabelText('com_mindstone_onb_bot_token')).toHaveValue('');

    fireEvent.change(screen.getByLabelText('com_mindstone_onb_bot_token'), {
      target: { value: '123456:FAKE-token' },
    });
    fireEvent.click(button('com_mindstone_onb_back'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(screen.getByLabelText('com_mindstone_onb_bot_token')).toHaveValue('');
    expect(postsTo('secrets/telegram-bot.token')).toEqual([]);
  });

  it('refuses a wildcard in either id field', async () => {
    await openTelegram();
    expect(button('com_mindstone_onb_save_next')).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_allowed_ids'), {
      target: { value: '111, *' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_onb_no_wildcard');
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_allowed_ids'), {
      target: { value: '111' },
    });
    expect(button('com_mindstone_onb_save_next')).toBeEnabled();
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_owner_ids'), {
      target: { value: '*' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_onb_no_wildcard');
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
  });

  it('refuses any id with a wildcard in it, not only a bare *', async () => {
    await openTelegram();
    for (const value of ['111, **', '111, a*', ' * ']) {
      fireEvent.change(screen.getByLabelText('com_mindstone_onb_allowed_ids'), {
        target: { value },
      });
      expect([value, button('com_mindstone_onb_save_next')]).toEqual([
        value,
        expect.objectContaining({ disabled: true }),
      ]);
    }
  });

  it('Discord answers direct messages only: its allowed servers are sent empty', async () => {
    mockPost.mockResolvedValue({ ok: true });
    await fillConnector('discord', 'FAKE-discord-token', '234567890');
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    expect(mockPatch.mock.calls[0][1]).toEqual({
      discord: {
        enabled: true,
        tokenFile: 'secrets/discord-bot.token',
        tokenEnv: null,
        ownerSenders: ['234567890'],
        allowedSenders: ['234567890'],
        allowedGuilds: [],
      },
    });
  });

  it('says Discord answers direct messages only, for Discord alone', async () => {
    renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_connector_telegram' }));
    expect(screen.queryByText('com_mindstone_onb_discord_dms')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_connector_discord' }));
    expect(screen.getByText('com_mindstone_onb_discord_dms')).toBeInTheDocument();
  });

  it('keeps a restart reminder naming every connector saved in this setup until Finish', async () => {
    mockPost.mockResolvedValue({ ok: true });
    mockPatch.mockResolvedValue({ ok: true, changed: ['channels'], restartRequired: true });
    await openTelegram();
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_back'));
    await fillConnector('discord', 'FAKE-discord-token', '234567890', false);
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    // Saving Telegram again doesn't list it twice.
    fireEvent.click(button('com_mindstone_onb_back'));
    await fillConnector('telegram', '123456:FAKE-token', '111', false);
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    const reminder = screen.getByTestId('ms-onb-finish-restart');
    expect(reminder).toHaveTextContent(
      'com_mindstone_onb_finish_restart com_mindstone_onb_connector_telegram, com_mindstone_onb_connector_discord',
    );
    // Plain text: Start a chat stays the way on, so advanced settings go off first.
    expect(within(reminder).queryByRole('link')).toBeNull();
  });

  it('keeps the restart reminder for a single connector', async () => {
    mockPost.mockResolvedValue({ ok: true });
    mockPatch.mockResolvedValue({ ok: true, changed: ['channels'], restartRequired: true });
    await openTelegram();
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(screen.getByTestId('ms-onb-finish-restart')).toHaveTextContent(
      /^com_mindstone_onb_finish_restart com_mindstone_onb_connector_telegram$/,
    );
  });

  it('shows no restart reminder when the save needed none', async () => {
    mockPost.mockResolvedValue({ ok: true });
    await openTelegram();
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(screen.queryByTestId('ms-onb-finish-restart')).toBeNull();
  });

  it('clears the token from the page as it is sent, even when the save fails', async () => {
    let refuse: (reason: unknown) => void = () => undefined;
    mockPost.mockImplementation(() => new Promise((_resolve, reject) => (refuse = reject)));
    await openTelegram();
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await waitFor(() =>
      expect(screen.getByLabelText('com_mindstone_onb_bot_token')).toHaveValue(''),
    );
    await act(async () =>
      refuse({
        response: { status: 403, data: { error: 'needs the advanced-settings permission' } },
      }),
    );
    expect(await screen.findByText('needs the advanced-settings permission')).toBeInTheDocument();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(screen.getByLabelText('com_mindstone_onb_bot_token')).toHaveValue('');
  });

  it("shows the gateway's sentence when it refuses to store the token (409), and saves nothing more", async () => {
    mockPost.mockRejectedValue({
      response: { status: 409, data: { ok: false, error: nameFolded('telegram-bot.token') } },
    });
    await openTelegram();
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(nameFolded('telegram-bot.token'));
    expect(status).not.toHaveTextContent('com_mindstone_not_saved');
    expect(mockPost.mock.calls[0][0]).toBe(`${BASE}/secrets/telegram-bot.token`);
    expect(mockPatch).not.toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'com_mindstone_onb_connectors_title' }),
    ).toBeInTheDocument();
  });

  it('Slack stores the bot and app-level tokens and references both', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_connector_slack' }));
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_bot_token'), {
      target: { value: 'xoxb-FAKE' },
    });
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_owner_ids'), {
      target: { value: 'U012FAKE' },
    });
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_slack_app_token'), {
      target: { value: 'xapp-FAKE' },
    });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    expect(mockPost.mock.calls).toEqual([
      [`${BASE}/secrets/slack-bot.token`, { value: 'xoxb-FAKE' }],
      [`${BASE}/secrets/slack-app.token`, { value: 'xapp-FAKE' }],
    ]);
    expect(mockPatch.mock.calls[0][1]).toEqual({
      slack: {
        enabled: true,
        tokenFile: 'secrets/slack-bot.token',
        tokenEnv: null,
        appTokenFile: 'secrets/slack-app.token',
        appTokenEnv: null,
        ownerSenders: ['U012FAKE'],
        allowedSenders: ['U012FAKE'],
      },
    });
  });

  it('needs a connector, its token and an owner id before saving', async () => {
    renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_connector_discord' }));
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_bot_token'), {
      target: { value: 'FAKE' },
    });
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_owner_ids'), {
      target: { value: ' , ' },
    });
    expect(button('com_mindstone_onb_save_next')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_owner_ids'), {
      target: { value: '234567890' },
    });
    expect(button('com_mindstone_onb_save_next')).toBeEnabled();
  });

  it('can be skipped, and says where email and calendar are set up', async () => {
    renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(screen.getByText('com_mindstone_onb_email_calendar')).toBeInTheDocument();
    const docs = 'https://github.com/MindStone-Agent/MindStone-Agent/blob/main/docs/operations';
    for (const [name, file] of [
      ['com_mindstone_onb_test_steps', 'LIVE_UAT_RUNBOOK.md'],
      ['com_mindstone_onb_email_docs', 'EMAIL_CONNECTOR.md'],
      ['com_mindstone_onb_calendar_docs', 'CALENDAR_CONNECTOR.md'],
    ]) {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('href', `${docs}/${file}`);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer');
    }
    expect(screen.getByText('com_mindstone_onb_email_calendar')).toHaveTextContent(
      'com_mindstone_onb_test_steps, com_mindstone_onb_email_docs, com_mindstone_onb_calendar_docs',
    );
    fireEvent.click(button('com_mindstone_onb_skip'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' }),
    ).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('offers Microsoft Teams with its own card: saving it stores the secret, moves on, and names it for the restart', async () => {
    mockPost.mockResolvedValue({ ok: true });
    mockPatch.mockResolvedValue({
      ok: true,
      changed: ['channels.teams.enabled'],
      restartRequired: true,
    });
    renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_connector_teams' }));
    // The token connectors' fields and save are replaced by the Teams card.
    expect(screen.queryByLabelText('com_mindstone_onb_bot_token')).toBeNull();
    expect(screen.queryByRole('button', { name: 'com_mindstone_onb_save_next' })).toBeNull();
    const change = (testId: string, value: string) =>
      fireEvent.change(screen.getByTestId(testId), { target: { value } });
    change('ms-teams-app-id', '11111111-2222-3333-4444-555555555555');
    change('ms-teams-tenant-id', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    change('ms-teams-secret', 'FAKE-teams-secret');
    change('ms-teams-owners', '0f0f0f0f-1111-2222-3333-444444444444');
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    expect(postsTo('secrets/teams-app.secret')).toEqual([
      [`${BASE}/secrets/teams-app.secret`, { value: 'FAKE-teams-secret' }],
    ]);
    const [url, body] = mockPatch.mock.calls.at(-1) as [string, { teams: Record<string, unknown> }];
    expect(url.startsWith(`${BASE}/config/channels`)).toBe(true);
    expect(body.teams).toMatchObject({
      enabled: true,
      appId: '11111111-2222-3333-4444-555555555555',
      tokenFile: 'secrets/teams-app.secret',
      ownerSenders: ['0f0f0f0f-1111-2222-3333-444444444444'],
    });
    expect(JSON.stringify(body)).not.toContain('FAKE-teams-secret');
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(screen.getByTestId('ms-onb-finish-restart')).toHaveTextContent(
      /^com_mindstone_onb_finish_restart com_mindstone_onb_connector_teams$/,
    );
  });
});

describe('about step and finish', () => {
  beforeEach(() => {
    steps.memory = DONE;
  });

  it('sends only the answers given, then shows Finish', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_purpose'), {
      target: { value: '  Plan my week  ' },
    });
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_user_context'), {
      target: { value: '   ' },
    });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' }),
    ).toBeInTheDocument();
    expect(postsTo('onboarding/complete')).toEqual([
      [`${BASE}/onboarding/complete`, { purpose: 'Plan my week' }],
    ]);
  });

  it('sends an empty body when nothing was written, and caps the answers', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    expect(screen.getByLabelText('com_mindstone_onb_purpose')).toHaveAttribute('maxlength', '2000');
    expect(screen.getByLabelText('com_mindstone_onb_user_context')).toHaveAttribute(
      'maxlength',
      '4000',
    );
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(postsTo('onboarding/complete')).toEqual([[`${BASE}/onboarding/complete`, {}]]);
  });

  it('says the answers were not saved when the gateway kept an earlier USER.md', async () => {
    mockPost.mockResolvedValue({ ok: true, identity: 'kept', user: 'kept' });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_purpose'), {
      target: { value: 'Plan my week' },
    });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(screen.getByTestId('ms-onb-finish-user-kept')).toHaveTextContent(
      'com_mindstone_onb_user_kept',
    );
  });

  it('says nothing about a kept USER.md when it was created, or nothing was typed', async () => {
    mockPost.mockResolvedValue({ ok: true, identity: 'created', user: 'created' });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_purpose'), {
      target: { value: 'Plan my week' },
    });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(screen.queryByTestId('ms-onb-finish-user-kept')).toBeNull();
    cleanup();

    mockPost.mockResolvedValue({ ok: true, identity: 'kept', user: 'kept' });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(screen.queryByTestId('ms-onb-finish-user-kept')).toBeNull();
  });

  it("stays on the step with the gateway's refusal", async () => {
    mockPost.mockRejectedValue({
      response: { status: 409, data: { ok: false, error: 'choose a persona first' } },
    });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    expect(await screen.findByText('choose a persona first')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'com_mindstone_onb_done_title' })).toBeNull();
  });

  it('Start a chat opens a new chat that sends the first hello, from navigation state and not the address', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' });
    expect(screen.getByText('com_mindstone_onb_say_hello')).toBeInTheDocument();
    mockWaitForSetupChat.mockClear();
    fireEvent.click(button('com_mindstone_onb_start_chat'));
    const chat = await screen.findByTestId('chat-page');
    // Nothing in the address: no prompt, no q, no submit.
    expect(chat.textContent).toBe('');
    expect(JSON.parse(screen.getByTestId('chat-state').textContent ?? 'null')).toEqual({
      mindstoneSetupHello: true,
    });
    // It waited for the chat's lists before it opened the chat.
    expect(mockWaitForSetupChat).toHaveBeenCalledTimes(1);
    expect(postsTo('permissions/advanced')).toEqual([
      [`${BASE}/permissions/advanced`, { enabled: false }],
    ]);
  });
});

describe('a failed status read after a save', () => {
  it('stays on Finish with the error and a Check again that reads the status again', async () => {
    steps.memory = DONE;
    onboarded = false;
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/onboarding/complete`) statusFails = true;
      return { ok: true };
    });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_not_done_title' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("the gateway didn't answer");
    expect(button('com_mindstone_onb_start_chat')).toBeDisabled();

    statusFails = false;
    onboarded = true;
    fireEvent.click(button('com_mindstone_onb_check_again'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_done_title' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button('com_mindstone_onb_start_chat')).toBeEnabled();
  });
});

describe('advanced settings running out mid-setup', () => {
  const EXPIRED = {
    response: {
      status: 403,
      data: { ok: false, error: 'these settings need the advanced-settings permission' },
    },
  };

  it('offers them again from the refused step, then resumes it with its check kept', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/permissions/advanced`) {
        advancedSettings = true;
        return { ok: true };
      }
      return CHECK_OK;
    });
    mockPatch.mockImplementationOnce(async () => {
      advancedSettings = false;
      throw EXPIRED;
    });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    expect(
      await screen.findByText('these settings need the advanced-settings permission'),
    ).toBeInTheDocument();

    fireEvent.click(button('com_mindstone_onb_regrant'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_access_title' });
    fireEvent.change(await screen.findByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(button('com_mindstone_turn_on'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    // The offer is gone once back on the step.
    expect(screen.queryByRole('button', { name: 'com_mindstone_onb_regrant' })).toBeNull();
    // The passed check is still there: no need to run it again.
    expect(button('com_mindstone_onb_save_next')).toBeEnabled();
    expect(postsTo('memory/check')).toHaveLength(1);
    fireEvent.click(button('com_mindstone_onb_save_next'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' }),
    ).toBeInTheDocument();
    expect(mockPatch).toHaveBeenCalledTimes(2);
  });

  it('offers them again when the memory Test is refused, keeping a check that passed', async () => {
    let checks = 0;
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/memory/check`) {
        checks += 1;
        if (checks > 1) throw EXPIRED;
      }
      return CHECK_OK;
    });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    expect(
      await screen.findByRole('button', { name: 'com_mindstone_onb_regrant' }),
    ).toBeInTheDocument();
    expect(button('com_mindstone_onb_save_next')).toBeEnabled();
  });

  it('shows the grant as off on Access even when the status re-read fails', async () => {
    mockPost.mockImplementation(async () => CHECK_OK);
    mockPatch.mockImplementationOnce(async () => {
      advancedSettings = false;
      throw EXPIRED;
    });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    const regrant = await screen.findByRole('button', { name: 'com_mindstone_onb_regrant' });
    advancedSettings = true;
    statusFails = true;
    fireEvent.click(regrant);
    await screen.findByRole('heading', { name: 'com_mindstone_onb_access_title' });
    expect(await screen.findByLabelText('com_mindstone_confirmation')).toBeInTheDocument();
  });

  it('resumes the step that was refused, not the one setup was opened at', async () => {
    steps.memory = DONE;
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/permissions/advanced`) {
        advancedSettings = true;
        return { ok: true };
      }
      return CHECK_OK;
    });
    mockPatch.mockImplementationOnce(async () => {
      advancedSettings = false;
      throw EXPIRED;
    });
    renderAt('connectors');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    fireEvent.click(button('com_mindstone_onb_back'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_onb_regrant' }));
    fireEvent.change(await screen.findByLabelText('com_mindstone_confirmation'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(button('com_mindstone_turn_on'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' }),
    ).toBeInTheDocument();
  });

  it('offers them again when a model download is refused', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/memory/pull`) throw EXPIRED;
      return { ok: false, error: 'model not found', missingModel: true };
    });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_onb_memory_download' }),
    );
    expect(
      await screen.findByRole('button', { name: 'com_mindstone_onb_regrant' }),
    ).toBeInTheDocument();
  });

  it('offers nothing for other refusals, or for a 403 the gateway did not explain', async () => {
    steps.memory = DONE;
    mockPost.mockRejectedValueOnce({
      response: { status: 409, data: { ok: false, error: 'choose a persona first' } },
    });
    renderAt('about');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_about_title' });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByText('choose a persona first');
    expect(screen.queryByRole('button', { name: 'com_mindstone_onb_regrant' })).toBeNull();

    // The Console's own capability check answers 403 without a gateway reason.
    mockPost.mockRejectedValueOnce({ response: { status: 403, data: { message: 'Forbidden' } } });
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByText('com_mindstone_not_saved');
    expect(screen.queryByRole('button', { name: 'com_mindstone_onb_regrant' })).toBeNull();
  });
});

describe('provider step', () => {
  /** A hosted preset that takes a key, on top of the default stand-in. */
  function withHostedPreset() {
    const base = mockGet.getMockImplementation();
    mockGet.mockImplementation(async (url: string) =>
      url === `${BASE}/models`
        ? {
            presets: [
              {
                presetId: 'hosted',
                providerId: 'hosted',
                name: 'Hosted models',
                baseUrl: 'https://models.example.test/v1',
                needsKey: true,
              },
            ],
            providers: [],
            models: [],
          }
        : base?.(url),
    );
  }

  it("shows the gateway's sentence when it refuses to store the key (409), and connects nothing", async () => {
    withHostedPreset();
    mockPost.mockRejectedValue({
      response: { status: 409, data: { ok: false, error: nameFolded('hosted.key') } },
    });
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_onb_next' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Hosted models' }));
    fireEvent.change(screen.getByLabelText('com_mindstone_onb_api_key'), {
      target: { value: 'sk-FAKE-key' },
    });
    fireEvent.click(button('com_mindstone_onb_connect'));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(nameFolded('hosted.key'));
    expect(status).not.toHaveTextContent('com_mindstone_not_saved');
    expect(mockPost.mock.calls[0]).toEqual([
      `${BASE}/secrets/hosted.key`,
      { value: 'sk-FAKE-key' },
    ]);
    expect(
      screen.getByRole('heading', { name: 'com_mindstone_onb_provider_title' }),
    ).toBeInTheDocument();
  });

  it('clears a typed API key once the step is left without connecting', async () => {
    const base = mockGet.getMockImplementation();
    mockGet.mockImplementation(async (url: string) =>
      url === `${BASE}/models`
        ? {
            presets: [
              {
                presetId: 'hosted',
                providerId: 'hosted',
                name: 'Hosted models',
                baseUrl: 'https://models.example.test/v1',
                needsKey: true,
              },
            ],
            providers: [{ id: 'hosted', name: 'Hosted', configured: true, availableModelCount: 1 }],
            models: [{ id: 'hosted/m1', provider: 'hosted' }],
          }
        : base?.(url),
    );
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_onb_next' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Hosted models' }));
    const key = () => screen.getByLabelText('com_mindstone_onb_api_key');
    fireEvent.change(key(), { target: { value: 'sk-FAKE-key' } });
    fireEvent.click(button('com_mindstone_onb_use_existing'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_model_title' });
    fireEvent.click(button('com_mindstone_onb_back'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_provider_title' });
    expect(screen.getByRole('radio', { name: 'Hosted models' })).toBeChecked();
    expect(key()).toHaveValue('');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('suggests MINDSTONE_OLLAMA_CLOUD_API_KEY for Ollama Cloud, as `mindstone config` does, and names OLLAMA_API_KEY too', async () => {
    const base = mockGet.getMockImplementation();
    mockGet.mockImplementation(async (url: string) =>
      url === `${BASE}/models`
        ? {
            presets: [
              {
                presetId: 'ollama-cloud',
                providerId: 'ollama-cloud',
                name: 'Ollama Cloud',
                baseUrl: 'https://ollama.com/v1',
                needsKey: true,
              },
            ],
            providers: [],
            models: [],
          }
        : base?.(url),
    );
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_onb_next' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Ollama Cloud' }));
    fireEvent.click(screen.getByRole('radio', { name: 'com_mindstone_onb_key_env' }));
    expect(screen.getByLabelText('com_mindstone_onb_env_name')).toHaveAttribute(
      'placeholder',
      'MINDSTONE_OLLAMA_CLOUD_API_KEY',
    );
    const strings = english as Record<string, string>;
    expect(strings.com_mindstone_onb_key_env).toBe(
      'Use an environment variable on the gateway (MINDSTONE_OLLAMA_CLOUD_API_KEY or OLLAMA_API_KEY)',
    );
  });
});

describe('?step= from the settings page', () => {
  it('opens the memory step once the provider and persona are done', async () => {
    renderAt('memory');
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' }),
    ).toBeInTheDocument();
  });

  it('starts at access when a step before it is not done', async () => {
    steps.persona = NOT_DONE;
    renderAt('memory');
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_access_title' }),
    ).toBeInTheDocument();
    fireEvent.click(button('com_mindstone_onb_next'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_provider_title' }),
    ).toBeInTheDocument();
  });

  it('never skips memory to reach the connectors step', async () => {
    renderAt('connectors');
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_access_title' }),
    ).toBeInTheDocument();
  });

  it('opens the connectors and about steps once memory is done', async () => {
    steps.memory = DONE;
    renderAt('connectors');
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' }),
    ).toBeInTheDocument();
  });

  it('never skips memory to reach the about step', async () => {
    renderAt('about');
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_access_title' }),
    ).toBeInTheDocument();
  });

  it('ignores a step it does not link to', async () => {
    renderAt('finish');
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_access_title' }),
    ).toBeInTheDocument();
  });

  it('without advanced settings, goes through access and then to the linked step', async () => {
    advancedSettings = false;
    mockPost.mockImplementation(async () => {
      advancedSettings = true;
      return { ok: true };
    });
    renderAt('memory');
    const confirm = await screen.findByLabelText('com_mindstone_confirmation');
    fireEvent.change(confirm, { target: { value: 'enable advanced settings' } });
    fireEvent.click(button('com_mindstone_turn_on'));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' }),
    ).toBeInTheDocument();
  });
});

describe('skipping memory for now', () => {
  it('saves the skip with the vector store and recall, without a check, then moves on to connectors', async () => {
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    const skip = button('com_mindstone_onb_memory_skip');
    expect(skip).toHaveAccessibleDescription('com_mindstone_onb_memory_skip_hint');
    fireEvent.click(skip);
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' }),
    ).toBeInTheDocument();
    expect(mockPatch).toHaveBeenCalledTimes(1);
    expect(mockPatch).toHaveBeenCalledWith(`${BASE}/config/memory?ifMatch=%22e1%22`, {
      skipped: true,
      vectorStore: 'sqlite-vec',
      autoRecall: true,
    });
    expect(postsTo('memory/check')).toEqual([]);
  });

  it('keeps the owner on the memory step when the skip is refused', async () => {
    mockPatch.mockRejectedValue({
      response: { status: 422, data: { error: "the change doesn't validate" } },
    });
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_skip'));
    expect(await screen.findByText("the change doesn't validate")).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'com_mindstone_onb_memory_title' }),
    ).toBeInTheDocument();
  });

  it('is not offered once an embedding provider is saved', async () => {
    const base = mockGet.getMockImplementation();
    mockGet.mockImplementation(async (url: string) =>
      url === `${BASE}/config`
        ? {
            config: {
              memory: { vectorStore: 'sqlite-vec', embeddingProvider: 'ollama:nomic-embed-text' },
            },
            etag: '"e1"',
          }
        : base?.(url),
    );
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(screen.queryByRole('button', { name: 'com_mindstone_onb_memory_skip' })).toBeNull();
    expect(screen.queryByText('com_mindstone_onb_memory_skip_hint')).toBeNull();
  });

  it('is not offered when the gateway host sets the embedder', async () => {
    steps.memory = { done: true, detail: 'embedder set on the gateway host' };
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(screen.queryByRole('button', { name: 'com_mindstone_onb_memory_skip' })).toBeNull();
    expect(screen.queryByText('com_mindstone_onb_memory_skip_hint')).toBeNull();
  });

  it('is still offered when the memory step is done because it was skipped', async () => {
    steps.memory = { done: true, detail: 'memory skipped', skipped: true };
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(button('com_mindstone_onb_memory_skip')).toBeInTheDocument();
  });

  it('a later Test and Save after a skip clears it', async () => {
    const base = mockGet.getMockImplementation();
    mockGet.mockImplementation(async (url: string) =>
      url === `${BASE}/config`
        ? { config: { memory: { vectorStore: 'sqlite-vec', skipped: true } }, etag: '"e1"' }
        : base?.(url),
    );
    mockPost.mockResolvedValue(CHECK_OK);
    renderAt('memory');
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    fireEvent.click(button('com_mindstone_onb_memory_test'));
    await waitFor(() => expect(button('com_mindstone_onb_save_next')).toBeEnabled());
    fireEvent.click(button('com_mindstone_onb_save_next'));
    await screen.findByRole('heading', { name: 'com_mindstone_onb_connectors_title' });
    expect(mockPatch.mock.calls[0][1]).toEqual({
      vectorStore: 'sqlite-vec',
      embeddingProvider: 'ollama:nomic-embed-text',
      autoRecall: true,
      skipped: null,
    });
  });
});
