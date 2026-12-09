/**
 * Keeps a signed-in person's Theme and Mode on the server (console #154), so the choice follows them
 * to any browser. Rendered inside the AuthContextProvider; the AppearanceProvider above the router
 * holds the choice.
 *
 * The browser never writes a choice on its own: only what the person changes is saved, and only to
 * the account they are signed in to, so one account's choice can't reach another's.
 * - On sign-in, what they changed while signed out in this tab since its last page load (on the
 *   sign-in page) is saved. Everything else comes from the account's user object
 *   (user.personalization): the sign-in response's, or after a page load, the one LibreChat's
 *   GET /api/user returns. No request of this sync's own holds up the page. Where the account has
 *   nothing saved, the look on screen stays and nothing is written.
 * - While signed in, each change saves just the choice that changed.
 * A choice made before a full page load (a reload, a sign-in redirect, or the register page's link to
 * the sign-in page) isn't saved, and a failed save isn't retried: the account's saved choice comes
 * back on the next load.
 */
import { useEffect, useRef } from 'react';
import { request } from 'librechat-data-provider';
import type { Appearance, AppearanceField } from './appearance';
import { isModeChoice, isThemeChoice } from './appearance';
import { useAppearance } from './AppearanceProvider';
import { useAuthContext } from '~/hooks';

export const APPEARANCE_URL = '/api/mindstone-appearance';

const save = (stored: Partial<Appearance>, fields: AppearanceField[]) => {
  const body: Partial<Appearance> = {};
  for (const key of fields) {
    if (stored[key]) Object.assign(body, { [key]: stored[key] });
  }
  if (!body.theme && !body.mode) return;
  request.put(APPEARANCE_URL, body).catch(() => {
    // The choice still applies here; the account's saved one comes back on the next load.
  });
};

export default function AppearanceServerSync() {
  const { isAuthenticated, user } = useAuthContext();
  const { stored, setAppearance, lastChange, setSignedIn, takeSignedOutChanges } = useAppearance();
  const userId = isAuthenticated ? user?.id : undefined;
  const loadedFor = useRef<string | undefined>(undefined);
  const handledSeq = useRef(lastChange.seq);
  const latest = useRef(stored);
  latest.current = stored;

  // Signed out: changes are noted again, and the next sign-in applies the account's choice again.
  useEffect(() => {
    if (userId) return;
    setSignedIn(false);
    loadedFor.current = undefined;
  }, [userId, setSignedIn]);

  // Sign-in: save what they changed while signed out here, then apply the rest from the account.
  useEffect(() => {
    if (!userId || loadedFor.current === userId) return;
    loadedFor.current = userId;
    handledSeq.current = lastChange.seq;
    setSignedIn(true);
    const own = takeSignedOutChanges();
    save(latest.current, own);
    const saved = user?.personalization;
    const fromAccount: Partial<Appearance> = {};
    if (isThemeChoice(saved?.theme) && !own.includes('theme')) fromAccount.theme = saved.theme;
    if (isModeChoice(saved?.themeMode) && !own.includes('mode')) fromAccount.mode = saved.themeMode;
    if (fromAccount.theme || fromAccount.mode) setAppearance(fromAccount, 'server');
    // The user object is read once here, at sign-in; lastChange goes through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, setAppearance, setSignedIn, takeSignedOutChanges]);

  // While signed in, each change saves just the choice that changed.
  useEffect(() => {
    if (!userId || loadedFor.current !== userId) return;
    if (lastChange.seq === handledSeq.current) return;
    handledSeq.current = lastChange.seq;
    save(latest.current, lastChange.fields);
  }, [userId, lastChange]);

  return null;
}
