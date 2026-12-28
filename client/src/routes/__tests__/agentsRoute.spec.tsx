/**
 * The MindStone agents routes (console #203, #249) sit behind the admin gate: an Admin sees the list,
 * the New agent page and the agent's detail page, and a signed-in user who is not an Admin sees the
 * not-allowed page.
 */
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';

let mockUser: { id: string; role: string } | undefined;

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
  useAuthContext: () => ({ user: mockUser }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: undefined }),
}));
jest.mock('~/components/MindStone/MobileHeader', () => ({
  __esModule: true,
  default: () => <div data-testid="mindstone-mobile-header" />,
}));
jest.mock('~/components/MindStone/AgentsView', () => ({
  __esModule: true,
  default: () => <div data-testid="agents-view" />,
}));
jest.mock('~/components/MindStone/AgentDetailView', () => ({
  __esModule: true,
  default: () => <div data-testid="agent-detail-view" />,
}));
jest.mock('~/components/MindStone/agents/NewAgentView', () => ({
  __esModule: true,
  default: () => <div data-testid="new-agent-view" />,
}));

jest.mock('../RouteErrorBoundary', () => () => null);
jest.mock('../Layouts/Startup', () => () => null);
jest.mock('../Layouts/Login', () => () => null);
jest.mock('../Dashboard', () => ({
  __esModule: true,
  default: { path: 'dashboard', element: null },
}));
jest.mock('../ShareRoute', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../ChatRoute', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../Search', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../Root', () => ({
  __esModule: true,
  default: () => null,
}));

import { router } from '../index';

type RouteNode = {
  path?: string;
  element?: React.ReactElement;
  children?: RouteNode[];
};

function findRoute(routes: RouteNode[], path: string): RouteNode | undefined {
  for (const route of routes) {
    if (route.path === path) return route;
    const nested = route.children ? findRoute(route.children, path) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

const agentsRoute = findRoute(
  (router as unknown as { routes: RouteNode[] }).routes,
  'mindstone/agents',
);
const agentDetailRoute = findRoute(
  (router as unknown as { routes: RouteNode[] }).routes,
  'mindstone/agents/:agentId',
);
const newAgentRoute = findRoute(
  (router as unknown as { routes: RouteNode[] }).routes,
  'mindstone/agents/new',
);

function renderNewAgentRoute() {
  render(
    <MemoryRouter initialEntries={['/mindstone/agents/new']}>
      {newAgentRoute?.element}
    </MemoryRouter>,
  );
}

function renderRoute() {
  render(
    <MemoryRouter initialEntries={['/mindstone/agents']}>{agentsRoute?.element}</MemoryRouter>,
  );
}

function renderDetailRoute() {
  render(
    <MemoryRouter initialEntries={['/mindstone/agents/research_bot']}>
      {agentDetailRoute?.element}
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockUser = undefined;
});

describe('agents route (console #203)', () => {
  it('registers the MindStone agents page', () => {
    expect(agentsRoute?.element).toBeTruthy();
  });

  it('shows the Agents page to an Admin', () => {
    mockUser = { id: 'a1', role: 'ADMIN' };
    renderRoute();
    expect(screen.getByTestId('agents-view')).toBeInTheDocument();
    expect(screen.queryByTestId('mindstone-admins-only')).toBeNull();
  });

  it('shows a non-Admin the not-allowed page, not the Agents page', () => {
    mockUser = { id: 'u1', role: 'USER' };
    renderRoute();
    expect(screen.queryByTestId('mindstone-admins-only')).not.toBeNull();
    expect(screen.queryByTestId('agents-view')).toBeNull();
  });
});

describe('agent detail route (console #203)', () => {
  it('registers the MindStone agent detail page', () => {
    expect(agentDetailRoute?.element).toBeTruthy();
  });

  it('shows the agent detail page to an Admin', () => {
    mockUser = { id: 'a1', role: 'ADMIN' };
    renderDetailRoute();
    expect(screen.getByTestId('agent-detail-view')).toBeInTheDocument();
    expect(screen.queryByTestId('mindstone-admins-only')).toBeNull();
  });

  it('shows a non-Admin the not-allowed page, not the agent detail page', () => {
    mockUser = { id: 'u1', role: 'USER' };
    renderDetailRoute();
    expect(screen.queryByTestId('mindstone-admins-only')).not.toBeNull();
    expect(screen.queryByTestId('agent-detail-view')).toBeNull();
  });
});

describe('New agent route (console #249)', () => {
  it('registers the New agent page', () => {
    expect(newAgentRoute?.element).toBeTruthy();
  });

  it('shows the New agent page to an Admin', () => {
    mockUser = { id: 'a1', role: 'ADMIN' };
    renderNewAgentRoute();
    expect(screen.getByTestId('new-agent-view')).toBeInTheDocument();
    expect(screen.queryByTestId('mindstone-admins-only')).toBeNull();
  });

  it('the New agent page is behind the admin gate', () => {
    mockUser = { id: 'u1', role: 'USER' };
    renderNewAgentRoute();
    expect(screen.queryByTestId('mindstone-admins-only')).not.toBeNull();
    expect(screen.queryByTestId('new-agent-view')).toBeNull();
  });
});
