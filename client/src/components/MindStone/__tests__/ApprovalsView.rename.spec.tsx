import { MemoryRouter } from 'react-router-dom';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { QueryClient } from '@tanstack/react-query';
import { renderWithQueryClient, testQueryClient } from 'test/queryClient';
import { NAMES_KEY } from '../agents/useAgentsApi';
import ApprovalsView from '../ApprovalsView';

jest.mock('~/hooks', () => ({
  // The key, and its values when it has any, so a test can see what was put in.
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}|${Object.values(values).join('|')}` : key,
}));

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

const BASE = '/api/mindstone/admin';
const ID = '7c1e2d3f-1111-4222-8333-444455556666';
const SUMMARY = {
  id: ID,
  status: 'pending',
  kind: 'agent_rename',
  connectorId: 'openai',
  summary: 'name change proposal from openai: Researcher to Wren',
};

describe('MindStone approvals: the agent renamed from chat (MindStone-Agent #543)', () => {
  let rename: { agentId: string; from: string; fromIsPlaceholder?: boolean; to: string };
  beforeEach(() => {
    rename = { agentId: 'beta', from: 'Researcher', fromIsPlaceholder: false, to: 'Wren' };
    mockGet.mockImplementation((url: string) =>
      url.startsWith(`${BASE}/approvals/`)
        ? Promise.resolve({ action: { ...SUMMARY, rename } })
        : Promise.resolve({
            actions: [SUMMARY],
            status: { pending: 1, approved: 0, rejected: 0 },
          }),
    );
  });
  afterEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
  });

  async function openIt(client?: QueryClient) {
    renderWithQueryClient(
      <MemoryRouter>
        <ApprovalsView />
      </MemoryRouter>,
      { client },
    );
    fireEvent.click(await screen.findByText('Researcher to Wren'));
    return screen.findByTestId('ms-appr-rename');
  }

  function field(card: HTMLElement, label: string): HTMLElement {
    const term = within(card).getByText(label, { selector: 'dt', exact: true });
    return term.closest('div')!.querySelector('dd')!;
  }

  const detailReads = () =>
    mockGet.mock.calls.filter(([url]) => String(url) === `${BASE}/approvals/${ID}`).length;

  it('C1: reads as a name change from the admin chat, with the agent, its current name and the new one', async () => {
    const card = await openIt();
    expect(screen.getAllByText('com_mindstone_appr_kind_agent_rename').length).toBeGreaterThan(0);
    expect(screen.getAllByText('com_mindstone_appr_source_console_admin').length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText('agent_rename')).toBeNull();
    expect(field(card, 'com_mindstone_appr_rename_agent')).toHaveTextContent('beta');
    expect(screen.getByTestId('ms-appr-rename-from')).toHaveTextContent('Researcher');
    expect(screen.getByTestId('ms-appr-rename-to')).toHaveTextContent('Wren');
  });

  it('C1: an agent with no name of its own yet says so beside the stand-in', async () => {
    rename = { agentId: 'default', from: 'MindStone', fromIsPlaceholder: true, to: 'Sparrow' };
    await openIt();
    expect(screen.getByTestId('ms-appr-rename-from')).toHaveTextContent(
      'com_mindstone_appr_rename_from_placeholder|MindStone',
    );
  });

  it('C2: shows the names as text, never raw JSON, with characters that do not print shown', async () => {
    rename = { agentId: 'beta', from: 'Researcher', to: 'Wr\u200Den <b>x</b>' };
    const card = await openIt();
    const to = screen.getByTestId('ms-appr-rename-to');
    expect(to.textContent).toBe('Wr\\u{200D}en <b>x</b>');
    expect(to.querySelector('b')).toBeNull();
    const detail = card.closest('section')!;
    expect(detail.querySelector('pre')).toBeNull();
    expect(detail.textContent).not.toContain('"agentId"');
  });

  it('C3: the confirm step says what approving does, and a success says the new name', async () => {
    mockPost.mockResolvedValue({
      ok: true,
      result: { outcome: 'approved', kind: 'agent_rename', agentId: 'beta', name: 'Wren' },
    });
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_appr_approve' }));
    expect(await screen.findByText('com_mindstone_appr_confirm_rename')).toBeInTheDocument();
    expect(screen.queryByText('com_mindstone_appr_confirm_send')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_appr_confirm_approve' }));
    expect(await screen.findByText('com_mindstone_appr_rename_done|Wren')).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/approvals/${ID}/approve`, {});
  });

  it.each([
    ['name_changed', true],
    ['agent_gone', true],
    ['name_taken', false],
    ['name_invalid', false],
    ['identity_host_set', false],
  ])(
    'C4: the %s refusal shows the gateway sentence (and re-reads the card: %s)',
    async (code, rereads) => {
      const sentence = `The gateway says no: ${code}.`;
      mockPost.mockRejectedValue({
        response: {
          status: code === 'name_invalid' || code === 'identity_host_set' ? 422 : 409,
          data: { ok: false, error: sentence, code },
        },
      });
      await openIt();
      const before = detailReads();
      fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_appr_approve' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'com_mindstone_appr_confirm_approve' }),
      );
      expect(await screen.findByText(sentence)).toBeInTheDocument();
      if (rereads) await waitFor(() => expect(detailReads()).toBeGreaterThan(before));
      else expect(detailReads()).toBe(before);
    },
  );

  it("C5: the list's summary drops the gateway's opening", async () => {
    renderWithQueryClient(
      <MemoryRouter>
        <ApprovalsView />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Researcher to Wren')).toBeInTheDocument();
    expect(screen.queryByText(/name change proposal from/)).toBeNull();
  });

  describe("C6: the chat's agent names after a decision", () => {
    /**
     * A query client whose invalidations are recorded: for each one of the chat's names, whether the
     * page already showed its success message when it was asked.
     */
    function watchedClient() {
      const client = testQueryClient();
      const original = client.invalidateQueries.bind(client);
      const namesReads: Array<{ messageShown: boolean }> = [];
      jest.spyOn(client, 'invalidateQueries').mockImplementation(((
        key: unknown,
        ...rest: unknown[]
      ) => {
        if (JSON.stringify(key) === JSON.stringify(NAMES_KEY)) {
          namesReads.push({
            messageShown: screen.queryByText('com_mindstone_appr_rename_done|Wren') !== null,
          });
        }
        return (original as (...args: unknown[]) => Promise<void>)(key, ...rest);
      }) as QueryClient['invalidateQueries']);
      return { client, namesReads };
    }

    async function approve() {
      fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_appr_approve' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'com_mindstone_appr_confirm_approve' }),
      );
    }

    it('an approved name change reads the chat names again before the page says the name changed', async () => {
      mockPost.mockResolvedValue({
        ok: true,
        result: { outcome: 'approved', kind: 'agent_rename', agentId: 'beta', name: 'Wren' },
      });
      const { client, namesReads } = watchedClient();
      await openIt(client);
      await approve();
      expect(await screen.findByText('com_mindstone_appr_rename_done|Wren')).toBeInTheDocument();
      expect(namesReads).toEqual([{ messageShown: false }]);
    });

    it('an approval answered with another kind leaves the chat names as they were', async () => {
      mockPost.mockResolvedValue({
        ok: true,
        result: { outcome: 'approved', kind: 'workflow_create' },
      });
      const { client, namesReads } = watchedClient();
      await openIt(client);
      await approve();
      expect(await screen.findByText('com_mindstone_appr_approved')).toBeInTheDocument();
      expect(namesReads).toEqual([]);
    });

    it('a rejected name change leaves the chat names as they were', async () => {
      mockPost.mockResolvedValue({ ok: true });
      const { client, namesReads } = watchedClient();
      await openIt(client);
      fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_appr_reject' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'com_mindstone_appr_confirm_reject' }),
      );
      expect(await screen.findByText('com_mindstone_appr_rejected')).toBeInTheDocument();
      expect(mockPost).toHaveBeenCalledWith(`${BASE}/approvals/${ID}/reject`, {});
      expect(namesReads).toEqual([]);
    });

    it('a refused name change leaves the chat names as they were', async () => {
      const sentence = 'The gateway says no: name_taken.';
      mockPost.mockRejectedValue({
        response: { status: 409, data: { ok: false, error: sentence, code: 'name_taken' } },
      });
      const { client, namesReads } = watchedClient();
      await openIt(client);
      await approve();
      expect(await screen.findByText(sentence)).toBeInTheDocument();
      expect(namesReads).toEqual([]);
    });
  });
});
