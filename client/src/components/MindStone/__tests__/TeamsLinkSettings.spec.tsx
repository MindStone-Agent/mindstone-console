/**
 * A person's own Teams link in Settings (MindStone-Agent #491), against a stand-in for /api/mindstone-teams:
 * hidden when Users' agents are off or the link can't be read; a code shown once with how to send it; the
 * linked state with the agent choice (a User's default named, an Admin's first choice the install's agent);
 * a choice and an unlink each sent once, to the person's own link only.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TeamsLinkSettings, { teamsLinkAvailable } from '../TeamsLinkSettings';
import english from '~/locales/en/translation.json';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

let link: Record<string, unknown> | 'fail';
const calls: [string, string, unknown?][] = [];
const mockGet = jest.fn(async (url: string) => {
  calls.push(['GET', url]);
  if (link === 'fail') throw { response: { status: 502, data: { ok: false } } };
  return link;
});
const mockPost = jest.fn(async (url: string, body: unknown) => {
  calls.push(['POST', url, body]);
  return { ok: true, code: 'ABCD-EFGH-IJKL-MNOP', expiresAt: '2026-12-25T10:00:00.000Z' };
});
const mockPut = jest.fn(async (url: string, body: unknown) => {
  calls.push(['PUT', url, body]);
  return { ok: true };
});
const mockDelete = jest.fn(async (url: string) => {
  calls.push(['DELETE', url]);
  return { ok: true, removed: true };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    post: (url: string, body: unknown) => mockPost(url, body),
    put: (url: string, body: unknown) => mockPut(url, body),
    delete: (url: string) => mockDelete(url),
  },
}));

const userUnlinked = {
  ok: true,
  linked: false,
  agentId: null,
  defaultAgentId: 'ua-x1',
  choices: [
    { id: 'ua-x1', name: 'Atlas' },
    { id: 'ua-x2', name: 'Beacon' },
  ],
  chats: 'direct',
};
const userLinked = {
  ...userUnlinked,
  linked: true,
  linkedAt: '2026-12-25T09:00:00.000Z',
  source: 'code',
};

beforeEach(() => {
  calls.length = 0;
  link = userUnlinked;
});

describe('TeamsLinkSettings (MindStone-Agent #491)', () => {
  it('is hidden when Users’ agents are off, and when the link cannot be read', async () => {
    expect(teamsLinkAvailable({ ok: true, available: false })).toBe(false);
    expect(teamsLinkAvailable(undefined)).toBe(false);
    expect(teamsLinkAvailable(userUnlinked)).toBe(true);
    link = { ok: true, available: false };
    const off = render(<TeamsLinkSettings />);
    await waitFor(() => expect(calls).toEqual([['GET', '/api/mindstone-teams/link']]));
    expect(off.container.textContent).toBe('');
    off.unmount();
    link = 'fail';
    const failed = render(<TeamsLinkSettings />);
    await waitFor(() => expect(calls.length).toBe(2));
    expect(failed.container.textContent).toBe('');
  });

  it('gets a code once and says how to send it: 1:1 only, before it expires', async () => {
    render(<TeamsLinkSettings />);
    fireEvent.click(await screen.findByTestId('ms-teams-link-get-code'));
    expect((await screen.findByTestId('ms-teams-link-code')).textContent).toBe(
      'ABCD-EFGH-IJKL-MNOP',
    );
    expect(calls.filter(([method]) => method === 'POST')).toEqual([
      ['POST', '/api/mindstone-teams/link-code', {}],
    ]);
    expect(screen.getByText(/^com_mindstone_teams_link_code_how:/)).toBeTruthy();
    expect(english.com_mindstone_teams_link_code_how).toMatch(/1:1 chat/);
    expect(english.com_mindstone_teams_link_code_how).toMatch(
      /Never post it in a group chat or a channel/,
    );
    // "I sent it" reads the link again.
    link = userLinked;
    fireEvent.click(screen.getByTestId('ms-teams-link-check'));
    expect((await screen.findByTestId('ms-teams-link-state')).textContent).toMatch(
      /^com_mindstone_teams_link_linked:/,
    );
  });

  it("offers the reset of the Teams conversation's level only when the link state does, and confirms first", async () => {
    link = { ...userLinked, levelReset: { agentId: 'ua-x1' } };
    const { unmount } = render(<TeamsLinkSettings />);
    fireEvent.click(await screen.findByTestId('ms-teams-level-reset-start'));
    expect(calls.filter(([m]) => m === 'POST')).toEqual([]);
    expect(screen.getByText('com_mindstone_teams_link_reset_confirm')).toBeTruthy();
    fireEvent.click(screen.getByTestId('ms-teams-level-reset-confirm'));
    await waitFor(() =>
      expect(calls.filter(([m]) => m === 'POST')).toEqual([
        ['POST', '/api/mindstone-teams/agents/ua-x1/classification/reset', {}],
      ]),
    );
    expect(await screen.findByText('com_mindstone_teams_link_reset_done')).toBeTruthy();
    unmount();
    link = { ...userLinked, levelReset: null };
    render(<TeamsLinkSettings />);
    await screen.findByTestId('ms-teams-link-state');
    expect(screen.queryByTestId('ms-teams-level-reset')).toBeNull();
  });

  it('says so plainly while the Admin reviews Teams replies, and not otherwise', async () => {
    link = { ...userLinked, repliesReviewed: true };
    const { unmount } = render(<TeamsLinkSettings />);
    expect((await screen.findByTestId('ms-teams-link-reviewed')).textContent).toBe(
      'com_mindstone_teams_link_reviewed',
    );
    expect(english.com_mindstone_teams_link_reviewed).toBe(
      "Your Admin reviews Teams replies before they're sent, so your Teams messages go to the shared agent, not your own.",
    );
    unmount();
    link = { ...userLinked, repliesReviewed: false };
    render(<TeamsLinkSettings />);
    await screen.findByTestId('ms-teams-link-state');
    expect(screen.queryByTestId('ms-teams-link-reviewed')).toBeNull();
  });

  it('names the Teams account that linked, and shows a chosen agent that is gone as gone', async () => {
    link = { ...userLinked, linkedAs: 'Pat Teams', agentId: 'ua-gone', agentAvailable: false };
    render(<TeamsLinkSettings />);
    expect((await screen.findByTestId('ms-teams-link-state')).textContent).toMatch(
      /^com_mindstone_teams_link_linked_as:Pat Teams\|/,
    );
    expect(screen.getByTestId('ms-teams-link-agent-gone')).toBeTruthy();
    const select = screen.getByTestId('ms-teams-link-agent') as HTMLSelectElement;
    expect([select.value, select.options[0].textContent]).toEqual([
      'ua-gone',
      'com_mindstone_teams_link_agent_gone',
    ]);
  });

  it("linked: a User's default names their first agent, and a choice is sent once", async () => {
    link = userLinked;
    render(<TeamsLinkSettings />);
    const select = (await screen.findByTestId('ms-teams-link-agent')) as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['', 'com_mindstone_teams_link_default_agent:Atlas'],
      ['ua-x1', 'Atlas'],
      ['ua-x2', 'Beacon'],
    ]);
    fireEvent.change(select, { target: { value: 'ua-x2' } });
    await waitFor(() =>
      expect(calls.filter(([m]) => m === 'PUT')).toEqual([
        ['PUT', '/api/mindstone-teams/link', { agentId: 'ua-x2' }],
      ]),
    );
    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() =>
      expect(calls.filter(([m]) => m === 'PUT')[1]).toEqual([
        'PUT',
        '/api/mindstone-teams/link',
        { agentId: null },
      ]),
    );
  });

  it("an Admin's first choice is the install's agent, as the gateway lists it", async () => {
    link = {
      ...userLinked,
      defaultAgentId: null,
      choices: [
        { id: null, name: "The install's agent" },
        { id: 'ua-a1', name: 'Admin one' },
      ],
    };
    render(<TeamsLinkSettings />);
    const select = (await screen.findByTestId('ms-teams-link-agent')) as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['', "The install's agent"],
      ['ua-a1', 'Admin one'],
    ]);
  });

  it('unlinks with one DELETE of the person’s own link', async () => {
    link = userLinked;
    render(<TeamsLinkSettings />);
    link = userUnlinked;
    fireEvent.click(await screen.findByTestId('ms-teams-unlink'));
    await waitFor(() =>
      expect(calls.filter(([m]) => m === 'DELETE')).toEqual([
        ['DELETE', '/api/mindstone-teams/link'],
      ]),
    );
    expect(await screen.findByTestId('ms-teams-link-get-code')).toBeTruthy();
  });
});
