import { useContext, useState } from 'react';
import { TStartupConfig } from 'librechat-data-provider';
import { ThemeContext, isDark } from '@librechat/client';
import { CompactAppearancePicker } from '~/components/MindStone/appearance/ThemeModeSelectors';
import { ErrorMessage } from '~/components/Auth/ErrorMessage';
import { TranslationKeys, useLocalize } from '~/hooks';
import SocialLoginRender from './SocialLoginRender';
import { BlinkAnimation } from './BlinkAnimation';
import { Banner } from '../Banners';
import Footer from './Footer';

const STOCK_LOGO = 'assets/logo.svg';

function AuthLayout({
  children,
  header,
  isFetching,
  startupConfig,
  startupConfigError,
  pathname,
  error,
}: {
  children: React.ReactNode;
  header: React.ReactNode;
  isFetching: boolean;
  startupConfig: TStartupConfig | null | undefined;
  startupConfigError: unknown | null | undefined;
  pathname: string;
  error: TranslationKeys | null;
}) {
  const localize = useLocalize();

  const hasStartupConfigError = startupConfigError !== null && startupConfigError !== undefined;
  const [failedLogoUrls, setFailedLogoUrls] = useState<string[]>([]);
  /** Wait for the config so a branded deploy never flashes the stock logo; a failed load shows it. */
  const showLogo = startupConfig != null || hasStartupConfigError;
  const { theme } = useContext(ThemeContext);
  /**
   * The dark theme shows the dark logo when the deployment has one. A logo that fails to load is
   * not tried again: the dark one falls back to the ordinary one, and that one to the stock logo.
   */
  const logoSrc =
    [isDark(theme) ? startupConfig?.logoUrlDark : undefined, startupConfig?.logoUrl].find(
      (url) => url && !failedLogoUrls.includes(url),
    ) ?? STOCK_LOGO;
  const DisplayError = () => {
    if (hasStartupConfigError) {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>{localize('com_auth_error_login_server')}</ErrorMessage>
        </div>
      );
    } else if (error === 'com_auth_error_invalid_reset_token') {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>
            {localize('com_auth_error_invalid_reset_token')}{' '}
            <a
              className="font-semibold text-accent-primary hover:underline"
              href="/forgot-password"
            >
              {localize('com_auth_click_here')}
            </a>{' '}
            {localize('com_auth_to_try_again')}
          </ErrorMessage>
        </div>
      );
    } else if (error != null && error) {
      return (
        <div className="mx-auto sm:max-w-sm">
          <ErrorMessage>{localize(error)}</ErrorMessage>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="relative flex min-h-screen flex-col bg-surface-primary">
      <Banner />
      <BlinkAnimation active={isFetching}>
        <div className="mt-6 h-10 w-full bg-cover">
          {showLogo && (
            <img
              src={logoSrc}
              onError={
                logoSrc === STOCK_LOGO
                  ? undefined
                  : () => setFailedLogoUrls((failed) => [...failed, logoSrc])
              }
              className="h-full w-full object-contain"
              alt={localize('com_ui_logo', { 0: startupConfig?.appTitle ?? 'LibreChat' })}
            />
          )}
        </div>
      </BlinkAnimation>
      <DisplayError />

      <main className="flex flex-grow items-center justify-center">
        <div className="w-authPageWidth overflow-hidden bg-surface-primary px-6 py-4 sm:max-w-md sm:rounded-lg">
          {!hasStartupConfigError && !isFetching && header && (
            <h1
              className="mb-4 text-center text-3xl font-semibold text-text-primary"
              style={{ userSelect: 'none' }}
            >
              {header}
            </h1>
          )}
          {children}
          {!pathname.includes('2fa') &&
            (pathname.includes('login') || pathname.includes('register')) && (
              <SocialLoginRender startupConfig={startupConfig} />
            )}
        </div>
      </main>
      {/* Theme and Color mode (console #154), the same choices as in Settings. In the page's flow, below
          the form, so on a small screen it can't cover the form's links. */}
      <div className="m-2 md:m-4">
        <CompactAppearancePicker />
      </div>
      <Footer startupConfig={startupConfig} />
    </div>
  );
}

export default AuthLayout;
