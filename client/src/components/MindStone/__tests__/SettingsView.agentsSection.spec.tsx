/**
 * The raw config editor's agents section is offered only with advanced settings on
 * (MindStone-Agent #534): agents are set on their own pages and the available models on the
 * Models page, so no field those pages cover needs the raw agents editor.
 */
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SettingsView from '../SettingsView';

const mockLocalize = (key: string) => key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: { id: 'u1' } }),
}));

let advanced: boolean;
const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: jest.fn(),
  },
}));

const CONFIG = {
  routing: { defaultModel: 'ollama/qwen3' },
  agents: { default: { id: 'default', defaultModel: 'ollama/qwen3' } },
};

beforeEach(() => {
  advanced = false;
  mockGet.mockImplementation((url: string) => {
    if (url.endsWith('/status')) {
      return Promise.resolve({ onboarded: true, steps: {}, system: { ok: true, connectors: [] } });
    }
    if (url.endsWith('/config')) return Promise.resolve({ config: CONFIG, etag: 'e1' });
    return Promise.resolve({ permissions: { advancedSettings: advanced } });
  });
  mockPost.mockImplementation((url: string, body: { enabled: boolean }) => {
    if (url.endsWith('/permissions/advanced')) advanced = body.enabled;
    return Promise.resolve({ ok: true });
  });
});
afterEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

function renderPage() {
  return render(
    <MemoryRouter>
      <SettingsView />
    </MemoryRouter>,
  );
}

const sectionNames = (picker: HTMLElement) =>
  within(picker)
    .getAllByRole('option')
    .map((option) => (option as HTMLOptionElement).value);

describe('MindStone settings: the raw agents section is behind advanced settings', () => {
  it('leaves the agents section out without advanced settings, and says where it went', async () => {
    renderPage();
    const picker = await screen.findByLabelText('com_mindstone_config_section');
    await screen.findByTestId('ms-config-agents-locked');
    expect(sectionNames(picker)).not.toContain('agents');
    expect(sectionNames(picker)).toContain('routing');
    expect(screen.getByTestId('ms-config-agents-locked')).toHaveTextContent(
      'com_mindstone_config_agents_locked',
    );
    expect(screen.queryByLabelText('com_mindstone_section_json')).toBeInTheDocument();
    expect(
      (screen.getByLabelText('com_mindstone_section_json') as HTMLTextAreaElement).value,
    ).not.toContain('"default"');
  });

  it('offers the agents section with advanced settings on, and closes it when they go off', async () => {
    advanced = true;
    renderPage();
    const picker = (await screen.findByLabelText(
      'com_mindstone_config_section',
    )) as HTMLSelectElement;
    await waitFor(() => expect(sectionNames(picker)).toContain('agents'));
    expect(screen.queryByTestId('ms-config-agents-locked')).toBeNull();
    fireEvent.change(picker, { target: { value: 'agents' } });
    await waitFor(() =>
      expect(
        (screen.getByLabelText('com_mindstone_section_json') as HTMLTextAreaElement).value,
      ).toContain('"default"'),
    );

    fireEvent.click(screen.getByText('com_mindstone_turn_off'));
    await screen.findByTestId('ms-config-agents-locked');
    await waitFor(() => expect(picker.value).toBe('routing'));
    expect(sectionNames(picker)).not.toContain('agents');
    expect(
      (screen.getByLabelText('com_mindstone_section_json') as HTMLTextAreaElement).value,
    ).toContain('ollama/qwen3');
    expect(
      (screen.getByLabelText('com_mindstone_section_json') as HTMLTextAreaElement).value,
    ).not.toContain('"default"');
  });
});
