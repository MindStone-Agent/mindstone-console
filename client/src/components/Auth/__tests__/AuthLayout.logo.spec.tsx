import { render, screen, fireEvent } from '@testing-library/react';
import type { TStartupConfig } from 'librechat-data-provider';
import AuthLayout from '../AuthLayout';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
let mockTheme = 'light';
/** The sign-in pages' Theme and Mode picker (console #154) has its own spec. */
jest.mock('~/components/MindStone/appearance/ThemeModeSelectors', () => ({
  CompactAppearancePicker: () => null,
}));
jest.mock('@librechat/client', () => {
  const react = jest.requireActual('react');
  return {
    ThemeSelector: () => null,
    /** The component reads the theme from the context; the test sets it through `mockTheme`. */
    get ThemeContext() {
      return react.createContext({ theme: mockTheme });
    },
    isDark: (theme: string) => theme === 'dark',
  };
});
jest.mock('../../Banners', () => ({ Banner: () => null }));
jest.mock('../SocialLoginRender', () => () => null);
jest.mock('../Footer', () => () => null);
jest.mock('~/components/Auth/ErrorMessage', () => ({
  ErrorMessage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../BlinkAnimation', () => ({
  BlinkAnimation: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function renderLayout(
  startupConfig: Partial<TStartupConfig> | undefined,
  startupConfigError?: unknown,
) {
  return render(
    <AuthLayout
      header={null}
      isFetching={false}
      startupConfig={startupConfig as TStartupConfig | undefined}
      startupConfigError={startupConfigError}
      pathname="/login"
      error={null}
    >
      <div />
    </AuthLayout>,
  );
}

const logo = () => screen.queryByRole('img', { name: 'com_ui_logo' });

describe('AuthLayout logo', () => {
  beforeEach(() => {
    mockTheme = 'light';
  });

  it('shows the deployment logo from the startup config', () => {
    renderLayout({ logoUrl: 'https://cdn.example/logo.svg' });
    expect(logo()).toHaveAttribute('src', 'https://cdn.example/logo.svg');
  });

  it('shows the stock logo when no brand logo is set', () => {
    renderLayout({});
    expect(logo()).toHaveAttribute('src', 'assets/logo.svg');
  });

  it('shows no logo until the config loads, so a brand never flashes the stock one', () => {
    renderLayout(undefined);
    expect(logo()).toBeNull();
  });

  it('shows the stock logo when the config failed to load', () => {
    renderLayout(undefined, new Error('down'));
    expect(logo()).toHaveAttribute('src', 'assets/logo.svg');
  });

  it('falls back to the stock logo when the brand logo fails to load', () => {
    renderLayout({ logoUrl: 'https://cdn.example/missing.svg' });
    fireEvent.error(logo() as HTMLElement);
    expect(logo()).toHaveAttribute('src', 'assets/logo.svg');
  });

  it('shows the dark logo in the dark theme, and the ordinary one in the light theme', () => {
    const both = { logoUrl: 'https://cdn.example/logo.svg', logoUrlDark: '/brand/logo-dark.svg' };
    renderLayout(both);
    expect(logo()).toHaveAttribute('src', 'https://cdn.example/logo.svg');
    mockTheme = 'dark';
    renderLayout(both);
    expect(screen.getAllByRole('img', { name: 'com_ui_logo' }).at(-1)).toHaveAttribute(
      'src',
      '/brand/logo-dark.svg',
    );
  });

  it('shows the ordinary logo in the dark theme when there is no dark one', () => {
    mockTheme = 'dark';
    renderLayout({ logoUrl: 'https://cdn.example/logo.svg' });
    expect(logo()).toHaveAttribute('src', 'https://cdn.example/logo.svg');
  });

  it('falls back from a dark logo that fails to the ordinary one, then to the stock one', () => {
    mockTheme = 'dark';
    renderLayout({ logoUrl: 'https://cdn.example/logo.svg', logoUrlDark: '/brand/missing.svg' });
    expect(logo()).toHaveAttribute('src', '/brand/missing.svg');
    fireEvent.error(logo() as HTMLElement);
    expect(logo()).toHaveAttribute('src', 'https://cdn.example/logo.svg');
    fireEvent.error(logo() as HTMLElement);
    expect(logo()).toHaveAttribute('src', 'assets/logo.svg');
  });

  it('shows the stock logo in the light theme when only a dark one is set', () => {
    renderLayout({ logoUrlDark: '/brand/logo-dark.svg' });
    expect(logo()).toHaveAttribute('src', 'assets/logo.svg');
  });

  it('tries a new brand logo URL after an earlier one failed', () => {
    const view = renderLayout({ logoUrl: 'https://cdn.example/missing.svg' });
    fireEvent.error(logo() as HTMLElement);
    view.rerender(
      <AuthLayout
        header={null}
        isFetching={false}
        startupConfig={{ logoUrl: 'https://cdn.example/fixed.svg' } as TStartupConfig}
        startupConfigError={undefined}
        pathname="/login"
        error={null}
      >
        <div />
      </AuthLayout>,
    );
    expect(logo()).toHaveAttribute('src', 'https://cdn.example/fixed.svg');
  });
});
