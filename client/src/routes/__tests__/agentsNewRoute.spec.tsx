/**
 * The New agent route beside the agents' own pages (console #249, MindStone-Agent #534 P5): through
 * the Console's real route table, an agent whose id is "new", "NEW" or "New" opens its own page from
 * its card, and only /mindstone/agents/new opens the New agent form. A hand-edited config can still
 * hold such ids (the gateway refuses them only for new agents, API_REFERENCE:829 at 28a4ffbe).
 */
import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import type { AgentView } from '~/components/MindStone/agents/types';
import { adminAgent, adminOptions } from 'test/agentsFixtures';
import { renderWithQueryClient } from 'test/queryClient';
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

jest.mock('~/components/Auth', () => ({
  Login: () => null,
  VerifyEmail: () => null,
  Registration: () => null,
  ResetPassword: () => null,
  ApiErrorWatcher: () => null,
  TwoFactorScreen: () => null,
  RequestPasswordReset: () => null,
}));
jest.mock('~/components/OAuth', () => ({
  OAuthSuccess: () => null,
  OAuthError: () => null,
}));
jest.mock('~/hooks/AuthContext', () => ({
  AuthContextProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'a1', role: 'ADMIN' } }),
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: undefined }),
}));
jest.mock('~/components/MindStone/MobileHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../RouteErrorBoundary', () => () => null);
jest.mock('../Layouts/Startup', () => () => null);
jest.mock('../Layouts/Login', () => () => null);
jest.mock('../Dashboard', () => ({
  __esModule: true,
  default: { path: 'dashboard', element: null },
}));
jest.mock('../ShareRoute', () => ({ __esModule: true, default: () => null }));
jest.mock('../ChatRoute', () => ({ __esModule: true, default: () => null }));
jest.mock('../Search', () => ({ __esModule: true, default: () => null }));
jest.mock('../Root', () => ({ __esModule: true, default: () => null }));

import { router } from '../index';

type RouteNode = { path?: string; children?: RouteNode[] };

/** The route whose children hold the MindStone agents pages, as the Console's router has it. */
function parentOf(routes: RouteNode[], path: string): RouteNode | undefined {
  for (const route of routes) {
    if (route.children?.some((child) => child.path === path)) return route;
    const nested = route.children ? parentOf(route.children, path) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

const parent = parentOf((router as unknown as { routes: RouteNode[] }).routes, 'mindstone/agents');

const ADMIN = '/api/mindstone/admin/agents';
/** Ids a hand-edited config can hold: the gateway lists them, not addressable. */
const ODD: AgentView[] = ['new', 'NEW', 'New'].map((id) =>
  adminAgent({ id, name: `Agent ${id}`, addressable: false, pairView: [] }),
);

/** The Console's own sibling routes, under a memory history in place of the browser's. */
function renderAt(path: string) {
  mockStub = stubRequests({
    [`GET ${ADMIN}`]: { ok: true, agents: ODD },
    [`GET ${ADMIN}/options`]: adminOptions(),
  });
  const memory = createMemoryRouter(
    [{ path: '/', element: <Outlet />, children: parent?.children as never }],
    { initialEntries: [path] },
  );
  renderWithQueryClient(<RouterProvider router={memory} />);
  return memory;
}

describe('the New agent route and agents named new (console #249)', () => {
  it('keeps the agents pages under one parent in the real route table', () => {
    expect(parent?.children?.map((child) => child.path)).toEqual(
      expect.arrayContaining([
        'mindstone/agents',
        'mindstone/agents/new',
        'mindstone/agents/:agentId',
      ]),
    );
  });

  it.each([
    ['new', '/mindstone/agents/~006e00650077'],
    ['NEW', '/mindstone/agents/~004e00450057'],
    ['New', '/mindstone/agents/~004e00650077'],
  ])(
    'an agent whose id is %s opens its own detail page from its card, not the New agent page',
    async (id, path) => {
      const memory = renderAt('/mindstone/agents');
      const link = await screen.findByTestId(`ms-agent-open-${id}`);
      expect(link.getAttribute('href')).toBe(path);
      fireEvent.click(link);
      expect(memory.state.location.pathname).toBe(path);
      await waitFor(() => expect(screen.queryByTestId('ms-agent-detail-id')?.textContent).toBe(id));
      expect(screen.getByTestId('ms-agent-detail-name').textContent).toBe(`Agent ${id}`);
      expect(screen.queryByTestId('ms-agent-form')).toBeNull();
      expect(screen.queryByTestId('ms-agent-form-loading')).toBeNull();
    },
  );

  it('only /mindstone/agents/new opens the New agent form', async () => {
    renderAt('/mindstone/agents/new');
    expect(await screen.findByTestId('ms-agent-form')).toHaveAttribute('data-mode', 'create');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('New agent');
  });

  it.each(['/mindstone/agents/NEW', '/mindstone/agents/New'])(
    '%s names no agent and opens no form',
    async (path) => {
      renderAt(path);
      await waitFor(() => expect(screen.queryByTestId('ms-agent-detail-loading')).toBeNull());
      expect(screen.queryByTestId('ms-agent-detail-not-found')).not.toBeNull();
      expect(screen.queryByTestId('ms-agent-form')).toBeNull();
    },
  );
});
