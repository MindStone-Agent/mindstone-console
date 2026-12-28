/**
 * @jest-environment @happy-dom/jest-environment
 */
import axios from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import { setTokenHeader } from '../src/headers-helpers';

/**
 * The response interceptor in request.ts registers at import time when
 * `typeof window !== 'undefined'` (happy-dom provides window).
 *
 * We use axios's built-in request adapter mock to avoid real HTTP calls,
 * and verify the interceptor's behavior by observing whether a 401 triggers
 * a refresh POST or is immediately rejected.
 *
 * happy-dom is used instead of jsdom because it allows overriding
 * window.location via Object.defineProperty, which jsdom 26+ blocks.
 */

const mockAdapter = jest.fn();
let originalAdapter: typeof axios.defaults.adapter;
let savedLocation: Location;
let dataRequest: typeof import('../src/request').default;
let ACCOUNT_CHANGE_RELOAD_EVENT: string;

type RetryableAdapterConfig = InternalAxiosRequestConfig & { _retry?: boolean };

function createAdapterResponse(config: InternalAxiosRequestConfig, data: unknown = {}) {
  return Promise.resolve({
    data,
    status: 200,
    headers: {},
    config,
  });
}

function create401Error(config: InternalAxiosRequestConfig) {
  return Promise.reject({
    response: { status: 401 },
    config,
  });
}

function getCallsForUrl(urlPart: string) {
  return mockAdapter.mock.calls.filter(([config]) => config.url?.includes(urlPart) === true);
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForAdapterCall(urlPart: string) {
  for (let i = 0; i < 10; i++) {
    if (getCallsForUrl(urlPart).length > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Adapter was not called for ${urlPart}`);
}

/** A token for `id` (the request layer compares the account of the old and new token). `name`
 * tells tokens of one account apart; `expiresAtMs` sets `exp`. */
function createJwt(expiresAtMs?: number, id: unknown = 'user-one', name = 'token') {
  const claims: Record<string, unknown> = { n: name };
  if (expiresAtMs !== undefined) claims.exp = Math.floor(expiresAtMs / 1000);
  if (id !== undefined) claims.id = id;
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `header.${payload}.signature`;
}

function jwtOf(claims: Record<string, unknown>) {
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}

const EXPIRED_TOKEN = createJwt(undefined, 'user-one', 'expired');
const FRESH_TOKEN = createJwt(undefined, 'user-one', 'fresh');
const NEW_TOKEN = createJwt(undefined, 'user-one', 'new');
const NEXT_TOKEN = createJwt(undefined, 'user-one', 'next');
const RETRIED_TOKEN = createJwt(undefined, 'user-one', 'retried');
const SOME_TOKEN = createJwt(undefined, 'user-one', 'some');
const VALID_TOKEN = createJwt(undefined, 'user-one', 'valid');

beforeAll(async () => {
  originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = mockAdapter;

  const requestModule = await import('../src/request');
  dataRequest = requestModule.default;
  ACCOUNT_CHANGE_RELOAD_EVENT = requestModule.ACCOUNT_CHANGE_RELOAD_EVENT;
});

beforeEach(() => {
  mockAdapter.mockReset();
  savedLocation = window.location;
});

afterAll(() => {
  axios.defaults.adapter = originalAdapter;
});

afterEach(() => {
  delete axios.defaults.headers.common['Authorization'];
  window.localStorage.clear();
  delete (window as Window & { __librechatAuthRecovery?: unknown }).__librechatAuthRecovery;
  Object.defineProperty(window, 'location', {
    value: savedLocation,
    writable: true,
    configurable: true,
  });
});

function setWindowLocation(overrides: Partial<Location>) {
  Object.defineProperty(window, 'location', {
    value: { ...window.location, ...overrides },
    writable: true,
    configurable: true,
  });
}

function setTrackedWindowLocation(overrides: Partial<Location>) {
  let href = overrides.href ?? window.location.href;
  const hrefWrites: string[] = [];
  Object.defineProperty(window, 'location', {
    value: {
      ...window.location,
      ...overrides,
      get href() {
        return href;
      },
      set href(value: string) {
        hrefWrites.push(value);
        href = value;
      },
    },
    writable: true,
    configurable: true,
  });
  return hrefWrites;
}

describe('axios 401 interceptor — Authorization header guard', () => {
  it('skips refresh and rejects when Authorization header is cleared', async () => {
    expect.assertions(1);
    setTokenHeader(undefined);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/messages', headers: {} },
    });

    try {
      await axios.get('/api/messages');
    } catch {
      // expected rejection
    }

    expect(mockAdapter).toHaveBeenCalledTimes(1);
  });

  it('attempts refresh on shared link page even without Authorization header', async () => {
    expect.assertions(2);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/share/abc123', method: 'get', headers: {} },
    });

    mockAdapter.mockResolvedValueOnce({
      data: { token: NEW_TOKEN },
      status: 200,
      headers: {},
      config: {},
    });

    mockAdapter.mockResolvedValueOnce({
      data: { sharedLink: {} },
      status: 200,
      headers: {},
      config: {},
    });

    try {
      await axios.get('/api/share/abc123');
    } catch {
      // may reject depending on exact flow
    }

    expect(mockAdapter.mock.calls.length).toBe(3);

    const refreshCall = mockAdapter.mock.calls[1];
    expect(refreshCall[0].url).toContain('api/auth/refresh');
  });

  it('attempts refresh for the share fork POST even without Authorization header', async () => {
    expect.assertions(2);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/share/abc123/fork', method: 'post', headers: {} },
    });

    mockAdapter.mockResolvedValueOnce({
      data: { token: NEW_TOKEN },
      status: 200,
      headers: {},
      config: {},
    });

    mockAdapter.mockResolvedValueOnce({
      data: { conversation: {}, messages: [] },
      status: 201,
      headers: {},
      config: {},
    });

    try {
      await axios.post('/api/share/abc123/fork');
    } catch {
      // may reject depending on exact flow
    }

    expect(mockAdapter.mock.calls.length).toBe(3);
    expect(mockAdapter.mock.calls[1][0].url).toContain('api/auth/refresh');
  });

  it('does not refresh or redirect for unrelated 401s on public shared link pages', async () => {
    expect.assertions(2);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/mcp/servers', headers: {} },
    });

    try {
      await axios.get('/api/mcp/servers');
    } catch {
      // expected rejection
    }

    expect(mockAdapter).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe('http://localhost/share/abc123');
  });

  it('does not treat nested share routes as public shared link pages', async () => {
    expect.assertions(1);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/foo/share/abc123',
      pathname: '/foo/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/share/abc123', method: 'get', headers: {} },
    });

    try {
      await axios.get('/api/share/abc123');
    } catch {
      // expected rejection
    }

    expect(mockAdapter).toHaveBeenCalledTimes(1);
  });

  it('does not treat nested API share paths as shared message requests', async () => {
    expect.assertions(1);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/foo/api/share/abc123', method: 'get', headers: {} },
    });

    try {
      await axios.get('/foo/api/share/abc123');
    } catch {
      // expected rejection
    }

    expect(mockAdapter).toHaveBeenCalledTimes(1);
  });

  it('does not bypass guard when share/ appears only in query params', async () => {
    expect.assertions(1);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/c/chat?ref=share/token',
      pathname: '/c/chat',
      search: '?ref=share/token',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/messages', headers: {} },
    });

    try {
      await axios.get('/api/messages');
    } catch {
      // expected rejection
    }

    expect(mockAdapter).toHaveBeenCalledTimes(1);
  });

  it('redirects to login with redirect_to when unauthenticated on share page and refresh fails', async () => {
    expect.assertions(1);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/share/abc123', method: 'get', headers: {} },
    });

    mockAdapter.mockResolvedValueOnce({
      data: { token: '' },
      status: 200,
      headers: {},
      config: {},
    });

    try {
      await axios.get('/api/share/abc123');
    } catch {
      // expected rejection
    }

    expect(window.location.href).toBe('/login?redirect_to=%2Fshare%2Fabc123');
  });

  it('redirects to login when the share fork refresh itself fails (stale session)', async () => {
    expect.assertions(1);
    setTokenHeader(undefined);

    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/share/abc123/fork', method: 'post', headers: {} },
    });

    mockAdapter.mockRejectedValueOnce({
      response: { status: 403 },
      config: { url: '/api/auth/refresh', method: 'post', headers: {} },
    });

    try {
      await axios.post('/api/share/abc123/fork');
    } catch {
      // expected rejection
    }

    expect(window.location.href).toBe('/login?redirect_to=%2Fshare%2Fabc123');
  });

  it('redirects to login with redirect_to when authenticated and refresh returns no token on share page', async () => {
    expect.assertions(1);
    setTokenHeader(SOME_TOKEN);

    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/share/abc123', method: 'get', headers: {} },
    });

    mockAdapter.mockResolvedValueOnce({
      data: { token: '' },
      status: 200,
      headers: {},
      config: {},
    });

    try {
      await axios.get('/api/share/abc123');
    } catch {
      // expected rejection
    }

    expect(window.location.href).toBe('/login?redirect_to=%2Fshare%2Fabc123');
  });

  it('redirects to login with redirect_to when refresh returns no token on regular page', async () => {
    expect.assertions(1);
    setTokenHeader(SOME_TOKEN);

    setWindowLocation({
      href: 'http://localhost/c/some-conversation',
      pathname: '/c/some-conversation',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/messages', headers: {} },
    });

    mockAdapter.mockResolvedValueOnce({
      data: { token: '' },
      status: 200,
      headers: {},
      config: {},
    });

    try {
      await axios.get('/api/messages');
    } catch {
      // expected rejection
    }

    expect(window.location.href).toBe('/login?redirect_to=%2Fc%2Fsome-conversation');
  });

  it('redirects to plain /login without redirect_to when already on a login path', async () => {
    expect.assertions(1);
    setTokenHeader(SOME_TOKEN);

    setWindowLocation({
      href: 'http://localhost/login/2fa',
      pathname: '/login/2fa',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/messages', headers: {} },
    });

    mockAdapter.mockResolvedValueOnce({
      data: { token: '' },
      status: 200,
      headers: {},
      config: {},
    });

    try {
      await axios.get('/api/messages');
    } catch {
      // expected rejection
    }

    expect(window.location.href).toBe('/login');
  });

  it('attempts refresh when Authorization header is present', async () => {
    expect.assertions(2);
    setTokenHeader(VALID_TOKEN);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401 },
      config: { url: '/api/messages', headers: {}, _retry: false },
    });

    mockAdapter.mockResolvedValueOnce({
      data: { token: NEW_TOKEN },
      status: 200,
      headers: {},
      config: {},
    });

    mockAdapter.mockResolvedValueOnce({
      data: { messages: [] },
      status: 200,
      headers: {},
      config: {},
    });

    try {
      await axios.get('/api/messages');
    } catch {
      // may reject depending on exact flow
    }

    expect(mockAdapter.mock.calls.length).toBe(3);

    const refreshCall = mockAdapter.mock.calls[1];
    expect(refreshCall[0].url).toContain('api/auth/refresh');
  });

  it('coalesces concurrent 401 responses into one refresh and retries with the new token', async () => {
    expect.assertions(3);
    setTokenHeader(EXPIRED_TOKEN);

    mockAdapter.mockImplementation((config: RetryableAdapterConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token: NEW_TOKEN });
      }
      if (config._retry === true) {
        return createAdapterResponse(config, { ok: true });
      }
      return create401Error(config);
    });

    const responses = await Promise.all([
      axios.get('/api/messages'),
      axios.get('/api/convos'),
      axios.get('/api/files'),
    ]);

    expect(responses.map((response) => response.data)).toEqual([
      { ok: true },
      { ok: true },
      { ok: true },
    ]);

    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(
      mockAdapter.mock.calls
        .filter(([config]) => (config as RetryableAdapterConfig)._retry === true)
        .every(([config]) => config.headers?.Authorization === `Bearer ${NEW_TOKEN}`),
    ).toBe(true);
  });

  it('holds new requests behind an in-flight auth recovery', async () => {
    expect.assertions(4);
    setTokenHeader(EXPIRED_TOKEN);
    const refresh = createDeferred<string>();

    mockAdapter.mockImplementation((config: RetryableAdapterConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return refresh.promise.then((token) => createAdapterResponse(config, { token }));
      }
      if (config.url === '/api/messages' && config._retry !== true) {
        return create401Error(config);
      }
      return createAdapterResponse(config, { ok: true });
    });

    const firstRequest = axios.get('/api/messages');
    await waitForAdapterCall('/api/auth/refresh');

    const secondRequest = axios.get('/api/projects');
    await Promise.resolve();

    expect(getCallsForUrl('/api/projects')).toHaveLength(0);

    refresh.resolve(NEW_TOKEN);
    const responses = await Promise.all([firstRequest, secondRequest]);
    expect(responses.map((response) => response.data)).toEqual([{ ok: true }, { ok: true }]);

    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(getCallsForUrl('/api/projects')[0][0].headers?.Authorization).toBe(
      `Bearer ${NEW_TOKEN}`,
    );
  });

  it('redirects once when a burst of 401s cannot refresh a token', async () => {
    expect.assertions(3);
    setTokenHeader(EXPIRED_TOKEN);
    const hrefWrites = setTrackedWindowLocation({
      href: 'http://localhost/c/race',
      pathname: '/c/race',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token: '' });
      }
      return create401Error(config);
    });

    await Promise.allSettled([
      axios.get('/api/messages'),
      axios.get('/api/convos'),
      axios.get('/api/files'),
    ]);

    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(hrefWrites).toHaveLength(1);
    expect(hrefWrites[0]).toBe('/login?redirect_to=%2Fc%2Frace');
  });

  it('settles concurrent idle-tab requests and preserves the deep link when the session is gone', async () => {
    setTokenHeader(EXPIRED_TOKEN);
    const hrefWrites = setTrackedWindowLocation({
      href: 'http://localhost/c/resume?view=chat',
      pathname: '/c/resume',
      search: '?view=chat',
      hash: '',
    });
    const events: string[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent).detail.state);
    window.addEventListener('authRecovery', listener);
    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return Promise.reject({
          response: { status: 401, data: { code: 'OPENID_SESSION_MISSING' } },
          config,
        });
      }
      return create401Error(config);
    });
    try {
      const results = await Promise.allSettled([
        axios.get('/api/messages'),
        axios.get('/api/convos'),
        axios.get('/api/files'),
      ]);
      expect(results.every((result) => result.status === 'rejected')).toBe(true);
      expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
      expect(hrefWrites).toEqual(['/login?redirect_to=%2Fc%2Fresume%3Fview%3Dchat']);
      expect(events).toEqual(['started', 'finished']);
    } finally {
      window.removeEventListener('authRecovery', listener);
    }
  });

  it('keeps redirect deduping when the storage timestamp is corrupted', async () => {
    expect.assertions(2);
    setTokenHeader(EXPIRED_TOKEN);
    const hrefWrites = setTrackedWindowLocation({
      href: 'http://localhost/c/race',
      pathname: '/c/race',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token: '' });
      }
      return create401Error(config);
    });

    await axios.get('/api/messages').catch(() => undefined);
    window.localStorage.setItem('librechat.auth.redirect.startedAt', 'not-a-number');
    await axios.get('/api/convos').catch(() => undefined);

    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(hrefWrites).toEqual(['/login?redirect_to=%2Fc%2Frace']);
  });

  it('refreshes a near-expiry bearer token before sending a request', async () => {
    expect.assertions(4);
    setTokenHeader(createJwt(Date.now() + 60_000));

    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token: FRESH_TOKEN });
      }
      return createAdapterResponse(config, { ok: true });
    });

    const response = await axios.get('/api/messages');

    expect(response.data).toEqual({ ok: true });

    expect(mockAdapter.mock.calls[0][0].url).toContain('/api/auth/refresh');
    expect(mockAdapter.mock.calls[1][0].url).toBe('/api/messages');
    expect(mockAdapter.mock.calls[1][0].headers?.Authorization).toBe(`Bearer ${FRESH_TOKEN}`);
  });

  it('uses shared proactive refresh for authenticated fetch requests', async () => {
    expect.assertions(4);
    setTokenHeader(createJwt(Date.now() + 60_000));

    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token: FRESH_TOKEN });
      }
      return createAdapterResponse(config, { ok: true });
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );

    await dataRequest.authenticatedFetch('/api/files', {
      method: 'POST',
      body: new FormData(),
      headers: { Accept: 'text/event-stream' },
    });

    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const uploadHeaders = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(uploadHeaders.get('Authorization')).toBe(`Bearer ${FRESH_TOKEN}`);
    expect(uploadHeaders.get('Accept')).toBe('text/event-stream');
  });

  it('refreshes and retries an authenticated fetch request after a 401', async () => {
    expect.assertions(4);
    setTokenHeader(EXPIRED_TOKEN);

    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token: FRESH_TOKEN });
      }
      return createAdapterResponse(config, { ok: true });
    });
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );

    await dataRequest.authenticatedFetch('/api/files', {
      method: 'POST',
      body: new FormData(),
    });

    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const firstHeaders = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    const retriedHeaders = new Headers(fetchSpy.mock.calls[1][1]?.headers);
    expect(firstHeaders.get('Authorization')).toBe(`Bearer ${EXPIRED_TOKEN}`);
    expect(retriedHeaders.get('Authorization')).toBe(`Bearer ${FRESH_TOKEN}`);
  });

  it('shares one refresh request between the boot refresh and a 401 recovery that overlap (#149)', async () => {
    expect.assertions(4);
    setTokenHeader(EXPIRED_TOKEN);
    const refreshResponse = createDeferred<{ token: string }>();

    mockAdapter.mockImplementation((config: RetryableAdapterConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return refreshResponse.promise.then((data) => createAdapterResponse(config, data));
      }
      if (config._retry === true) {
        return createAdapterResponse(config, { ok: true });
      }
      return create401Error(config);
    });

    /** The app's boot refresh calls request.refreshToken directly, outside the interceptor. */
    const bootA = dataRequest.refreshToken();
    const bootB = dataRequest.refreshToken();
    const recovered = axios.get('/api/messages');
    await waitForAdapterCall('/api/auth/refresh');
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    refreshResponse.resolve({ token: NEW_TOKEN });

    const [a, b, response] = await Promise.all([bootA, bootB, recovered]);
    expect(a).toEqual({ token: NEW_TOKEN });
    expect(b).toBe(a);
    expect(response.data).toEqual({ ok: true });
    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
  });

  it('a failed boot refresh recovers through a retry refresh without waiting on itself', async () => {
    expect.assertions(2);
    setTokenHeader(EXPIRED_TOKEN);
    let plainRefreshes = 0;
    mockAdapter.mockImplementation((config: RetryableAdapterConfig) => {
      if (config.url?.includes('/api/auth/refresh?retry=true') === true) {
        return createAdapterResponse(config, { token: RETRIED_TOKEN });
      }
      if (config.url?.includes('/api/auth/refresh') === true) {
        plainRefreshes += 1;
        return plainRefreshes === 1
          ? create401Error(config)
          : createAdapterResponse(config, { token: RETRIED_TOKEN });
      }
      return createAdapterResponse(config, { ok: true });
    });

    const outcome = await Promise.race([
      dataRequest.refreshToken(),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1_000)),
    ]);
    expect(outcome).toEqual({ token: RETRIED_TOKEN });
    expect(getCallsForUrl('/api/auth/refresh?retry=true')).toHaveLength(1);
  });

  it('sends a new refresh once the previous one has settled', async () => {
    expect.assertions(1);
    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) =>
      createAdapterResponse(config, { token: NEXT_TOKEN }),
    );
    await dataRequest.refreshToken();
    await dataRequest.refreshToken();
    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(2);
  });

  it('does not wait on the in-flight recovery when the refresh request itself fails', async () => {
    expect.assertions(3);
    setTokenHeader(createJwt(Date.now() + 60_000));

    mockAdapter.mockImplementation((config: InternalAxiosRequestConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return create401Error(config);
      }
      return createAdapterResponse(config, { ok: true });
    });

    const response = await axios.get('/api/messages');

    expect(response.data).toEqual({ ok: true });
    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(getCallsForUrl('/api/messages')).toHaveLength(1);
  });
});

describe('a refresh that answers for another account', () => {
  const ONE = createJwt(undefined, 'user-one', 'one');
  const TWO = createJwt(undefined, 'user-two', 'two');

  /** The page's location with `assign` and `href` writes recorded. */
  function trackLocation() {
    const assign = jest.fn();
    const hrefWrites = setTrackedWindowLocation({
      href: 'http://localhost/c/abc',
      pathname: '/c/abc',
      search: '',
      hash: '',
    } as Partial<Location>);
    (window.location as unknown as { assign: jest.Mock }).assign = assign;
    return { assign, hrefWrites };
  }

  function tokenUpdates() {
    const seen: string[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent<string>).detail);
    window.addEventListener('tokenUpdated', listener);
    return { seen, stop: () => window.removeEventListener('tokenUpdated', listener) };
  }

  /** Every request answers 401 the first time and ok when sent again; the refresh answers `token`. */
  function serve(token: string) {
    mockAdapter.mockImplementation((config: RetryableAdapterConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token });
      }
      if (config._retry === true) {
        return createAdapterResponse(config, { ok: true });
      }
      return create401Error(config);
    });
  }

  it('axios 401: the request is not sent again, the tab loads a new chat once, and the token is not taken', async () => {
    setTokenHeader(ONE);
    const { assign, hrefWrites } = trackLocation();
    const updates = tokenUpdates();
    serve(TWO);

    const results = await Promise.allSettled([
      axios.get('/api/messages'),
      axios.get('/api/convos'),
    ]);
    updates.stop();

    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(getCallsForUrl('/api/messages')).toHaveLength(1);
    expect(getCallsForUrl('/api/convos')).toHaveLength(1);
    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
    expect(assign.mock.calls).toEqual([['/c/new']]);
    expect(hrefWrites).toEqual([]);
    expect(updates.seen).toEqual([]);
    expect(axios.defaults.headers.common['Authorization']).toBe(`Bearer ${ONE}`);
    expect(dataRequest.isFreshLoadPending()).toBe(true);
  });

  it('fetch 401: the request is not sent again and the tab loads a new chat', async () => {
    setTokenHeader(ONE);
    const { assign, hrefWrites } = trackLocation();
    serve(TWO);
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValue(new Response(null, { status: 200 }));

    const response = await dataRequest.authenticatedFetch('/api/agents/chat/MindStone', {
      method: 'POST',
      body: '{"text":"ONE-TEXT"}',
    });

    expect(response.status).toBe(401);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchSpy.mock.calls[0][1]?.headers).get('Authorization')).toBe(
      `Bearer ${ONE}`,
    );
    expect(assign.mock.calls).toEqual([['/c/new']]);
    expect(hrefWrites).toEqual([]);
    fetchSpy.mockRestore();
  });

  it('early refresh: the request that waited on it is never sent, by axios or by fetch', async () => {
    setTokenHeader(createJwt(Date.now() + 60_000, 'user-one', 'near'));
    const { assign } = trackLocation();
    serve(TWO);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null));

    const [viaAxios, viaFetch] = await Promise.allSettled([
      axios.get('/api/messages'),
      dataRequest.authenticatedFetch('/api/agents/chat/MindStone', {
        method: 'POST',
        body: '{"text":"ONE-TEXT"}',
      }),
    ]);

    expect(viaAxios.status).toBe('rejected');
    expect(viaFetch.status).toBe('rejected');
    expect(getCallsForUrl('/api/messages')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(assign.mock.calls).toEqual([['/c/new']]);
    fetchSpy.mockRestore();
  });

  it.each([
    [
      'an `_id` only new token, same account',
      createJwt(undefined, 'user-one'),
      jwtOf({ _id: 'user-one' }),
      false,
    ],
    [
      'a number id and the same id as text',
      createJwt(undefined, 7),
      createJwt(undefined, '7'),
      false,
    ],
    [
      'an old token whose id cannot be read',
      'opaque-token',
      createJwt(undefined, 'user-one'),
      true,
    ],
    ['an old token with no id', jwtOf({ n: 'no-id' }), createJwt(undefined, 'user-one'), true],
    ['a new token whose id cannot be read', createJwt(undefined, 'user-one'), 'opaque-token', true],
    ['an empty id on both', createJwt(undefined, ''), createJwt(undefined, ''), true],
  ])('reads the account as `id ?? _id`, as text: %s', async (_name, before, after, reloads) => {
    setTokenHeader(before as string);
    const { assign } = trackLocation();
    serve(after as string);

    const result = await axios.get('/api/messages').then(
      (r) => r.data,
      () => 'rejected',
    );

    expect(result).toEqual(reloads ? 'rejected' : { ok: true });
    expect(assign).toHaveBeenCalledTimes(reloads ? 1 : 0);
  });

  it('the same account on every path: sent again with the new token, and no fresh load', async () => {
    const { assign } = trackLocation();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    const outcome = <T>(sent: Promise<T>) => sent.catch(() => 'rejected' as const);

    setTokenHeader(ONE);
    serve(FRESH_TOKEN);
    const viaAxios401 = await outcome(axios.get('/api/messages').then((r) => r.data));

    fetchSpy
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const viaFetch401 = await outcome(
      dataRequest
        .authenticatedFetch('/api/agents/chat/MindStone', { method: 'POST' })
        .then((r) => r.status),
    );

    setTokenHeader(createJwt(Date.now() + 60_000, 'user-one', 'near'));
    const viaEarly = await outcome(axios.get('/api/convos').then((r) => r.data));

    expect({ viaAxios401, viaFetch401, viaEarly }).toEqual({
      viaAxios401: { ok: true },
      viaFetch401: 200,
      viaEarly: { ok: true },
    });
    expect(assign).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('a share page with no session still refreshes and sends again, with no fresh load', async () => {
    setTokenHeader(undefined);
    const assign = jest.fn();
    setWindowLocation({
      href: 'http://localhost/share/abc123',
      pathname: '/share/abc123',
      search: '',
      hash: '',
      assign,
    } as unknown as Partial<Location>);
    serve(TWO);

    const response = await axios.get('/api/share/abc123');

    expect(response.data).toEqual({ ok: true });
    expect(getCallsForUrl('/api/share/abc123')).toHaveLength(2);
    expect(getCallsForUrl('/api/share/abc123')[1][0].headers?.Authorization).toBe(`Bearer ${TWO}`);
    expect(assign).not.toHaveBeenCalled();
  });

  it('the app that handles the change loads the page itself; the request layer then does not', async () => {
    setTokenHeader(ONE);
    const { assign } = trackLocation();
    const hrefs: string[] = [];
    const handler = (event: Event) => {
      event.preventDefault();
      hrefs.push((event as CustomEvent<{ href: string }>).detail.href);
    };
    window.addEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, handler);
    serve(TWO);

    await Promise.allSettled([axios.get('/api/messages'), axios.get('/api/convos')]);
    window.removeEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, handler);

    expect(hrefs).toEqual(['/c/new']);
    expect(assign).not.toHaveBeenCalled();
  });

  /** The account the change event names: what the app compares with the owner of the saved data. */
  async function accountNamed(refreshAnswer: Record<string, unknown>) {
    setTokenHeader(ONE);
    trackLocation();
    const named: unknown[] = [];
    const handler = (event: Event) => {
      event.preventDefault();
      named.push((event as CustomEvent<{ account?: unknown }>).detail.account);
    };
    window.addEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, handler);
    mockAdapter.mockImplementation((config: RetryableAdapterConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, refreshAnswer);
      }
      return create401Error(config);
    });
    await Promise.allSettled([axios.get('/api/messages')]);
    window.removeEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, handler);
    return named;
  }

  it("the change names the account by the refresh answer's user when it has one", async () => {
    const named = await accountNamed({ token: TWO, user: { _id: 'user-two-from-answer' } });
    expect(named).toEqual(['user-two-from-answer']);
  });

  it("the change names the account by the new token's id when the answer has no user", async () => {
    const named = await accountNamed({ token: TWO });
    expect(named).toEqual(['user-two']);
  });

  it('the change names no account when neither the answer nor the token has an account id', async () => {
    const provider = jwtOf({ sub: 'subject-two', iss: 'https://issuer.example' });
    const named = await accountNamed({ token: provider, user: { name: 'no id' } });
    expect(named).toEqual(['']);
  });

  it.each([
    ['an `id`', TWO, 'user-two'],
    ['an `_id` only', jwtOf({ _id: 'user-two' }), 'user-two'],
    ['a number id, as text', createJwt(undefined, 7), '7'],
    [
      'an OpenID token, which names no app account',
      jwtOf({ sub: 'b', iss: 'https://idp.test' }),
      '',
    ],
  ])(
    'with no user in the answer, the change names the app account the new token is for: %s',
    async (_name, next, account) => {
      setTokenHeader(ONE);
      trackLocation();
      const accounts: unknown[] = [];
      const handler = (event: Event) => {
        event.preventDefault();
        accounts.push((event as CustomEvent<{ account?: unknown }>).detail.account);
      };
      window.addEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, handler);
      serve(next as string);

      await axios.get('/api/messages').catch(() => undefined);
      window.removeEventListener(ACCOUNT_CHANGE_RELOAD_EVENT, handler);

      expect(accounts).toEqual([account]);
    },
  );

  it('a request sent before the change that answers 401 after it does not send the tab to sign-in: axios', async () => {
    setTokenHeader(ONE);
    const { assign, hrefWrites } = trackLocation();
    const late = createDeferred<void>();
    mockAdapter.mockImplementation((config: RetryableAdapterConfig) => {
      if (config.url?.includes('/api/auth/refresh') === true) {
        return createAdapterResponse(config, { token: TWO });
      }
      if (config.url?.includes('/api/convos') === true) {
        return late.promise.then(() => create401Error(config));
      }
      return create401Error(config);
    });

    const sentBefore = axios.get('/api/convos').catch(() => 'rejected');
    await waitForAdapterCall('/api/convos');
    await axios.get('/api/messages').catch(() => undefined);
    expect(assign.mock.calls).toEqual([['/c/new']]);

    late.resolve();
    expect(await sentBefore).toBe('rejected');

    expect(hrefWrites).toEqual([]);
    expect(assign.mock.calls).toEqual([['/c/new']]);
    expect(getCallsForUrl('/api/convos')).toHaveLength(1);
    expect(getCallsForUrl('/api/auth/refresh')).toHaveLength(1);
  });

  it('a request sent before the change that answers 401 after it does not send the tab to sign-in: fetch', async () => {
    setTokenHeader(ONE);
    const { assign, hrefWrites } = trackLocation();
    serve(TWO);
    const late = createDeferred<void>();
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => late.promise.then(() => new Response(null, { status: 401 })));

    const sentBefore = dataRequest.authenticatedFetch('/api/agents/chat/MindStone', {
      method: 'POST',
      body: '{"text":"ONE-TEXT"}',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await axios.get('/api/messages').catch(() => undefined);
    expect(assign.mock.calls).toEqual([['/c/new']]);

    late.resolve();
    const response = await sentBefore;

    expect(response.status).toBe(401);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(hrefWrites).toEqual([]);
    expect(assign.mock.calls).toEqual([['/c/new']]);
    fetchSpy.mockRestore();
  });

  const ISSUER = 'https://idp.example';
  it.each([
    [
      'an OpenID token for the same person (`sub` under the same `iss`, no `id`)',
      jwtOf({ sub: 'person-a', iss: ISSUER, n: 'old' }),
      jwtOf({ sub: 'person-a', iss: ISSUER, n: 'new' }),
      false,
    ],
    [
      'an OpenID token for another person (another `sub`, the same `iss`)',
      jwtOf({ sub: 'person-a', iss: ISSUER }),
      jwtOf({ sub: 'person-b', iss: ISSUER }),
      true,
    ],
    [
      'the same `sub` under another `iss`',
      jwtOf({ sub: 'person-a', iss: ISSUER }),
      jwtOf({ sub: 'person-a', iss: 'https://other-idp.example' }),
      true,
    ],
    [
      'a `sub` with no `iss` on both',
      jwtOf({ sub: 'person-a', n: 'old' }),
      jwtOf({ sub: 'person-a', n: 'new' }),
      true,
    ],
    [
      'an id before and only `sub` and `iss` after',
      createJwt(undefined, 'person-a'),
      jwtOf({ sub: 'person-a', iss: ISSUER }),
      true,
    ],
    [
      'only `sub` and `iss` before and an id after',
      jwtOf({ sub: 'person-a', iss: ISSUER }),
      createJwt(undefined, 'person-a'),
      true,
    ],
    ['object ids', createJwt(undefined, { a: 1 }), createJwt(undefined, { b: 2 }), true],
    [
      'array ids with the same items',
      createJwt(undefined, ['a']),
      createJwt(undefined, ['a']),
      true,
    ],
    ['boolean ids', createJwt(undefined, true), createJwt(undefined, true), true],
  ])(
    'reads the account as a text or number id, else an OpenID `sub` under its `iss`: %s',
    async (_name, before, after, reloads) => {
      setTokenHeader(before as string);
      const { assign } = trackLocation();
      serve(after as string);

      const result = await axios.get('/api/messages').then(
        (r) => r.data,
        () => 'rejected',
      );

      expect(result).toEqual(reloads ? 'rejected' : { ok: true });
      expect(assign).toHaveBeenCalledTimes(reloads ? 1 : 0);
    },
  );
});

describe('axios 401 interceptor — a disabled account (MindStone Console #160)', () => {
  it('goes straight to sign-in with the reason, without trying a refresh it cannot win', async () => {
    expect.assertions(2);
    setTokenHeader(SOME_TOKEN);
    setWindowLocation({
      href: 'http://localhost/c/some-conversation',
      pathname: '/c/some-conversation',
      search: '',
      hash: '',
    } as Partial<Location>);

    mockAdapter.mockRejectedValueOnce({
      response: { status: 401, data: { message: 'disabled', code: 'account_disabled' } },
      config: { url: '/api/messages', headers: {} },
    });

    try {
      await axios.get('/api/messages');
    } catch {
      // expected rejection
    }

    expect(getCallsForUrl('api/auth/refresh')).toHaveLength(0);
    expect(window.location.href).toBe('/login?error=account_disabled');
  });
});

describe('axios interceptor — a password that became temporary (MindStone Console #160)', () => {
  it('tells the app once per refused request, and never retries or redirects', async () => {
    setTokenHeader(SOME_TOKEN);
    const heard = jest.fn();
    window.addEventListener('mindstone:password-change-required', heard);
    mockAdapter.mockRejectedValue({
      response: { status: 403, data: { code: 'password_change_required' } },
      config: { url: '/api/convos', headers: {} },
    });
    const hrefBefore = window.location.href;
    await Promise.allSettled([axios.get('/api/convos'), axios.get('/api/tags')]);
    window.removeEventListener('mindstone:password-change-required', heard);
    mockAdapter.mockReset();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(getCallsForUrl('api/auth/refresh')).toHaveLength(0);
    expect(window.location.href).toBe(hrefBefore);
  });

  it('other 403s say nothing', async () => {
    setTokenHeader(SOME_TOKEN);
    const heard = jest.fn();
    window.addEventListener('mindstone:password-change-required', heard);
    mockAdapter.mockRejectedValueOnce({
      response: { status: 403, data: { message: 'Forbidden' } },
      config: { url: '/api/convos', headers: {} },
    });
    await axios.get('/api/convos').catch(() => undefined);
    window.removeEventListener('mindstone:password-change-required', heard);
    expect(heard).not.toHaveBeenCalled();
  });
});
