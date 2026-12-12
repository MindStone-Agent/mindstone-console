/**
 * Claude subscription sign-in removed (MindStone-Agent #497): Anthropic's terms
 * don't allow third-party apps to offer Claude.ai sign-in. The Console no longer
 * offers or describes it; ChatGPT Plus/Pro sign-in is still offered. A Claude
 * sign-in stored before keeps working: the Providers page warns about it and an
 * Admin can replace it with an Anthropic API key.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import HostedProviderKeys, { secretName } from '../HostedProviderKeys';
import english from '~/locales/en/translation.json';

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
// The real English strings, so the assertions read what an Admin reads.
const mockStrings = english as Record<string, string>;
const mockLocalize = (key: string, values?: Record<string, string>) =>
  Object.entries(values ?? {}).reduce(
    (text, [name, value]) => text.split(`{{${name}}}`).join(value),
    mockStrings[key] ?? key,
  );
jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));

const BASE = '/api/mindstone/admin';
const KEY = 'sk-ant-api03-TYPED-KEY-497';
const strings = english as Record<string, string>;

type Row = { providerId: string; name: string; env: string; auth: string | null };
let providers: Row[];
let calls: string[];

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockDelete.mockReset();
  calls = [];
  providers = [
    {
      providerId: 'anthropic',
      name: 'Anthropic',
      env: 'ANTHROPIC_API_KEY',
      auth: 'signed in (OAuth)',
    },
    { providerId: 'xai', name: 'xAI', env: 'XAI_API_KEY', auth: 'signed in (OAuth)' },
    { providerId: 'openai', name: 'OpenAI', env: 'OPENAI_API_KEY', auth: null },
  ];
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${BASE}/auth`) return { ok: true, providers };
    throw new Error(`unexpected GET ${url}`);
  });
  mockPost.mockImplementation(async (url: string) => {
    calls.push(`POST ${url}`);
    if (url === `${BASE}/auth/anthropic`) {
      providers = providers.map((p) =>
        p.providerId === 'anthropic' ? { ...p, auth: 'stored key' } : p,
      );
      return { ok: true, providerId: 'anthropic', auth: 'stored key', replacedSignIn: true };
    }
    return { ok: true };
  });
  mockDelete.mockImplementation(async (url: string) => {
    calls.push(`DELETE ${url}`);
    return { ok: true };
  });
});

describe('Claude subscription sign-in is not offered (#497)', () => {
  it('the setup hint offers ChatGPT Plus/Pro sign-in and no Anthropic or Claude subscription', () => {
    const hint = strings.com_mindstone_onb_oauth_hint;
    expect(hint).toMatch(/ChatGPT Plus or Pro/);
    expect(hint).toMatch(/mindstone auth login openai-codex/);
    expect(hint).not.toMatch(/Anthropic or OpenAI subscription/i);
    expect(hint).not.toMatch(/Claude (Pro|Max)|Claude subscription/i);
  });

  it('no Console string offers a Claude subscription sign-in', () => {
    const offers = Object.entries(strings).filter(
      ([key, text]) =>
        key.startsWith('com_mindstone_') &&
        /(anthropic|claude)[^.]*(subscription|pro\/max)|subscription[^.]*(anthropic|claude)/i.test(
          text,
        ) &&
        !/no longer offered|isn't offered|Replaced the Claude subscription sign-in/.test(text),
    );
    expect(offers).toEqual([]);
    // ChatGPT Plus/Pro sign-in is still described on the Providers page.
    expect(strings.com_mindstone_hp_intro).toMatch(/mindstone auth login openai-codex/);
  });
});

describe('a stored Claude sign-in on the Providers page (#497)', () => {
  it('is warned about, with the reason and the alternatives', async () => {
    render(<HostedProviderKeys advanced={true} />);
    const warning = await screen.findByTestId('ms-hp-signin-warning-anthropic');
    expect(warning).toHaveTextContent(
      "Anthropic's terms don't allow third-party apps to offer Claude.ai sign-in",
    );
    expect(warning).toHaveTextContent('It keeps working until you replace it');
    // A standing notice, not an interruption: announced politely, not on every render.
    expect(warning).toHaveAttribute('role', 'status');
    expect(warning).toHaveTextContent(
      'an Anthropic API key (Replace with API key), Amazon Bedrock, Google Vertex AI or Microsoft Foundry',
    );
    // Another provider's sign-in is shown as before: managed on the host, no warning, no buttons.
    const xai = screen.getByTestId('ms-hp-xai');
    expect(within(xai).getByText(strings.com_mindstone_hp_oauth_host)).toBeInTheDocument();
    expect(within(xai).queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByTestId('ms-hp-signin-warning-xai')).toBeNull();
  });

  it('can be replaced with an API key by an Admin with advanced settings', async () => {
    render(<HostedProviderKeys advanced={true} />);
    const row = await screen.findByTestId('ms-hp-anthropic');
    fireEvent.click(within(row).getByRole('button', { name: 'Replace with API key' }));
    fireEvent.change(within(row).getByLabelText('API key for Anthropic'), {
      target: { value: KEY },
    });
    fireEvent.click(within(row).getByRole('button', { name: strings.com_mindstone_hp_save }));
    await waitFor(() =>
      expect(screen.getByTestId('ms-hp-message')).toHaveTextContent(
        'Replaced the Claude subscription sign-in with the API key for Anthropic. Its models now use the key',
      ),
    );
    // The same models keep working on the key: no "choose a default model" step.
    expect(screen.getByTestId('ms-hp-message')).not.toHaveTextContent(/default model/i);
    const secret = secretName('anthropic');
    // The key goes only to the secrets endpoint; the provider gets the secret's name.
    expect(calls).toEqual([
      `POST ${BASE}/secrets/${encodeURIComponent(secret)}`,
      `POST ${BASE}/auth/anthropic`,
    ]);
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/auth/anthropic`, { secret });
    await waitFor(() => expect(screen.queryByTestId('ms-hp-signin-warning-anthropic')).toBeNull());
  });

  it('is not replaceable without advanced settings', async () => {
    render(<HostedProviderKeys advanced={false} />);
    const row = await screen.findByTestId('ms-hp-anthropic');
    expect(within(row).getByRole('button', { name: 'Replace with API key' })).toBeDisabled();
    expect(screen.getByTestId('ms-hp-signin-warning-anthropic')).toBeInTheDocument();
  });
});
