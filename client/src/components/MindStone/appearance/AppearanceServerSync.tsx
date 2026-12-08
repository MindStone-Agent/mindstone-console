/**
 * Keeps a signed-in person's Theme and Mode on the server (console #154), so the choice follows them
 * to any browser. Rendered inside the AuthContextProvider; the AppearanceProvider above the router
 * holds the choice itself.
 *
 * On sign-in it reads what's saved:
 * - If they changed the theme here since the last sign-in (on the sign-in page), that's their latest
 *   choice: it's saved, and the older saved one is replaced.
 * - Otherwise what's saved is applied. Anything not yet saved is filled from this browser, unless
 *   this browser's choice belongs to another account: then that part goes back to the default.
 * - A change they make while the saved choice is still loading wins over it.
 * After that, every change they make is saved. A failed save leaves the choice applied here.
 */
import { useEffect, useRef } from 'react';
import { request } from 'librechat-data-provider';
import type { Appearance } from './appearance';
import { ACCOUNT_STORAGE_KEY, isModeChoice, isThemeChoice } from './appearance';
import { useAppearance } from './AppearanceProvider';
import { useAuthContext } from '~/hooks';

export const APPEARANCE_URL = '/api/mindstone-appearance';

type Saved = { theme?: string | null; mode?: string | null };

const save = (body: Partial<Appearance>) => {
  if (!body.theme && !body.mode) return;
  request.put(APPEARANCE_URL, body).catch(() => {
    // The choice still applies in this browser; the next change tries again.
  });
};

const account = {
  get: (): string | null => {
    try {
      return window.localStorage.getItem(ACCOUNT_STORAGE_KEY);
    } catch {
      return null;
    }
  },
  set: (id: string) => {
    try {
      window.localStorage.setItem(ACCOUNT_STORAGE_KEY, id);
    } catch {
      // Without storage, a user switch in this browser is caught within the tab only.
    }
  },
};

export default function AppearanceServerSync() {
  const { isAuthenticated, user } = useAuthContext();
  const { stored, setAppearance, resetAppearance, userChangeCount } = useAppearance();
  const userId = isAuthenticated ? user?.id : undefined;
  const loadedFor = useRef<string | undefined>(undefined);
  // The change count as of the last sync. Changes past it were made since: before this sign-in
  // (on the sign-in page), or while signed in and not yet saved.
  const savedCount = useRef(userChangeCount);
  // Who this tab last synced for, before anything was written to storage.
  const lastAccount = useRef<string | null>(account.get());
  const latest = useRef({ stored, userChangeCount });
  latest.current = { stored, userChangeCount };

  // Sign-in: load what's saved, or save this browser's newer choice.
  useEffect(() => {
    if (!userId || loadedFor.current === userId) return;
    loadedFor.current = userId;
    const previous = lastAccount.current;
    lastAccount.current = userId;
    account.set(userId);
    const startCount = latest.current.userChangeCount;
    const changedBeforeSignIn = startCount !== savedCount.current;
    savedCount.current = startCount;
    if (changedBeforeSignIn) {
      save(latest.current.stored);
      return;
    }
    let cancelled = false;
    (request.get(APPEARANCE_URL) as Promise<Saved>)
      .then((saved) => {
        // Unmounted, or they changed it while this loaded: their change is saved and stands.
        if (cancelled || latest.current.userChangeCount !== startCount) return;
        const fromServer: Partial<Appearance> = {};
        if (isThemeChoice(saved?.theme)) fromServer.theme = saved.theme;
        if (isModeChoice(saved?.mode)) fromServer.mode = saved.mode;
        if (fromServer.theme || fromServer.mode) setAppearance(fromServer, 'server');
        const local = latest.current.stored;
        const unsaved = (['theme', 'mode'] as const).filter(
          (key) => !fromServer[key] && local[key],
        );
        if (unsaved.length === 0) return;
        if (previous && previous !== userId) {
          // This browser's choice is another account's: never theirs to keep.
          resetAppearance([...unsaved]);
          return;
        }
        const missing: Partial<Appearance> = {};
        for (const key of unsaved) Object.assign(missing, { [key]: local[key] });
        save(missing);
      })
      .catch(() => {
        // An older server without the route, or a network error: the browser's choice stands.
      });
    return () => {
      cancelled = true;
    };
  }, [userId, setAppearance, resetAppearance]);

  // Signed out: forget whose choice was loaded, so the next sign-in loads again.
  useEffect(() => {
    if (!userId) loadedFor.current = undefined;
  }, [userId]);

  // Each change the person makes while signed in is saved.
  useEffect(() => {
    if (!userId || loadedFor.current !== userId) return;
    if (userChangeCount === savedCount.current) return;
    savedCount.current = userChangeCount;
    save(stored);
  }, [userId, userChangeCount, stored]);

  return null;
}
