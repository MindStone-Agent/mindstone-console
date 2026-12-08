/**
 * Applies the person's Theme and Mode (console #154) and keeps them. It sits inside the
 * ThemeProvider, above the router, so the sign-in page has it too, and it stays mounted as the
 * person moves between the sign-in, register and reset pages.
 *
 * - Theme sets <html data-ms-theme>, which theme-mindstone-classic.css keys on. "brand" lets
 *   RuntimeBrand apply the deployment's colors; any other theme clears them.
 * - Mode (and High contrast) go to the ThemeProvider as its existing appearance strings.
 * - The choice is kept in localStorage for the sign-in page and the first paint, and on the server
 *   for a signed-in person (AppearanceServerSync saves it there, and loads it on sign-in).
 * - What the person changes while signed out is noted in memory (never in storage), so the sync
 *   can save it to the account they sign in to in this tab, and to no other.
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
import type { Appearance, AppearanceField, ModeChoice, ThemeChoice } from './appearance';
import {
  CONTRAST_QUERIES,
  MODE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  effectiveTheme,
  installDefaultTheme,
  providerAppearance,
  readStored,
} from './appearance';
import { useGetStartupConfig } from '~/data-provider';

type Source = 'user' | 'server';

/** The person's latest change: which choices, numbered so each one is seen once. */
export type UserChange = { seq: number; fields: AppearanceField[] };

export type AppearanceContextValue = {
  /** The theme in effect, after defaults, the brand fallback and the OS contrast request. */
  theme: ThemeChoice;
  mode: ModeChoice;
  /** Whether the person has chosen a theme, as opposed to getting the install default. */
  chosen: boolean;
  brandAvailable: boolean;
  /** The deployment's name, for labelling the brand theme. */
  brandName?: string;
  /** The person changed it here, or the server sent theirs. */
  setAppearance: (next: Partial<Appearance>, source?: Source) => void;
  /** The person's latest change (seq 0: none yet). */
  lastChange: UserChange;
  stored: Partial<Appearance>;
  /** Whether someone is signed in, as the server sync sees it; until then, changes are noted. */
  setSignedIn: (signedIn: boolean) => void;
  /** The choices changed while signed out since the last sign-in; reading them clears the note. */
  takeSignedOutChanges: () => AppearanceField[];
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

const media = (query: string) =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query)
    : undefined;
const prefersDarkQuery = () => media('(prefers-color-scheme: dark)');
const osWantsContrastNow = () => CONTRAST_QUERIES.some((query) => media(query)?.matches ?? false);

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
  const [lastChange, setLastChange] = useState<UserChange>({ seq: 0, fields: [] });
  const signedIn = useRef(false);
  const signedOutChanges = useRef(new Set<AppearanceField>());
  const [prefersDark, setPrefersDark] = useState<boolean>(
    () => prefersDarkQuery()?.matches ?? false,
  );
  const [osContrast, setOsContrast] = useState<boolean>(osWantsContrastNow);

  // The old single setting is read once: write the new keys the first time, so it never is again.
  useEffect(() => {
    if (storage.get(THEME_STORAGE_KEY) !== null || storage.get(MODE_STORAGE_KEY) !== null) return;
    if (stored.theme) storage.set(THEME_STORAGE_KEY, stored.theme);
    storage.set(MODE_STORAGE_KEY, stored.mode ?? 'system');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, with the first read
  }, []);

  const deployment = useMemo(
    () => ({ brandAvailable, defaultTheme }),
    [brandAvailable, defaultTheme],
  );
  const mode: ModeChoice = stored.mode ?? 'system';
  const theme = effectiveTheme(stored.theme, deployment, osContrast);

  const setAppearance = useCallback((next: Partial<Appearance>, source: Source = 'user') => {
    setStored((current) => {
      const merged = { ...current, ...next };
      if (merged.theme) storage.set(THEME_STORAGE_KEY, merged.theme);
      if (merged.mode) storage.set(MODE_STORAGE_KEY, merged.mode);
      return merged;
    });
    if (source !== 'user') return;
    const fields = (Object.keys(next) as AppearanceField[]).filter((key) => next[key]);
    if (!signedIn.current) fields.forEach((key) => signedOutChanges.current.add(key));
    setLastChange((current) => ({ seq: current.seq + 1, fields }));
  }, []);

  const setSignedIn = useCallback((value: boolean) => {
    signedIn.current = value;
  }, []);

  const takeSignedOutChanges = useCallback(() => {
    const fields = [...signedOutChanges.current];
    signedOutChanges.current.clear();
    return fields;
  }, []);

  // Match system follows the OS scheme; the OS contrast request applies with no Theme chosen.
  useEffect(() => {
    const scheme = prefersDarkQuery();
    const contrast = CONTRAST_QUERIES.map((query) => media(query)).filter(
      (list): list is MediaQueryList => list !== undefined,
    );
    const onScheme = () => setPrefersDark(scheme?.matches ?? false);
    const onContrast = () => setOsContrast(osWantsContrastNow());
    scheme?.addEventListener('change', onScheme);
    contrast.forEach((list) => list.addEventListener('change', onContrast));
    return () => {
      scheme?.removeEventListener('change', onScheme);
      contrast.forEach((list) => list.removeEventListener('change', onContrast));
    };
  }, []);

  const appearance = providerAppearance(theme, mode, prefersDark, osContrast);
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
      lastChange,
      stored,
      setSignedIn,
      takeSignedOutChanges,
    }),
    [
      theme,
      mode,
      stored,
      brandAvailable,
      startupConfig?.appTitle,
      setAppearance,
      lastChange,
      setSignedIn,
      takeSignedOutChanges,
    ],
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
    lastChange: { seq: 0, fields: [] },
    stored: {},
    setSignedIn: () => undefined,
    takeSignedOutChanges: () => [],
  };
}
