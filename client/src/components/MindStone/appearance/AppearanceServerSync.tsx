/**
 * Keeps a signed-in person's Theme and Mode on the server (console #154), so the choice follows them
 * to any browser. Rendered inside the AuthContextProvider; the AppearanceProvider above the router
 * holds the choice, and records each change as pending (with the account it was made under) until
 * the server has it.
 *
 * On sign-in:
 * - Changes still pending from before (made signed out, or by this account and not yet saved) are
 *   this person's latest choice: they are saved. Changes pending under another account are dropped.
 * - If this browser's choice was another account's, whatever this person didn't change here goes
 *   back to the default at once, before anything loads, so it never shows or gets saved.
 * - What's saved is then applied, except where they changed it here meanwhile. Anything not yet
 *   saved is filled from this browser, unless the browser's choice was another account's.
 * After that, each change is saved: only what was changed, so another tab's change to the other
 * choice isn't overwritten. A failed save stays pending and is sent again on the next sign-in or load.
 */
import { useCallback, useEffect, useRef } from 'react';
import { request } from 'librechat-data-provider';
import type { Appearance, AppearanceField } from './appearance';
import { ACCOUNT_STORAGE_KEY, isModeChoice, isThemeChoice } from './appearance';
import { useAppearance } from './AppearanceProvider';
import { useAuthContext } from '~/hooks';

export const APPEARANCE_URL = '/api/mindstone-appearance';

type Saved = { theme?: string | null; mode?: string | null };

const FIELDS: AppearanceField[] = ['theme', 'mode'];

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
      // Without storage, a user switch is caught within this tab only.
    }
  },
};

export default function AppearanceServerSync() {
  const { isAuthenticated, user } = useAuthContext();
  const {
    stored,
    pending,
    setAppearance,
    resetAppearance,
    setPendingAccount,
    markSaved,
    dropPending,
    userChangeCount,
  } = useAppearance();
  const userId = isAuthenticated ? user?.id : undefined;
  const loadedFor = useRef<string | undefined>(undefined);
  const handledCount = useRef(userChangeCount);
  const latest = useRef({ stored, pending });
  latest.current = { stored, pending };

  /** Whether a choice is changed here and not yet saved, by this person. */
  const pendingFor = useCallback((id: string, key: AppearanceField) => {
    const { account: owner, fields } = latest.current.pending;
    return (owner === null || owner === id) && fields.includes(key);
  }, []);

  /** Save what this person changed here; once saved, it is no longer pending. */
  const savePending = useCallback(
    (id: string) => {
      const body: Partial<Appearance> = {};
      for (const key of FIELDS) {
        const value = latest.current.stored[key];
        if (value && pendingFor(id, key)) Object.assign(body, { [key]: value });
      }
      if (!body.theme && !body.mode) return;
      request
        .put(APPEARANCE_URL, body)
        .then(() => markSaved(body))
        .catch(() => {
          // Still pending: sent again on the next sign-in or load.
        });
    },
    [markSaved, pendingFor],
  );

  // Who is signed in, so changes are recorded under them; signed out, the next sign-in loads again.
  useEffect(() => {
    setPendingAccount(userId ?? null);
    if (!userId) loadedFor.current = undefined;
  }, [userId, setPendingAccount]);

  // Sign-in.
  useEffect(() => {
    if (!userId || loadedFor.current === userId) return;
    loadedFor.current = userId;
    handledCount.current = userChangeCount;
    setPendingAccount(userId);
    const previous = account.get();
    account.set(userId);
    const { account: owner, fields } = latest.current.pending;
    if (owner !== null && owner !== userId && fields.length > 0) dropPending();
    const own = FIELDS.filter((key) => pendingFor(userId, key));
    const foreign = previous !== null && previous !== userId;
    // The values as this load starts (after any reset): a choice that differs when it answers was
    // changed meanwhile, saved or not, and keeps its new value.
    const atStart: Partial<Appearance> = { ...latest.current.stored };
    if (foreign) {
      const theirs = FIELDS.filter((key) => !own.includes(key) && latest.current.stored[key]);
      if (theirs.length > 0) resetAppearance(theirs);
      for (const key of theirs) delete atStart[key];
    }
    savePending(userId);
    if (own.length === FIELDS.length) return;
    const untouched = (key: AppearanceField) =>
      !pendingFor(userId, key) && latest.current.stored[key] === atStart[key];
    let cancelled = false;
    (request.get(APPEARANCE_URL) as Promise<Saved>)
      .then((saved) => {
        if (cancelled) return;
        const fromServer: Partial<Appearance> = {};
        if (isThemeChoice(saved?.theme) && untouched('theme')) fromServer.theme = saved.theme;
        if (isModeChoice(saved?.mode) && untouched('mode')) fromServer.mode = saved.mode;
        if (fromServer.theme || fromServer.mode) setAppearance(fromServer, 'server');
        if (foreign) return;
        const local = latest.current.stored;
        const missing: Partial<Appearance> = {};
        if (!isThemeChoice(saved?.theme) && untouched('theme') && local.theme) {
          missing.theme = local.theme;
        }
        if (!isModeChoice(saved?.mode) && untouched('mode') && local.mode) {
          missing.mode = local.mode;
        }
        if (missing.theme || missing.mode) {
          request.put(APPEARANCE_URL, missing).catch(() => {
            // Filled in again on the next sign-in.
          });
        }
      })
      .catch(() => {
        // An older server without the route, or a network error: the choice here stands.
      });
    return () => {
      cancelled = true;
    };
    // userChangeCount is read once here, at sign-in; later changes go through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    userId,
    setAppearance,
    resetAppearance,
    setPendingAccount,
    dropPending,
    pendingFor,
    savePending,
  ]);

  // Each change the person makes while signed in is saved.
  useEffect(() => {
    if (!userId || loadedFor.current !== userId) return;
    if (userChangeCount === handledCount.current) return;
    handledCount.current = userChangeCount;
    savePending(userId);
  }, [userId, userChangeCount, savePending]);

  return null;
}
