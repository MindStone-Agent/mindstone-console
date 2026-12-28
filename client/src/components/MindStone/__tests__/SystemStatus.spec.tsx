import { render, screen } from '@testing-library/react';
import SystemStatus, { type SystemStatusData } from '../SystemStatus';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}[${Object.values(values).join('|')}]` : key,
}));

/** Shaped like the gateway's MindStoneSystemStatus (mindstone-core status/status.ts). */
const healthy: SystemStatusData = {
  ok: true,
  config: { path: '/home/ms/.mindstone/mindstone.json', exists: true, agentCount: 1 },
  agents: [{ agentId: 'main', name: 'Rowan', identityExists: true, userExists: true }],
  handoff: { exists: true, bytes: 4200, updatedAt: '2026-09-27T20:00:00Z', tokenEstimate: 1050 },
  gateway: {
    baseUrl: 'http://127.0.0.1:19789',
    auth: { mode: 'token', required: true },
    http: { modelsEnabled: true, chatCompletionsEnabled: true, responsesEnabled: false },
  },
  webchat: { enabled: true, url: 'http://127.0.0.1:19789/webchat', apiAuthApplies: true },
  memory: {
    sqlite: {
      present: true,
      sources: 12,
      chunks: 340,
      embeddedChunks: 338,
      duplicateTextChunks: 0,
      vectorBackend: 'sqlite-vec',
      sqliteVec: { available: true, version: 'v0.1.6' },
    },
  },
  routing: { mode: 'pi-session', defaultAgentId: 'main', defaultModel: 'claude-sonnet-5' },
  piSessionSafety: {
    active: true,
    routingMode: 'pi-session',
    usesGlobalPiAgentDir: false,
    resumeCap: { enabled: true, maxEntries: 800 },
  },
  personas: { count: 3, brokenCount: 0, configuredActive: 'engineer', routeRules: 2 },
  skills: { builtinCount: 5, installedCount: 2, draftCount: 1, brokenCount: 0 },
  knowledgebases: { count: 1, indexedCount: 1, brokenCount: 0, entryCount: 40 },
  connectors: [
    {
      connectorId: 'telegram',
      enabled: true,
      credential: { configured: true, present: true, source: 'file' },
      sendPolicy: { effective: 'approval_required', overridden: false },
      runtime: { state: 'running' },
      queue: { pending: 4, delivered: 120, dead: 0 },
    },
  ],
};

const problems = (): SystemStatusData => ({
  ...healthy,
  ok: false,
  config: { path: '/x/mindstone.json', exists: false, agentCount: 0 },
  memory: {
    sqlite: {
      present: true,
      // No vectors at all: the missing extension is a problem (with built-in
      // cosine search working it's only a note, #53)
      vectorBackend: 'lexical',
      sqliteVec: { available: false, error: 'extension not found' },
    },
  },
  piSessionSafety: { active: true, routingMode: 'pi-session', usesGlobalPiAgentDir: true },
  personas: { count: 2, brokenCount: 1 },
  connectors: [
    {
      connectorId: 'slack',
      enabled: true,
      credential: { configured: true, present: false, error: 'SLACK_BOT_TOKEN is not set' },
      sendPolicy: { effective: 'auto', overridden: true, warning: 'slack sends without approval' },
      runtime: { state: 'error', lastError: 'invalid_auth' },
      queue: { pending: 0, delivered: 3, dead: 2 },
    },
  ],
  agents: [{ agentId: 'ghost', identityExists: false, error: 'IDENTITY.md unreadable' }],
  handoff: { exists: false, bytes: 0 },
});

const warnings = () => document.querySelectorAll('.text-status-error, .text-status-warning');

describe('MindStone SystemStatus', () => {
  it('says so when the gateway sends no system block', () => {
    render(<SystemStatus system={undefined} />);
    expect(screen.getByTestId('ms-system-empty')).toHaveTextContent('com_mindstone_sys_none');
  });

  it("says, next to Teams' approval policy, what it does to people who linked Teams (#491)", () => {
    const withTeams = (effective: string) => ({
      ...healthy,
      connectors: [
        {
          connectorId: 'teams',
          enabled: true,
          sendPolicy: { effective, overridden: true },
          runtime: { state: 'running' },
          queue: { pending: 0, delivered: 1, dead: 0 },
        },
      ],
    });
    const { unmount } = render(
      <SystemStatus system={withTeams('approval_required') as SystemStatusData} />,
    );
    expect(screen.getByTestId('ms-sys-teams-held-users').textContent).toBe(
      'com_mindstone_teams_held_users',
    );
    unmount();
    render(<SystemStatus system={withTeams('auto') as SystemStatusData} />);
    expect(screen.queryByTestId('ms-sys-teams-held-users')).toBeNull();
    // Another connector holding for approval says nothing about Teams links.
    expect(screen.queryAllByTestId('ms-sys-teams-held-users')).toHaveLength(0);
  });

  it('renders every section of a healthy status, including connector queue depth', () => {
    render(<SystemStatus system={healthy} />);
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(/^com_mindstone_sys_ok$/);
    for (const heading of [
      'com_mindstone_sys_gateway',
      'com_mindstone_sys_webchat',
      'com_mindstone_sys_memory',
      'com_mindstone_sys_pi',
      'com_mindstone_sys_content',
      'com_mindstone_sys_connectors',
      'com_mindstone_sys_agents',
      'com_mindstone_sys_handoff',
    ]) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    }
    expect(screen.getByText('http://127.0.0.1:19789')).toBeInTheDocument();
    expect(screen.getByTestId('ms-sys-memory')).toHaveTextContent(
      'com_mindstone_sys_memory_counts[12|340|338]',
    );
    expect(screen.getByTestId('ms-sys-personas')).toHaveTextContent(
      'com_mindstone_sys_personas_count[3]',
    );
    expect(screen.getByTestId('ms-sys-persona-active')).toHaveTextContent('engineer');
    expect(screen.getByTestId('ms-sys-pi')).toHaveTextContent('com_mindstone_sys_pi_in_use');
    expect(screen.getByTestId('ms-sys-pi')).toHaveTextContent('com_mindstone_sys_yes');
    const telegram = screen.getByTestId('ms-sys-connector-telegram');
    expect(telegram).toHaveTextContent('com_mindstone_sys_queue[4|120|0]');
    expect(telegram).toHaveTextContent(
      'com_mindstone_sys_send_policy[com_mindstone_sys_policy_approval]',
    );
    expect(telegram).toHaveTextContent('com_mindstone_sys_state_running');
    expect(screen.getByTestId('ms-sys-agent-main')).toHaveTextContent('Rowan');
    expect(
      screen.getByText('com_mindstone_sys_handoff_detail', { exact: false }),
    ).toHaveTextContent('[1,050|');
    expect(warnings()).toHaveLength(0);
  });

  it('surfaces every problem the gateway reports', () => {
    render(<SystemStatus system={problems()} />);
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent('com_mindstone_sys_not_ok');
    expect(
      screen.getByText('com_mindstone_sys_config_missing[/x/mindstone.json]'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('com_mindstone_sys_sqlite_vec[extension not found]'),
    ).toBeInTheDocument();
    expect(screen.getByText('com_mindstone_sys_pi_global')).toBeInTheDocument();
    expect(screen.getByTestId('ms-sys-pi')).toHaveTextContent('com_mindstone_sys_no');
    expect(screen.getByText('com_mindstone_sys_broken[1|0|0]')).toBeInTheDocument();
    const slack = screen.getByTestId('ms-sys-connector-slack');
    expect(slack).toHaveTextContent('SLACK_BOT_TOKEN is not set');
    expect(slack).toHaveTextContent('slack sends without approval');
    expect(slack).toHaveTextContent('invalid_auth');
    expect(slack).toHaveTextContent('com_mindstone_sys_dead[2]');
    expect(slack).toHaveTextContent('com_mindstone_sys_send_policy[com_mindstone_sys_policy_auto]');
    expect(slack).toHaveTextContent('com_mindstone_sys_state_error');
    expect(slack).toHaveTextContent('com_mindstone_sys_failed_restart');
    expect(screen.getByTestId('ms-sys-agent-ghost')).toHaveTextContent(
      'com_mindstone_sys_no_identity',
    );
    expect(screen.getByTestId('ms-sys-agent-ghost')).toHaveTextContent('IDENTITY.md unreadable');
    expect(screen.getByText('com_mindstone_sys_handoff_none')).toBeInTheDocument();
  });

  it('counts the problems below when the core checks pass', () => {
    const system = { ...problems(), ok: true, config: healthy.config };
    render(<SystemStatus system={system} />);
    // sqlite-vec, Pi dir, broken, slack x5 (credential, policy, runtime, restart, dead), ghost x2
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(
      'com_mindstone_sys_ok_issues[10]',
    );
    expect(screen.getByTestId('ms-system-overall')).toHaveClass('text-status-warning');
    expect(warnings()).toHaveLength(11); // the ten, plus the top line
  });

  it('does not describe Pi isolation when Pi sessions are not in use', () => {
    const system = {
      ...healthy,
      piSessionSafety: {
        active: false,
        routingMode: 'placeholder',
        usesGlobalPiAgentDir: true,
        resumeCap: { enabled: true, maxEntries: 800 },
      },
    };
    render(<SystemStatus system={system} />);
    const pi = screen.getByTestId('ms-sys-pi');
    expect(pi).toHaveTextContent('com_mindstone_sys_pi_not_used[placeholder]');
    expect(pi).not.toHaveTextContent('com_mindstone_sys_pi_dir_isolated');
    expect(pi).not.toHaveTextContent('com_mindstone_sys_resume_cap');
    expect(screen.queryByText('com_mindstone_sys_pi_global')).toBeNull();
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(/^com_mindstone_sys_ok$/);
  });

  it('warns about an active persona when none are installed, and names no default', () => {
    const system = {
      ...healthy,
      personas: { count: 0, brokenCount: 0, configuredActive: 'ghost' },
    };
    render(<SystemStatus system={system} />);
    expect(screen.getByTestId('ms-sys-personas')).toHaveTextContent(
      /^com_mindstone_sys_personas:com_mindstone_sys_personas_count\[0\]$/,
    );
    expect(screen.getByText('com_mindstone_sys_persona_missing[ghost]')).toBeInTheDocument();
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(
      'com_mindstone_sys_ok_issues_one[1]',
    );
  });

  it('warns about an enabled connector that is not running, and dates its state', () => {
    const system = {
      ...healthy,
      connectors: [
        {
          connectorId: 'discord',
          enabled: true,
          runtime: { state: 'never_started', updatedAt: '2026-09-27T20:00:00Z' },
          queue: { pending: 0, delivered: 0, dead: 1 },
        },
      ],
    };
    render(<SystemStatus system={system} />);
    const discord = screen.getByTestId('ms-sys-connector-discord');
    expect(discord).toHaveTextContent(
      'com_mindstone_sys_state_as_of[com_mindstone_sys_state_never_started|',
    );
    expect(discord).toHaveTextContent('com_mindstone_sys_not_running');
    expect(discord).toHaveTextContent('com_mindstone_sys_dead_one[1]');
  });

  it('warns about a stopped connector and one that failed without saying why', () => {
    const system = {
      ...healthy,
      connectors: [
        { connectorId: 'slack', enabled: true, runtime: { state: 'stopped' } },
        { connectorId: 'email', enabled: true, runtime: { state: 'error' } },
      ],
    };
    render(<SystemStatus system={system} />);
    expect(screen.getByTestId('ms-sys-connector-slack')).toHaveTextContent(
      'com_mindstone_sys_not_running',
    );
    expect(screen.getByTestId('ms-sys-connector-email')).toHaveTextContent(
      'com_mindstone_sys_failed_restart',
    );
  });

  it("counts nothing for a disabled connector, and hides a default policy it doesn't use", () => {
    const system = {
      ...healthy,
      connectors: [
        {
          connectorId: 'discord',
          enabled: false,
          credential: { configured: true, present: false, error: 'secret file not found' },
          runtime: { state: 'error', lastError: 'old failure' },
          queue: { pending: 0, delivered: 0, dead: 0 },
        },
        {
          connectorId: 'calendar',
          enabled: true,
          sendPolicy: { effective: 'auto', overridden: false },
          runtime: { state: 'running' },
        },
      ],
    };
    render(<SystemStatus system={system} />);
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(/^com_mindstone_sys_ok$/);
    expect(warnings()).toHaveLength(0);
    expect(screen.getByTestId('ms-sys-connector-calendar')).not.toHaveTextContent(
      'com_mindstone_sys_send_policy',
    );
  });

  it('does not crash on a partial or differently shaped status from another gateway version', () => {
    const odd = {
      ok: true,
      connectors: 'n/a',
      memory: {},
      agents: null,
    } as unknown as SystemStatusData;
    const { unmount } = render(<SystemStatus system={odd} />);
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent('com_mindstone_sys_ok');
    expect(screen.queryByRole('heading', { name: 'com_mindstone_sys_connectors' })).toBeNull();
    unmount();
    const holes = { ...healthy, connectors: [null, healthy.connectors![0]], agents: [null] };
    const second = render(<SystemStatus system={holes as unknown as SystemStatusData} />);
    expect(screen.getByTestId('ms-sys-connector-telegram')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'com_mindstone_sys_agents' })).toBeNull();
    second.unmount();
    const wrongLeaves = {
      ...healthy,
      personas: { count: 'three', configuredActive: { id: 'x' } },
      connectors: [
        {
          connectorId: 'weird',
          enabled: true,
          runtime: { state: 7, lastError: { code: 'E1' }, updatedAt: 12 },
          queue: { pending: '4', dead: null },
        },
      ],
    };
    render(<SystemStatus system={wrongLeaves as unknown as SystemStatusData} />);
    const weird = screen.getByTestId('ms-sys-connector-weird');
    expect(weird).toHaveTextContent('{"code":"E1"}');
    expect(weird).toHaveTextContent('com_mindstone_sys_queue[0|0|0]');
  });

  it('says when no connectors are configured', () => {
    render(<SystemStatus system={{ ...healthy, connectors: [] }} />);
    expect(screen.getByText('com_mindstone_sys_connectors_none')).toBeInTheDocument();
  });
});

describe('MindStone SystemStatus rows and errors', () => {
  it('shows the gateway, web chat and routing rows with their values', () => {
    render(<SystemStatus system={healthy} />);
    expect(screen.getByTestId('ms-sys-signin')).toHaveTextContent(/token$/);
    expect(screen.getByTestId('ms-sys-signin')).not.toHaveTextContent(
      'com_mindstone_sys_not_required',
    );
    expect(screen.getByTestId('ms-sys-http')).toHaveTextContent(
      'com_mindstone_sys_http_detail[com_mindstone_sys_on|com_mindstone_sys_on|com_mindstone_sys_off]',
    );
    expect(screen.getByTestId('ms-sys-routing')).toHaveTextContent(
      'pi-session, main, claude-sonnet-5',
    );
    expect(screen.getByTestId('ms-sys-webchat-enabled')).toHaveTextContent('com_mindstone_sys_yes');
  });

  it('says sign-in is not required only when the gateway says so', () => {
    const system = {
      ...healthy,
      gateway: { ...healthy.gateway, auth: { mode: 'none', required: false } },
    };
    render(<SystemStatus system={system} />);
    expect(screen.getByTestId('ms-sys-signin')).toHaveTextContent('com_mindstone_sys_not_required');
  });

  it('shows config, memory and credential-warning errors, and counts them', () => {
    const system: SystemStatusData = {
      ...healthy,
      config: { ...healthy.config, error: 'config.json: unexpected token' },
      memory: { sqlite: { ...healthy.memory!.sqlite, error: 'database is locked' } },
      connectors: [
        {
          ...healthy.connectors![0],
          credential: { configured: true, present: true, warning: 'token file is world-readable' },
        },
      ],
    };
    render(<SystemStatus system={system} />);
    expect(screen.getByText('config.json: unexpected token')).toBeInTheDocument();
    expect(screen.getByText('database is locked')).toBeInTheDocument();
    expect(screen.getByText('token file is world-readable')).toBeInTheDocument();
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(
      'com_mindstone_sys_ok_issues[3]',
    );
  });

  it('masks credentials in gateway error text', () => {
    const token = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
    const system: SystemStatusData = {
      ...healthy,
      connectors: [
        {
          connectorId: 'telegram',
          enabled: true,
          runtime: {
            state: 'error',
            lastError: `Failed to parse URL from htp://api.telegram.org/bot${token}/getMe`,
          },
          credential: {
            configured: true,
            present: true,
            warning: 'rejected sk-proj-AbCdEf1234567890XYZ and xoxb-1234-5678-abcdefgh',
          },
          sendPolicy: {
            effective: 'auto',
            overridden: true,
            warning: 'Bearer abcdefghijklmnop sent',
          },
        },
      ],
      config: { exists: true, error: 'fetch https://user:hunter22@models.example/v1 failed' },
    };
    render(<SystemStatus system={system} />);
    const page = screen.getByTestId('ms-system').textContent ?? '';
    for (const secret of [
      token,
      'AbCdEf1234567890XYZ',
      'xoxb-1234',
      'abcdefghijklmnop',
      'hunter22',
    ]) {
      expect(page).not.toContain(secret);
    }
    expect(page).toContain('Failed to parse URL from htp://api.telegram.org/bot***/getMe');
    expect(page).toContain('Bearer ***');
    expect(page).toContain('https://***@models.example/v1');
  });

  it('shows an unreadable queue as unknown, not zero, and counts it even when disabled', () => {
    const system: SystemStatusData = {
      ...healthy,
      connectors: [
        {
          connectorId: 'email',
          enabled: false,
          runtime: { state: 'never_started' },
          queue: { pending: 0, delivered: 0, dead: 0, error: 'EACCES: permission denied' },
        },
      ],
    };
    render(<SystemStatus system={system} />);
    const email = screen.getByTestId('ms-sys-connector-email');
    expect(email).toHaveTextContent('com_mindstone_sys_queue_unknown');
    expect(email).not.toHaveTextContent('com_mindstone_sys_queue[');
    expect(email).toHaveTextContent(
      'com_mindstone_sys_queue_unreadable[EACCES: permission denied]',
    );
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(
      'com_mindstone_sys_ok_issues_one[1]',
    );
  });

  it('is neutral when the status has no ok field', () => {
    const { ok: _ok, ...rest } = healthy;
    const { unmount } = render(<SystemStatus system={rest} />);
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(
      /^com_mindstone_sys_ok_unknown$/,
    );
    expect(screen.getByTestId('ms-system-overall')).toHaveClass('text-text-secondary');
    unmount();
    render(<SystemStatus system={{ ...rest, config: { exists: false, path: '/x' } }} />);
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(
      'com_mindstone_sys_issues_one[1]',
    );
  });

  it('renders no stray 0 for a zero timestamp', () => {
    const system = { ...healthy, memory: { sqlite: { ...healthy.memory!.sqlite, updatedAt: 0 } } };
    render(<SystemStatus system={system as unknown as SystemStatusData} />);
    expect(screen.getByTestId('ms-sys-memory').textContent).not.toMatch(/0$/);
    expect(screen.getByTestId('ms-sys-memory')).not.toHaveTextContent('com_mindstone_sys_updated');
  });
});

describe('MindStone SystemStatus memory without a database', () => {
  it('says there is no database yet, without also warning about the vector extension', () => {
    const system = {
      ...healthy,
      memory: {
        sqlite: { present: false, sqliteVec: { available: false, error: 'database not present' } },
      },
    };
    render(<SystemStatus system={system} />);
    expect(screen.getByText('com_mindstone_sys_memory_none')).toBeInTheDocument();
    expect(screen.queryByText(/com_mindstone_sys_sqlite_vec/)).toBeNull();
  });
});

describe('MindStone SystemStatus against a real gateway payload', () => {
  /** Captured from a live gateway's GET /admin/status (paths rewritten): an enabled Telegram
   *  connector whose token file is missing, and a disabled Discord connector. */
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const real = require('./gatewayStatus.fixture.json') as SystemStatusData;

  it('renders it, counts the broken connector, and shows its error once', () => {
    render(<SystemStatus system={real} />);
    expect(screen.getByTestId('ms-system-overall')).toHaveTextContent(
      'com_mindstone_sys_ok_issues[2]',
    );
    const telegram = screen.getByTestId('ms-sys-connector-telegram');
    expect(telegram).toHaveTextContent('com_mindstone_sys_enabled_lc');
    expect(telegram).toHaveTextContent('com_mindstone_sys_state_error');
    expect(telegram.querySelectorAll('.text-status-error')).toHaveLength(1);
    expect(telegram).toHaveTextContent('credential unresolved: secret file not found');
    expect(screen.getByTestId('ms-sys-connector-discord')).toHaveTextContent(
      'com_mindstone_sys_state_never_started',
    );
    expect(screen.getByTestId('ms-sys-connector-discord')).not.toHaveTextContent(
      'com_mindstone_sys_not_running',
    );
    expect(screen.getByTestId('ms-sys-pi')).toHaveTextContent('com_mindstone_sys_pi_not_used');
    expect(screen.getByTestId('ms-sys-agent-default')).toBeInTheDocument();
  });
});
