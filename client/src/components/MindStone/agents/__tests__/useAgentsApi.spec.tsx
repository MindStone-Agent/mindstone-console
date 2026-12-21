/**
 * The Agents page's one hook (MindStone-Agent #534 §3.6): each scope's routes and its own cache, the
 * etag on a change or a removal, and everything a write can change read again afterwards.
 */
import { QueryKeys } from 'librechat-data-provider';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import useAgentsApi, { agentsListKey, agentsOptionsKey, NAMES_KEY } from '../useAgentsApi';
import { adminAgent, adminOptions, userAgent, userOptions } from 'test/agentsFixtures';
import { testQueryClient } from 'test/queryClient';
import { stubRequests } from 'test/agentsSpec';

let mockStub: ReturnType<typeof stubRequests>;
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockStub.request.get(url),
    post: (url: string, body?: unknown) => mockStub.request.post(url, body),
    put: (url: string, body?: unknown) => mockStub.request.put(url, body),
    patch: (url: string, body?: unknown) => mockStub.request.patch(url, body),
    delete: (url: string) => mockStub.request.delete(url),
  },
}));

const ADMIN = '/api/mindstone/admin/agents';
const USER = '/api/mindstone/agents';
const ETAG = adminAgent().etag;
const ETAG_QUERY = `?ifMatch=${encodeURIComponent(ETAG)}`;

function setup(scope: 'admin' | 'user', client = testQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useAgentsApi(scope), { wrapper });
  return { client, hook };
}

function serveBoth() {
  mockStub = stubRequests({
    [`GET ${ADMIN}`]: { ok: true, agents: [adminAgent()] },
    [`GET ${ADMIN}/options`]: adminOptions(),
    [`GET ${USER}`]: { ok: true, agents: [userAgent()], removing: [] },
    [`GET ${USER}/options`]: userOptions(),
    [`POST ${ADMIN}`]: { ok: true, agent: adminAgent({ id: 'writer' }) },
    [`PATCH ${ADMIN}/research_bot${ETAG_QUERY}`]: { ok: true, agent: adminAgent() },
    [`DELETE ${ADMIN}/research_bot${ETAG_QUERY}`]: { ok: true, removed: 'research_bot' },
  });
}

beforeEach(() => serveBoth());

describe('useAgentsApi', () => {
  it('admin reads /api/mindstone/admin/agents and /options; user reads /api/mindstone/agents and /options', async () => {
    const admin = setup('admin');
    await waitFor(() => expect(admin.hook.result.current.options.data).toBeDefined());
    await waitFor(() => expect(admin.hook.result.current.list.data).toHaveLength(1));
    const user = setup('user');
    await waitFor(() => expect(user.hook.result.current.options.data).toBeDefined());
    await waitFor(() => expect(user.hook.result.current.list.data).toHaveLength(1));
    expect(mockStub.calls.map((call) => `${call.method} ${call.url}`).sort()).toEqual(
      [`GET ${ADMIN}`, `GET ${ADMIN}/options`, `GET ${USER}`, `GET ${USER}/options`].sort(),
    );
    expect(user.hook.result.current.list.data?.[0].id).toBe('ua-aaaaaaaaaaaa');
    expect(admin.hook.result.current.list.data?.[0].id).toBe('research_bot');
  });

  it("the two scopes' caches never mix", async () => {
    const client = testQueryClient();
    const admin = setup('admin', client);
    const user = setup('user', client);
    await waitFor(() => expect(admin.hook.result.current.list.data).toBeDefined());
    await waitFor(() => expect(user.hook.result.current.list.data).toBeDefined());
    expect(agentsListKey('admin')).not.toEqual(agentsListKey('user'));
    expect(agentsOptionsKey('admin')).not.toEqual(agentsOptionsKey('user'));
    expect(client.getQueryData(agentsListKey('admin'))).toEqual([adminAgent()]);
    expect(client.getQueryData(agentsListKey('user'))).toEqual([userAgent()]);
  });

  it('update and remove put the etag in ifMatch, encoded; create sends none', async () => {
    const { hook } = setup('admin');
    // A url the stub doesn't know is refused; the urls themselves are what this checks.
    const settle = (write: Promise<unknown>) => write.catch(() => undefined);
    await settle(
      hook.result.current.create({ name: 'Writer', purpose: '', model: 'ollama/qwen3:14b' }),
    );
    await settle(hook.result.current.update(adminAgent(), { purpose: 'New.' }));
    await settle(hook.result.current.remove(adminAgent()));
    const writes = mockStub.writes();
    expect(writes.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${ADMIN}`,
      `PATCH ${ADMIN}/research_bot?ifMatch=%220123456789abcdef0123456789abcdef%22`,
      `DELETE ${ADMIN}/research_bot?ifMatch=%220123456789abcdef0123456789abcdef%22`,
    ]);
    expect(writes[1].body).toEqual({ purpose: 'New.' });
  });

  it("create, update and remove each invalidate the scope's list, ['mindstoneModelNames'] and [QueryKeys.models]", async () => {
    for (const write of ['create', 'update', 'remove'] as const) {
      const { client, hook } = setup('admin');
      const spy = jest.spyOn(client, 'invalidateQueries');
      if (write === 'create') {
        await hook.result.current.create({
          name: 'Writer',
          purpose: '',
          model: 'ollama/qwen3:14b',
        });
      } else if (write === 'update') {
        await hook.result.current.update(adminAgent(), { purpose: 'New.' });
      } else {
        await hook.result.current.remove(adminAgent());
      }
      const keys = spy.mock.calls.map((call) => JSON.stringify(call[0]));
      expect(keys).toEqual(
        expect.arrayContaining([
          JSON.stringify(agentsListKey('admin')),
          JSON.stringify(agentsOptionsKey('admin')),
          JSON.stringify(NAMES_KEY),
          JSON.stringify([QueryKeys.models]),
        ]),
      );
      expect(NAMES_KEY).toEqual(['mindstoneModelNames']);
      hook.unmount();
    }
  });

  /**
   * A models read already in flight when the write reads everything again (one a names read
   * started, say): the write answers only once that read has settled (console #250).
   */
  async function writeDuringModelsRead(write: 'create' | 'update' | 'remove') {
    const { client, hook } = setup('admin');
    await waitFor(() => expect(hook.result.current.list.data).toHaveLength(1));
    let finish: (models: Record<string, string[]>) => void = () => undefined;
    const inFlight = client.fetchQuery(
      [QueryKeys.models],
      () =>
        new Promise<Record<string, string[]>>((resolve) => {
          finish = resolve;
        }),
    );
    let answered = false;
    const writes = {
      create: () =>
        hook.result.current.create({ name: 'Writer', purpose: '', model: 'ollama/qwen3:14b' }),
      update: () => hook.result.current.update(adminAgent(), { purpose: 'New.' }),
      remove: () => hook.result.current.remove(adminAgent()),
    };
    const done = writes[write]().then(() => {
      answered = true;
    });
    await waitFor(() => expect(mockStub.writes()).toHaveLength(1));
    // The scope's list read again: everything the write started but the models read has answered.
    await waitFor(() =>
      expect(
        mockStub.calls.filter((call) => call.url === ADMIN && call.method === 'GET'),
      ).toHaveLength(2),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(answered).toBe(false);
    await act(async () => {
      finish({ MindStone: ['mindstone/default'] });
      await inFlight;
      await done;
    });
    hook.unmount();
    return answered;
  }

  it('create waits for a models read already in flight, and answers only after it settles', async () => {
    expect(await writeDuringModelsRead('create')).toBe(true);
  });

  it('update waits for a models read already in flight, and answers only after it settles', async () => {
    expect(await writeDuringModelsRead('update')).toBe(true);
  });

  it('remove waits for a models read already in flight, and answers only after it settles', async () => {
    expect(await writeDuringModelsRead('remove')).toBe(true);
  });

  it('a refused write reads nothing again', async () => {
    mockStub = stubRequests({
      [`GET ${ADMIN}`]: { ok: true, agents: [adminAgent()] },
      [`GET ${ADMIN}/options`]: adminOptions(),
      [`PATCH ${ADMIN}/research_bot${ETAG_QUERY}`]: () => ({
        throws: Object.assign(new Error('412'), { response: { status: 412, data: {} } }),
      }),
    });
    const { client, hook } = setup('admin');
    const spy = jest.spyOn(client, 'invalidateQueries');
    await expect(hook.result.current.update(adminAgent(), { purpose: 'x' })).rejects.toThrow('412');
    expect(spy).not.toHaveBeenCalled();
  });

  it('no write posts permissions/advanced unless a 403 advanced came first', async () => {
    const { hook } = setup('admin');
    await hook.result.current.create({ name: 'Writer', purpose: '', model: 'ollama/qwen3:14b' });
    await hook.result.current.update(adminAgent(), { askSelf: true });
    await hook.result.current.update(adminAgent(), { talks: false });
    await hook.result.current.remove(adminAgent());
    expect(mockStub.calls.some((call) => call.url.includes('permissions'))).toBe(false);
  });
});
