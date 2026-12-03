import { render, screen, fireEvent } from '@testing-library/react';
import type { TStartupConfig } from 'librechat-data-provider';
import AuthLayout from '../AuthLayout';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({ ThemeSelector: () => null }));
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
