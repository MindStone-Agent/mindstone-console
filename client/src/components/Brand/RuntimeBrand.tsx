import { useEffect, useReducer } from 'react';
import { useTheme } from '@librechat/client';
import { QueryKeys } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import type { IThemeRGB } from '@librechat/client';
import { useOptionalAppearance } from '~/components/MindStone/appearance/AppearanceProvider';
import { useGetStartupConfig } from '~/data-provider';

/**
 * Renders again whenever the startup config's query is put back in the cache.
 * Signing out (which also runs on a first, signed-out visit) removes every
 * query; an observer only moves to the new one when its component renders, and
 * nothing else re-renders this one, so the brand never applied on the sign-in
 * page until a login attempt did (punch list #21).
 */
function useFollowStartupConfigQuery() {
  const queryClient = useQueryClient();
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'added' && event.query.queryKey[0] === QueryKeys.startupConfig) {
          rerender();
        }
      }),
    [queryClient],
  );
}

/** The theme name a runtime brand is applied under, so it can be told apart and cleared. */
export const RUNTIME_BRAND_THEME = 'brand';

/**
 * Applies the deployment's runtime brand from the startup config: the colors
 * (`brandTheme`, from REACT_APP_THEME_* in the server env) over the build-time
 * ones, and the favicon (`faviconUrl`). A stock image is branded by its
 * deployment env with no rebuild. When the deployment drops its brand settings,
 * a brand applied earlier (and kept in storage) is cleared. The person's own
 * light/dark choice is never touched: the colors layer over either mode.
 *
 * The brand is a theme the person can choose (console #154): its colours apply only while their Theme
 * is "brand" (the default where a brand is set). Choosing Aviator or MindStone Classic clears them,
 * including a build-time brand's.
 */
export default function RuntimeBrand({ envTheme }: { envTheme?: IThemeRGB }) {
  useFollowStartupConfigQuery();
  const { data: startupConfig } = useGetStartupConfig();
  const { setThemeRGB, setThemeName, setThemeDefinition, themeName } = useTheme();
  // Without an AppearanceProvider (older embeddings, some tests), the brand always applies, as before.
  const appearance = useOptionalAppearance();
  const brandChosen = appearance ? appearance.theme === 'brand' : true;
  const brandTheme = startupConfig?.brandTheme;
  const faviconUrl = startupConfig?.faviconUrl;
  const loaded = startupConfig !== undefined;

  useEffect(() => {
    if (!loaded) {
      return;
    }
    if (!brandChosen) {
      // Another theme is chosen: no brand colours, runtime or build-time.
      if (themeName === RUNTIME_BRAND_THEME || envTheme) {
        setThemeDefinition(undefined);
      }
      return;
    }
    if (brandTheme && Object.keys(brandTheme).length > 0) {
      setThemeRGB({ ...(envTheme ?? {}), ...brandTheme } as IThemeRGB);
      setThemeName(RUNTIME_BRAND_THEME);
    } else if (envTheme) {
      // The runtime brand was dropped: back to the build-time colors, no longer named as the runtime brand.
      setThemeRGB(envTheme);
      if (themeName === RUNTIME_BRAND_THEME) setThemeName(undefined);
    } else if (themeName === RUNTIME_BRAND_THEME) {
      // The deployment dropped its brand. Clears the colors only: resetTheme() would also set
      // light/dark back to 'system'.
      setThemeDefinition(undefined);
    }
    // themeName is read to clear a stale brand once; it is not a trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, JSON.stringify(brandTheme ?? null), envTheme, brandChosen]);

  useEffect(() => {
    if (!faviconUrl || typeof document === 'undefined') {
      return;
    }
    document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]').forEach((link) => {
      link.href = faviconUrl;
      link.removeAttribute('type');
    });
  }, [faviconUrl]);

  return null;
}
