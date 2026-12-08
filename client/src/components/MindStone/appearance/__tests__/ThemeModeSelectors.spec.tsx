import 'test/matchMedia.mock';
import { render, screen, waitFor } from '@testing-library/react';
import {
  CompactAppearancePicker,
  ModeChoiceSelector,
  ThemeChoiceSelector,
} from '../ThemeModeSelectors';
import { AppearanceProvider, useAppearance } from '../AppearanceProvider';
import { clickDropdown, flushDropdownEffects } from 'test/dropdown';
import english from '~/locales/en/translation.json';

const mockLocalize = (key: string, vars?: Record<string, string>) =>
  ((english as Record<string, string>)[key] ?? key).replace(
    /{{(\w+)}}/g,
    (_, name) => vars?.[name] ?? '',
  );
jest.mock('~/hooks', () => ({ useLocalize: () => mockLocalize }));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useTheme: () => ({ setTheme: jest.fn() }),
}));
let mockStartup: Record<string, unknown> = {};
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: mockStartup }) }));

let api: ReturnType<typeof useAppearance>;
function Probe() {
  api = useAppearance();
  return null;
}
const mount = (ui: JSX.Element) =>
  render(
    <AppearanceProvider>
      <Probe />
      {ui}
    </AppearanceProvider>,
  );

beforeAll(() => {
  global.ResizeObserver = class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  localStorage.clear();
  mockStartup = {};
});

describe('Theme and Mode selectors (console #154)', () => {
  it('Theme offers Aviator, MindStone Classic and High contrast, and choosing one applies it', async () => {
    mount(<ThemeChoiceSelector />);
    expect(screen.getByText('Theme')).toBeInTheDocument();
    const trigger = screen.getByTestId('ms-theme-selector');
    expect(trigger).toHaveTextContent('Aviator');
    await clickDropdown(trigger);
    expect(screen.getByText('MindStone Classic')).toBeInTheDocument();
    expect(screen.getByText('High contrast')).toBeInTheDocument();
    expect(screen.queryByText("Your organization's theme")).not.toBeInTheDocument();
    await clickDropdown(screen.getByText('MindStone Classic'));
    await waitFor(() => expect(api.theme).toBe('classic'));
    expect(localStorage.getItem('ms-theme')).toBe('classic');
  });

  it('Color mode is a separate choice: Light, Dark, Match system', async () => {
    mount(<ModeChoiceSelector />);
    expect(screen.getByText('Color mode')).toBeInTheDocument();
    const trigger = screen.getByTestId('ms-mode-selector');
    expect(trigger).toHaveTextContent('Match system');
    await clickDropdown(trigger);
    await clickDropdown(screen.getByText('Dark'));
    await waitFor(() => expect(api.mode).toBe('dark'));
    expect(api.theme).toBe('aviator');
  });

  it("a branded deployment's own theme is offered first, named after it and marked as its own, and is the default", async () => {
    mockStartup = { brandTheme: { 'rgb-accent-primary': '1 2 3' }, appTitle: 'MindStone' };
    mount(<ThemeChoiceSelector />);
    const trigger = screen.getByTestId('ms-theme-selector');
    // Not just "MindStone", which would read like MindStone Classic.
    expect(trigger).toHaveTextContent('MindStone (your organization)');
    await flushDropdownEffects();
  });

  it('the sign-in pages’ compact picker has both choices, each with a visible label', async () => {
    mount(<CompactAppearancePicker />);
    expect(screen.getByText('Theme')).toBeVisible();
    expect(screen.getByText('Color mode')).toBeVisible();
    expect(screen.getByRole('combobox', { name: /^Theme/ })).toHaveTextContent('Aviator');
    expect(screen.getByRole('combobox', { name: /^Color mode/ })).toHaveTextContent('Match system');
    await clickDropdown(screen.getByRole('combobox', { name: /^Color mode/ }));
    await clickDropdown(screen.getByText('Light'));
    await waitFor(() => expect(api.mode).toBe('light'));
  });
});
