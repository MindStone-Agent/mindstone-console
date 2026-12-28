import { createBrowserRouter, Navigate, Outlet } from 'react-router-dom';
import {
  Login,
  VerifyEmail,
  ResetPassword,
  ApiErrorWatcher,
  TwoFactorScreen,
  RequestPasswordReset,
} from '~/components/Auth';
import AppearanceServerSync from '~/components/MindStone/appearance/AppearanceServerSync';
import MindStoneNewAgentView from '~/components/MindStone/agents/NewAgentView';
import MindStoneDiagnosticsView from '~/components/MindStone/DiagnosticsView';
import MindStoneAgentDetailView from '~/components/MindStone/AgentDetailView';
import MindStoneOnboardingView from '~/components/MindStone/OnboardingView';
import MindStoneApprovalsView from '~/components/MindStone/ApprovalsView';
import MindStoneDocumentsView from '~/components/MindStone/DocumentsView';
import MindStoneProvidersView from '~/components/MindStone/ProvidersView';
import MindStoneSettingsView from '~/components/MindStone/SettingsView';
import MindStonePersonasView from '~/components/MindStone/PersonasView';
import MindStoneSecretsView from '~/components/MindStone/SecretsView';
import MindStoneAgentsView from '~/components/MindStone/AgentsView';
import MindStoneModelsView from '~/components/MindStone/ModelsView';
import MindStoneSkillsView from '~/components/MindStone/SkillsView';
import MindStoneMemoryView from '~/components/MindStone/MemoryView';
import MindStoneUsersView from '~/components/MindStone/UsersView';
import MindStoneUsageView from '~/components/MindStone/UsageView';
import MindStoneMcpView from '~/components/MindStone/McpView';
import { OAuthSuccess, OAuthError } from '~/components/OAuth';
import { AuthContextProvider } from '~/hooks/AuthContext';
import MindStoneAdminRoute from './MindStoneAdminRoute';
import RouteErrorBoundary from './RouteErrorBoundary';
import StartupLayout from './Layouts/Startup';
import LoginLayout from './Layouts/Login';
import dashboardRoutes from './Dashboard';
import WithRum from '~/lib/rum/WithRum';
import ShareRoute from './ShareRoute';
import ChatRoute from './ChatRoute';
import Search from './Search';
import Root from './Root';

const AuthLayout = () => (
  <AuthContextProvider>
    <WithRum>
      <Outlet />
    </WithRum>
    <ApiErrorWatcher />
    {/* Saves and loads a signed-in person's Theme and Mode (console #154). */}
    <AppearanceServerSync />
  </AuthContextProvider>
);

const loadInlinePromptsView = () =>
  import('~/components/Prompts/layouts/InlinePromptsView').then((m) => ({
    Component: m.default,
  }));

const loadSkillsView = () =>
  import('~/components/Skills/layouts/SkillsView').then((m) => ({
    Component: m.default,
  }));

const loadInsightsView = () =>
  import('~/components/Insights').then((m) => ({
    Component: m.default,
  }));

const loadProjectsView = () =>
  import('~/components/Projects').then((m) => ({
    Component: m.ProjectsView,
  }));

const loadProjectWorkspace = () =>
  import('~/components/Projects').then((m) => ({
    Component: m.ProjectWorkspace,
  }));

const baseEl = document.querySelector('base');
const baseHref = baseEl?.getAttribute('href') || '/';

export const router = createBrowserRouter(
  [
    {
      path: 'share/:shareId',
      element: <ShareRoute />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      path: 'oauth',
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: 'success',
          element: <OAuthSuccess />,
        },
        {
          path: 'error',
          element: <OAuthError />,
        },
      ],
    },
    {
      path: '/',
      element: <StartupLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          /** MindStone Console #160: no sign-up page; Admins create accounts, so /register goes to sign-in. */
          path: 'register',
          element: <Navigate to="/login" replace={true} />,
        },
        {
          path: 'forgot-password',
          element: <RequestPasswordReset />,
        },
        {
          path: 'reset-password',
          element: <ResetPassword />,
        },
      ],
    },
    {
      path: 'verify',
      element: <VerifyEmail />,
      errorElement: <RouteErrorBoundary />,
    },
    {
      element: <AuthLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          path: '/',
          element: <LoginLayout />,
          children: [
            {
              path: 'login',
              element: <Login />,
            },
            {
              path: 'login/2fa',
              element: <TwoFactorScreen />,
            },
          ],
        },
        dashboardRoutes,
        {
          path: '/',
          element: <Root />,
          children: [
            {
              index: true,
              element: <Navigate to="/c/new" replace={true} />,
            },
            {
              path: 'c/:conversationId?',
              element: <ChatRoute />,
            },
            {
              path: 'search',
              element: <Search />,
            },
            {
              /** MindStone settings (MindStone-Agent #38, P2). The server route enforces admin. */
              path: 'mindstone',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneSettingsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone guided setup (MindStone-Agent #38, P2). The server route enforces admin. */
              path: 'mindstone/onboarding',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneOnboardingView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone doctor and gateway logs (MindStone-Agent #86). The server route enforces admin. */
              path: 'mindstone/diagnostics',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneDiagnosticsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone approvals (MindStone-Agent #84). The server route enforces admin. */
              path: 'mindstone/approvals',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneApprovalsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone Users (console #160). The server routes enforce admin. */
              path: 'mindstone/users',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneUsersView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone stored secrets (MindStone-Agent #88). The server route enforces admin. */
              path: 'mindstone/secrets',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneSecretsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone Skill Builder (MindStone-Agent #104). The server route enforces admin. */
              path: 'mindstone/skills',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneSkillsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone model providers (MindStone-Agent #126). The server route enforces admin. */
              path: 'mindstone/providers',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneProvidersView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone models and conversation length (MindStone-Agent #297). The server route enforces admin. */
              path: 'mindstone/models',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneModelsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MCP servers and the tools allowed on each. The server route enforces admin. */
              path: 'mindstone/mcp',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneMcpView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone agents (console #203, #249): the configured agents, with New agent, Edit and Remove. The server routes enforce admin. */
              path: 'mindstone/agents',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneAgentsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /**
               * MindStone > Agents > New agent (console #249): the agent form in the Admin scope. Only the exact
               * path opens it (React Router would match "New" and "NEW" too), and an agent whose id is "new" in
               * any case gets an encoded segment (agentPathSegment), so its own page stays reachable. The server
               * routes enforce admin.
               */
              path: 'mindstone/agents/new',
              caseSensitive: true,
              element: (
                <MindStoneAdminRoute>
                  <MindStoneNewAgentView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone agent detail (console #203, #249): one configured agent, with Edit, Change model and Remove. The server routes enforce admin. */
              path: 'mindstone/agents/:agentId',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneAgentDetailView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone personas (MindStone-Agent #105). The server route enforces admin. */
              path: 'mindstone/personas',
              element: (
                <MindStoneAdminRoute>
                  <MindStonePersonasView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone documents: the files the agent can use (#279). The server route enforces admin. */
              path: 'mindstone/documents',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneDocumentsView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /** MindStone memory: setup and status (#53). The server route enforces admin. */
              path: 'mindstone/memory',
              element: (
                <MindStoneAdminRoute>
                  <MindStoneMemoryView />
                </MindStoneAdminRoute>
              ),
            },
            {
              /**
               * Usage and cost (MindStone-Agent #323): every signed-in user, their own usage; an admin,
               * everyone's. The server route decides which (routes/mindstoneUsage.js).
               */
              path: 'mindstone/usage',
              element: <MindStoneUsageView />,
            },
            {
              /** There is no agent marketplace; old /agents links land on a new chat. */
              path: 'agents/*',
              element: <Navigate to="/c/new" replace={true} />,
            },
            {
              path: 'prompts',
              element: <Navigate to="/c/new" replace={true} />,
            },
            {
              /** Prompts are created from a dialog, so there is no "new" page to land on */
              path: 'prompts/new',
              element: <Navigate to="/c/new" replace={true} />,
            },
            {
              path: 'prompts/:promptId',
              lazy: loadInlinePromptsView,
            },
            {
              path: 'skills',
              lazy: loadSkillsView,
            },
            {
              path: 'insights',
              lazy: loadInsightsView,
            },
            {
              path: 'skills/new',
              lazy: loadSkillsView,
            },
            {
              path: 'skills/:skillId',
              lazy: loadSkillsView,
            },
            {
              path: 'skills/:skillId/edit',
              lazy: loadSkillsView,
            },
            {
              path: 'projects',
              lazy: loadProjectsView,
            },
            {
              path: 'projects/:projectId',
              lazy: loadProjectWorkspace,
            },
          ],
        },
      ],
    },
  ],
  { basename: baseHref },
);
