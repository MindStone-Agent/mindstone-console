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
import { useRecoilState, useSetRecoilState } from 'recoil';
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
  storageOwnedBy,
  clearLocalStorage,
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
import useClearStates from '~/hooks/Config/useClearStates';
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
 * path the other was wired into. `keepStoredDrafts`: the drafts in localStorage are recorded as the
 * account now signed in's own, so its other tabs keep them. */
const endSessionClientState = (keepStoredDrafts = false): void => {
  getDefaultStore().set(resetChatFilterSessionAtom);
  clearRetainedFileDeletions();
  if (!keepStoredDrafts) {
    clearComposerDraftStorage();
  }
};

/** Removes the sign-in target saved for after sign-in, so a fresh load lands where it was sent. */
const forgetLoginTarget = (): void => {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /** Storage that throws on access holds nothing the fresh load can read either. */
  }
};

/** The last moment of a document that is loading fresh for another account, `account`. It stays live
 * after the clear until the next document replaces it, and what it writes in that time (a tab's live
 * record, a draft, a sign-in target) would outlive the load. So the sign-in target is removed again
 * here, and the per-user keys are cleared again under the same rule as before the load: unless they
 * are recorded as `account`'s own, including what other tabs of this browser wrote since the clear. */
const leaveForFreshLoad = (account: string): void => {
  forgetLoginTarget();
  try {
    if (!storageOwnedBy(account)) {
      clearLocalStorage();
    }
  } catch {
    /** Storage that throws on access holds nothing the fresh load can read either. */
  }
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
      debounce((userContext: TUserContext) => {
        const { token, isAuthenticated, user, redirect } = userContext;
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

        const logoutRedirect = logoutRedirectRef.current;
        logoutRedirectRef.current = undefined;

        const finalRedirect =
          logoutRedirect ??
          postLoginRedirect ??
          (redirect && isSafeRedirect(redirect) ? redirect : null);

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
      setUserContext({ token, isAuthenticated: true, user, redirect: '/c/new' });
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
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
  });
  const refreshToken = useRefreshTokenMutation();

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
          setUserContext({ user, token, isAuthenticated: true, redirect });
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
   * then load the new chat page, so the tab starts fresh as the account now signed in. The per-user
   * keys in localStorage, which every tab of this browser shares, are cleared only when they are not
   * recorded as that account's own: a tab of that account keeps its drafts and settings. */
  const clearStates = useClearStates();
  useEffect(() => {
    const onAccountChange = (event: Event) => {
      const detail = (event as CustomEvent<{ href?: string; account?: string }>).detail;
      const href = detail?.href;
      if (!href) {
        return;
      }
      const account = detail?.account ?? '';
      event.preventDefault();
      /** A sign-in target saved in this tab's sessionStorage outlives the load, and the fresh load
       * would follow it. This document stays live until the next one replaces it, and a sign-in
       * page opened in that time saves one, so it is removed just before the load and again as
       * this document is hidden for the next, with the per-user keys written since the clear
       * under the same rule. Only an account change registers this. */
      window.addEventListener('pagehide', () => leaveForFreshLoad(account));
      /** Going back in this tab's history cancels a load still on its way, and this document can be
       * shown again (its own first `pageshow`, or a return from the back-forward cache); once the
       * load has started, each starts it again. */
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
           * time bound, or the tab stays latched with nothing sent until it is reloaded. The
           * in-memory state only: localStorage is left to the clear below. */
          await clearStates(undefined, true);
        } catch (error) {
          console.error('Clearing client state before the fresh load failed:', error);
        } finally {
          /** localStorage outlives the load and the in-memory state does not, so its per-user keys
           * are cleared here, before the load, even when the step above failed part way, unless
           * they are recorded as the account now signed in's own. */
          try {
            const keepStored = storageOwnedBy(account);
            if (!keepStored) {
              clearLocalStorage();
            }
            endSessionClientState(keepStored);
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
