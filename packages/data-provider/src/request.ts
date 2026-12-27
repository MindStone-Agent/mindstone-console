/* eslint-disable @typescript-eslint/no-explicit-any */
import axios from 'axios';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import type * as t from './types';
import { setTokenHeader } from './headers-helpers';
import * as endpoints from './api-endpoints';

async function _get<T>(url: string, options?: AxiosRequestConfig): Promise<T> {
  const response = await axios.get(url, { ...options });
  return response.data;
}

async function _getResponse<T = unknown>(
  url: string,
  options?: AxiosRequestConfig,
): Promise<AxiosResponse<T>> {
  return await axios.get<T>(url, { ...options });
}

async function _post(url: string, data?: any) {
  const response = await axios.post(url, JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
  return response.data;
}

async function _postMultiPart(url: string, formData: FormData, options?: AxiosRequestConfig) {
  const response = await axios.post(url, formData, {
    ...options,
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data;
}

async function _postTTS(url: string, formData: FormData, options?: AxiosRequestConfig) {
  const response = await axios.post(url, formData, {
    ...options,
    headers: { 'Content-Type': 'multipart/form-data' },
    responseType: 'arraybuffer',
  });
  return response.data;
}

async function _put(url: string, data?: any) {
  const response = await axios.put(url, JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
  return response.data;
}

async function _delete<T>(url: string): Promise<T> {
  const response = await axios.delete(url);
  return response.data;
}

async function _deleteWithOptions<T>(url: string, options?: AxiosRequestConfig): Promise<T> {
  const response = await axios.delete(url, { ...options });
  return response.data;
}

async function _patch(url: string, data?: any) {
  const response = await axios.patch(url, JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
  return response.data;
}

const AUTH_RECOVERY_EVENT = 'authRecovery';
const AUTH_REDIRECT_EVENT = 'authRedirectStarted';
const AUTH_REDIRECT_STORAGE_KEY = 'librechat.auth.redirect.startedAt';
const AUTH_REDIRECT_DEDUPE_MS = 15_000;
const TOKEN_REFRESH_BUFFER_MS = 2 * 60 * 1000;

type RetryableAxiosRequestConfig = AxiosRequestConfig & { _retry?: boolean };

type AuthRecoveryState = {
  lastRedirectStartedAt: number;
  refreshPromise: Promise<string | null> | null;
  /** Set once a refresh answered for another account: the tab is on its way to a fresh load. */
  freshLoadStarted?: boolean;
};

/**
 * Dispatched on window (cancelable, `detail.href`, `detail.account`) when a refresh answers for an
 * account other than the one this tab's token was for. `account` is the account now signed in, as
 * the client's saved-data owner names it: the refresh answer's user id, else the new token's `id`,
 * else empty (unknown). The app clears its client state, then loads `href`; it calls
 * `preventDefault()` to say it will. With nothing listening, the request layer loads `href`.
 */
export const ACCOUNT_CHANGE_RELOAD_EVENT = 'mindstone:account-change-reload';

const FRESH_LOAD_MESSAGE = 'Not sent: the tab is loading fresh for the account now signed in.';

type AuthRecoveryWindow = Window & {
  __librechatAuthRecovery?: AuthRecoveryState;
};

/**
 * In-flight refresh requests, one per `retry` flag. They cannot share one: when a plain refresh
 * answers 401, the response interceptor runs before that request settles and starts a
 * `retry=true` refresh; joining it to the still-pending plain flight would wait on itself. The
 * two flags can overlap only from the same browser within milliseconds, which the server's grace
 * window for a just-replaced token covers.
 */
const refreshFlights = new Map<boolean, Promise<t.TRefreshTokenResponse | undefined>>();

/**
 * POST /api/auth/refresh, single-flight: callers that overlap (the app's boot refresh, the 401
 * interceptor, proactive refresh, the SSE hooks) share one request and its answer. Each refresh
 * rotates the refresh cookie, so parallel requests with the same cookie race each other (#149).
 */
const refreshToken = (retry?: boolean): Promise<t.TRefreshTokenResponse | undefined> => {
  const key = retry === true;
  const inFlight = refreshFlights.get(key);
  if (inFlight) {
    return inFlight;
  }
  const flight = (
    _post(endpoints.refreshToken(retry)) as Promise<t.TRefreshTokenResponse | undefined>
  ).finally(() => {
    refreshFlights.delete(key);
  });
  refreshFlights.set(key, flight);
  return flight;
};

const SHARE_PAGE_PATH_REGEX = /^\/share\/[^/]+\/?$/;
const SHARED_MESSAGES_PATH_REGEX = /^\/api\/share\/[^/]+$/;
const SHARE_FORK_PATH_REGEX = /^\/api\/share\/[^/]+\/fork$/;

const normalizePathname = (pathname: string) =>
  pathname.startsWith('/') ? pathname : `/${pathname}`;

const stripBasePath = (pathname: string) => {
  const normalizedPathname = normalizePathname(pathname);
  const baseUrl = endpoints.apiBaseUrl();
  if (!baseUrl) {
    return normalizedPathname;
  }

  const normalizedBaseUrl = normalizePathname(baseUrl);
  if (
    normalizedPathname === normalizedBaseUrl ||
    normalizedPathname.startsWith(`${normalizedBaseUrl}/`)
  ) {
    return normalizedPathname.slice(normalizedBaseUrl.length) || '/';
  }
  return normalizedPathname;
};

const isSharePage = () => SHARE_PAGE_PATH_REGEX.test(stripBasePath(window.location.pathname));

const getRequestPathname = (url?: string) => {
  if (typeof url !== 'string') {
    return '';
  }
  try {
    return new URL(url, window.location.origin).pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? '';
  }
};

const isSharedMessagesRequest = (url?: string, method?: string) =>
  method?.toLowerCase() === 'get' &&
  SHARED_MESSAGES_PATH_REGEX.test(stripBasePath(getRequestPathname(url)));

/** The "continue this chat" fork is a deliberate authenticated action initiated
 *  from a share page, so it must reach auth recovery/redirect like the shared
 *  data request — otherwise a logged-out (or cold-loaded) viewer's 401 is
 *  rejected silently instead of routing them through login. */
const isShareForkRequest = (url?: string, method?: string) =>
  method?.toLowerCase() === 'post' &&
  SHARE_FORK_PATH_REGEX.test(stripBasePath(getRequestPathname(url)));

const dispatchTokenUpdatedEvent = (token: string) => {
  setTokenHeader(token);
  clearAuthRedirectStartedAt();
  window.dispatchEvent(new CustomEvent('tokenUpdated', { detail: token }));
};

const getAuthRecoveryState = (): AuthRecoveryState => {
  const browserWindow = window as AuthRecoveryWindow;
  browserWindow.__librechatAuthRecovery ??= {
    lastRedirectStartedAt: 0,
    refreshPromise: null,
  };
  return browserWindow.__librechatAuthRecovery;
};

const getAuthRedirectStartedAt = () => {
  const state = getAuthRecoveryState();
  try {
    const startedAt = window.localStorage.getItem(AUTH_REDIRECT_STORAGE_KEY);
    const storedStartedAt = startedAt != null ? Number(startedAt) : 0;
    const finiteStartedAt = Number.isFinite(storedStartedAt) ? storedStartedAt : 0;
    return Math.max(finiteStartedAt, state.lastRedirectStartedAt);
  } catch {
    return state.lastRedirectStartedAt;
  }
};

const setAuthRedirectStartedAt = () => {
  const state = getAuthRecoveryState();
  state.lastRedirectStartedAt = Date.now();
  try {
    window.localStorage.setItem(AUTH_REDIRECT_STORAGE_KEY, String(state.lastRedirectStartedAt));
  } catch {
    // localStorage can be blocked in embedded/private contexts.
  }
};

const clearAuthRedirectStartedAt = () => {
  const state = getAuthRecoveryState();
  state.lastRedirectStartedAt = 0;
  try {
    window.localStorage.removeItem(AUTH_REDIRECT_STORAGE_KEY);
  } catch {
    // Ignore unavailable storage.
  }
};

const isAuthRedirectInProgress = () => {
  const startedAt = getAuthRedirectStartedAt();
  return (
    Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < AUTH_REDIRECT_DEDUPE_MS
  );
};

const dispatchAuthRecoveryEvent = (state: 'started' | 'finished') => {
  window.dispatchEvent(new CustomEvent(AUTH_RECOVERY_EVENT, { detail: { state } }));
};

const setRequestAuthorizationHeader = (config: AxiosRequestConfig, token: string) => {
  const headers = (config.headers ?? {}) as Record<string, string>;
  headers['Authorization'] = `Bearer ${token}`;
  config.headers = headers;
};

const isAuthRecoveryEndpoint = (url?: string) =>
  url?.includes('/api/auth/2fa') === true ||
  url?.includes('/api/auth/logout') === true ||
  url?.includes('/api/auth/refresh') === true;

const isFreshLoadPending = () => getAuthRecoveryState().freshLoadStarted === true;

/** Starts the tab's fresh load at a new chat, once (see ACCOUNT_CHANGE_RELOAD_EVENT). */
const loadFreshForAccountChange = (account: string) => {
  const state = getAuthRecoveryState();
  if (state.freshLoadStarted === true) {
    return;
  }
  state.freshLoadStarted = true;
  const href = `${endpoints.apiBaseUrl()}/c/new`;
  const event = new CustomEvent(ACCOUNT_CHANGE_RELOAD_EVENT, {
    detail: { href, account },
    cancelable: true,
  });
  if (window.dispatchEvent(event)) {
    window.location.assign(href);
  }
};

/**
 * Refreshes the session for this tab, for every refresh that can send a request again: the 401
 * paths, the early refresh and the stream hooks. When the tab held a token, the new token must be
 * for the same account; an id that can't be read on either side counts as another account. Same
 * account: the new token is taken (`tokenUpdated`) and returned. Another account: nothing is taken
 * or sent again, the tab loads fresh, and this resolves null. Without a token before (a share page
 * with no session) there is no account to compare, and the new token is taken.
 */
const refreshTokenForTab = async (retry?: boolean): Promise<string | null> => {
  const before = getBearerToken();
  const response = await refreshToken(retry);
  const token = response?.token ?? '';
  if (!token || isFreshLoadPending()) {
    return null;
  }
  if (before != null) {
    const account = accountIdOfToken(before);
    if (account === '' || account !== accountIdOfToken(token)) {
      loadFreshForAccountChange(ownerIdOfRefresh(response?.user, token));
      return null;
    }
  }
  dispatchTokenUpdatedEvent(token);
  return token;
};

/**
 * The account a refresh answer is for, as the client's saved-data owner names it (`String` of the
 * user's `id` or `_id`): from the answer's user when it has one, else from the token's own `id` or
 * `_id`, else empty, which matches no owner. An OpenID token's `sub` is not an app account id.
 */
const ownerIdOfRefresh = (user: unknown, token: string): string => {
  const ownerId = (value: unknown): string =>
    (typeof value === 'string' && value !== '') ||
    (typeof value === 'number' && Number.isFinite(value))
      ? String(value)
      : '';
  const answered = user != null && typeof user === 'object' ? (user as JwtPayload) : null;
  const fromUser = ownerId(answered?.id ?? answered?._id);
  if (fromUser !== '') {
    return fromUser;
  }
  const payload = decodeJwtPayload(token);
  return ownerId(payload?.id ?? payload?._id);
};

const startAuthRecovery = (retryRefresh?: boolean) => {
  const state = getAuthRecoveryState();
  if (state.refreshPromise) {
    return state.refreshPromise;
  }

  dispatchAuthRecoveryEvent('started');
  state.refreshPromise = refreshTokenForTab(retryRefresh).finally(() => {
    state.refreshPromise = null;
    dispatchAuthRecoveryEvent('finished');
  });

  return state.refreshPromise;
};

/** MindStone Console #160: dispatched on window when the server says the password must be changed first. */
export const PASSWORD_CHANGE_REQUIRED_EVENT = 'mindstone:password-change-required';

/** `reason`: an error code the sign-in page explains (MindStone Console #160: `account_disabled`). */
const redirectToLoginOnce = (reason?: string) => {
  /** While the tab loads fresh for the account now signed in, that load is where it goes. */
  if (isAuthRedirectInProgress() || isFreshLoadPending()) {
    return;
  }

  const href =
    endpoints.apiBaseUrl() +
    (reason ? `/login?error=${encodeURIComponent(reason)}` : endpoints.buildLoginRedirectUrl());
  setAuthRedirectStartedAt();
  window.dispatchEvent(new CustomEvent(AUTH_REDIRECT_EVENT, { detail: { href } }));
  window.location.href = href;
};

const getBearerToken = () => {
  const authorization = axios.defaults.headers.common['Authorization'];
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return null;
  }
  return authorization.slice('Bearer '.length);
};

type JwtPayload = { exp?: unknown; id?: unknown; _id?: unknown; sub?: unknown; iss?: unknown };

const decodeJwtPayload = (token: string): JwtPayload | null => {
  const payload = token.split('.')[1];
  if (!payload) {
    return null;
  }

  try {
    const normalizedPayload = payload.replace(/-/g, '+').replace(/_/g, '/');
    const paddedPayload = normalizedPayload.padEnd(
      normalizedPayload.length + ((4 - (normalizedPayload.length % 4)) % 4),
      '=',
    );
    const decoded = JSON.parse(window.atob(paddedPayload)) as unknown;
    return decoded != null && typeof decoded === 'object' ? (decoded as JwtPayload) : null;
  } catch {
    return null;
  }
};

const getJwtExpiryMs = (token: string) => {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp === 'number' ? exp * 1000 : null;
};

/**
 * The account a token is for, as text to compare; empty when unreadable, which counts as another
 * account. The rule follows `getSessionPrincipal` (`client/src/utils/session.ts`): the app's own
 * token names its user by `id` (here also `_id`), and with OpenID token reuse the token is the
 * provider's, which names its subject as `sub` under an issuer `iss` and carries no `id`. An id
 * counts only as non-empty text or a finite number (a number and the same number as text are one
 * account). It differs from `getSessionPrincipal` in five ways: it also reads `_id`; a finite number
 * id counts, as text; and, in the safe direction, an empty `id` or `sub` counts for nothing, a `sub`
 * counts only with a non-empty `iss`, and a token that names no one is unknown here, not its own
 * text. An id and an OpenID subject never compare equal.
 */
const accountIdOfToken = (token: string): string => {
  const payload = decodeJwtPayload(token);
  const id = payload?.id ?? payload?._id;
  if ((typeof id === 'string' && id !== '') || (typeof id === 'number' && Number.isFinite(id))) {
    return JSON.stringify(['id', String(id)]);
  }
  const sub = payload?.sub;
  const iss = payload?.iss;
  if (typeof sub === 'string' && sub !== '' && typeof iss === 'string' && iss !== '') {
    return JSON.stringify(['oidc', iss, sub]);
  }
  return '';
};

const shouldRefreshBeforeRequest = (url?: string) => {
  if (isAuthRecoveryEndpoint(url) || isAuthRedirectInProgress()) {
    return false;
  }

  const token = getBearerToken();
  if (!token) {
    return false;
  }

  const expiresAt = getJwtExpiryMs(token);
  if (expiresAt == null) {
    return false;
  }

  const timeUntilExpiry = expiresAt - Date.now();
  return timeUntilExpiry > 0 && timeUntilExpiry <= TOKEN_REFRESH_BUFFER_MS;
};

const refreshBeforeRequest = async (url?: string) => {
  const state = getAuthRecoveryState();
  if (state.refreshPromise && !isAuthRecoveryEndpoint(url)) {
    return state.refreshPromise.catch(() => null);
  }

  if (!shouldRefreshBeforeRequest(url)) {
    return null;
  }

  return startAuthRecovery(false).catch(() => null);
};

const withAuthorization = (options: RequestInit | undefined, token: string | null): RequestInit => {
  const headers = new Headers(options?.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return { ...options, headers };
};

async function _authenticatedFetch(url: string, options?: RequestInit): Promise<Response> {
  if (typeof window === 'undefined') {
    return fetch(url, options);
  }

  const token = (await refreshBeforeRequest(url)) ?? getBearerToken();
  if (isFreshLoadPending()) {
    throw new Error(FRESH_LOAD_MESSAGE);
  }
  const response = await fetch(url, withAuthorization(options, token));
  if (
    response.status !== 401 ||
    isAuthRecoveryEndpoint(url) ||
    isAuthRedirectInProgress() ||
    !getBearerToken()
  ) {
    return response;
  }

  let refreshedToken: string | null;
  try {
    refreshedToken = await startAuthRecovery(false);
  } catch {
    redirectToLoginOnce();
    return response;
  }

  if (!refreshedToken) {
    redirectToLoginOnce();
    return response;
  }

  await response.body?.cancel().catch(() => undefined);
  return fetch(url, withAuthorization(options, refreshedToken));
}

if (typeof window !== 'undefined') {
  axios.interceptors.request.use(async (config) => {
    const token = await refreshBeforeRequest(config.url);
    if (isFreshLoadPending()) {
      throw new Error(FRESH_LOAD_MESSAGE);
    }
    if (token) {
      setRequestAuthorizationHeader(config, token);
    }
    return config;
  });

  axios.interceptors.response.use(
    (response) => response,
    async (error) => {
      const originalRequest = error.config as RetryableAxiosRequestConfig | undefined;
      if (!error.response) {
        return Promise.reject(error);
      }
      if (!originalRequest) {
        return Promise.reject(error);
      }

      const isRefreshRequest = originalRequest.url?.includes('/api/auth/refresh') === true;
      if (isAuthRecoveryEndpoint(originalRequest.url) && !isRefreshRequest) {
        return Promise.reject(error);
      }

      if (isRefreshRequest && getAuthRecoveryState().refreshPromise) {
        return Promise.reject(error);
      }

      /** Skip refresh when the Authorization header has been cleared (e.g. during logout),
       *  but allow the shared link data request to proceed so private shares can still
       *  recover auth/redirect without unrelated share-page queries forcing login. */
      if (
        !axios.defaults.headers.common['Authorization'] &&
        !(
          isSharePage() &&
          (isSharedMessagesRequest(originalRequest.url, originalRequest.method) ||
            isShareForkRequest(originalRequest.url, originalRequest.method))
        )
      ) {
        return Promise.reject(error);
      }

      if (isAuthRedirectInProgress()) {
        return Promise.reject(error);
      }

      /** MindStone Console #160: the password became a temporary one (an Admin reset it); the app
       *  shows the change-password screen. Setting a flag, so a burst of these can't loop. */
      if (
        error.response.status === 403 &&
        error.response.data?.code === 'password_change_required'
      ) {
        window.dispatchEvent(new CustomEvent(PASSWORD_CHANGE_REQUIRED_EVENT));
        return Promise.reject(error);
      }

      /** MindStone Console #160: a disabled account can't refresh its way back; say why at sign-in. */
      if (error.response.status === 401 && error.response.data?.code === 'account_disabled') {
        redirectToLoginOnce('account_disabled');
        return Promise.reject(error);
      }

      if (error.response.status === 401 && !originalRequest._retry) {
        const hasActiveRecovery = getAuthRecoveryState().refreshPromise != null;
        if (!hasActiveRecovery) {
          console.warn('401 error, refreshing token');
        }
        originalRequest._retry = true;

        try {
          const token = await startAuthRecovery(
            // Handle edge case where we get a blank screen if the initial 401 error is from a refresh token request
            isRefreshRequest,
          );

          if (token) {
            setRequestAuthorizationHeader(originalRequest, token);
            return await axios(originalRequest);
          }

          redirectToLoginOnce();
          return Promise.reject(error);
        } catch {
          /** A rejected refresh (stale/invalid session → 401/403) must route to
           *  login just like an empty-token refresh, otherwise the original 401
           *  surfaces to the caller (e.g. the share fork button) with no redirect. */
          redirectToLoginOnce();
          return Promise.reject(error);
        }
      }

      return Promise.reject(error);
    },
  );
}

export default {
  get: _get,
  getResponse: _getResponse,
  post: _post,
  postMultiPart: _postMultiPart,
  postTTS: _postTTS,
  put: _put,
  delete: _delete,
  deleteWithOptions: _deleteWithOptions,
  patch: _patch,
  authenticatedFetch: _authenticatedFetch,
  refreshToken,
  refreshTokenForTab,
  isFreshLoadPending,
  dispatchTokenUpdatedEvent,
};
