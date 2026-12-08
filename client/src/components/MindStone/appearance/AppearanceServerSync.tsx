/**
 * Keeps a signed-in person's Theme and Mode on the server (console #154), so the choice follows them
 * to any browser. Rendered inside the AuthContextProvider; the AppearanceProvider above the router
 * holds the choice itself.
 *
 * On sign-in it reads what's saved:
 * - If they changed the theme here before signing in (on the sign-in page), that's their latest
 *   choice: it's saved, and the older saved one is replaced.
 * - Otherwise what's saved is applied, and anything not yet saved is filled from this browser.
 * After that, every change they make is saved. A failed save leaves the choice applied here.
 */
import { useEffect, useRef } from 'react';
import { request } from 'librechat-data-provider';
import type { Appearance } from './appearance';
import { isModeChoice, isThemeChoice } from './appearance';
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

export default function AppearanceServerSync() {
  const { isAuthenticated, user } = useAuthContext();
  const { stored, setAppearance, userChangeCount } = useAppearance();
  const userId = isAuthenticated ? user?.id : undefined;
  const loadedFor = useRef<string | undefined>(undefined);
  const savedCount = useRef(userChangeCount);
  const latest = useRef({ stored, userChangeCount });
  latest.current = { stored, userChangeCount };

  // Sign-in: load what's saved, or save this browser's newer choice.
  useEffect(() => {
    if (!userId || loadedFor.current === userId) return;
    loadedFor.current = userId;
    const changedBeforeSignIn = latest.current.userChangeCount > 0;
    savedCount.current = latest.current.userChangeCount;
    if (changedBeforeSignIn) {
      save(latest.current.stored);
      return;
    }
    let cancelled = false;
    (request.get(APPEARANCE_URL) as Promise<Saved>)
      .then((saved) => {
        if (cancelled) return;
        const fromServer: Partial<Appearance> = {};
        if (isThemeChoice(saved?.theme)) fromServer.theme = saved.theme;
        if (isModeChoice(saved?.mode)) fromServer.mode = saved.mode;
        if (fromServer.theme || fromServer.mode) setAppearance(fromServer, 'server');
        const local = latest.current.stored;
        const missing: Partial<Appearance> = {};
        if (!fromServer.theme && local.theme) missing.theme = local.theme;
        if (!fromServer.mode && local.mode) missing.mode = local.mode;
        save(missing);
      })
      .catch(() => {
        // An older server without the route, or a network error: the browser's choice stands.
      });
    return () => {
      cancelled = true;
    };
  }, [userId, setAppearance]);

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
