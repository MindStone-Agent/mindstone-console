/**
 * Hosted-provider API keys (MindStone-Agent #98): the section of the Providers
 * page that stores a key as a gateway secret, links it to the provider, and
 * removes both again. The key is only ever sent to the secrets endpoint.
 */
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import HostedProviderKeys, { secretName } from '../HostedProviderKeys';
import MindStoneProvidersView from '../ProvidersView';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
jest.mock('~/hooks', () => {
  // One function, as the real hook keeps it.
  const localize = (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key;
  return { useLocalize: () => localize };
});

const BASE = '/api/mindstone/admin';
const KEY = 'sk-ant-TYPED-KEY-1';
/** The gateway's 409 (name_folded) when storing a secret whose name another stored secret's name folds onto. */
const nameFolded = (name: string) =>
  `another stored secret's name differs from ${name} only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one`;
/** The gateway's 409 (name_folded) when deleting a name no stored secret has exactly, but another one's folds onto. */
const nameFoldedDelete = (name: string) =>
  `no stored secret is named exactly ${name}; another one's name differs from it only in case or in letters the gateway host's filesystem treats as the same, and it is left as it is`;

type Row = { providerId: string; name: string; env: string; auth: string | null };
let providers: Row[];
let authError: string | undefined;

/** Every request the section made, in order, as "METHOD url". */
let calls: string[];

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockDelete.mockReset();
  calls = [];
  authError = undefined;
  providers = [
    { providerId: 'anthropic', name: 'Anthropic', env: 'ANTHROPIC_API_KEY', auth: null },
    { providerId: 'openai', name: 'OpenAI', env: 'OPENAI_API_KEY', auth: 'stored key' },
    { providerId: 'google', name: 'Google', env: 'GEMINI_API_KEY', auth: 'env: GEMINI_API_KEY' },
    {
      providerId: 'openai-codex',
      name: 'OpenAI Codex',
      env: 'OPENAI_API_KEY',
      auth: 'signed in (OAuth)',
    },
  ];
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${BASE}/auth`) {
      return authError === undefined
        ? { ok: true, providers }
        : { ok: true, authError, providers: providers.map((p) => ({ ...p, auth: null })) };
    }
    throw new Error(`unexpected GET ${url}`);
  });
  mockPost.mockImplementation(async (url: string) => {
    calls.push(`POST ${url}`);
    return { ok: true };
  });
  mockDelete.mockImplementation(async (url: string) => {
    calls.push(`DELETE ${url}`);
    return { ok: true, usedBy: [] };
  });
});

// As a real request error is: it carries the request it failed on, key included.
const refusal = (status: number, error: string) => ({
  config: { data: JSON.stringify({ value: KEY }) },
  response: { status, data: { ok: false, error } },
});

function renderSection(advanced = true) {
  const onChanged = jest.fn();
  render(<HostedProviderKeys advanced={advanced} onChanged={onChanged} />);
  return onChanged;
}

async function typeKey(providerId: string, label: string, button: string) {
  const row = await screen.findByTestId(`ms-hp-${providerId}`);
  fireEvent.click(within(row).getByRole('button', { name: button }));
  const input = within(row).getByLabelText(`com_mindstone_hp_key_label ${label}`);
  fireEvent.change(input, { target: { value: KEY } });
  return { row, input: input as HTMLInputElement };
}

describe('the hosted-provider section', () => {
  it('shows each provider as the gateway reports it', async () => {
    renderSection();
    expect(await screen.findByTestId('ms-hp-status-anthropic')).toHaveTextContent(
      'com_mindstone_hp_not_set',
    );
    expect(screen.getByTestId('ms-hp-status-openai')).toHaveTextContent('com_mindstone_hp_stored');
    expect(screen.getByTestId('ms-hp-status-google')).toHaveTextContent(
      'com_mindstone_hp_env GEMINI_API_KEY',
    );
    // Only a stored key can be removed; a key from the environment can still have one set.
    const anthropic = screen.getByTestId('ms-hp-anthropic');
    expect(within(anthropic).getByRole('button', { name: 'com_mindstone_hp_set' })).toBeEnabled();
    expect(within(anthropic).queryByRole('button', { name: 'com_mindstone_hp_remove' })).toBeNull();
    const openai = screen.getByTestId('ms-hp-openai');
    expect(within(openai).getByRole('button', { name: 'com_mindstone_hp_replace' })).toBeEnabled();
    expect(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' })).toBeEnabled();
    const google = screen.getByTestId('ms-hp-google');
    expect(within(google).getByRole('button', { name: 'com_mindstone_hp_set' })).toBeEnabled();
    expect(within(google).queryByRole('button', { name: 'com_mindstone_hp_remove' })).toBeNull();
  });

  it('shows an OAuth sign-in as managed on the gateway host, with no buttons', async () => {
    renderSection();
    const codex = await screen.findByTestId('ms-hp-openai-codex');
    expect(within(codex).getByText('com_mindstone_hp_oauth_host')).toBeInTheDocument();
    expect(screen.getByTestId('ms-hp-status-openai-codex')).toHaveTextContent(
      'com_mindstone_hp_oauth',
    );
    expect(within(codex).queryAllByRole('button')).toHaveLength(0);
  });

  it('shows authError as an alert, calls no provider "not set up", and disables every button', async () => {
    authError = 'auth.json: Unexpected token } in JSON at position 41';
    renderSection();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'com_mindstone_hp_auth_error auth.json: Unexpected token } in JSON at position 41',
    );
    const section = screen.getByTestId('ms-hp-section');
    expect(within(section).queryByText(/com_mindstone_hp_not_set/)).toBeNull();
    expect(screen.getByTestId('ms-hp-status-anthropic')).toHaveTextContent(
      'com_mindstone_hp_unknown',
    );
    const buttons = within(section).getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button).toBeDisabled();
    }
    fireEvent.click(buttons[0]);
    expect(within(section).queryByLabelText(/com_mindstone_hp_key_label/)).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('says so when the list cannot be read', async () => {
    mockGet.mockRejectedValue(refusal(502, 'gateway is not running'));
    renderSection();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'com_mindstone_hp_load_error gateway is not running',
    );
  });

  it('without advanced settings, shows the note and disables the buttons', async () => {
    renderSection(false);
    const openai = await screen.findByTestId('ms-hp-openai');
    expect(screen.getByText('com_mindstone_hp_need_advanced')).toBeInTheDocument();
    expect(within(openai).getByRole('button', { name: 'com_mindstone_hp_replace' })).toBeDisabled();
    expect(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' })).toBeDisabled();
    expect(
      within(screen.getByTestId('ms-hp-anthropic')).getByRole('button', {
        name: 'com_mindstone_hp_set',
      }),
    ).toBeDisabled();
  });

  it('sets a key: stores the secret, then links it by name; the input is cleared and the key is not shown', async () => {
    const onChanged = renderSection();
    const { row, input } = await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');
    providers = providers.map((p) =>
      p.providerId === 'anthropic' ? { ...p, auth: 'stored key' } : p,
    );
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_hp_save' }));
    // Gone from the field as it is sent, before any answer.
    expect(input.value).toBe('');
    expect(await screen.findByRole('status')).toHaveTextContent('com_mindstone_hp_saved Anthropic');
    expect(calls).toEqual([
      `POST ${BASE}/secrets/provider-anthropic.key`,
      `POST ${BASE}/auth/anthropic`,
    ]);
    expect(mockPost.mock.calls[0][1]).toEqual({ value: KEY });
    expect(mockPost.mock.calls[1][1]).toEqual({ secret: 'provider-anthropic.key' });
    expect(JSON.stringify(mockPost.mock.calls[1])).not.toContain(KEY);
    expect(mockDelete).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId('ms-hp-status-anthropic')).toHaveTextContent(
        'com_mindstone_hp_stored',
      ),
    );
    expect(within(row).queryByLabelText(/com_mindstone_hp_key_label/)).toBeNull();
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('when the link is refused: deletes the secret it just stored, shows the gateway error, clears the input', async () => {
    mockPost.mockImplementation(async (url: string) => {
      calls.push(`POST ${url}`);
      if (url === `${BASE}/auth/anthropic`) {
        throw refusal(422, 'that does not look like an Anthropic key');
      }
      return { ok: true };
    });
    renderSection();
    const { row, input } = await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_hp_save' }));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('that does not look like an Anthropic key');
    expect(status).not.toHaveTextContent('com_mindstone_hp_saved');
    expect(status).not.toHaveTextContent('com_mindstone_hp_secret_left');
    expect(calls).toEqual([
      `POST ${BASE}/secrets/provider-anthropic.key`,
      `POST ${BASE}/auth/anthropic`,
      `DELETE ${BASE}/secrets/provider-anthropic.key`,
    ]);
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('when the link is refused and the stored secret cannot be deleted either, names the secret left behind', async () => {
    mockPost.mockImplementation(async (url: string) => {
      calls.push(`POST ${url}`);
      if (url === `${BASE}/auth/anthropic`) throw refusal(403, 'advanced settings are off');
      return { ok: true };
    });
    mockDelete.mockImplementation(async (url: string) => {
      calls.push(`DELETE ${url}`);
      throw refusal(403, 'advanced settings are off');
    });
    renderSection();
    const { row } = await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_hp_save' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'advanced settings are off. com_mindstone_hp_secret_left provider-anthropic.key',
    );
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('when the secret cannot be stored, links nothing and deletes nothing', async () => {
    mockPost.mockImplementation(async (url: string) => {
      calls.push(`POST ${url}`);
      throw refusal(403, 'advanced settings are off');
    });
    renderSection();
    const { row, input } = await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_hp_save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('advanced settings are off');
    expect(calls).toEqual([`POST ${BASE}/secrets/provider-anthropic.key`]);
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('reads the list again after a failure, since a late answer may have landed', async () => {
    mockPost.mockImplementation(async (url: string) => {
      calls.push(`POST ${url}`);
      if (url === `${BASE}/auth/anthropic`) throw refusal(504, "the gateway didn't answer in time");
      return { ok: true };
    });
    renderSection();
    const { row } = await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    // The link landed on the gateway although its answer never came.
    providers = providers.map((p) =>
      p.providerId === 'anthropic' ? { ...p, auth: 'stored key' } : p,
    );
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_hp_save' }));
    await waitFor(() =>
      expect(screen.getByTestId('ms-hp-status-anthropic')).toHaveTextContent(
        'com_mindstone_hp_stored',
      ),
    );
  });

  it("a key typed for one provider is not in another provider's field, nor back after Cancel", async () => {
    renderSection();
    await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    const openai = await screen.findByTestId('ms-hp-openai');
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_replace' }));
    const other = within(openai).getByLabelText('com_mindstone_hp_key_label OpenAI');
    expect((other as HTMLInputElement).value).toBe('');
    fireEvent.change(other, { target: { value: KEY } });
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_sec_cancel' }));
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_replace' }));
    expect(
      (within(openai).getByLabelText('com_mindstone_hp_key_label OpenAI') as HTMLInputElement)
        .value,
    ).toBe('');
    fireEvent.change(within(openai).getByLabelText('com_mindstone_hp_key_label OpenAI'), {
      target: { value: KEY },
    });
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_sec_cancel' }));
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' }));
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_sec_cancel' }));
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_replace' }));
    expect(
      (within(openai).getByLabelText('com_mindstone_hp_key_label OpenAI') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('removes a key after a confirmation: the link first, then its stored secret', async () => {
    const onChanged = renderSection();
    const openai = await screen.findByTestId('ms-hp-openai');
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' }));
    expect(within(openai).getByText('com_mindstone_hp_confirm OpenAI')).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();
    providers = providers.map((p) => (p.providerId === 'openai' ? { ...p, auth: null } : p));
    fireEvent.click(
      within(openai).getByRole('button', { name: 'com_mindstone_hp_confirm_remove' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('com_mindstone_hp_removed OpenAI');
    expect(calls).toEqual([
      `DELETE ${BASE}/auth/openai`,
      `DELETE ${BASE}/secrets/provider-openai.key`,
    ]);
    await waitFor(() =>
      expect(screen.getByTestId('ms-hp-status-openai')).toHaveTextContent(
        'com_mindstone_hp_not_set',
      ),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('treats a missing stored secret (404) as removed', async () => {
    mockDelete.mockImplementation(async (url: string) => {
      calls.push(`DELETE ${url}`);
      if (url.startsWith(`${BASE}/secrets/`)) throw refusal(404, 'no such secret');
      return { ok: true };
    });
    renderSection();
    const openai = await screen.findByTestId('ms-hp-openai');
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' }));
    fireEvent.click(
      within(openai).getByRole('button', { name: 'com_mindstone_hp_confirm_remove' }),
    );
    const status = await screen.findByRole('status');
    // Said without claiming a secret was deleted: there was none under this name.
    expect(status).toHaveTextContent('com_mindstone_hp_removed_link OpenAI');
    expect(status).not.toHaveTextContent('com_mindstone_hp_removed_secret_left');
    expect(calls).toHaveLength(2);
  });

  it('a provider that already has no key (404) still has its stored secret deleted', async () => {
    mockDelete.mockImplementation(async (url: string) => {
      calls.push(`DELETE ${url}`);
      if (url === `${BASE}/auth/openai`) throw refusal(404, 'OpenAI has no stored API key');
      return { ok: true };
    });
    renderSection();
    const openai = await screen.findByTestId('ms-hp-openai');
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' }));
    providers = providers.map((p) => (p.providerId === 'openai' ? { ...p, auth: null } : p));
    fireEvent.click(
      within(openai).getByRole('button', { name: 'com_mindstone_hp_confirm_remove' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('com_mindstone_hp_removed OpenAI');
    expect(calls).toEqual([
      `DELETE ${BASE}/auth/openai`,
      `DELETE ${BASE}/secrets/provider-openai.key`,
    ]);
    await waitFor(() =>
      expect(screen.getByTestId('ms-hp-status-openai')).toHaveTextContent(
        'com_mindstone_hp_not_set',
      ),
    );
  });

  it('says the stored secret is still there when deleting it fails another way', async () => {
    mockDelete.mockImplementation(async (url: string) => {
      calls.push(`DELETE ${url}`);
      if (url.startsWith(`${BASE}/secrets/`)) throw refusal(409, 'in use');
      return { ok: true };
    });
    renderSection();
    const openai = await screen.findByTestId('ms-hp-openai');
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' }));
    fireEvent.click(
      within(openai).getByRole('button', { name: 'com_mindstone_hp_confirm_remove' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'com_mindstone_hp_removed_secret_left OpenAI provider-openai.key',
    );
  });

  it('when the gateway refuses to remove the key, leaves the stored secret alone', async () => {
    mockDelete.mockImplementation(async (url: string) => {
      calls.push(`DELETE ${url}`);
      throw refusal(409, 'openai is signed in with OAuth');
    });
    renderSection();
    const openai = await screen.findByTestId('ms-hp-openai');
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' }));
    fireEvent.click(
      within(openai).getByRole('button', { name: 'com_mindstone_hp_confirm_remove' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('openai is signed in with OAuth');
    expect(calls).toEqual([`DELETE ${BASE}/auth/openai`]);
  });

  it("shows the gateway's sentence when it refuses to store the key (409)", async () => {
    mockPost.mockImplementation(async (url: string) => {
      calls.push(`POST ${url}`);
      throw refusal(409, nameFolded('provider-anthropic.key'));
    });
    renderSection();
    const { row } = await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_hp_save' }));
    const message = await screen.findByTestId('ms-hp-message');
    expect(message).toHaveTextContent(nameFolded('provider-anthropic.key'));
    expect(message).not.toHaveTextContent('com_mindstone_not_saved');
    expect(calls).toEqual([`POST ${BASE}/secrets/provider-anthropic.key`]);
  });

  it("shows the gateway's sentence when it refuses to delete a key whose link was refused (409)", async () => {
    mockPost.mockImplementation(async (url: string) => {
      calls.push(`POST ${url}`);
      if (url === `${BASE}/auth/anthropic`)
        throw refusal(422, 'that does not look like an Anthropic key');
      return { ok: true };
    });
    mockDelete.mockImplementation(async (url: string) => {
      calls.push(`DELETE ${url}`);
      throw refusal(409, nameFoldedDelete('provider-anthropic.key'));
    });
    renderSection();
    const { row } = await typeKey('anthropic', 'Anthropic', 'com_mindstone_hp_set');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_hp_save' }));
    const message = await screen.findByTestId('ms-hp-message');
    expect(message).toHaveTextContent(
      `that does not look like an Anthropic key. com_mindstone_hp_secret_left provider-anthropic.key ${nameFoldedDelete('provider-anthropic.key')}`,
    );
    expect(calls).toEqual([
      `POST ${BASE}/secrets/provider-anthropic.key`,
      `POST ${BASE}/auth/anthropic`,
      `DELETE ${BASE}/secrets/provider-anthropic.key`,
    ]);
  });

  it("shows the gateway's sentence when it refuses to delete a removed key's secret (409)", async () => {
    mockDelete.mockImplementation(async (url: string) => {
      calls.push(`DELETE ${url}`);
      if (url.startsWith(`${BASE}/secrets/`))
        throw refusal(409, nameFoldedDelete('provider-openai.key'));
      return { ok: true };
    });
    renderSection();
    const openai = await screen.findByTestId('ms-hp-openai');
    fireEvent.click(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' }));
    fireEvent.click(
      within(openai).getByRole('button', { name: 'com_mindstone_hp_confirm_remove' }),
    );
    const message = await screen.findByTestId('ms-hp-message');
    expect(message).toHaveTextContent(
      `com_mindstone_hp_removed_secret_left OpenAI provider-openai.key ${nameFoldedDelete('provider-openai.key')}`,
    );
    expect(calls).toEqual([
      `DELETE ${BASE}/auth/openai`,
      `DELETE ${BASE}/secrets/provider-openai.key`,
    ]);
  });

  it('names the secret after the provider', () => {
    expect(secretName('openai-codex')).toBe('provider-openai-codex.key');
  });
});

describe('on the Providers page', () => {
  it('is a section of the page and follows its advanced-settings permission', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === `${BASE}/auth`) return { ok: true, providers };
      if (url === `${BASE}/permissions`) return { permissions: { advancedSettings: false } };
      if (url === `${BASE}/models`) return { registered: [], enterprise: [] };
      throw new Error(`unexpected GET ${url}`);
    });
    render(
      <MemoryRouter initialEntries={['/mindstone/providers']}>
        <Routes>
          <Route path="/mindstone/providers" element={<MindStoneProvidersView />} />
        </Routes>
      </MemoryRouter>,
    );
    const section = await screen.findByTestId('ms-hp-section');
    expect(
      within(section).getByRole('heading', { name: 'com_mindstone_hp_title' }),
    ).toBeInTheDocument();
    const openai = await within(section).findByTestId('ms-hp-openai');
    expect(within(openai).getByRole('button', { name: 'com_mindstone_hp_remove' })).toBeDisabled();
  });
});
