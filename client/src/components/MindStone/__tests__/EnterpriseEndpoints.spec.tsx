/**
 * Enterprise model endpoints (MindStone-Agent #126): the form built from the
 * gateway's field list, the Providers page (list, Test, remove) and the
 * enterprise choice in guided setup. Keys go to the secrets endpoint first;
 * the registration only ever names them.
 */
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EnterpriseKind } from '../EnterpriseEndpointForm';
import { missingFields, registrationPlan } from '../EnterpriseEndpointForm';
import MindStoneOnboardingView from '../OnboardingView';
import MindStoneProvidersView from '../ProvidersView';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
/** Setup's Start a chat waits for the chat's lists; not under test here. */
jest.mock('../setupChatReady', () => ({
  useSetupChatLists: () => undefined,
  waitForSetupChat: () => Promise.resolve(),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
}));
jest.mock('~/hooks', () => {
  // One function, as the real hook keeps it.
  const localize = (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key;
  return { useLocalize: () => localize };
});

const BASE = '/api/mindstone/admin';
/** The gateway's 409 (name_folded) when storing a secret whose name another stored secret's name folds onto. */
const nameFolded = (name: string) =>
  `another stored secret's name differs from ${name} only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one`;
const AZURE: EnterpriseKind = {
  kind: 'azure-openai',
  providerId: 'enterprise-azure',
  name: 'Azure OpenAI / AI Foundry',
  listsModels: false,
  fields: [
    { name: 'endpoint', label: 'Endpoint', type: 'url', required: true },
    { name: 'models', label: 'Deployment names', type: 'list', required: true },
    { name: 'apiVersion', label: 'API version', type: 'text', required: false },
    { name: 'secret', label: 'API key', type: 'secret', required: true },
    {
      name: 'entraIdentity',
      label: 'Microsoft Entra ID / managed identity',
      type: 'text',
      required: false,
      planned: true,
      hint: 'Not available yet: an API key for now',
    },
  ],
};
const BEDROCK: EnterpriseKind = {
  kind: 'bedrock',
  providerId: 'enterprise-bedrock',
  name: 'Amazon Bedrock',
  listsModels: false,
  fields: [
    { name: 'region', label: 'Region', type: 'text', required: true },
    { name: 'models', label: 'Model ids', type: 'list', required: true },
    { name: 'bearerTokenSecret', label: 'Bedrock API key', type: 'secret', required: true },
  ],
};
const VERTEX: EnterpriseKind = {
  kind: 'vertex',
  providerId: 'enterprise-vertex',
  name: 'Google Vertex AI',
  listsModels: false,
  fields: [
    { name: 'models', label: 'Model ids', type: 'list', required: true },
    {
      name: 'secret',
      label: 'API key (express mode)',
      type: 'secret',
      required: 'one-of',
      group: 'key',
    },
    {
      name: 'serviceAccountSecret',
      label: 'Service account key (JSON)',
      type: 'secret',
      required: 'one-of',
      group: 'adc',
      multiline: true,
    },
    { name: 'project', label: 'Project id', type: 'text', required: 'one-of', group: 'adc' },
    { name: 'location', label: 'Location', type: 'text', required: 'one-of', group: 'adc' },
  ],
};
const GATEWAY: EnterpriseKind = {
  kind: 'enterprise-openai',
  providerId: 'enterprise-openai',
  name: 'OpenAI-compatible enterprise gateway',
  listsModels: true,
  fields: [
    { name: 'baseUrl', label: 'Base URL', type: 'url', required: true },
    { name: 'secret', label: 'API key', type: 'secret', required: true },
    { name: 'headers', label: 'Extra headers', type: 'headers', required: false },
    { name: 'models', label: 'Model ids', type: 'list', required: false },
  ],
};

let advancedSettings: boolean;
let registered: Array<Record<string, unknown>>;
let steps: Record<string, { done: boolean; detail: string }>;

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPatch.mockReset();
  mockDelete.mockReset();
  advancedSettings = true;
  steps = {};
  registered = [
    {
      providerId: 'ollama',
      name: 'Ollama (local)',
      baseUrl: 'http://localhost:11434/v1',
      modelCount: 2,
      auth: 'stored key',
    },
    {
      providerId: 'enterprise-azure',
      name: 'Azure OpenAI / AI Foundry',
      baseUrl: 'https://res.openai.azure.com',
      modelCount: 1,
      auth: 'stored credentials',
      kind: 'azure-openai',
    },
  ];
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${BASE}/permissions`) return { permissions: { advancedSettings } };
    if (url === `${BASE}/models`) {
      return {
        presets: [],
        providers: [],
        models: [],
        registered,
        enterprise: [AZURE, BEDROCK, VERTEX, GATEWAY],
      };
    }
    // The hosted-provider section of the Providers page (MindStone-Agent #98) reads its own list.
    if (url === `${BASE}/auth`) return { ok: true, providers: [] };
    if (url === `${BASE}/status`) return { ok: true, onboarded: false, profiles: [], steps };
    if (url === `${BASE}/config`) return { config: {}, etag: '"e1"' };
    throw new Error(`unexpected GET ${url}`);
  });
});

function renderProviders() {
  render(
    <MemoryRouter initialEntries={['/mindstone/providers']}>
      <Routes>
        <Route path="/mindstone/providers" element={<MindStoneProvidersView />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('registrationPlan', () => {
  it('names each key as a stored secret and never puts a value in the body', () => {
    const plan = registrationPlan(
      AZURE,
      {
        endpoint: ' https://res.openai.azure.com ',
        models: 'gpt-4o,\n gpt-4o-mini',
        secret: ' KEY with spaces ',
      },
      undefined,
      [],
    );
    expect(plan.body).toEqual({
      endpoint: 'https://res.openai.azure.com',
      models: ['gpt-4o', 'gpt-4o-mini'],
      secret: 'enterprise-azure.secret',
    });
    // A key keeps its exact characters.
    expect(plan.secrets).toEqual([{ name: 'enterprise-azure.secret', value: ' KEY with spaces ' }]);
    expect(JSON.stringify(plan.body)).not.toContain('KEY');
  });

  it('sends only the chosen credential group', () => {
    const values = {
      models: 'gemini-2.5-flash',
      secret: 'VERTEX-KEY',
      serviceAccountSecret: '{"type":"service_account"}',
      project: 'proj',
      location: 'us-central1',
    };
    const key = registrationPlan(VERTEX, values, 'key', []);
    expect(Object.keys(key.body).sort()).toEqual(['models', 'secret']);
    expect(key.secrets.map((s) => s.value)).toEqual(['VERTEX-KEY']);
    const adc = registrationPlan(VERTEX, values, 'adc', []);
    expect(Object.keys(adc.body).sort()).toEqual([
      'location',
      'models',
      'project',
      'serviceAccountSecret',
    ]);
    expect(adc.secrets.map((s) => s.value)).not.toContain('VERTEX-KEY');
  });

  it('sends a Bedrock API key as a stored secret, with no credential group to choose', () => {
    const plan = registrationPlan(
      BEDROCK,
      { region: 'us-east-1', models: 'm', bearerTokenSecret: 'BEDROCK-KEY' },
      undefined,
      [],
    );
    expect(plan.body).toEqual({
      region: 'us-east-1',
      models: ['m'],
      bearerTokenSecret: 'enterprise-bedrock.bearerTokenSecret',
    });
    expect(missingFields(BEDROCK, { region: 'r', models: 'm' }, undefined)).toEqual([
      'Bedrock API key',
    ]);
  });

  it('stores a secret header and sends a plain one as text', () => {
    const plan = registrationPlan(
      GATEWAY,
      { baseUrl: 'https://llm.example.com/v1', secret: 'K' },
      undefined,
      [
        { name: 'Ocp-Apim-Subscription-Key', value: 'SUB', secret: true },
        { name: 'X-Team', value: 'blue', secret: false },
        { name: '  ', value: 'ignored', secret: false },
      ],
    );
    expect(plan.body.headers).toEqual({
      'Ocp-Apim-Subscription-Key': { secret: 'enterprise-openai.header-ocp-apim-subscription-key' },
      'X-Team': 'blue',
    });
    expect(plan.secrets).toContainEqual({
      name: 'enterprise-openai.header-ocp-apim-subscription-key',
      value: 'SUB',
    });
    // No models typed: the gateway lists them.
    expect(plan.body).not.toHaveProperty('models');
  });

  it('asks for the chosen group, not the other one', () => {
    expect(missingFields(VERTEX, { models: 'm' }, 'key')).toEqual(['API key (express mode)']);
    expect(missingFields(VERTEX, { models: 'm' }, 'adc')).toEqual([
      'Service account key (JSON)',
      'Project id',
      'Location',
    ]);
    expect(missingFields(GATEWAY, { baseUrl: 'u', secret: 'k' }, undefined)).toEqual([]);
  });
});

/** Fills the Azure form with an endpoint, a deployment and a key, and sends it. */
function registerAzure() {
  const form = screen.getByTestId('ms-ent-form-azure-openai');
  fireEvent.change(within(form).getByLabelText('Endpoint'), {
    target: { value: 'https://res.openai.azure.com' },
  });
  fireEvent.change(within(form).getByLabelText('Deployment names'), {
    target: { value: 'gpt-4o' },
  });
  fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'AZ-KEY-1' } });
  fireEvent.click(within(form).getByRole('button', { name: 'com_mindstone_ent_register' }));
}

/** The secrets endpoint refuses the key with the gateway's 409; nothing else is expected. */
function refuseKeyStore() {
  mockPost.mockImplementation(async (url: string) => {
    if (url === `${BASE}/secrets/enterprise-azure.secret`) {
      throw {
        response: {
          status: 409,
          data: { ok: false, error: nameFolded('enterprise-azure.secret') },
        },
      };
    }
    throw new Error(`unexpected POST ${url}`);
  });
}

describe('the Providers page', () => {
  it('registers an endpoint: secrets first, then the provider by secret name; the typed key is cleared', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/providers/enterprise/azure-openai`) {
        return {
          ok: true,
          providerId: 'enterprise-azure',
          host: 'res.openai.azure.com',
          models: ['enterprise-azure/gpt-4o'],
        };
      }
      return { ok: true };
    });
    renderProviders();
    fireEvent.click(await screen.findByRole('radio', { name: 'Azure OpenAI / AI Foundry' }));
    const form = screen.getByTestId('ms-ent-form-azure-openai');
    const save = within(form).getByRole('button', { name: 'com_mindstone_ent_register' });
    expect(save).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('Endpoint'), {
      target: { value: 'https://res.openai.azure.com' },
    });
    fireEvent.change(within(form).getByLabelText('Deployment names'), {
      target: { value: 'gpt-4o' },
    });
    fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'AZ-KEY-1' } });
    expect(within(form).getByLabelText('API key')).toHaveAttribute('type', 'password');
    fireEvent.click(save);
    await screen.findByText(/com_mindstone_ent_registered enterprise-azure 1 res.openai.azure.com/);
    const urls = mockPost.mock.calls.map(([url]) => url);
    expect(urls).toEqual([
      `${BASE}/secrets/enterprise-azure.secret`,
      `${BASE}/providers/enterprise/azure-openai`,
    ]);
    expect(mockPost.mock.calls[0][1]).toEqual({ value: 'AZ-KEY-1' });
    expect(mockPost.mock.calls[1][1]).toEqual({
      endpoint: 'https://res.openai.azure.com',
      models: ['gpt-4o'],
      secret: 'enterprise-azure.secret',
    });
    expect(JSON.stringify(mockPost.mock.calls[1][1])).not.toContain('AZ-KEY-1');
  });

  it("shows the gateway's refusal and registers nothing more", async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url.startsWith(`${BASE}/providers/enterprise/`)) {
        throw {
          response: { status: 400, data: { ok: false, error: 'endpoint must be a public host' } },
        };
      }
      return { ok: true };
    });
    renderProviders();
    fireEvent.click(await screen.findByRole('radio', { name: 'Azure OpenAI / AI Foundry' }));
    const form = screen.getByTestId('ms-ent-form-azure-openai');
    fireEvent.change(within(form).getByLabelText('Endpoint'), {
      target: { value: 'https://10.0.0.1' },
    });
    fireEvent.change(within(form).getByLabelText('Deployment names'), {
      target: { value: 'gpt-4o' },
    });
    fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'K' } });
    fireEvent.click(within(form).getByRole('button', { name: 'com_mindstone_ent_register' }));
    expect(await screen.findByRole('status')).toHaveTextContent('endpoint must be a public host');
  });

  it("shows the gateway's sentence when it refuses to store the key (409), and registers nothing", async () => {
    refuseKeyStore();
    renderProviders();
    fireEvent.click(await screen.findByRole('radio', { name: 'Azure OpenAI / AI Foundry' }));
    registerAzure();
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(nameFolded('enterprise-azure.secret'));
    expect(status).not.toHaveTextContent('com_mindstone_not_saved');
    expect(mockPost.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/secrets/enterprise-azure.secret`,
    ]);
  });

  it('switches Vertex between an API key and a service account; Bedrock has no choice to make', async () => {
    renderProviders();
    fireEvent.click(await screen.findByRole('radio', { name: 'Google Vertex AI' }));
    const form = screen.getByTestId('ms-ent-form-vertex');
    expect(
      within(form).getByLabelText('API key (express mode)', { selector: 'input[type=password]' }),
    ).toBeInTheDocument();
    expect(
      within(form).queryByLabelText('Project id', { selector: 'input[type=text]' }),
    ).toBeNull();
    fireEvent.click(
      within(form).getByRole('radio', {
        name: 'Service account key (JSON) + Project id + Location',
      }),
    );
    expect(
      within(form).getByLabelText('Service account key (JSON)', { selector: 'textarea' }),
    ).toBeInTheDocument();
    expect(
      within(form).getByLabelText('Project id', { selector: 'input[type=text]' }),
    ).toBeInTheDocument();
    expect(
      within(form).queryByLabelText('API key (express mode)', { selector: 'input[type=password]' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Amazon Bedrock' }));
    const bedrock = screen.getByTestId('ms-ent-form-bedrock');
    expect(within(bedrock).queryAllByRole('radio')).toHaveLength(0);
    expect(within(bedrock).getByLabelText('Bedrock API key')).toHaveAttribute('type', 'password');
  });

  it('tests a provider and shows what it answered, or why not, with hidden characters shown', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/providers/ollama/test`) {
        return {
          ok: true,
          providerId: 'ollama',
          model: 'ollama/llama3',
          latencyMs: 812,
          reply: 'ready',
        };
      }
      if (url === `${BASE}/providers/enterprise-azure/test`) {
        return {
          ok: false,
          providerId: 'enterprise-azure',
          model: 'enterprise-azure/gpt-4o',
          error: '401 bad key‮',
        };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderProviders();
    const ollama = await screen.findByTestId('ms-provider-ollama');
    fireEvent.click(within(ollama).getByRole('button', { name: 'com_mindstone_ent_test' }));
    expect(await within(ollama).findByTestId('ms-ent-test-result')).toHaveTextContent(
      'com_mindstone_ent_test_ok ollama/llama3 812 ready',
    );
    const azure = screen.getByTestId('ms-provider-enterprise-azure');
    fireEvent.click(within(azure).getByRole('button', { name: 'com_mindstone_ent_test' }));
    expect(await within(azure).findByTestId('ms-ent-test-result')).toHaveTextContent(
      'com_mindstone_ent_test_failed enterprise-azure/gpt-4o 401 bad key\\u{202E}',
    );
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/providers/enterprise-azure/test`, {});
  });

  it('removes only an enterprise provider, after a confirmation', async () => {
    mockDelete.mockResolvedValue({ ok: true, providerId: 'enterprise-azure', removed: true });
    renderProviders();
    const ollama = await screen.findByTestId('ms-provider-ollama');
    expect(within(ollama).queryByRole('button', { name: 'com_mindstone_prov_remove' })).toBeNull();
    const azure = screen.getByTestId('ms-provider-enterprise-azure');
    fireEvent.click(within(azure).getByRole('button', { name: 'com_mindstone_prov_remove' }));
    expect(mockDelete).not.toHaveBeenCalled();
    registered = registered.filter((p) => p.providerId !== 'enterprise-azure');
    fireEvent.click(
      within(azure).getByRole('button', { name: 'com_mindstone_prov_confirm_remove' }),
    );
    await screen.findByText('com_mindstone_prov_removed enterprise-azure');
    expect(mockDelete).toHaveBeenCalledWith(`${BASE}/providers/enterprise-azure`);
    await waitFor(() => expect(screen.queryByTestId('ms-provider-enterprise-azure')).toBeNull());
  });

  it('without advanced settings, nothing can be tested, removed or saved', async () => {
    advancedSettings = false;
    renderProviders();
    const azure = await screen.findByTestId('ms-provider-enterprise-azure');
    await screen.findByText('com_mindstone_prov_need_advanced');
    expect(within(azure).getByRole('button', { name: 'com_mindstone_ent_test' })).toBeDisabled();
    expect(within(azure).getByRole('button', { name: 'com_mindstone_prov_remove' })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI-compatible enterprise gateway' }));
    const form = screen.getByTestId('ms-ent-form-enterprise-openai');
    fireEvent.change(within(form).getByLabelText('Base URL'), {
      target: { value: 'https://llm.example.com/v1' },
    });
    fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'K' } });
    expect(within(form).getByRole('button', { name: 'com_mindstone_ent_register' })).toBeDisabled();
  });
});

describe('guided setup', () => {
  it('offers the enterprise kinds, registers one, tests its own model and continues to the model step', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/providers/enterprise/azure-openai`) {
        return {
          ok: true,
          providerId: 'enterprise-azure',
          host: 'res.openai.azure.com',
          models: ['enterprise-azure/gpt-4o'],
        };
      }
      if (url === `${BASE}/providers/enterprise-azure/test`) {
        return { ok: true, model: 'enterprise-azure/gpt-4o', latencyMs: 400, reply: 'ready' };
      }
      return { ok: true };
    });
    render(
      <MemoryRouter initialEntries={['/mindstone/onboarding']}>
        <Routes>
          <Route path="/mindstone/onboarding" element={<MindStoneOnboardingView />} />
        </Routes>
      </MemoryRouter>,
    );
    // Access is on already: on to the provider step.
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_onb_next' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Azure OpenAI / AI Foundry' }));
    const form = screen.getByTestId('ms-ent-form-azure-openai');
    fireEvent.change(within(form).getByLabelText('Endpoint'), {
      target: { value: 'https://res.openai.azure.com' },
    });
    fireEvent.change(within(form).getByLabelText('Deployment names'), {
      target: { value: 'gpt-4o' },
    });
    fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'AZ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'com_mindstone_ent_register' }));
    const done = await screen.findByTestId('ms-onb-enterprise-done');
    fireEvent.click(within(done).getByRole('button', { name: 'com_mindstone_ent_test' }));
    expect(await within(done).findByTestId('ms-ent-test-result')).toHaveTextContent('ready');
    // The model just registered is the one tested.
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/providers/enterprise-azure/test`, {
      model: 'enterprise-azure/gpt-4o',
    });
    fireEvent.click(within(done).getByRole('button', { name: 'com_mindstone_onb_save_next' }));
    expect(
      await screen.findByRole('heading', { name: 'com_mindstone_onb_model_title' }),
    ).toBeInTheDocument();
  });
});

describe('guided setup, a key the gateway refuses to store', () => {
  it("shows the gateway's sentence (409) and stays on the provider step", async () => {
    refuseKeyStore();
    render(
      <MemoryRouter initialEntries={['/mindstone/onboarding']}>
        <Routes>
          <Route path="/mindstone/onboarding" element={<MindStoneOnboardingView />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_onb_next' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Azure OpenAI / AI Foundry' }));
    registerAzure();
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent(nameFolded('enterprise-azure.secret'));
    expect(status).not.toHaveTextContent('com_mindstone_not_saved');
    expect(screen.queryByTestId('ms-onb-enterprise-done')).toBeNull();
    expect(mockPost.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/secrets/enterprise-azure.secret`,
    ]);
  });
});

describe('changing the provider from Settings (MindStone-Agent #140)', () => {
  it('registers an enterprise endpoint and stays on the step, with no way on to the model', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/providers/enterprise/azure-openai`) {
        return {
          ok: true,
          providerId: 'enterprise-azure',
          host: 'res.openai.azure.com',
          models: ['enterprise-azure/gpt-4o'],
        };
      }
      return { ok: true };
    });
    render(
      <MemoryRouter initialEntries={['/mindstone/onboarding?change=provider&from=providers']}>
        <Routes>
          <Route path="/mindstone/onboarding" element={<MindStoneOnboardingView />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('radio', { name: 'Azure OpenAI / AI Foundry' }));
    const form = screen.getByTestId('ms-ent-form-azure-openai');
    fireEvent.change(within(form).getByLabelText('Endpoint'), {
      target: { value: 'https://res.openai.azure.com' },
    });
    fireEvent.change(within(form).getByLabelText('Deployment names'), {
      target: { value: 'gpt-4o' },
    });
    fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'AZ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'com_mindstone_ent_register' }));
    const done = await screen.findByTestId('ms-onb-enterprise-done');
    expect(
      within(done).getByRole('button', { name: 'com_mindstone_ent_test' }),
    ).toBeInTheDocument();
    expect(within(done).queryByRole('button', { name: 'com_mindstone_onb_save_next' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'com_mindstone_onb_model_title' })).toBeNull();
  });
});

describe('memory through an enterprise endpoint', () => {
  function renderMemory() {
    steps = { provider: { done: true, detail: '' }, persona: { done: true, detail: '' } };
    render(
      <MemoryRouter initialEntries={['/mindstone/onboarding?step=memory']}>
        <Routes>
          <Route path="/mindstone/onboarding" element={<MindStoneOnboardingView />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('offers a registered endpoint and checks embeddings through it', async () => {
    mockPost.mockResolvedValue({
      ok: true,
      providerId: 'enterprise-azure',
      model: 'text-embedding-3-small',
      dimensions: 1536,
    });
    renderMemory();
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    // Only the registered endpoint is offered.
    expect(
      screen.queryByRole('radio', { name: 'com_mindstone_onb_embed_enterprise_openai' }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('radio', { name: 'com_mindstone_onb_embed_enterprise_azure' }),
    );
    expect(screen.getByText('com_mindstone_onb_embed_enterprise_note')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_onb_memory_test' }));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(`${BASE}/memory/check`, {
        embeddingProvider: 'enterprise-azure:text-embedding-3-small',
      }),
    );
  });

  it('offers no enterprise endpoint when none is registered', async () => {
    registered = [{ providerId: 'ollama', modelCount: 1, auth: 'none' }];
    renderMemory();
    await screen.findByRole('heading', { name: 'com_mindstone_onb_memory_title' });
    expect(
      screen.queryByRole('radio', { name: 'com_mindstone_onb_embed_enterprise_azure' }),
    ).toBeNull();
    expect(
      screen.getByRole('radio', { name: 'com_mindstone_onb_embed_ollama' }),
    ).toBeInTheDocument();
  });
});

describe('auth options that are not available yet (MindStone-Agent #140)', () => {
  it('are shown disabled and marked, never required, and never sent', async () => {
    mockPost.mockResolvedValue({
      ok: true,
      providerId: 'enterprise-azure',
      host: 'res.openai.azure.com',
      models: ['enterprise-azure/gpt-4o'],
    });
    renderProviders();
    fireEvent.click(await screen.findByRole('radio', { name: 'Azure OpenAI / AI Foundry' }));
    const planned = screen.getByTestId('ms-ent-planned-azure-openai');
    expect(within(planned).getByText('com_mindstone_ent_planned')).toBeInTheDocument();
    expect(within(planned).getByRole('textbox')).toBeDisabled();
    expect(missingFields(AZURE, { endpoint: 'e', models: 'm', secret: 'k' }, undefined)).toEqual(
      [],
    );
    // planned wins even if a field also claims to be required
    const claimsRequired = {
      ...AZURE,
      fields: AZURE.fields.map((f) => (f.planned ? { ...f, required: true } : f)),
    };
    expect(
      missingFields(claimsRequired, { endpoint: 'e', models: 'm', secret: 'k' }, undefined),
    ).toEqual([]);
    const plan = registrationPlan(
      AZURE,
      { endpoint: 'e', models: 'm', secret: 'k', entraIdentity: 'x' },
      undefined,
      [],
    );
    expect(plan.body).not.toHaveProperty('entraIdentity');
  });
});
