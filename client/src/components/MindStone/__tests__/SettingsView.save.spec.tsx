import { MemoryRouter } from 'react-router-dom';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQueryClient } from 'test/queryClient';
import { changedOnly } from '../configPatch';
import SettingsView from '../SettingsView';

// One localize function for every render, as the real hook gives: a new one each render would reload the page's
// config on every render and reset the draft under the test.
const mockLocalize = (key: string) => key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: { id: 'u1' } }),
}));

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
  },
}));

const BASE = '/api/mindstone/admin';
/** The gateway's 409 (name_folded) when storing a secret whose name another stored secret's name folds onto. */
const nameFolded = (name: string) =>
  `another stored secret's name differs from ${name} only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one`;

/**
 * The channels section as GET admin/config shows it on an install whose host set a connector's settings: Synapse's
 * base URL and token file (both required), env var names for Telegram and email, a loopback spool directory.
 */
const CHANNELS = {
  synapse: {
    enabled: true,
    baseUrl: 'http://synapse.internal:8080',
    tokenFile: 'secrets/synapse.token',
    allowedSenders: ['alice'],
  },
  telegram: { enabled: true, tokenEnv: 'TELEGRAM_BOT_TOKEN', allowedSenders: ['111'] },
  email: {
    enabled: false,
    clientIdEnv: 'GMAIL_CLIENT_ID',
    clientSecretEnv: 'GMAIL_CLIENT_SECRET',
    refreshTokenEnv: 'GMAIL_REFRESH_TOKEN',
  },
  loopback: { enabled: false, spoolDir: '/var/spool/mindstone' },
};

/** #150 and MindStone-Agent #415 review, round 3 (R3-M1): the section editor sends only what the admin changed. */
describe('MindStone settings: the section editor saves only what changed', () => {
  beforeEach(() => {
    mockGet.mockImplementation((url: string) => {
      if (url.endsWith('/status')) {
        return Promise.resolve({
          onboarded: true,
          steps: {},
          system: { ok: true, connectors: [] },
        });
      }
      if (url.endsWith('/config')) {
        return Promise.resolve({ config: { channels: CHANNELS }, etag: 'e1' });
      }
      return Promise.resolve({ permissions: { advancedSettings: true } });
    });
    mockPatch.mockResolvedValue({
      changed: ['channels.synapse.allowedSenders'],
      restartRequired: true,
    });
  });
  afterEach(() => {
    mockGet.mockReset();
    mockPatch.mockReset();
  });

  async function openChannels() {
    renderWithQueryClient(
      <MemoryRouter>
        <SettingsView />
      </MemoryRouter>,
    );
    const picker = await screen.findByLabelText('com_mindstone_config_section');
    fireEvent.change(picker, { target: { value: 'channels' } });
    const editor = (await screen.findByLabelText(
      'com_mindstone_section_json',
    )) as HTMLTextAreaElement;
    await waitFor(() => expect(JSON.parse(editor.value)).toEqual(CHANNELS));
    return editor;
  }

  async function edit(_editor: HTMLTextAreaElement, change: (channels: typeof CHANNELS) => void) {
    const editor = screen.getByLabelText('com_mindstone_section_json') as HTMLTextAreaElement;
    const draft = JSON.parse(editor.value);
    change(draft);
    const text = JSON.stringify(draft, null, 2);
    fireEvent.change(editor, { target: { value: text } });
    await waitFor(() =>
      expect(
        (screen.getByLabelText('com_mindstone_section_json') as HTMLTextAreaElement).value,
      ).toBe(text),
    );
    fireEvent.click(screen.getByText('com_mindstone_save_section'));
  }

  it('a senders change on an install with Synapse and env var settings sends only the senders', async () => {
    const editor = await openChannels();
    await edit(editor, (draft) => {
      draft.synapse.allowedSenders = ['alice', 'bob'];
      draft.telegram.allowedSenders = ['111', '222'];
    });
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    const [url, body] = mockPatch.mock.calls[0];
    expect(url).toBe('/api/mindstone/admin/config/channels?ifMatch=e1');
    expect(body).toEqual({
      synapse: { allowedSenders: ['alice', 'bob'] },
      telegram: { allowedSenders: ['111', '222'] },
    });
    // None of the host's own settings is sent back.
    expect(JSON.stringify(body)).not.toMatch(/baseUrl|tokenFile|tokenEnv|Env"|spoolDir/);
  });

  it('turning a connector on sends only that switch', async () => {
    const editor = await openChannels();
    await edit(editor, (draft) => {
      draft.email.enabled = true;
    });
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({ email: { enabled: true } });
  });

  it('a changed host setting is still sent (and the gateway and proxy refuse it)', async () => {
    const editor = await openChannels();
    await edit(editor, (draft) => {
      draft.synapse.baseUrl = 'http://elsewhere.example:8080';
    });
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({
      synapse: { baseUrl: 'http://elsewhere.example:8080' },
    });
  });

  it('an untouched section sends an empty patch', async () => {
    await openChannels();
    fireEvent.click(screen.getByText('com_mindstone_save_section'));
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch.mock.calls[0][1]).toEqual({});
  });
});

describe('MindStone settings: storing a secret', () => {
  beforeEach(() => {
    mockGet.mockImplementation((url: string) => {
      if (url.endsWith('/status')) {
        return Promise.resolve({
          onboarded: true,
          steps: {},
          system: { ok: true, connectors: [] },
        });
      }
      if (url.endsWith('/config')) return Promise.resolve({ config: {}, etag: 'e1' });
      return Promise.resolve({ permissions: { advancedSettings: true } });
    });
  });
  afterEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
  });

  it("shows the gateway's sentence when it refuses to store a secret (409)", async () => {
    mockPost.mockRejectedValue({
      response: { status: 409, data: { ok: false, error: nameFolded('mcp-docs.token') } },
    });
    renderWithQueryClient(
      <MemoryRouter>
        <SettingsView />
      </MemoryRouter>,
    );
    fireEvent.change(await screen.findByLabelText('com_mindstone_secret_name'), {
      target: { value: 'mcp-docs.token' },
    });
    fireEvent.change(screen.getByLabelText('com_mindstone_secret_value'), {
      target: { value: 'FAKE-value' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_store' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/secrets/mcp-docs.token`, {
      value: 'FAKE-value',
    });
    const card = screen
      .getByRole('heading', { name: 'com_mindstone_store_secret' })
      .closest('section');
    await waitFor(() => expect(card).toHaveTextContent(nameFolded('mcp-docs.token')));
    expect(card).not.toHaveTextContent('com_mindstone_secret_not_stored');
  });
});

describe('changedOnly', () => {
  it('keeps changed values, nested by section, and leaves equal ones out', () => {
    expect(changedOnly({ a: { b: 1, c: [1] } }, { a: { b: 1, c: [1, 2] } })).toEqual({
      a: { c: [1, 2] },
    });
    expect(changedOnly({ a: 1 }, { a: 1 })).toEqual({});
  });

  it('sends null (a delete) and new keys; a removed key is left out', () => {
    expect(changedOnly({ a: 1, b: 2 }, { a: null, c: 3 })).toEqual({ a: null, c: 3 });
  });

  it('sends a value whole when its type changed, and a draft that is not an object as it is', () => {
    expect(changedOnly({ a: { b: 1 } }, { a: [1] })).toEqual({ a: [1] });
    expect(changedOnly(undefined, { a: 1 })).toEqual({ a: 1 });
  });

  it('keeps a key named __proto__ as a key, at the top and nested, so the proxy and the gateway refuse it', () => {
    const top = changedOnly({}, JSON.parse('{"__proto__":{"x":1},"z":1}')) as Record<
      string,
      unknown
    >;
    expect(Object.keys(top)).toEqual(['__proto__', 'z']);
    expect(JSON.stringify(top)).toBe('{"__proto__":{"x":1},"z":1}');
    const nested = changedOnly({ a: {} }, JSON.parse('{"a":{"__proto__":{"x":1}}}'));
    expect(JSON.stringify(nested)).toBe('{"a":{"__proto__":{"x":1}}}');
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('never reads a stored key through the prototype', () => {
    expect(changedOnly({}, { toString: 'x' })).toEqual({ toString: 'x' });
  });
});
