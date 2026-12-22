import { MemoryRouter } from 'react-router-dom';
import { fireEvent, screen, within } from '@testing-library/react';
import { plainSummary, sourceLabel } from '../approvalLabels';
import { renderWithQueryClient } from 'test/queryClient';
import ApprovalsView from '../ApprovalsView';

const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key}:${Object.values(values).join('|')}` : key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: jest.fn(),
    patch: jest.fn(),
  },
}));

const PERSONA_ID = 'd1822583-1111-4222-8333-444455556666';
const MEMORY_ID = 'a9f0c2d4-1111-4222-8333-444455556666';

const persona = {
  id: PERSONA_ID,
  status: 'pending',
  kind: 'persona_create',
  connectorId: 'openai',
  summary: 'persona proposal from openai: Journey (journey)',
};
const memory = {
  id: MEMORY_ID,
  status: 'approved',
  kind: 'memory_write',
  connectorId: 'telegram',
  summary: 'memory write proposal from telegram: notes/today.md',
};

function serve() {
  mockGet.mockImplementation((url: string) => {
    if (url.includes(`/approvals/${PERSONA_ID}`)) {
      return Promise.resolve({
        action: { ...persona, persona: { id: 'journey', name: 'Journey' } },
      });
    }
    return Promise.resolve({
      actions: [persona, memory],
      status: { pending: 1, approved: 1, rejected: 0 },
    });
  });
}

describe('MindStone approvals: plain row labels (punch list #5)', () => {
  afterEach(() => jest.clearAllMocks());

  it('names the kind and source in words, shows a status pill and no hash in the row', async () => {
    serve();
    renderWithQueryClient(
      <MemoryRouter>
        <ApprovalsView />
      </MemoryRouter>,
    );
    const row = (await screen.findByText('Journey (journey)')).closest('button') as HTMLElement;
    expect(within(row).getByText('com_mindstone_appr_kind_persona_create')).toBeInTheDocument();
    expect(within(row).getByText('com_mindstone_appr_source_console_admin')).toBeInTheDocument();
    expect(within(row).getByTestId('ms-appr-status')).toHaveTextContent(
      'com_mindstone_appr_status_pending',
    );
    expect(row.textContent).not.toMatch(/openai|d1822583|\[pending\]|· persona_create/);

    const other = screen.getByText('notes/today.md').closest('button') as HTMLElement;
    expect(within(other).getByText('com_mindstone_appr_kind_memory_write')).toBeInTheDocument();
    expect(within(other).getByText('com_mindstone_appr_source_telegram')).toBeInTheDocument();
    expect(within(other).getByTestId('ms-appr-status')).toHaveTextContent(
      'com_mindstone_appr_status_approved',
    );
  });

  it("shows a kind or status it doesn't know as the gateway sent it, in a neutral pill", async () => {
    const future = {
      id: 'f0000000-1111-4222-8333-444455556666',
      status: 'deferred',
      kind: 'calendar_invite',
      connectorId: 'openai',
      summary: 'invite for Friday',
    };
    mockGet.mockResolvedValue({ actions: [future], status: { pending: 0 } });
    renderWithQueryClient(
      <MemoryRouter>
        <ApprovalsView />
      </MemoryRouter>,
    );
    const row = (await screen.findByText('invite for Friday')).closest('button') as HTMLElement;
    const pill = within(row).getByTestId('ms-appr-status');
    expect(pill).toHaveTextContent('deferred');
    expect(pill.className).toContain('bg-status-neutral-subtle');
    expect(pill.className).not.toContain('status-warning');
    expect(within(row).getByText('calendar_invite')).toBeInTheDocument();
    expect(within(row).getByText('com_mindstone_appr_source_console')).toBeInTheDocument();
  });

  it('keeps the full card id in the detail', async () => {
    serve();
    renderWithQueryClient(
      <MemoryRouter>
        <ApprovalsView />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText('Journey (journey)'));
    const section = await screen.findByRole('region', { name: 'Journey (journey)' });
    expect(within(section).getByTestId('ms-appr-detail-meta')).toHaveTextContent(
      `com_mindstone_appr_card_id:${PERSONA_ID}`,
    );
  });
});

describe('approval labels', () => {
  it('says "Console chat" for the gateway\'s openai channel, with the admin role only where the gateway requires it', () => {
    expect(sourceLabel('openai', 'skill_install')).toEqual({
      key: 'com_mindstone_appr_source_console_admin',
    });
    expect(sourceLabel('openai', 'memory_write')).toEqual({
      key: 'com_mindstone_appr_source_console',
    });
    expect(sourceLabel('custom-hook', 'connector_send')).toEqual({ raw: 'custom-hook' });
  });

  it('drops the "proposal from <channel>" opening only when it names the card\'s channel', () => {
    expect(plainSummary('persona proposal from openai: Wren (wren)', 'openai')).toBe('Wren (wren)');
    expect(plainSummary('persona proposal from slack: Wren (wren)', 'openai')).toBe(
      'persona proposal from slack: Wren (wren)',
    );
    expect(plainSummary('install skill alpha: Alpha', 'openai')).toBe('install skill alpha: Alpha');
  });
});
