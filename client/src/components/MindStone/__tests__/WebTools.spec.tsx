/**
 * The web tools card on Settings (MindStone-Agent #342 item 2), against a stand-in for the gateway:
 * PATCH config/tools applies the gateway's rules (turning the tools off is free; back on from false
 * needs advanced settings; a key named `secret` is refused as a plain secret, so the Brave key goes to
 * POST secrets/<name> and the config refers to it by tokenFile; a save against an old etag is a 412; a
 * SearXNG address that isn't a URL is a 422 with `errors[]`). The card saves against the etag Settings
 * read the config with, never a fresh one.
 */
import { join } from 'path';
import { readFileSync } from 'fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expectGrantWaits, holdNextGrant } from 'test/advancedGranting';
import WebTools, { BRAVE_TOKEN_FILE } from '../WebTools';
import english from '~/locales/en/translation.json';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

type Json = Record<string, unknown>;
const BASE = '/api/mindstone/admin';
let config: Json;
let advanced: boolean;
/** The config's etag in the stand-in gateway; the page's is '"e1"'. */
let gatewayEtag: string;
let secretFails: boolean;
/** A refusal the stand-in gives the next secret store, or none. */
let secretRefusal: { status: number; data: Json } | null;
/** The gateway's 409 (name_folded) when storing a secret whose name another stored secret's name folds onto. */
const nameFolded = (name: string) =>
  `another stored secret's name differs from ${name} only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one`;
let patchTimesOut: boolean;
const secrets: Record<string, string> = {};

const mockGet = jest.fn(async (url: string) => {
  if (url === `${BASE}/config`) return { config, etag: '"e1"' };
  throw new Error(`unexpected GET ${url}`);
});
const mockPost = jest.fn(async (url: string, body: Json) => {
  if (url === `${BASE}/permissions/advanced`) {
    if (body.confirm !== 'enable advanced settings')
      throw { response: { status: 400, data: { error: 'no' } } };
    advanced = true;
    return { ok: true };
  }
  const secret = /\/secrets\/([^/]+)$/.exec(url);
  if (secret && secretFails) throw { response: { status: 500, data: { error: 'disk full' } } };
  if (secret && secretRefusal) throw { response: secretRefusal };
  if (secret) {
    secrets[decodeURIComponent(secret[1])] = String(body.value);
    return { ok: true, tokenFile: `secrets/${decodeURIComponent(secret[1])}` };
  }
  throw new Error(`unexpected POST ${url}`);
});
/** RFC 7396 merge, as the gateway's mergeConfigPatch: null removes a key. */
function merge(target: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out: Json = { ...((target && typeof target === 'object' ? target : {}) as Json) };
  for (const [key, value] of Object.entries(patch as Json)) {
    if (value === null) delete out[key];
    else out[key] = merge(out[key], value);
  }
  return out;
}
const mockPatch = jest.fn(async (url: string, patch: Json) => {
  if (!url.startsWith(`${BASE}/config/tools`)) throw new Error(`unexpected PATCH ${url}`);
  if (patchTimesOut) {
    throw {
      response: {
        status: 504,
        data: { error: "the MindStone gateway didn't answer in time; it may still finish" },
      },
    };
  }
  const ifMatch = new URL(url, 'http://x').searchParams.get('ifMatch');
  if (ifMatch !== null && ifMatch !== gatewayEtag) {
    throw { response: { status: 412, data: { ok: false, error: 'the config changed' } } };
  }
  const searchUrl = ((patch.web as Json | undefined)?.search as Json | undefined)?.url;
  if (typeof searchUrl === 'string' && !/^https?:\/\//.test(searchUrl)) {
    throw {
      response: {
        status: 422,
        data: {
          ok: false,
          error: "the change doesn't validate",
          errors: [
            {
              error:
                'tools.web.search.url must be an http or https URL with no user name, password, query or fragment',
            },
          ],
        },
      },
    };
  }
  const search = (patch.web as Json | undefined)?.search as Json | undefined;
  if (search && Object.hasOwn(search, 'secret')) {
    throw {
      response: {
        status: 400,
        data: {
          ok: false,
          error:
            'secret: store secrets with POST /admin/secrets/<name> and reference them with tokenFile',
        },
      },
    };
  }
  const enabled = (patch.web as Json | undefined)?.enabled;
  const previous = ((config.tools as Json | undefined)?.web as Json | undefined)?.enabled;
  const advancedNeeded = (enabled === true && previous === false) || search !== undefined;
  if (advancedNeeded && !advanced) {
    const path = search !== undefined ? 'tools.web.search' : 'tools.web.enabled';
    throw {
      response: {
        status: 403,
        data: {
          ok: false,
          error: 'these settings need the advanced-settings permission',
          errors: [{ path, error: 'needs the advanced-settings permission' }],
        },
      },
    };
  }
  config = { ...config, tools: merge(config.tools, patch) };
  // Every write gives the config a new etag, as the gateway's does.
  gatewayEtag = `"e${Number(gatewayEtag.replace(/\D/g, '')) + 1}"`;
  return { ok: true };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    post: (url: string, body: Json) => mockPost(url, body),
    patch: (url: string, body: Json) => mockPatch(url, body),
  },
}));

const onSaved = jest.fn(async () => undefined);

function renderCard(isAdvanced = false) {
  advanced = isAdvanced;
  return render(<WebTools config={config} etag={'"e1"'} advanced={isAdvanced} onSaved={onSaved} />);
}

beforeEach(() => {
  config = {};
  gatewayEtag = '"e1"';
  secretFails = false;
  secretRefusal = null;
  patchTimesOut = false;
  for (const key of Object.keys(secrets)) delete secrets[key];
  mockGet.mockClear();
  mockPost.mockClear();
  mockPatch.mockClear();
  onSaved.mockClear();
});

it('every key it uses is in the English translations', () => {
  const source = readFileSync(join(__dirname, '../WebTools.tsx'), 'utf8');
  for (const key of new Set(source.match(/com_mindstone_[a-z0-9_]+/g)))
    expect(english).toHaveProperty(key);
});

it('on by default: says what reading pages may reach and that no search provider is set', () => {
  renderCard();
  expect(screen.getByTestId('ms-web-switch')).toBeChecked();
  const state = screen.getByTestId('ms-web-state');
  expect(state).toHaveTextContent('com_mindstone_web_reach_public');
  expect(state).toHaveTextContent('com_mindstone_web_search_none');
  expect(screen.queryByTestId('ms-web-provider')).toBeNull();
});

it('a listed set of sites and a provider are shown as such', () => {
  config = {
    tools: {
      web: {
        fetchAllow: ['example.com', '*.example.org'],
        search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE },
      },
    },
  };
  renderCard();
  expect(screen.getByTestId('ms-web-state')).toHaveTextContent('com_mindstone_web_reach_listed:2');
  expect(screen.getByTestId('ms-web-state')).toHaveTextContent(
    'com_mindstone_web_search_with:Brave',
  );
});

it('the switch turns them off freely, against the etag Settings read', async () => {
  renderCard();
  fireEvent.click(screen.getByTestId('ms-web-switch'));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent('com_mindstone_web_turned_off'),
  );
  expect(mockPatch).toHaveBeenCalledWith(`${BASE}/config/tools?ifMatch=%22e1%22`, {
    web: { enabled: false },
  });
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('ms-web-advanced')).toBeNull();
});

it('turning them back on asks for advanced settings inline, then saves', async () => {
  config = { tools: { web: { enabled: false } } };
  renderCard();
  const toggle = screen.getByTestId('ms-web-switch');
  expect(toggle).not.toBeChecked();
  fireEvent.click(toggle);
  const panel = await screen.findByTestId('ms-web-advanced');
  expect(screen.getByTestId('ms-web-result')).toHaveTextContent(
    'com_mindstone_not_saved these settings need the advanced-settings permission',
  );
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
    target: { value: 'enable advanced settings' },
  });
  fireEvent.click(within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' }));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent('com_mindstone_web_turned_on'),
  );
  expect(mockPatch).toHaveBeenLastCalledWith(`${BASE}/config/tools?ifMatch=%22e1%22`, {
    web: { enabled: true },
  });
});

it('while the grant runs, Turn on and Cancel say why they wait', async () => {
  config = { tools: { web: { enabled: false } } };
  const held = holdNextGrant(mockPost);
  renderCard();
  fireEvent.click(screen.getByTestId('ms-web-switch'));
  const panel = await screen.findByTestId('ms-web-advanced');
  fireEvent.change(within(panel).getByLabelText('com_mindstone_confirmation'), {
    target: { value: 'enable advanced settings' },
  });
  const turnOn = within(panel).getByRole('button', { name: 'com_mindstone_turn_on_and_save' });
  expect(turnOn).toBeEnabled();
  fireEvent.click(turnOn);
  expectGrantWaits(
    panel,
    'com_mindstone_turn_on_and_save',
    'com_mindstone_cancel',
    'com_mindstone_advanced_turning_on',
  );
  await held.release();
});

it('a Brave key goes to the secrets endpoint and the config refers to it by tokenFile, never by value', async () => {
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'brave' } });
  fireEvent.change(screen.getByTestId('ms-web-brave-key'), {
    target: { value: '  BRAVE-KEY-123  ' },
  });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent(
      'com_mindstone_web_provider_saved',
    ),
  );
  expect(mockPost).toHaveBeenCalledWith(`${BASE}/secrets/web-search-brave`, {
    value: 'BRAVE-KEY-123',
  });
  expect(mockPatch).toHaveBeenLastCalledWith(`${BASE}/config/tools?ifMatch=%22e1%22`, {
    web: { search: { provider: 'brave', tokenFile: 'secrets/web-search-brave', url: null } },
  });
  expect(JSON.stringify(config)).not.toContain('BRAVE-KEY-123');
  expect(screen.getByTestId('ms-web-brave-key')).toHaveValue('');
});

it('Brave with no key typed and none stored is not saved', async () => {
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'brave' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent('com_mindstone_web_key_needed'),
  );
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockPatch).not.toHaveBeenCalled();
});

it('SearXNG saves its address and drops a stored Brave reference; none removes the provider', async () => {
  config = { tools: { web: { search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE } } } };
  const { rerender } = renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'searxng' } });
  fireEvent.change(screen.getByTestId('ms-web-searxng-url'), {
    target: { value: ' http://searxng:8080 ' },
  });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent(
      'com_mindstone_web_provider_saved',
    ),
  );
  expect(mockPatch).toHaveBeenLastCalledWith(`${BASE}/config/tools?ifMatch=%22e1%22`, {
    web: { search: { provider: 'searxng', url: 'http://searxng:8080', tokenFile: null } },
  });
  expect(config).toEqual({
    tools: { web: { search: { provider: 'searxng', url: 'http://searxng:8080' } } },
  });
  // Settings reads the config again after a save (onSaved), so the next save uses the new etag.
  rerender(<WebTools config={config} etag={gatewayEtag} advanced onSaved={onSaved} />);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: '' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(mockPatch).toHaveBeenLastCalledWith(`${BASE}/config/tools?ifMatch=%22e2%22`, {
      web: { search: null },
    }),
  );
});

it('without advanced settings the provider form is not shown, and says why', () => {
  renderCard(false);
  expect(screen.queryByTestId('ms-web-provider')).toBeNull();
  expect(screen.getByText('com_mindstone_web_provider_advanced')).toBeInTheDocument();
});

it("a refusal shows the gateway's words", async () => {
  advanced = false;
  render(<WebTools config={config} etag={'"e1"'} advanced onSaved={onSaved} />);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'searxng' } });
  fireEvent.change(screen.getByTestId('ms-web-searxng-url'), {
    target: { value: 'http://searxng:8080' },
  });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent(
      'com_mindstone_not_changed these settings need the advanced-settings permission',
    ),
  );
  expect(screen.queryByTestId('ms-web-advanced')).toBeNull();
});

it('saves against the etag Settings read: a change made elsewhere since is refused as stale', async () => {
  gatewayEtag = '"e2"';
  renderCard();
  fireEvent.click(screen.getByTestId('ms-web-switch'));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent('com_mindstone_stale_save'),
  );
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockPatch).toHaveBeenCalledWith(`${BASE}/config/tools?ifMatch=%22e1%22`, {
    web: { enabled: false },
  });
  expect(config).toEqual({});
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_stale_save');
  expect(screen.getByRole('status')).toHaveTextContent('');
});

it("a 422 shows the gateway's reason for each setting", async () => {
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'searxng' } });
  fireEvent.change(screen.getByTestId('ms-web-searxng-url'), { target: { value: 'searxng:8080' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  const list = await screen.findByTestId('ms-web-errors');
  expect(screen.getByRole('alert')).toHaveTextContent(
    "com_mindstone_not_saved the change doesn't validate",
  );
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([
    'tools.web.search.url must be an http or https URL with no user name, password, query or fragment',
  ]);
  expect(onSaved).not.toHaveBeenCalled();
});

it('with a key stored: a new key replaces it, and none typed keeps it', async () => {
  config = { tools: { web: { search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE } } } };
  const { rerender } = renderCard(true);
  expect(screen.getByText('com_mindstone_web_brave_key_replace')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent(
      'com_mindstone_web_provider_saved',
    ),
  );
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockPatch).toHaveBeenLastCalledWith(`${BASE}/config/tools?ifMatch=%22e1%22`, {
    web: { search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE, url: null } },
  });
  rerender(<WebTools config={config} etag={gatewayEtag} advanced onSaved={onSaved} />);
  fireEvent.change(screen.getByTestId('ms-web-brave-key'), { target: { value: 'NEW-KEY' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/secrets/web-search-brave`, { value: 'NEW-KEY' }),
  );
  expect(secrets['web-search-brave']).toBe('NEW-KEY');
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent(
      'com_mindstone_web_provider_saved',
    ),
  );
  expect(mockPatch).toHaveBeenLastCalledWith(`${BASE}/config/tools?ifMatch=%22e2%22`, {
    web: { search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE, url: null } },
  });
});

it('a key stored, then the config save refused: says only that the key was stored and the settings unchanged', async () => {
  config = { tools: { web: { search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE } } } };
  gatewayEtag = '"e9"';
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-brave-key'), { target: { value: 'NEW-KEY' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(
      'com_mindstone_stale_save com_mindstone_web_key_stored_only',
    ),
  );
  expect(secrets['web-search-brave']).toBe('NEW-KEY');
  expect(config).toEqual({
    tools: { web: { search: { provider: 'brave', tokenFile: BRAVE_TOKEN_FILE } } },
  });
});

it('a key stored, then no answer in time (504): no claim that the settings were not changed', async () => {
  patchTimesOut = true;
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'brave' } });
  fireEvent.change(screen.getByTestId('ms-web-brave-key'), { target: { value: 'KEY' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('it may still finish'));
  expect(secrets['web-search-brave']).toBe('KEY');
  expect(screen.getByRole('alert')).not.toHaveTextContent('com_mindstone_web_key_stored_only');
});

it('a refusal with no key stored adds no note', async () => {
  gatewayEtag = '"e9"';
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'searxng' } });
  fireEvent.change(screen.getByTestId('ms-web-searxng-url'), {
    target: { value: 'http://s:8080' },
  });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_stale_save'),
  );
  expect(screen.getByRole('alert')).not.toHaveTextContent('com_mindstone_web_key_stored_only');
});

it('a key the secrets endpoint refuses is not referred to by the config', async () => {
  secretFails = true;
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'brave' } });
  fireEvent.change(screen.getByTestId('ms-web-brave-key'), { target: { value: 'KEY' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_not_saved disk full'),
  );
  expect(mockPatch).not.toHaveBeenCalled();
  expect(config).toEqual({});
  expect(screen.getByTestId('ms-web-brave-key')).toHaveValue('KEY');
});

it("shows the gateway's sentence when it refuses to store the Brave key (409), and changes no settings", async () => {
  secretRefusal = { status: 409, data: { ok: false, error: nameFolded('web-search-brave') } };
  renderCard(true);
  fireEvent.change(screen.getByTestId('ms-web-provider-select'), { target: { value: 'brave' } });
  fireEvent.change(screen.getByTestId('ms-web-brave-key'), { target: { value: 'KEY' } });
  fireEvent.click(screen.getByTestId('ms-web-provider-save'));
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByTestId('ms-web-result')).toHaveTextContent(nameFolded('web-search-brave')),
  );
  expect(screen.getByTestId('ms-web-result')).not.toHaveTextContent(
    'com_mindstone_web_key_stored_only',
  );
  expect(mockPatch).not.toHaveBeenCalled();
});
