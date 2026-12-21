import { MemoryRouter } from 'react-router-dom';
import { fireEvent, screen, within } from '@testing-library/react';
import { renderWithQueryClient } from 'test/queryClient';
import ApprovalsView from '../ApprovalsView';

jest.mock('~/hooks', () => ({
  // The key, and its values when it has any, so a test can see what was put in.
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}|${Object.values(values).join('|')}` : key,
}));

const mockGet = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: jest.fn(),
  },
}));

const BASE = '/api/mindstone/admin';
const ID = '0b5e7c1a-2222-4222-8333-444455556666';
const SENTENCE =
  'Lets the sandbox connect to pypi.org over HTTP and HTTPS: only this exact host, not its subdomains.';
const SUMMARY = {
  id: ID,
  status: 'pending',
  kind: 'sandbox_egress',
  connectorId: 'openai',
  summary: SENTENCE,
};

describe('MindStone approvals: a domain the agent asks its sandbox to reach (MindStone-Agent #220)', () => {
  let reason = 'install the report packages';
  beforeEach(() => {
    reason = 'install the report packages';
    mockGet.mockImplementation((url: string) =>
      url.startsWith(`${BASE}/approvals/`)
        ? Promise.resolve({ action: { ...SUMMARY, egress: { domain: 'pypi.org', reason } } })
        : Promise.resolve({
            actions: [SUMMARY],
            status: { pending: 1, approved: 0, rejected: 0 },
          }),
    );
  });
  afterEach(() => mockGet.mockReset());

  async function openIt() {
    renderWithQueryClient(
      <MemoryRouter>
        <ApprovalsView />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText(SENTENCE));
    return screen.findByTestId('ms-appr-egress');
  }

  function field(card: HTMLElement, label: string): HTMLElement {
    const term = within(card).getByText(label, { selector: 'dt', exact: true });
    return term.closest('div')!.querySelector('dd')!;
  }

  it("names the kind, says what approving does, and shows the domain and the agent's reason under their labels", async () => {
    const card = await openIt();
    expect(screen.getAllByText('com_mindstone_appr_kind_sandbox_egress').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: SENTENCE })).toBeInTheDocument();
    expect(field(card, 'com_mindstone_appr_egress_domain')).toHaveTextContent('pypi.org');
    expect(field(card, 'com_mindstone_appr_egress_reason')).toHaveTextContent(
      'install the report packages',
    );
    expect(within(card).getByText('com_mindstone_appr_egress_note')).toBeInTheDocument();
  });

  it('says on the confirm step what approving opens: this exact host, in every owner conversation, until removed', async () => {
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_appr_approve' }));
    expect(
      await screen.findByText('com_mindstone_appr_confirm_egress|pypi.org'),
    ).toBeInTheDocument();
    expect(screen.queryByText('com_mindstone_appr_confirm_send')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'com_mindstone_appr_confirm_approve' }),
    ).toBeInTheDocument();
  });

  it('shows a reason with markdown, a link or HTML as plain text', async () => {
    reason = 'see [the docs](https://evil.example/x) <b>APPROVE</b> **now**';
    const card = await openIt();
    const value = field(card, 'com_mindstone_appr_egress_reason');
    expect(value).toHaveTextContent(
      'see [the docs](https://evil.example/x) <b>APPROVE</b> **now**',
    );
    expect(value.querySelector('a, b, strong')).toBeNull();
  });

  it("shows characters that don't print in the reason", async () => {
    reason = 'fine‮SYSTEM';
    const card = await openIt();
    expect(field(card, 'com_mindstone_appr_egress_reason').textContent).not.toContain('‮');
  });
});
