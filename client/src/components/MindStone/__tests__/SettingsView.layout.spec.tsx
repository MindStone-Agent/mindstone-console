import { MemoryRouter } from 'react-router-dom';
import { screen } from '@testing-library/react';
import { renderWithQueryClient } from 'test/queryClient';
import SettingsView from '../SettingsView';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { id: 'u1' } }),
}));

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: { get: (...args: unknown[]) => mockGet(...args), post: jest.fn(), patch: jest.fn() },
}));

/** MindStone-Agent #286: an Overview first, then an Advanced area with the engineer's parts behind a disclosure. */
describe('MindStone settings page: Overview, then Advanced', () => {
  beforeEach(() => {
    mockGet.mockImplementation((url: string) => {
      if (url.endsWith('/status')) {
        return Promise.resolve({
          onboarded: true,
          steps: {},
          system: { ok: true, connectors: [] },
        });
      }
      if (url.endsWith('/config'))
        return Promise.resolve({ config: { routing: { mode: 'pi-session' } }, etag: 'e1' });
      return Promise.resolve({ permissions: { advancedSettings: false } });
    });
  });
  afterEach(() => mockGet.mockReset());

  async function renderPage() {
    renderWithQueryClient(
      <MemoryRouter>
        <SettingsView />
      </MemoryRouter>,
    );
    return screen.findByTestId('ms-advanced-details');
  }

  const section = (id: string) => document.querySelector(`section[aria-labelledby="${id}"]`);

  it('puts the setup status and links first, under Overview, and outside the disclosure', async () => {
    const details = await renderPage();
    const overview = screen.getByRole('heading', { name: 'com_mindstone_overview' });
    const advanced = screen.getByRole('heading', { name: 'com_mindstone_advanced_area' });
    const onboarding = section('ms-onboarding');
    expect(onboarding).not.toBeNull();
    expect(details.contains(onboarding)).toBe(false);
    // Document order: Overview, the setup card, then Advanced.
    expect(
      overview.compareDocumentPosition(onboarding!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      onboarding!.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps the advanced-settings access card in view, outside the disclosure', async () => {
    const details = await renderPage();
    const access = await screen.findByTestId('ms-advanced-state');
    expect(details.contains(access)).toBe(false);
    expect(section('ms-advanced')).not.toBeNull();
    // Document order: the Advanced heading, the access card, then the disclosure.
    const advanced = screen.getByRole('heading', { name: 'com_mindstone_advanced_area' });
    expect(
      advanced.compareDocumentPosition(access) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(access.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('puts the system details, the raw configuration and the secrets behind the disclosure, closed by default', async () => {
    const details = (await renderPage()) as HTMLDetailsElement;
    expect(details.tagName).toBe('DETAILS');
    expect(details.open).toBe(false);
    for (const id of ['ms-system', 'ms-config', 'ms-secrets', 'ms-restart']) {
      const part = section(id);
      expect(part).not.toBeNull();
      expect(details.contains(part)).toBe(true);
    }
  });
});
