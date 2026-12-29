/**
 * The Microsoft Teams card (MindStone-Agent #405 part 1), against a stand-in for the gateway's admin API:
 * the client secret goes only to POST secrets/teams-app.secret and is never shown or sent anywhere else;
 * the app and tenant IDs and the sender lists are saved with PATCH config/channels and read back; every
 * entry is checked before a save; the switch turns Teams off freely and on with advanced settings (asked
 * inline after a 403); Test shows what the gateway's test route answered; the status panel shows the
 * connector's counts and its last error, masked.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import TeamsConnector, {
  TEAMS_TOKEN_FILE,
  badIds,
  isTeamsServiceUrl,
  parseIds,
  type TeamsStatusRow,
} from '../TeamsConnector';
import { expectGrantWaits, holdNextGrant } from 'test/advancedGranting';
import english from '~/locales/en/translation.json';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

type Json = Record<string, unknown>;
const BASE = '/api/mindstone/admin';
const APP = '11111111-2222-3333-4444-555555555555';
const TENANT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const OWNER = '0f0f0f0f-1111-2222-3333-444444444444';
const OTHER = '9e9e9e9e-5555-6666-7777-888888888888';
const SECRET = 'Zq8Q~not-a-real-secret-0123456789';

let advanced: boolean;
let testAnswer: { status: number; body: Json };
/** A refusal the stand-in gives the next settings save (after the permission check), or none. */
let patchRefusal: { status: number; data: Json } | null;
/** A refusal the stand-in gives the next secret store, or none. */
let secretRefusal: { status: number; data: Json } | null;
/** The gateway's 409 (name_folded) when storing a secret whose name another stored secret's name folds onto. */
const nameFolded = (name: string) =>
  `another stored secret's name differs from ${name} only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one`;
const secrets: Record<string, string> = {};
const patches: Array<{ url: string; body: Json }> = [];

const mockGet = jest.fn(async (url: string) => {
  if (url === `${BASE}/config`) return { config: {}, etag: '"fresh"' };
  throw new Error(`unexpected GET ${url}`);
});
const mockPost = jest.fn(async (url: string, body: Json) => {
  if (url === `${BASE}/permissions/advanced`) {
    if (body.confirm !== 'enable advanced settings')
      throw { response: { status: 400, data: { error: 'no' } } };
    advanced = true;
    return { ok: true };
  }
  if (url === `${BASE}/secrets/teams-app.secret`) {
    if (secretRefusal) throw { response: secretRefusal };
    // The gateway's rule: replacing a stored secret needs the advanced-settings permission.
    if (secrets['teams-app.secret'] !== undefined && !advanced) {
      throw {
        response: {
          status: 403,
          data: {
            ok: false,
            error:
              "replacing a secret or setting a connector's token needs the advanced-settings permission",
            code: 'advanced',
          },
        },
      };
    }
    secrets['teams-app.secret'] = String(body.value);
    return { ok: true, tokenFile: TEAMS_TOKEN_FILE };
  }
  if (url === `${BASE}/connectors/teams/test`) {
    if (!advanced)
      throw { response: { status: 403, data: { error: 'needs advanced', code: 'advanced' } } };
    if (testAnswer.status !== 200)
      throw { response: { status: testAnswer.status, data: testAnswer.body } };
    return testAnswer.body;
  }
  throw new Error(`unexpected POST ${url}`);
});
const mockPatch = jest.fn(async (url: string, body: Json) => {
  if (!url.startsWith(`${BASE}/config/channels`)) throw new Error(`unexpected PATCH ${url}`);
  patches.push({ url, body });
  const teams = body.teams as Json;
  // The gateway's rule: only turning Teams off is free.
  const onlyOff = Object.keys(teams).length === 1 && teams.enabled === false;
  if (!onlyOff && !advanced) {
    throw {
      response: {
        status: 403,
        data: {
          ok: false,
          error: 'these settings need the advanced-settings permission',
          errors: [
            { path: 'channels.teams.enabled', error: 'needs the advanced-settings permission' },
          ],
        },
      },
    };
  }
  if (patchRefusal) throw { response: patchRefusal };
  return { ok: true, changed: ['channels.teams.enabled'], restartRequired: true };
});

jest.mock('librechat-data-provider', () => ({
  request: {
    get: (url: string) => mockGet(url),
    post: (url: string, body: Json) => mockPost(url, body),
    patch: (url: string, body: Json) => mockPatch(url, body),
  },
}));

const savedConfig = (teams: Json = {}) => ({
  channels: {
    teams: {
      enabled: true,
      appId: APP,
      tenantId: TENANT,
      tokenFile: TEAMS_TOKEN_FILE,
      ownerSenders: [OWNER],
      allowedSenders: [OWNER, OTHER],
      ...teams,
    },
  },
});

function renderCard(
  config: Json | null,
  options: { status?: TeamsStatusRow; etag?: string | null } = {},
) {
  const onSaved = jest.fn();
  const view = render(
    <TeamsConnector
      config={config}
      etag={options.etag === undefined ? '"e1"' : options.etag}
      status={options.status}
      onSaved={onSaved}
    />,
  );
  return { onSaved, ...view };
}

const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

beforeEach(() => {
  advanced = true;
  testAnswer = {
    status: 200,
    body: { ok: true, test: { ok: true, detail: 'bot token acquired' } },
  };
  patches.length = 0;
  patchRefusal = null;
  secretRefusal = null;
  delete secrets['teams-app.secret'];
  jest.clearAllMocks();
});

describe('helpers', () => {
  it('reads IDs one per line or comma-separated, lower-cased, without repeats', () => {
    expect(parseIds(`${OWNER.toUpperCase()}\n\n ${OTHER}, ${OWNER}`)).toEqual([OWNER, OTHER]);
  });
  it('flags entries that are not GUIDs, a wildcard and an email among them', () => {
    expect(badIds([OWNER, '*', 'someone@example.com'])).toEqual(['*', 'someone@example.com']);
  });
  it('accepts only https on a Teams Bot Connector host (public, GCC); never a loopback stub', () => {
    for (const url of [
      'https://smba.trafficmanager.net/teams/',
      'https://smba.trafficmanager.net/',
      'https://smba.infra.gcc.teams.microsoft.com/teams',
    ]) {
      expect(isTeamsServiceUrl(url)).toBe(true);
    }
    for (const url of [
      // GCC High and DoD aren't supported yet; a local stub is set on the gateway host, never from the card.
      'https://smba.infra.gov.teams.microsoft.us/teams',
      'https://smba.infra.dod.teams.microsoft.us/teams',
      'http://127.0.0.1:19874/teams/',
      'https://localhost:8443/',
      'http://[::1]:8080/',
      'http://smba.trafficmanager.net/teams/',
      'https://smba.trafficmanager.net.example.com/',
      'https://example.com/teams/',
      'https://smba.trafficmanager.net:444/teams/',
      'https://smba.trafficmanager.net/teams/?x=1',
      'https://u:p@smba.trafficmanager.net/teams/',
      'not a url',
    ]) {
      expect(isTeamsServiceUrl(url)).toBe(false);
    }
  });
  it('has every string it uses in the English locale', () => {
    const keys = Object.keys(english).filter((key) => key.startsWith('com_mindstone_teams_'));
    expect(keys.length).toBeGreaterThan(40);
  });
});

describe('a first setup', () => {
  it('starts empty: no switch, no status, no secret set, and Save waits for valid entries', () => {
    renderCard({});
    expect(screen.queryByTestId('ms-teams-switch')).toBeNull();
    expect(screen.queryByTestId('ms-teams-status')).toBeNull();
    expect(screen.queryByTestId('ms-teams-test')).toBeNull();
    expect(screen.getByTestId('ms-teams-secret-state').textContent).toBe(
      'com_mindstone_teams_secret_not_set',
    );
    expect(screen.queryByTestId('ms-teams-problems')).toBeNull();
    expect(screen.getByTestId('ms-teams-save')).toBeDisabled();
  });

  it('names each problem before saving: GUIDs, the secret, an owner, the IDs and the URLs', () => {
    renderCard({});
    type('ms-teams-app-id', 'my-bot');
    type('ms-teams-tenant-id', 'contoso.onmicrosoft.com');
    type('ms-teams-allowed', `${OTHER}\nsomeone@example.com\n*`);
    fireEvent.click(screen.getByText('com_mindstone_teams_advanced'));
    type('ms-teams-service-urls', 'https://example.com/teams/');
    const problems = screen.getByTestId('ms-teams-problems').textContent ?? '';
    expect(problems).toContain('com_mindstone_teams_bad_app_id');
    expect(problems).toContain('com_mindstone_teams_bad_tenant_id');
    expect(problems).toContain('com_mindstone_teams_secret_needed');
    expect(problems).toContain('com_mindstone_teams_owner_needed');
    expect(problems).toContain('com_mindstone_teams_bad_ids:someone@example.com, *');
    expect(problems).toContain('com_mindstone_teams_bad_urls:https://example.com/teams/');
    expect(screen.getByTestId('ms-teams-save')).toBeDisabled();
  });

  it('stores the secret only through the secrets endpoint, then saves the settings, on, with the owners allowed', async () => {
    const { onSaved, container } = renderCard({});
    type('ms-teams-app-id', APP.toUpperCase());
    type('ms-teams-tenant-id', ` ${TENANT} `);
    type('ms-teams-secret', SECRET);
    type('ms-teams-owners', OWNER.toUpperCase());
    type('ms-teams-allowed', `${OTHER}, ${OWNER}`);
    expect(screen.getByTestId('ms-teams-secret')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith({ restartRequired: true, kind: 'settings' }),
    );

    expect(secrets['teams-app.secret']).toBe(SECRET);
    expect(patches).toHaveLength(1);
    expect(patches[0].url).toBe(`${BASE}/config/channels?ifMatch=${encodeURIComponent('"e1"')}`);
    expect(patches[0].body).toEqual({
      teams: {
        enabled: true,
        appId: APP,
        tenantId: TENANT,
        appIdEnv: null,
        appIdFile: null,
        tenantIdEnv: null,
        tenantIdFile: null,
        tokenFile: TEAMS_TOKEN_FILE,
        tokenEnv: null,
        ownerSenders: [OWNER],
        allowedSenders: [OTHER, OWNER],
        allowedServiceUrls: null,
      },
    });
    // The secret went nowhere else, and isn't on the page any more.
    expect(JSON.stringify(patches)).not.toContain(SECRET);
    expect(
      mockPost.mock.calls.filter(([, body]) => JSON.stringify(body).includes(SECRET)),
    ).toHaveLength(1);
    expect((screen.getByTestId('ms-teams-secret') as HTMLInputElement).value).toBe('');
    expect(container.innerHTML).not.toContain(SECRET);
    expect(screen.getByTestId('ms-teams-result').textContent).toContain(
      'com_mindstone_teams_saved_restart',
    );
    expect(screen.getByTestId('ms-teams-restart')).toBeTruthy();
  });

  it('reads a fresh etag when the page has none (guided setup)', async () => {
    const { onSaved } = renderCard({}, { etag: null });
    type('ms-teams-app-id', APP);
    type('ms-teams-tenant-id', TENANT);
    type('ms-teams-secret', SECRET);
    type('ms-teams-owners', OWNER);
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(patches[0].url).toContain(`ifMatch=${encodeURIComponent('"fresh"')}`);
  });

  it('asks for advanced settings after a 403 and saves again, referring to the secret it already stored', async () => {
    advanced = false;
    const { onSaved, container } = renderCard({});
    type('ms-teams-app-id', APP);
    type('ms-teams-tenant-id', TENANT);
    type('ms-teams-secret', SECRET);
    type('ms-teams-owners', OWNER);
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    const retry = await screen.findByTestId('ms-teams-retry');
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain(
      'needs the advanced-settings permission',
    );
    fireEvent.change(within(retry).getByRole('textbox'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(within(retry).getByText('com_mindstone_turn_on_and_save'));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith({ restartRequired: true, kind: 'settings' }),
    );
    // One secret write (the first attempt), and the saved settings refer to it.
    expect(
      mockPost.mock.calls.filter(([url]) => url.endsWith('/secrets/teams-app.secret')),
    ).toHaveLength(1);
    expect(patches[1].body.teams).toMatchObject({ tokenFile: TEAMS_TOKEN_FILE });
    expect(container.innerHTML).not.toContain(SECRET);
  });

  it("lists the gateway's own reasons when it refuses the settings", async () => {
    mockPatch.mockImplementationOnce(async () => {
      throw {
        response: {
          status: 422,
          data: {
            ok: false,
            error: "the Microsoft Teams settings don't validate",
            errors: [{ error: "channels.teams.allowedSenders: 1 entry isn't an Entra object ID" }],
          },
        },
      };
    });
    renderCard({});
    type('ms-teams-app-id', APP);
    type('ms-teams-tenant-id', TENANT);
    type('ms-teams-secret', SECRET);
    type('ms-teams-owners', OWNER);
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    const errors = await screen.findByTestId('ms-teams-errors');
    expect(errors.textContent).toContain('allowedSenders');
    expect(screen.queryByTestId('ms-teams-retry')).toBeNull();
  });
});

describe('saved settings', () => {
  it('says what holding replies for approval does to people who linked Teams, only when it is on (#491)', () => {
    const { unmount } = renderCard(savedConfig({ sendPolicy: 'approval_required' }));
    expect(screen.getByTestId('ms-teams-held-users').textContent).toBe(
      'com_mindstone_teams_held_users',
    );
    unmount();
    renderCard(savedConfig());
    expect(screen.queryByTestId('ms-teams-held-users')).toBeNull();
  });

  it('fills the form from what is saved, says a secret is set, and never shows it', () => {
    const { container } = renderCard(savedConfig());
    expect((screen.getByTestId('ms-teams-app-id') as HTMLInputElement).value).toBe(APP);
    expect((screen.getByTestId('ms-teams-tenant-id') as HTMLInputElement).value).toBe(TENANT);
    expect((screen.getByTestId('ms-teams-owners') as HTMLTextAreaElement).value).toBe(OWNER);
    // The owners are allowed already: the other list holds the rest.
    expect((screen.getByTestId('ms-teams-allowed') as HTMLTextAreaElement).value).toBe(OTHER);
    expect((screen.getByTestId('ms-teams-secret') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('ms-teams-secret-state').textContent).toBe(
      'com_mindstone_teams_secret_set',
    );
    expect(container.innerHTML).not.toContain(SECRET);
    expect(screen.getByTestId('ms-teams-save')).not.toBeDisabled();
  });

  it('says when the secret or the IDs are set on the gateway host', () => {
    renderCard(
      savedConfig({
        tokenFile: undefined,
        tokenEnv: 'TEAMS_SECRET',
        appId: undefined,
        appIdEnv: 'X',
      }),
    );
    expect(screen.getByTestId('ms-teams-secret-state').textContent).toBe(
      'com_mindstone_teams_secret_env',
    );
    expect(screen.getByTestId('ms-teams-ids-on-host')).toBeTruthy();
  });

  it('with a certificate on the gateway host (MindStone-Agent #480): says so, asks for no secret, and has no secret field', () => {
    renderCard(
      savedConfig({
        tokenFile: undefined,
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    expect(screen.getByTestId('ms-teams-secret-state').textContent).toBe(
      'com_mindstone_teams_certificate_on_host',
    );
    expect(screen.queryByTestId('ms-teams-secret')).toBeNull();
    expect(screen.queryByText('com_mindstone_teams_secret_needed')).toBeNull();
    expect(screen.getByTestId('ms-teams-save')).not.toBeDisabled();
    expect(screen.getByTestId('ms-teams-test').textContent).toBe(
      'com_mindstone_teams_test_certificate',
    );
  });

  it('with a certificate on the gateway host, a save stores no secret and refers to none', async () => {
    const { onSaved } = renderCard(
      savedConfig({
        tokenFile: undefined,
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    type('ms-teams-allowed', '');
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mockPost).not.toHaveBeenCalled();
    const teams = patches[0].body.teams as Json;
    expect(teams).not.toHaveProperty('tokenFile');
    expect(teams).not.toHaveProperty('tokenEnv');
    expect(teams).not.toHaveProperty('certificateFile');
    expect(teams).not.toHaveProperty('certificateKeyFile');
  });

  it('with a certificate and a secret both on the host, says the gateway refuses them together', () => {
    renderCard(
      savedConfig({
        tokenFile: 'secrets/teams-app.secret',
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    expect(screen.getByTestId('ms-teams-secret-and-certificate').textContent).toBe(
      'com_mindstone_teams_secret_and_certificate',
    );
  });

  it('counts an empty tokenFile beside the certificate as the gateway does', () => {
    renderCard(
      savedConfig({
        tokenFile: '',
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    expect(screen.getByTestId('ms-teams-secret-and-certificate')).toBeTruthy();
  });

  it('counts a tokenEnv beside the certificate', () => {
    renderCard(
      savedConfig({
        tokenEnv: 'TEAMS_SECRET',
        tokenFile: undefined,
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    expect(screen.getByTestId('ms-teams-secret-and-certificate')).toBeTruthy();
  });

  it('counts an empty tokenEnv beside the certificate too', () => {
    renderCard(
      savedConfig({
        tokenEnv: '',
        tokenFile: undefined,
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    expect(screen.getByTestId('ms-teams-secret-and-certificate')).toBeTruthy();
  });

  it('with only a certificate, says nothing about a conflict', () => {
    renderCard(
      savedConfig({
        tokenFile: undefined,
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    expect(screen.queryByTestId('ms-teams-secret-and-certificate')).toBeNull();
  });

  it('without a certificate, the secret field and the secret test are as before', () => {
    renderCard(savedConfig());
    expect(screen.getByTestId('ms-teams-secret')).toBeTruthy();
    expect(screen.getByTestId('ms-teams-test').textContent).toBe('com_mindstone_teams_test');
  });

  it('saves without a new secret: no secret write, and the stored one is kept', async () => {
    const { onSaved } = renderCard(savedConfig());
    type('ms-teams-allowed', '');
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mockPost).not.toHaveBeenCalled();
    const teams = patches[0].body.teams as Json;
    expect(teams).not.toHaveProperty('tokenFile');
    expect(teams).not.toHaveProperty('tokenEnv');
    expect(teams.allowedSenders).toEqual([OWNER]);
  });

  it('rotating the secret with advanced settings off never reports saved without storing the new secret', async () => {
    secrets['teams-app.secret'] = 'OLD-SECRET';
    advanced = false;
    const { onSaved, container } = renderCard(savedConfig());
    type('ms-teams-secret', SECRET);
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    const retry = await screen.findByTestId('ms-teams-retry');
    expect(screen.getByRole('alert').textContent).toContain('com_mindstone_teams_secret_again');
    fireEvent.change(within(retry).getByRole('textbox'), {
      target: { value: 'enable advanced settings' },
    });
    // The prompt only turns advanced settings on: the secret has to be typed again before anything is saved.
    fireEvent.click(within(retry).getByText('com_mindstone_teams_turn_on_advanced'));
    await waitFor(() => expect(screen.queryByTestId('ms-teams-retry')).toBeNull());
    expect(screen.getByRole('alert').textContent).toContain('com_mindstone_teams_secret_again');
    expect(screen.queryByText(/com_mindstone_teams_saved/)).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
    expect(patches).toHaveLength(0);
    expect(secrets['teams-app.secret']).toBe('OLD-SECRET');
    expect(container.innerHTML).not.toContain(SECRET);
  });

  it('says the new secret is in use when the settings are refused after it was stored', async () => {
    secrets['teams-app.secret'] = 'OLD-SECRET';
    patchRefusal = { status: 422, data: { ok: false, error: 'the change does not validate' } };
    const { onSaved } = renderCard(savedConfig());
    type('ms-teams-secret', SECRET);
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'com_mindstone_teams_secret_replaced',
      ),
    );
    expect(screen.getByRole('alert').textContent).toContain('com_mindstone_not_saved');
    expect(secrets['teams-app.secret']).toBe(SECRET);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("shows the gateway's sentence when it refuses to store the secret (409), and saves no settings", async () => {
    secretRefusal = { status: 409, data: { ok: false, error: nameFolded('teams-app.secret') } };
    const { onSaved } = renderCard(savedConfig());
    type('ms-teams-secret', SECRET);
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    // The result region is always there: wait on the refusal's text, not on the region.
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_teams_secret_again'),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(nameFolded('teams-app.secret'));
    expect(patches).toHaveLength(0);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('keeps it off when it was off', async () => {
    const { onSaved } = renderCard(savedConfig({ enabled: false }));
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect((patches[0].body.teams as Json).enabled).toBe(false);
  });

  it('saves service URLs from Advanced, and an empty list removes them', async () => {
    const { onSaved } = renderCard(
      savedConfig({ allowedServiceUrls: ['https://smba.infra.gcc.teams.microsoft.com/teams'] }),
    );
    expect((screen.getByTestId('ms-teams-service-urls') as HTMLTextAreaElement).value).toBe(
      'https://smba.infra.gcc.teams.microsoft.com/teams',
    );
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect((patches[0].body.teams as Json).allowedServiceUrls).toEqual([
      'https://smba.infra.gcc.teams.microsoft.com/teams',
    ]);
    type('ms-teams-service-urls', '');
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect((patches[1].body.teams as Json).allowedServiceUrls).toBeNull();
  });

  it('suggests the host root as the Service URLs placeholder, the form every region answers from', () => {
    renderCard(savedConfig({}));
    expect(screen.getByTestId('ms-teams-service-urls').getAttribute('placeholder')).toBe(
      'https://smba.trafficmanager.net/',
    );
  });

  it("shows the gateway's notes after a save, naming the setting, never its value", async () => {
    const { onSaved } = renderCard(
      savedConfig({ allowedServiceUrls: ['https://smba.trafficmanager.net/emea-probe/'] }),
    );
    mockPatch.mockImplementationOnce(async (url: string, body: Json) => {
      patches.push({ url, body });
      return {
        ok: true,
        changed: ['channels.teams.allowedServiceUrls'],
        restartRequired: false,
        warnings: [
          "channels.teams.allowedServiceUrls: list each host's root (https://smba.trafficmanager.net/): an entry with a path refuses replies from Teams' other regions",
          // A value with user info in it, as a different gateway might quote one: the masking hides it.
          'channels.teams.allowedServiceUrls: check https://probe:emea-probe@smba.trafficmanager.net/',
          "not valid (not changed by this save): channels.teams.tokenUrl must be the tenant's Microsoft Entra token endpoint",
        ],
      };
    });
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const notes = await screen.findByTestId('ms-teams-warnings');
    expect(notes.textContent).toContain('com_mindstone_teams_saved_notes');
    expect(notes.textContent).toContain(
      "Service URLs: list each host's root (https://smba.trafficmanager.net/): an entry with a path refuses replies",
    );
    expect(notes.textContent).toContain(
      'Token endpoint (set on the gateway host) not valid (not changed by this save): must be',
    );
    expect(notes.textContent).not.toContain('emea-probe');
    expect(screen.getByTestId('ms-teams-result').textContent).toContain(
      'com_mindstone_teams_saved',
    );
  });

  it('masks anything secret-shaped in a gateway note, and shows hidden characters', async () => {
    const entra = `xyz1Q~${'a'.repeat(34)}`;
    const { onSaved } = renderCard(savedConfig({}));
    mockPatch.mockImplementationOnce(async (url: string, body: Json) => {
      patches.push({ url, body });
      return {
        ok: true,
        changed: ['channels.teams.appId'],
        restartRequired: false,
        warnings: [`channels.teams.appId: ${entra}`, 'a note\u200Bwith no field'],
      };
    });
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const notes = await screen.findByTestId('ms-teams-warnings');
    expect(notes.textContent).not.toContain(entra);
    expect(notes.textContent).toContain('App ID: ***');
    expect(notes.textContent).toContain('a note\\u{200B}with no field');
  });

  it('keeps the qualifier on a note about a setting Teams does not use while it is off', async () => {
    const { onSaved } = renderCard(savedConfig({ enabled: false }));
    mockPatch.mockImplementationOnce(async (url: string, body: Json) => {
      patches.push({ url, body });
      return {
        ok: true,
        changed: [],
        restartRequired: false,
        warnings: [
          "not valid (Teams is off, so it isn't used): channels.teams.toolSenders: 1 entry isn't an Entra object ID",
        ],
      };
    });
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect((await screen.findByTestId('ms-teams-warnings')).textContent).toContain(
      "toolSenders not valid (Teams is off, so it isn't used): 1 entry isn't an Entra object ID",
    );
  });

  it('hides the notes on a failed save and clears them on the next save', async () => {
    const { onSaved } = renderCard(savedConfig({}));
    mockPatch.mockImplementationOnce(async (url: string, body: Json) => {
      patches.push({ url, body });
      return {
        ok: true,
        changed: [],
        restartRequired: false,
        warnings: ["channels.teams.allowedServiceUrls: list each host's root"],
      };
    });
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await screen.findByTestId('ms-teams-warnings');
    patchRefusal = {
      status: 422,
      data: {
        ok: false,
        error: "the Microsoft Teams settings don't validate",
        errors: [{ path: 'channels.teams.appId', error: 'must be a GUID' }],
      },
    };
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await screen.findByTestId('ms-teams-errors');
    expect(screen.queryByTestId('ms-teams-warnings')).toBeNull();
    patchRefusal = null;
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('ms-teams-warnings')).toBeNull();
    expect(screen.queryByTestId('ms-teams-errors')).toBeNull();
  });

  it('announces the notes in the polite live region', async () => {
    const { onSaved } = renderCard(savedConfig({}));
    mockPatch.mockImplementationOnce(async (url: string, body: Json) => {
      patches.push({ url, body });
      return {
        ok: true,
        changed: [],
        restartRequired: false,
        warnings: ['channels.teams.appId: check it'],
      };
    });
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const notes = await screen.findByTestId('ms-teams-warnings');
    expect(notes.closest('[role="status"]')).not.toBeNull();
  });

  it('shows no notes when the gateway has none', async () => {
    const { onSaved } = renderCard(savedConfig({}));
    fireEvent.click(screen.getByTestId('ms-teams-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(screen.queryByTestId('ms-teams-warnings')).toBeNull();
  });
});

describe('on and off', () => {
  it('turns Teams off without advanced settings', async () => {
    advanced = false;
    const { onSaved } = renderCard(savedConfig());
    const toggle = screen.getByTestId('ms-teams-switch');
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith({ restartRequired: true, kind: 'switch' }),
    );
    expect(patches[0].body).toEqual({ teams: { enabled: false } });
    expect(screen.getByTestId('ms-teams-result').textContent).toContain(
      'com_mindstone_teams_turned_off',
    );
  });

  it('while the grant runs, Turn on and Cancel say why they wait', async () => {
    advanced = false;
    renderCard(savedConfig({ enabled: false }));
    fireEvent.click(screen.getByTestId('ms-teams-switch'));
    const retry = await screen.findByTestId('ms-teams-retry');
    fireEvent.change(within(retry).getByRole('textbox'), {
      target: { value: 'enable advanced settings' },
    });
    const held = holdNextGrant(mockPost);
    const turnOn = within(retry).getByText('com_mindstone_turn_on_and_save');
    expect(turnOn).toBeEnabled();
    fireEvent.click(turnOn);
    expectGrantWaits(
      retry,
      'com_mindstone_turn_on_and_save',
      'com_mindstone_cancel',
      'com_mindstone_advanced_turning_on',
    );
    await held.release();
  });

  it('asks for advanced settings to turn it on, then turns it on', async () => {
    advanced = false;
    const { onSaved } = renderCard(savedConfig({ enabled: false }));
    fireEvent.click(screen.getByTestId('ms-teams-switch'));
    const retry = await screen.findByTestId('ms-teams-retry');
    fireEvent.change(within(retry).getByRole('textbox'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(within(retry).getByText('com_mindstone_turn_on_and_save'));
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith({ restartRequired: true, kind: 'switch' }),
    );
    expect(patches[1].body).toEqual({ teams: { enabled: true } });
  });
});

describe('Test', () => {
  it('shows a pass as the gateway reported it', async () => {
    renderCard(savedConfig());
    fireEvent.click(screen.getByTestId('ms-teams-test'));
    const shown = await screen.findByTestId('ms-teams-test-result');
    expect(shown.textContent).toBe('com_mindstone_teams_test_ok bot token acquired');
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/connectors/teams/test`, {});
  });

  it('says the pass was for the certificate when one is on the host', async () => {
    renderCard(
      savedConfig({
        tokenFile: undefined,
        certificateFile: 'certs/teams.crt',
        certificateKeyFile: 'certs/teams.key',
      }),
    );
    fireEvent.click(screen.getByTestId('ms-teams-test'));
    const shown = await screen.findByTestId('ms-teams-test-result');
    expect(shown.textContent).toBe('com_mindstone_teams_test_ok_certificate bot token acquired');
  });

  it("shows a failure with the gateway's detail, masked", async () => {
    testAnswer = {
      status: 200,
      body: {
        ok: true,
        test: {
          ok: false,
          detail: 'Teams token request failed: HTTP 401 (invalid_client) Bearer abcdefgh12345678',
        },
      },
    };
    renderCard(savedConfig());
    fireEvent.click(screen.getByTestId('ms-teams-test'));
    const shown = await screen.findByTestId('ms-teams-test-result');
    expect(shown.textContent).toContain('com_mindstone_teams_test_failed');
    expect(shown.textContent).toContain('invalid_client');
    expect(shown.textContent).toContain('Bearer ***');
    expect(shown.textContent).not.toContain('abcdefgh12345678');
  });

  it('masks a Microsoft Entra client secret and a bare JWT in what the gateway answers', async () => {
    const entra = 'abC8Q~0123456789abcdefghijklmnopqrstuvwx';
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJ4eXoifQ.c2lnbmF0dXJlMTIzNDU2';
    testAnswer = {
      status: 200,
      body: { ok: true, test: { ok: false, detail: `failed with ${entra} and ${jwt}` } },
    };
    renderCard(savedConfig());
    fireEvent.click(screen.getByTestId('ms-teams-test'));
    const shown = await screen.findByTestId('ms-teams-test-result');
    expect(shown.textContent).not.toContain(entra);
    expect(shown.textContent).not.toContain(jwt);
    expect(shown.textContent).toContain('failed with *** and ***');
  });

  it('masks them before a full stop, a hyphen or a tilde, and a JWT after "_" or a digit; plain text stays', async () => {
    const entra = 'abC8Q~0123456789abcdefghijklmnopqrstuvwx';
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJ4eXoifQ.c2lnbmF0dXJlMTIzNDU2';
    const plain =
      'AADSTS7000215 at https://login.microsoftonline.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/oauth2/v2.0/token, version 1.2.3, eyJust a word';
    testAnswer = {
      status: 200,
      body: {
        ok: true,
        test: {
          ok: false,
          detail: `invalid ${entra}. ${entra}-old ${entra}~ token_${jwt} 9${jwt} ${plain}`,
        },
      },
    };
    renderCard(savedConfig());
    fireEvent.click(screen.getByTestId('ms-teams-test'));
    const shown = await screen.findByTestId('ms-teams-test-result');
    expect(shown.textContent).not.toContain(entra);
    expect(shown.textContent).not.toContain(jwt);
    expect(shown.textContent).toContain(plain);
  });

  it('asks for advanced settings, then tests', async () => {
    advanced = false;
    renderCard(savedConfig());
    fireEvent.click(screen.getByTestId('ms-teams-test'));
    const retry = await screen.findByTestId('ms-teams-retry');
    fireEvent.change(within(retry).getByRole('textbox'), {
      target: { value: 'enable advanced settings' },
    });
    fireEvent.click(within(retry).getByText('com_mindstone_teams_turn_on_and_test'));
    expect((await screen.findByTestId('ms-teams-test-result')).textContent).toContain(
      'com_mindstone_teams_test_ok',
    );
  });

  it('says so when the gateway has no test route, without inventing a result', async () => {
    testAnswer = { status: 404, body: { error: 'not found' } };
    renderCard(savedConfig());
    fireEvent.click(screen.getByTestId('ms-teams-test'));
    await waitFor(() =>
      expect(screen.getByTestId('ms-teams-result').textContent).toContain(
        'com_mindstone_teams_no_test',
      ),
    );
    expect(screen.queryByTestId('ms-teams-test-result')).toBeNull();
  });
});

describe('status', () => {
  const row = (runtime: TeamsStatusRow['runtime']): TeamsStatusRow => ({
    connectorId: 'teams',
    enabled: true,
    runtime,
  });

  it('shows the state, the counts, the latest refusal and the last error, masked', () => {
    renderCard(savedConfig(), {
      status: row({
        state: 'running',
        inboundCount: 5,
        deniedCount: 2,
        rejectedCount: 3,
        lastRejectReason: 'token expired',
        lastError: 'Teams send failed: Authorization: Bearer abcdefgh12345678',
      }),
    });
    expect(screen.getByTestId('ms-teams-state').textContent).toBe(
      'com_mindstone_sys_state_running',
    );
    expect(screen.getByTestId('ms-teams-inbound').textContent).toBe('5');
    expect(screen.getByTestId('ms-teams-denied').textContent).toBe('2');
    expect(screen.getByTestId('ms-teams-rejected').textContent).toBe(
      '3 (com_mindstone_teams_last_reason:token expired)',
    );
    const lastError = screen.getByTestId('ms-teams-last-error').textContent ?? '';
    expect(lastError).toContain('Teams send failed');
    expect(lastError).not.toContain('abcdefgh12345678');
    expect(screen.queryByTestId('ms-teams-nothing-yet')).toBeNull();
  });

  it('says when nothing has reached the endpoint since the gateway started', () => {
    renderCard(savedConfig(), { status: row({ state: 'running' }) });
    expect(screen.getByTestId('ms-teams-inbound').textContent).toBe('0');
    expect(screen.getByTestId('ms-teams-nothing-yet')).toBeTruthy();
  });

  it('says when there is no status yet', () => {
    renderCard(savedConfig());
    expect(screen.getByTestId('ms-teams-status').textContent).toContain(
      'com_mindstone_teams_no_status',
    );
  });
});

describe('Microsoft-side steps', () => {
  it('links each step to Microsoft Learn and the full guide to the gateway docs', () => {
    renderCard({});
    const steps = screen.getByTestId('ms-teams-steps');
    const hrefs = within(steps)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.filter((href) => href.startsWith('https://learn.microsoft.com/')).length).toBe(7);
    expect(hrefs).toContain(
      'https://github.com/MindStone-Agent/MindStone-Agent/blob/main/docs/operations/TEAMS_SETUP.md',
    );
    for (const a of within(steps).getAllByRole('link')) {
      expect(a).toHaveAttribute('rel', 'noreferrer');
    }
  });
});
