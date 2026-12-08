/**
 * Applies the person's Theme and Mode (console #154) and keeps them. It sits inside the
 * ThemeProvider, above the router, so the sign-in page has it too.
 *
 * - Theme sets <html data-ms-theme>, which theme-mindstone-classic.css keys on. "brand" lets
 *   RuntimeBrand apply the deployment's colours; any other theme clears them.
 * - Mode (and High contrast) go to the ThemeProvider as its existing appearance strings.
 * - The choice is kept in localStorage for the sign-in page and the first paint, and on the server
 *   for a signed-in person (AppearanceServerSync saves it there, and loads it on sign-in).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTheme } from '@librechat/client';
import type { ReactNode } from 'react';
import type { Appearance, ModeChoice, ThemeChoice } from './appearance';
import {
  MODE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  effectiveTheme,
  installDefaultTheme,
  providerAppearance,
  readStored,
} from './appearance';
import { useGetStartupConfig } from '~/data-provider';

type Source = 'user' | 'server';

export type AppearanceContextValue = {
  /** The theme in effect, after defaults and the brand fallback. */
  theme: ThemeChoice;
  mode: ModeChoice;
  /** Whether the person has chosen a theme, as opposed to getting the install default. */
  chosen: boolean;
  brandAvailable: boolean;
  /** The deployment's name, for labelling the brand theme. */
  brandName?: string;
  /** The person changed it here (saved to the server when signed in), or the server sent theirs. */
  setAppearance: (next: Partial<Appearance>, source?: Source) => void;
  /** Bumped on each change the person makes, so the server sync knows to save. */
  userChangeCount: number;
  stored: Partial<Appearance>;
};

const AppearanceContext = createContext<AppearanceContextValue | undefined>(undefined);

const storage = {
  get: (key: string): string | null => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: (key: string, value: string) => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Storage is optional; the server keeps a signed-in person's choice.
    }
  },
};

const prefersDarkQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : undefined;

export function AppearanceProvider({
  children,
  buildBrand = false,
}: {
  children: ReactNode;
  /** A build-time brand (REACT_APP_THEME_*) is compiled in. */
  buildBrand?: boolean;
}) {
  const { setTheme } = useTheme();
  const { data: startupConfig } = useGetStartupConfig();
  const runtimeBrand = Object.keys(startupConfig?.brandTheme ?? {}).length > 0;
  const brandAvailable = buildBrand || runtimeBrand;
  const defaultTheme = startupConfig?.mindstoneDefaultTheme;

  const [stored, setStored] = useState<Partial<Appearance>>(() => readStored(storage.get));
  const [userChangeCount, setUserChangeCount] = useState(0);
  const [prefersDark, setPrefersDark] = useState<boolean>(
    () => prefersDarkQuery()?.matches ?? false,
  );

  const deployment = useMemo(
    () => ({ brandAvailable, defaultTheme }),
    [brandAvailable, defaultTheme],
  );
  const theme = effectiveTheme(stored.theme, deployment);
  const mode: ModeChoice = stored.mode ?? 'system';

  const setAppearance = useCallback((next: Partial<Appearance>, source: Source = 'user') => {
    setStored((current) => {
      const merged = { ...current, ...next };
      if (merged.theme) storage.set(THEME_STORAGE_KEY, merged.theme);
      if (merged.mode) storage.set(MODE_STORAGE_KEY, merged.mode);
      return merged;
    });
    if (source === 'user') setUserChangeCount((count) => count + 1);
  }, []);

  // High contrast with Match system follows the OS scheme.
  useEffect(() => {
    const query = prefersDarkQuery();
    if (!query) return;
    const onChange = () => setPrefersDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const appearance = providerAppearance(theme, mode, prefersDark);
  const lastApplied = useRef<string | undefined>(undefined);
  useEffect(() => {
    document.documentElement.setAttribute('data-ms-theme', theme);
    if (lastApplied.current !== appearance) {
      lastApplied.current = appearance;
      setTheme(appearance);
    }
  }, [theme, appearance, setTheme]);

  const value = useMemo<AppearanceContextValue>(
    () => ({
      theme,
      mode,
      chosen: stored.theme !== undefined,
      brandAvailable,
      brandName: brandAvailable ? startupConfig?.appTitle || undefined : undefined,
      setAppearance,
      userChangeCount,
      stored,
    }),
    [theme, mode, stored, brandAvailable, startupConfig?.appTitle, setAppearance, userChangeCount],
  );

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

/** The context, or undefined outside an AppearanceProvider. */
export function useOptionalAppearance(): AppearanceContextValue | undefined {
  return useContext(AppearanceContext);
}

/** The person's Theme and Mode. Outside an AppearanceProvider (some tests), a fixed Aviator/system. */
export function useAppearance(): AppearanceContextValue {
  const context = useContext(AppearanceContext);
  if (context) return context;
  return {
    theme: installDefaultTheme({ brandAvailable: false }),
    mode: 'system',
    chosen: false,
    brandAvailable: false,
    setAppearance: () => undefined,
    userChangeCount: 0,
    stored: {},
  };
}
