/**
 * Applies the person's Theme and Mode (console #154) and keeps them. It sits inside the
 * ThemeProvider, above the router, so the sign-in page has it too.
 *
 * - Theme sets <html data-ms-theme>, which theme-mindstone-classic.css keys on. "brand" lets
 *   RuntimeBrand apply the deployment's colors; any other theme clears them.
 * - Mode (and High contrast) go to the ThemeProvider as its existing appearance strings.
 * - The choice is kept in localStorage for the sign-in page and the first paint, and on the server
 *   for a signed-in person (AppearanceServerSync saves it there, and loads it on sign-in).
 * - Each choice the person changes is recorded as pending (in localStorage, with the account it was
 *   made under) until the server has it, so a reload, a redirect or another page in between never
 *   loses it, and a save sends only what was changed.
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
import type { Appearance, AppearanceField, ModeChoice, Pending, ThemeChoice } from './appearance';
import {
  CONTRAST_QUERIES,
  MODE_STORAGE_KEY,
  PENDING_STORAGE_KEY,
  THEME_STORAGE_KEY,
  effectiveTheme,
  installDefaultTheme,
  providerAppearance,
  readPending,
  readStored,
} from './appearance';
import { useGetStartupConfig } from '~/data-provider';

type Source = 'user' | 'server';

export type AppearanceContextValue = {
  /** The theme in effect, after defaults, the brand fallback and the OS contrast request. */
  theme: ThemeChoice;
  mode: ModeChoice;
  /** Whether the person has chosen a theme, as opposed to getting the install default. */
  chosen: boolean;
  brandAvailable: boolean;
  /** The deployment's name, for labelling the brand theme. */
  brandName?: string;
  /** The person changed it here (recorded as pending until saved), or the server sent theirs. */
  setAppearance: (next: Partial<Appearance>, source?: Source) => void;
  /** Forget a choice here (it falls back to the default), without counting as the person's change. */
  resetAppearance: (keys: AppearanceField[]) => void;
  /** Bumped on each change the person makes, so the server sync knows to save. */
  userChangeCount: number;
  stored: Partial<Appearance>;
  /** The choices changed here and not yet saved, and the account they were made under. */
  pending: Pending;
  /** Who is signed in now (null: nobody), so new changes are recorded under them. */
  setPendingAccount: (account: string | null) => void;
  /** These were saved: no longer pending, unless changed again since `sent`. */
  markSaved: (sent: Partial<Appearance>) => void;
  /** Drop the pending record (it was another account's). */
  dropPending: () => void;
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
  remove: (key: string) => {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // As above.
    }
  },
};

const writePending = (pending: Pending) => {
  if (pending.fields.length === 0) storage.remove(PENDING_STORAGE_KEY);
  else storage.set(PENDING_STORAGE_KEY, JSON.stringify(pending));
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
  const [pending, setPending] = useState<Pending>(() =>
    readPending(storage.get(PENDING_STORAGE_KEY)),
  );
  const pendingAccount = useRef<string | null>(null);
  const [userChangeCount, setUserChangeCount] = useState(0);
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
    const changed = (Object.keys(next) as AppearanceField[]).filter((key) => next[key]);
    setPending((current) => {
      const account = pendingAccount.current;
      const fields =
        current.account === account ? [...new Set([...current.fields, ...changed])] : changed;
      const updated = { account, fields };
      writePending(updated);
      return updated;
    });
    setUserChangeCount((count) => count + 1);
  }, []);

  const resetAppearance = useCallback((keys: AppearanceField[]) => {
    setStored((current) => {
      const next = { ...current };
      for (const key of keys) {
        delete next[key];
        // Mode stays written (as its default), so the old single setting is never read again.
        if (key === 'theme') storage.remove(THEME_STORAGE_KEY);
        else storage.set(MODE_STORAGE_KEY, 'system');
      }
      return next;
    });
  }, []);

  const setPendingAccount = useCallback((account: string | null) => {
    pendingAccount.current = account;
  }, []);

  const latestStored = useRef(stored);
  latestStored.current = stored;
  const markSaved = useCallback((sent: Partial<Appearance>) => {
    setPending((current) => {
      const fields = current.fields.filter(
        (key) => sent[key] === undefined || latestStored.current[key] !== sent[key],
      );
      if (fields.length === current.fields.length) return current;
      const updated = { account: current.account, fields };
      writePending(updated);
      return updated;
    });
  }, []);

  const dropPending = useCallback(() => {
    const updated: Pending = { account: null, fields: [] };
    writePending(updated);
    setPending(updated);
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
      resetAppearance,
      userChangeCount,
      stored,
      pending,
      setPendingAccount,
      markSaved,
      dropPending,
    }),
    [
      theme,
      mode,
      stored,
      brandAvailable,
      startupConfig?.appTitle,
      setAppearance,
      resetAppearance,
      userChangeCount,
      pending,
      setPendingAccount,
      markSaved,
      dropPending,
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
    resetAppearance: () => undefined,
    userChangeCount: 0,
    stored: {},
    pending: { account: null, fields: [] },
    setPendingAccount: () => undefined,
    markSaved: () => undefined,
    dropPending: () => undefined,
  };
}
