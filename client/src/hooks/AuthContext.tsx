import {
  useRef,
  useMemo,
  useState,
  useEffect,
  useContext,
  useCallback,
  createContext,
} from 'react';
import { debounce } from 'lodash';
import { getDefaultStore } from 'jotai';
import { useNavigate } from 'react-router-dom';
import { useRecoilCallback, useRecoilState, useSetRecoilState } from 'recoil';
import {
  apiBaseUrl,
  ErrorTypes,
  SystemRoles,
  setTokenHeader,
  isSystemRoleName,
  buildLoginRedirectUrl,
  ACCOUNT_CHANGE_RELOAD_EVENT,
  PASSWORD_CHANGE_REQUIRED_EVENT,
} from 'librechat-data-provider';
import type * as t from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  SESSION_KEY,
  isSafeRedirect,
  getPostLoginRedirect,
  accountIdOf,
  withAccountId,
  clearLocalStorage,
  storageOwnedBy,
  recordStorageOwner,
  storageOwnerDiffers,
  setStorageTabAccount,
  withoutChatSettings,
  forgetTabFileState,
  recordSignedInAccount,
  clearComposerDraftStorage,
  clearRetainedFileDeletions,
  openFileDeletionRetention,
} from '~/utils';
import {
  useGetRole,
  useGetUserQuery,
  useLoginUserMutation,
  useLogoutUserMutation,
  useRefreshTokenMutation,
} from '~/data-provider';
import { resetChatFilterSessionAtom } from '~/components/Conversations/chatFilters';
import { TAuthConfig, TUserContext, TAuthContext, TResError } from '~/common';
import { clearPerUserSessionStorage } from '~/utils/tabSessionStorage';
import { resetStorageAtoms } from '~/store/jotai-utils';
import useClearStates from './Config/useClearStates';
import { perUserStorageAtoms } from '~/store/utils';
import useTimeout from './useTimeout';
import store from '~/store';

const AuthContext = (import.meta.hot?.data?.__AuthContext ??
  createContext<TAuthContext | undefined>(undefined)) as React.Context<TAuthContext | undefined>;
if (import.meta.hot) {
  import.meta.hot.data.__AuthContext = AuthContext;
}

/** Client state belonging to the session that is ending. Drafts go out with the retained
 * deletions rather than being left to the next sign-in: a social sign-in returns through the
 * silent refresh and never passes the login mutation that clears them, and the browser tab keeps
 * its identity across an in-app account switch, so the account on the way out is the only place
 * that reliably sees the transition. Both are cleared together so neither can be added to an exit
 * path the other was wired into. */
const endSessionClientState = (): void => {
  endSessionMemoryState();
  clearComposerDraftStorage();
};

/** The part of `endSessionClientState` that leaves localStorage alone: the chat filter in memory and this tab's
 * retained deletions. Alone only where the saved data already belongs to the account now signed in. */
function endSessionMemoryState(): void {
  getDefaultStore().set(resetChatFilterSessionAtom);
  clearRetainedFileDeletions();
}

/** Resets the recoil settings kept under a per-user key; set by the provider, which has recoil's hook. */
let resetPerUserSettings: () => void = () => undefined;

/** The work this tab keeps in its sessionStorage for its signed-in account (console #268): dropped, in storage and
 * in memory, when the tab loads as another account than its last. localStorage is left to its owner's rules. */
const endTabSession = (): void => {
  clearRetainedFileDeletions();
  clearPerUserSessionStorage();
  forgetTabFileState();
};

/** The one handler for "this tab's account changed" (console #268). A page load and a sign-in in this tab both reach
 * it through `setUserContext`: the tab's own session work goes, file-deletion retention reopens for the new session,
 * the storage atoms read storage again (as it is after the clear), and `target` loses its chat settings. */
const tabAccountChanged = (target: string | null): string | null => {
  endTabSession();
  openFileDeletionRetention();
  resetStorageAtoms();
  resetPerUserSettings();
  return target == null ? null : withoutChatSettings(target);
};

/** Removes the sign-in target saved for after sign-in, so a fresh load lands where it was sent. */
const forgetLoginTarget = (): void => {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /** Storage that throws on access holds nothing the fresh load can read either. */
  }
};

/** The account this document is loading fresh for, once an account change arrived; null before. */
let freshLoadAccount: string | null = null;

/** The last moment of a document that is loading fresh for another account. It stays live after the clear until the
 * next document replaces it. A sign-in target it saves in that time is removed here. What it writes to localStorage
 * in that time is refused while the saved data belongs to the account now signed in, and that data, its other tabs'
 * work among it, stays. The clear before the load removed the owner otherwise, so the write guard refuses this
 * document's writes too, except in one race: another tab of the previous account finishes a page load it began before
 * the change and writes that account back as the owner while this tab's fresh load is pending. Its writes are then
 * let through, so the stored state is cleared again here, with what other tabs of this browser wrote since. */
const leaveForFreshLoad = (): void => {
  forgetLoginTarget();
  try {
    if (!storageOwnedBy(freshLoadAccount ?? '')) {
      clearLocalStorage();
    }
  } catch {
    /** Storage that throws on access holds nothing the fresh load can read either. */
  }
};

/** The work this tab keeps in its sessionStorage for its signed-in account (console #268): dropped, in storage and
 * in memory, when the tab loads as another account than its last. localStorage is left to its owner's rules. */
const endTabSession = (): void => {
  clearRetainedFileDeletions();
  clearPerUserSessionStorage();
  forgetTabFileState();
};

/** The one handler for "this tab's account changed" (console #268). A page load and a sign-in in this tab both reach
 * it through `setUserContext`: the tab's own session work goes, file-deletion retention reopens for the new session,
 * the storage atoms read storage again (as it is after the clear), and `target` loses its chat settings. */
const tabAccountChanged = (target: string | null): string | null => {
  endTabSession();
  openFileDeletionRetention();
  resetStorageAtoms();
  return target == null ? null : withoutChatSettings(target);
};

const AuthContextProvider = ({
  authConfig,
  children,
}: {
  authConfig?: TAuthConfig;
  children: ReactNode;
}) => {
  const isExternalRedirectRef = useRef(false);
  const [user, setUser] = useRecoilState(store.user);
  const logoutRedirectRef = useRef<string | undefined>(undefined);
  const [token, setToken] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isAuthReady, setIsAuthReady] = useState<boolean>(authConfig?.test === true);
  const setQueriesEnabled = useSetRecoilState<boolean>(store.queriesEnabled);

  const userRoleName = user?.role ?? '';
  /** MindStone Console #160: role permissions aren't readable until a temporary password is changed. */
  const rolesReadable = isAuthenticated && user?.mustChangePassword !== true;
  const isCustomRole = rolesReadable && !!user?.role && !isSystemRoleName(user.role);

  const { data: userRole = null } = useGetRole(SystemRoles.USER, {
    enabled: !!(rolesReadable && (user?.role ?? '')),
  });
  const { data: adminRole = null } = useGetRole(SystemRoles.ADMIN, {
    enabled: !!(rolesReadable && user?.role === SystemRoles.ADMIN),
  });
  const { data: customRole = null } = useGetRole(isCustomRole ? userRoleName : '_', {
    enabled: isCustomRole,
  });

  const navigate = useNavigate();

  const setUserContext = useMemo(
    () =>
      debounce((userContext: TUserContext & { signIn?: boolean }) => {
        const { token, isAuthenticated, redirect, signIn = false } = userContext;
        const user = withAccountId(userContext.user);
        /** Per-user data is saved only while the browser's owner is this account (console #268). */
        setStorageTabAccount(isAuthenticated ? user : undefined);
        setUser(user);
        setToken(token);
        setTokenHeader(token);
        setIsAuthenticated(isAuthenticated);
        setIsAuthReady(true);
        if (isAuthenticated) {
          setQueriesEnabled(true);
          /** The clear on the way out latches retention shut so a DELETE that settles afterwards
           * cannot write the departing account's payload back in. This is the only place that
           * knows a new session exists to reopen it for. */
          openFileDeletionRetention();
        } else {
          /** Cleanup still queued from a failed delete belongs to the account that uploaded
           * those files, and losing the session passes through here every way it can happen: the
           * explicit logout, a silent refresh that comes back empty, and a failed user query.
           * Carrying the queue across would retry it under whoever signs in next, which the
           * ownership check rejects forever instead of cleaning anything up. */
          endSessionClientState();
        }

        const searchParams = new URLSearchParams(window.location.search);
        const postLoginRedirect = getPostLoginRedirect(searchParams);
        /** A model and settings are kept across a sign-in only for the tab's last account (console #268). */
        const account = isAuthenticated ? recordSignedInAccount(accountIdOf(user)) : 'same';
        const dropsChatSettings = account === 'other' || (account === 'unknown' && signIn);
        /** The tab's account changed: another than its last, a sign-in in a tab with none, or no account id. */
        const changed = dropsChatSettings || (account === 'unknown' && accountIdOf(user) === '');

        const logoutRedirect = logoutRedirectRef.current;
        logoutRedirectRef.current = undefined;

        const followed =
          logoutRedirect ??
          postLoginRedirect ??
          (redirect && isSafeRedirect(redirect) ? redirect : null);
        const finalRedirect = changed ? tabAccountChanged(followed) : followed;

        if (finalRedirect == null) {
          return;
        }

        navigate(finalRedirect, { replace: true });
      }, 50),
    [navigate, setUser, setQueriesEnabled],
  );
  const doSetError = useTimeout({ callback: (error) => setError(error as string | undefined) });

  const loginUser = useLoginUserMutation({
    onSuccess: (data: t.TLoginResponse) => {
      const { user, token, twoFAPending, tempToken } = data;
      if (twoFAPending) {
        navigate(`/login/2fa?tempToken=${tempToken}`, { replace: true });
        return;
      }
      setError(undefined);
      /** The per-user data is this account's from here (console #268). Another tab may have saved its own while the
       * request was out, so `recordStorageOwner` clears again unless the owner is already this account. */
      recordStorageOwner(user);
      setUserContext({ token, isAuthenticated: true, user, redirect: '/c/new', signIn: true });
    },
    onError: (error: TResError | unknown) => {
      const resError = error as TResError;
      const code = resError.response?.data?.code;
      /** MindStone Console #160: a disabled account keeps its code, so the plain message shows. */
      const keepCode =
        code === ErrorTypes.AUTH_CROSS_ORIGIN || code === ErrorTypes.ACCOUNT_DISABLED;
      doSetError(keepCode ? code : resError.message);
      // Preserve a valid redirect_to across login failures so the deep link survives retries.
      // Cannot use buildLoginRedirectUrl() here — it reads the current pathname (already /login)
      // and would return plain /login, dropping the redirect_to destination.
      const redirectTo = new URLSearchParams(window.location.search).get('redirect_to');
      const loginPath =
        redirectTo && isSafeRedirect(redirectTo)
          ? `/login?redirect_to=${encodeURIComponent(redirectTo)}`
          : '/login';
      navigate(loginPath, { replace: true });
    },
  });
  const logoutUser = useLogoutUserMutation({
    onSuccess: (data) => {
      if (data.redirect) {
        /** data.redirect is the IdP's end_session_endpoint URL: an absolute URL generated
         * server-side from trusted IdP metadata (not user input), so isSafeRedirect is bypassed.
         * setUserContext is debounced (50ms) and won't fire before page unload, so clear the
         * axios Authorization header and deletion state synchronously to prevent in-flight requests. */
        isExternalRedirectRef.current = true;
        setTokenHeader(undefined);
        endSessionClientState();
        window.location.replace(data.redirect);
        return;
      }
      endSessionClientState();
      /** Out to a plain sign-in page (console #268): nothing of the open chat's address goes with it. */
      logoutRedirectRef.current ??= '/login';
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
    onError: (error) => {
      endSessionClientState();
      doSetError((error as Error).message);
      logoutRedirectRef.current ??= '/login';
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
  });
  const refreshToken = useRefreshTokenMutation();
  const clearStates = useClearStates();
  /** The recoil settings atoms kept under a per-user key, reset in memory when this tab's account changes. */
  const resetSettings = useRecoilCallback(
    ({ reset }) =>
      () =>
        perUserStorageAtoms().forEach((settingAtom) => reset(settingAtom)),
    [],
  );
  useEffect(() => {
    resetPerUserSettings = resetSettings;
  }, [resetSettings]);

  const logout = useCallback(
    (redirect?: string) => {
      if (redirect) {
        logoutRedirectRef.current = redirect;
      }
      logoutUser.mutate(undefined);
    },
    [logoutUser],
  );

  const userQuery = useGetUserQuery({ enabled: !!(token ?? '') });

  const login = (data: t.TLoginUser) => {
    loginUser.mutate(data);
  };

  const silentRefresh = useCallback(() => {
    if (authConfig?.test === true) {
      return;
    }
    if (isExternalRedirectRef.current) {
      return;
    }
    refreshToken.mutate(undefined, {
      onSuccess: (data: t.TRefreshTokenResponse | undefined) => {
        if (isExternalRedirectRef.current) {
          return;
        }
        const { user, token = '' } = data ?? {};
        if (token) {
          const storedRedirect = sessionStorage.getItem(SESSION_KEY);
          sessionStorage.removeItem(SESSION_KEY);
          const baseUrl = apiBaseUrl();
          const rawPath = window.location.pathname;
          const strippedPath =
            baseUrl && (rawPath === baseUrl || rawPath.startsWith(baseUrl + '/'))
              ? rawPath.slice(baseUrl.length) || '/'
              : rawPath;
          const currentUrl = `${strippedPath}${window.location.search}`;
          const fallbackRedirect = isSafeRedirect(currentUrl) ? currentUrl : '/c/new';
          const redirect =
            storedRedirect && isSafeRedirect(storedRedirect) ? storedRedirect : fallbackRedirect;
          /** A redirect the sign-in page stored (a sign-in through another site) makes this a sign-in too. */
          const signIn = storedRedirect != null && isSafeRedirect(storedRedirect);
          const enter = () =>
            setUserContext({ user, token, isAuthenticated: true, redirect, signIn });
          /** One owner record per storage area (console #268). The owner guards localStorage, which every tab
           * shares. The tab's last account guards this tab's sessionStorage, through `tabAccountChanged` once
           * the sign-in is entered. */
          const clears = storageOwnerDiffers(user);
          if (!clears) {
            recordStorageOwner(user);
            enter();
            return;
          }
          /** Another account than the tab's last, or than the one the browser's per-user data belongs to, or an
           * owner that can't be told (console #268): the chats, saved chat setup and drafts are cleared as a logout
           * clears them, before anything renders for this account. A clear that fails is logged and the sign-in goes
           * on, as on the logout path, and the saved data is cleared all the same. */
          const clearThenEnter = async () => {
            try {
              await clearStates();
            } catch (clearError) {
              console.error('Clearing the previous account state failed:', clearError);
            } finally {
              clearLocalStorage();
            }
            endSessionClientState();
            if (!isExternalRedirectRef.current) {
              recordStorageOwner(user);
              enter();
            }
          };
          void clearThenEnter();
          return;
        }
        console.log('Token is not present. User is not authenticated.');
        endSessionClientState();
        setIsAuthReady(true);
        if (authConfig?.test === true) {
          return;
        }
        if (authConfig?.optional !== true) {
          navigate(buildLoginRedirectUrl());
        }
      },
      onError: (error) => {
        if (isExternalRedirectRef.current) {
          return;
        }
        console.log('refreshToken mutation error:', error);
        endSessionClientState();
        setIsAuthReady(true);
        if (authConfig?.test === true) {
          return;
        }
        /** MindStone Console #160: a disabled account is told why at sign-in. */
        const code = (error as TResError)?.response?.data?.code;
        if (code === ErrorTypes.ACCOUNT_DISABLED) {
          navigate(`/login?error=${ErrorTypes.ACCOUNT_DISABLED}`);
          return;
        }
        if (authConfig?.optional !== true) {
          navigate(buildLoginRedirectUrl());
        }
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are stable at mount; adding refreshToken causes infinite re-fire
  }, []);

  useEffect(() => {
    if (isExternalRedirectRef.current) {
      return;
    }
    if (userQuery.data) {
      setUser(userQuery.data);
    } else if (userQuery.isError) {
      endSessionClientState();
      doSetError((userQuery.error as Error).message);
      setIsAuthReady(true);
      if (authConfig?.optional !== true) {
        navigate(buildLoginRedirectUrl(), { replace: true });
      }
    }
    if (error != null && error && isAuthenticated) {
      doSetError(undefined);
    }
    if (token == null || !token || !isAuthenticated) {
      silentRefresh();
    }
    /** `doSetError` is `useTimeout`'s inner closure, rebuilt every render, and this effect calls
     * `silentRefresh`: depending on it would re-fire the refresh mutation on every render. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    token,
    isAuthenticated,
    userQuery.data,
    userQuery.isError,
    userQuery.error,
    error,
    setUser,
    navigate,
    silentRefresh,
    setUserContext,
  ]);

  /** MindStone Console #160: told by a refused request that the password is now temporary. */
  useEffect(() => {
    const onPasswordChangeRequired = () => {
      setUser((current) =>
        current && current.mustChangePassword !== true
          ? { ...current, mustChangePassword: true }
          : current,
      );
    };
    window.addEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, onPasswordChangeRequired);
    return () =>
      window.removeEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, onPasswordChangeRequired);
  }, [setUser]);

  /** A refresh answered for another account: clear this tab's client state as a sign-out does,
   * then load the new chat page, so the tab starts fresh as the account now signed in. */
  useEffect(() => {
    const onAccountChange = (event: Event) => {
      const detail = (event as CustomEvent<{ href?: string; account?: unknown }>).detail;
      const href = detail?.href;
      if (!href) {
        return;
      }
      /** The account now signed in, as the saved-data owner names it; empty when unknown, which clears. */
      const account = typeof detail?.account === 'string' ? detail.account : '';
      event.preventDefault();
      /** A sign-in target saved in this tab's sessionStorage outlives the load, and the fresh load
       * would follow it. This document stays live until the next one replaces it, and a sign-in
       * page opened in that time saves one, so it is removed just before the load and again as
       * this document is hidden for the next, with the stored state written since the clear. */
      freshLoadAccount = account;
      window.addEventListener('pagehide', leaveForFreshLoad);
      /** Going back within this tab's history cancels a load still on its way, and this document can be
       * shown again (its own first `pageshow`, or a return from the back-forward cache); once the load
       * has started, each starts it again. */
      let loadIssued = false;
      const loadAgain = () => {
        if (loadIssued) {
          window.location.assign(href);
        }
      };
      window.addEventListener('popstate', loadAgain);
      window.addEventListener('pageshow', loadAgain);
      void (async () => {
        try {
          /** Every value this awaits is local state today; anything async that joins it needs a
           * time bound, or the tab stays latched with nothing sent until it is reloaded. */
          await clearStates(undefined, { storage: false });
        } catch (error) {
          console.error('Clearing client state before the fresh load failed:', error);
        } finally {
          /** localStorage outlives the load and the in-memory state does not. When the saved data
           * already belongs to the account now signed in, it is that account's, its other tabs' work
           * among it, and stays; otherwise it is cleared here, before the load, even when the step
           * above failed part way. The owner is read here, in the task that clears. */
          try {
            if (storageOwnedBy(account)) {
              endSessionMemoryState();
            } else {
              clearLocalStorage();
              endSessionClientState();
            }
          } catch (error) {
            /** Storage that throws on access is off for the fresh load too, so it has nothing to
             * read; the tab still loads. */
            console.error('Clearing stored client state before the fresh load failed:', error);
          } finally {
            forgetLoginTarget();
            window.location.assign(href);
            loadIssued = true;
          }
        }
      })();
    };
    window.addEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, onAccountChange);
    return () => window.removeEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, onAccountChange);
  }, [clearStates]);

  useEffect(() => {
    const handleTokenUpdate = (event: CustomEvent<string>) => {
      console.log('tokenUpdated event received event');
      setUserContext({
        token: event.detail,
        isAuthenticated: true,
        user: user,
      });
    };

    window.addEventListener('tokenUpdated', handleTokenUpdate as EventListener);

    return () => {
      window.removeEventListener('tokenUpdated', handleTokenUpdate as EventListener);
    };
  }, [setUserContext, user]);

  const memoedValue = useMemo(
    () => ({
      user,
      token,
      error,
      login,
      logout,
      setError,
      roles: {
        [SystemRoles.USER]: userRole,
        [SystemRoles.ADMIN]: adminRole,
        ...(isCustomRole && customRole ? { [userRoleName]: customRole } : {}),
      },
      isAuthenticated,
      isAuthReady,
    }),

    /** `login` is a plain function rebuilt every render, so depending on it would rebuild this
     * context value every render and re-render every consumer of auth state. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      user,
      error,
      isAuthenticated,
      isAuthReady,
      token,
      userRole,
      adminRole,
      isCustomRole,
      userRoleName,
      customRole,
    ],
  );

  return <AuthContext.Provider value={memoedValue}>{children}</AuthContext.Provider>;
};

const useAuthContext = () => {
  const context = useContext(AuthContext);

  if (context === undefined) {
    throw new Error('useAuthContext should be used inside AuthProvider');
  }

  return context;
};

export { AuthContextProvider, useAuthContext, AuthContext };
