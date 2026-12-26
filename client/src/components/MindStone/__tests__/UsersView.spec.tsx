/**
 * MindStone > Users (console #160), with the English strings a reader sees.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UserItem } from '../UsersView';
import MindStoneUsersView, { breakableEmail, breakEmailsIn } from '../UsersView';
import english from '~/locales/en/translation.json';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();
const mockDelete = jest.fn();
/** request.delete: the Teams link revoke (#491); an account delete is deleteWithOptions. */
const mockRequestDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    deleteWithOptions: (...args: unknown[]) => mockDelete(...args),
    delete: (...args: unknown[]) => mockRequestDelete(...args),
  },
}));

const mockLocalize = (key: string, values?: Record<string, string>) => {
  let text = (english as Record<string, string>)[key] ?? key;
  for (const [k, v] of Object.entries(values ?? {})) text = text.split(`{{${k}}}`).join(v);
  return text;
};
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: { id: 'me' } }),
}));

const person = (over: Partial<UserItem>): UserItem => ({
  id: 'x',
  name: 'Person',
  email: 'person@example.com',
  username: 'person',
  role: 'USER',
  status: 'active',
  mustChangePassword: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  lastLoginAt: null,
  ...over,
});

const ME = person({ id: 'me', name: 'Me Admin', email: 'me@example.com', role: 'ADMIN' });
const PAT = person({ id: 'pat', name: 'Pat', email: 'pat@example.com', mustChangePassword: true });

/** The Teams links the gateway lists (MindStone-Agent #491). */
let teamsLinks: { userId: string; linkedAt: string }[] = [];
function serve(users: UserItem[], enabledAdmins = 1, entries: unknown[] = []) {
  mockGet.mockImplementation(async (url: string) => {
    if (url === '/api/mindstone/admin/teams/links') return { ok: true, links: teamsLinks };
    return url.includes('/audit') ? { entries } : { users, total: users.length, enabledAdmins };
  });
}
const usersGets = () =>
  mockGet.mock.calls.filter(([url]) => String(url).startsWith('/api/mindstone-users')).length;

const row = (email: string) => screen.getByTestId(`ms-user-${email}`);
const button = (email: string, name: string) => within(row(email)).queryByRole('button', { name });

beforeEach(() => {
  jest.clearAllMocks();
  teamsLinks = [];
  serve([ME, PAT]);
});

describe('Teams links on the Users page (MindStone-Agent #491)', () => {
  it("shows a linked account's link and revokes it with one DELETE through the admin proxy", async () => {
    teamsLinks = [{ userId: 'pat', linkedAt: '2026-12-25T09:00:00.000Z' }];
    mockRequestDelete.mockResolvedValue({ ok: true, removed: true });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    expect(within(row('pat@example.com')).getByTestId('ms-user-teams-link')).toHaveTextContent(
      /^Linked to Teams/,
    );
    expect(within(row('me@example.com')).queryByTestId('ms-user-teams-link')).toBeNull();
    teamsLinks = [];
    fireEvent.click(within(row('pat@example.com')).getByTestId('ms-user-teams-revoke'));
    await waitFor(() =>
      expect(mockRequestDelete).toHaveBeenCalledWith('/api/mindstone/admin/teams/links/pat'),
    );
    expect(mockDelete).not.toHaveBeenCalled();
    expect(await screen.findByRole('status')).toHaveTextContent(
      "pat@example.com's Teams link is revoked.",
    );
    await waitFor(() =>
      expect(within(row('pat@example.com')).queryByTestId('ms-user-teams-link')).toBeNull(),
    );
  });

  it('shows no links when they cannot be read, and the page still works', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/api/mindstone/admin/teams/links') throw { response: { status: 404 } };
      return url.includes('/audit')
        ? { entries: [] }
        : { users: [ME, PAT], total: 2, enabledAdmins: 1 };
    });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    expect(screen.queryByTestId('ms-user-teams-link')).toBeNull();
  });
});

describe('MindStone > Users (console #160)', () => {
  it('says accounts are made by an Admin and lists each one with its role, status and sign-ins', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    expect(screen.getByTestId('ms-users-intro')).toHaveTextContent('there is no sign-up page');
    expect(row('pat@example.com')).toHaveTextContent(
      'User · Active · Changes password at next sign-in',
    );
    expect(row('pat@example.com')).toHaveTextContent('Never signed in');
    expect(screen.getByRole('heading', { name: 'Accounts (2)' })).toBeInTheDocument();
  });

  it('your own row has no Disable or Delete, and says why, even with another active Admin', async () => {
    const other = person({ id: 'other', email: 'other@example.com', role: 'ADMIN' });
    serve([ME, other, PAT], 2);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-me@example.com');
    expect(row('me@example.com')).toHaveTextContent('(you)');
    expect(button('me@example.com', 'Disable')).toBeNull();
    expect(button('me@example.com', 'Delete')).toBeNull();
    expect(row('me@example.com')).toHaveTextContent("You can't disable or delete it");
    expect(button('other@example.com', 'Disable')).not.toBeNull();
    expect(button('pat@example.com', 'Disable')).not.toBeNull();
  });

  it('the only active Admin has no Disable or Delete, as the server count says, even when a search hides the others', async () => {
    const solo = person({ id: 'solo', email: 'solo@example.com', role: 'ADMIN' });
    serve([ME, solo], 1);
    const first = render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-solo@example.com');
    expect(button('solo@example.com', 'Disable')).toBeNull();
    expect(row('solo@example.com')).toHaveTextContent('This is the only active Admin');
    first.unmount();
    serve([solo], 2);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-solo@example.com');
    expect(button('solo@example.com', 'Disable')).not.toBeNull();
  });

  it('creating with a temporary password sends no password and shows the one it gets back, once', async () => {
    mockPost.mockResolvedValue({
      user: person({ id: 'new', email: 'new@example.com', mustChangePassword: true }),
      temporaryPassword: 'Tmp-abc123XYZ_def4',
    });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New One' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.com' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'newone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByTestId('ms-users-temp-password');
    expect(mockPost).toHaveBeenCalledWith('/api/mindstone-users', {
      name: 'New One',
      email: 'new@example.com',
      username: 'newone',
      role: 'USER',
    });
    expect(screen.getByTestId('ms-users-temp-password')).toHaveTextContent('Tmp-abc123XYZ_def4');
    expect(screen.getByTestId('ms-users-temp-password')).toHaveTextContent("It's shown only now");
    expect(screen.getByRole('status')).toHaveTextContent('Created new@example.com.');
  });

  it('creating with a typed password sends it and shows nothing back', async () => {
    mockPost.mockResolvedValue({ user: person({ id: 'new', email: 'typed@example.com' }) });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Typed' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'typed@example.com' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'typed' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'ADMIN' } });
    fireEvent.click(screen.getByLabelText(/Type a password/));
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Typed-pass-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    expect(mockPost.mock.calls[0][1]).toMatchObject({ role: 'ADMIN', password: 'Typed-pass-123' });
    await screen.findByRole('status');
    expect(screen.queryByTestId('ms-users-temp-password')).toBeNull();
  });

  it('an account that signs in with single sign-on shows its provider and offers no Reset password', async () => {
    const sso = person({ id: 'sso', name: 'Sam', email: 'sam@example.com', provider: 'openid' });
    serve([ME, PAT, sso]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-sam@example.com');
    expect(row('sam@example.com')).toHaveTextContent('Signs in with openid');
    expect(screen.getByText(/Users chat with the agents\./)).toBeInTheDocument();
    expect(button('sam@example.com', 'Reset password')).toBeNull();
    expect(row('pat@example.com')).not.toHaveTextContent('Signs in with');
    expect(button('pat@example.com', 'Reset password')).not.toBeNull();
  });

  it('a refusal shows the server’s own words', async () => {
    mockPost.mockRejectedValue({
      response: { data: { error: 'Another account already uses that email.' } },
    });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Dup' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'pat@example.com' } });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'dup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Another account already uses that email.',
    );
  });

  it('delete waits for the account’s email typed out, then sends it as the confirmation', async () => {
    mockDelete.mockResolvedValue({ deleted: true });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    fireEvent.click(button('pat@example.com', 'Delete') as HTMLElement);
    expect(row('pat@example.com')).toHaveTextContent('conversations, agents, files, memories');
    expect(row('pat@example.com')).toHaveTextContent('shared links, schedules');
    expect(row('pat@example.com')).toHaveTextContent('disable the account instead');
    const go = within(row('pat@example.com')).getByRole('button', { name: 'Delete account' });
    expect(go).toBeDisabled();
    fireEvent.change(
      within(row('pat@example.com')).getByLabelText('Type pat@example.com to confirm'),
      {
        target: { value: 'PAT@example.com' },
      },
    );
    expect(go).toBeEnabled();
    fireEvent.click(go);
    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith('/api/mindstone-users/pat', {
        data: { confirm: 'PAT@example.com' },
      }),
    );
  });

  it('a delete that does not finish says why and reloads the list and Account changes', async () => {
    mockDelete.mockRejectedValue({
      response: {
        data: { error: "The delete didn't finish. If the account is still listed, try again." },
      },
    });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const auditReads = () =>
      mockGet.mock.calls.filter(([url]) => String(url).includes('/audit')).length;
    const before = auditReads();
    fireEvent.click(button('pat@example.com', 'Delete') as HTMLElement);
    fireEvent.change(
      within(row('pat@example.com')).getByLabelText('Type pat@example.com to confirm'),
      { target: { value: 'pat@example.com' } },
    );
    fireEvent.click(within(row('pat@example.com')).getByRole('button', { name: 'Delete account' }));
    expect(await screen.findByRole('status')).toHaveTextContent("The delete didn't finish.");
    await waitFor(() => expect(auditReads()).toBeGreaterThan(before));
  });

  it('a change says how it went as soon as the server answers, before the reload after it', async () => {
    mockDelete.mockResolvedValue({ deleted: true });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    mockGet.mockImplementation(() => new Promise(() => undefined));
    fireEvent.click(button('pat@example.com', 'Delete') as HTMLElement);
    fireEvent.change(
      within(row('pat@example.com')).getByLabelText('Type pat@example.com to confirm'),
      { target: { value: 'pat@example.com' } },
    );
    fireEvent.click(within(row('pat@example.com')).getByRole('button', { name: 'Delete account' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Deleted pat@example.com and everything the account owned.',
    );
  });

  it('a change that worked still says so when the reload after it fails', async () => {
    mockDelete.mockResolvedValue({ deleted: true });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    mockGet.mockRejectedValue({ response: { data: { error: 'Could not list the users.' } } });
    fireEvent.click(button('pat@example.com', 'Delete') as HTMLElement);
    fireEvent.change(
      within(row('pat@example.com')).getByLabelText('Type pat@example.com to confirm'),
      { target: { value: 'pat@example.com' } },
    );
    fireEvent.click(within(row('pat@example.com')).getByRole('button', { name: 'Delete account' }));
    // The list and the audit, then both again (the Teams links read, #491, is counted apart).
    await waitFor(() => expect(usersGets()).toBe(4));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Deleted pat@example.com and everything the account owned.',
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('Could not list the users.');
  });

  it('a refusal still reads as the server said it when the reload after it fails too', async () => {
    mockDelete.mockRejectedValue({
      response: {
        data: { error: "The delete didn't finish. If the account is still listed, try again." },
      },
    });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    mockGet.mockRejectedValue({ response: { data: { error: 'Could not list the users.' } } });
    fireEvent.click(button('pat@example.com', 'Delete') as HTMLElement);
    fireEvent.change(
      within(row('pat@example.com')).getByLabelText('Type pat@example.com to confirm'),
      { target: { value: 'pat@example.com' } },
    );
    fireEvent.click(within(row('pat@example.com')).getByRole('button', { name: 'Delete account' }));
    // The list and the audit, then both again (the Teams links read, #491, is counted apart).
    await waitFor(() => expect(usersGets()).toBe(4));
    expect(await screen.findByRole('status')).toHaveTextContent("The delete didn't finish.");
    expect(screen.getByRole('status')).not.toHaveTextContent('Could not list the users.');
  });

  it('a disabled account offers Stop running work, which is how a stop that was not confirmed is retried (#164)', async () => {
    const off = person({ id: 'off', name: 'Off', email: 'off@example.com', status: 'disabled' });
    serve([ME, PAT, off]);
    mockPost.mockResolvedValueOnce({});
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    expect(button('pat@example.com', 'Stop running work')).toBeNull();
    fireEvent.click(button('off@example.com', 'Stop running work') as HTMLElement);
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/api/mindstone-users/off/stop-work', {}),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Stopped what off@example.com had running.',
    );
  });

  it('disable asks first and says nothing they own is deleted; reset shows the new temporary password', async () => {
    mockPost.mockImplementation(async (url: string) =>
      url.endsWith('/reset-password') ? { temporaryPassword: 'Reset-pass-XYZ_123' } : {},
    );
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    fireEvent.click(button('pat@example.com', 'Disable') as HTMLElement);
    expect(row('pat@example.com')).toHaveTextContent('Nothing they own is deleted.');
    fireEvent.click(
      within(row('pat@example.com')).getByRole('button', { name: 'Disable account' }),
    );
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/api/mindstone-users/pat/disable', {}),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Disabled pat@example.com');
    await waitFor(() => expect(button('pat@example.com', 'Reset password')).not.toBeNull());
    fireEvent.click(button('pat@example.com', 'Reset password') as HTMLElement);
    fireEvent.click(within(row('pat@example.com')).getByRole('button', { name: 'Reset password' }));
    expect(await screen.findByTestId('ms-users-temp-password')).toHaveTextContent(
      'Reset-pass-XYZ_123',
    );
  });

  it('lists account changes in words', async () => {
    serve([ME, PAT], 1, [
      {
        id: 'a1',
        action: 'user.disabled',
        at: '2026-12-08T10:00:00.000Z',
        actor: 'me@example.com',
        target: 'pat@example.com',
      },
    ]);
    render(<MindStoneUsersView />);
    expect(await screen.findByTestId('ms-users-audit')).toHaveTextContent(
      'me@example.com disabled pat@example.com',
    );
  });

  it('a custom role is shown as it is, and editing a name sends only the name', async () => {
    const help = person({ id: 'help', email: 'help@example.com', role: 'HELPDESK' });
    serve([ME, help], 1);
    mockPatch.mockResolvedValue({ user: { ...help, name: 'Renamed' } });
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-help@example.com');
    expect(row('help@example.com')).toHaveTextContent('HELPDESK · Active');
    fireEvent.click(button('help@example.com', 'Edit') as HTMLElement);
    expect(within(row('help@example.com')).getByLabelText('Role')).toHaveValue('HELPDESK');
    fireEvent.change(within(row('help@example.com')).getByLabelText('Name', { exact: true }), {
      target: { value: 'Renamed' },
    });
    fireEvent.click(within(row('help@example.com')).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith('/api/mindstone-users/help', { name: 'Renamed' }),
    );
  });

  it('a delete reads as started, then as finished or not, never as done when it failed', async () => {
    const entry = (id: string, target: string, outcome: string, at: string) => ({
      id,
      action: 'user.deleted',
      outcome,
      at,
      actor: 'me@example.com',
      target,
    });
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/audit')) {
        // Newest first, as the server writes them: each delete is a pending entry, then its outcome.
        return {
          entries: [
            entry('p2', 'pat@example.com', 'failure', '2026-12-08T11:00:01.000Z'),
            entry('p1', 'pat@example.com', 'pending', '2026-12-08T11:00:00.000Z'),
            entry('s2', 'sam@example.com', 'success', '2026-12-08T10:00:01.000Z'),
            entry('s1', 'sam@example.com', 'pending', '2026-12-08T10:00:00.000Z'),
          ],
          nextCursor: null,
        };
      }
      return { users: [ME, PAT], total: 2, enabledAdmins: 1 };
    });
    render(<MindStoneUsersView />);
    const audit = await screen.findByTestId('ms-users-audit');
    await waitFor(() => expect(audit).toHaveTextContent('sam@example.com'));
    const lines = within(audit)
      .getAllByRole('listitem')
      .map((item) => (item.textContent ?? '').replace(/^.*?(me@example\.com)/, '$1'));
    expect(lines).toEqual([
      "me@example.com tried to delete pat@example.com, and it didn't finish",
      'me@example.com started deleting pat@example.com',
      'me@example.com deleted sam@example.com',
      'me@example.com started deleting sam@example.com',
    ]);
  });

  it('older account changes load on request', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('cursor=7')) {
        return {
          entries: [
            {
              id: 'old',
              action: 'user.created',
              at: '2026-12-01T10:00:00.000Z',
              actor: 'me@example.com',
              target: 'pat@example.com',
            },
          ],
          nextCursor: null,
        };
      }
      if (url.includes('/audit')) {
        return {
          entries: [
            {
              id: 'new',
              action: 'user.disabled',
              at: '2026-12-08T10:00:00.000Z',
              actor: 'me@example.com',
              target: 'pat@example.com',
            },
          ],
          nextCursor: 7,
        };
      }
      return { users: [ME, PAT], total: 2, enabledAdmins: 1 };
    });
    render(<MindStoneUsersView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show older changes' }));
    await waitFor(() =>
      expect(screen.getByTestId('ms-users-audit')).toHaveTextContent(
        'me@example.com created pat@example.com',
      ),
    );
    expect(screen.getByTestId('ms-users-audit')).toHaveTextContent(
      'me@example.com disabled pat@example.com',
    );
    expect(screen.queryByRole('button', { name: 'Show older changes' })).toBeNull();
  });
});

describe('MindStone > Users at phone width (console #169)', () => {
  const LONG = person({
    id: 'long',
    name: 'Long Name',
    email: 'byhand.g8u3.person@corp.example.com',
    username: 'byhandg8u377',
    lastLoginAt: '2026-12-09T15:00:00.000Z',
  });

  it('lets an email wrap only after its @ (#178): never before a dot, never at a hyphen', () => {
    const { container } = render(<>{breakableEmail('byhand.g8u3@corp-it.example.com')}</>);
    // Two boxes: the part up to "@" and the domain, with the only break point between them.
    const pieces = [...container.querySelectorAll('span')];
    expect(pieces.map((p) => p.textContent)).toEqual(['byhand.g8u3@', 'corp-it.example.com']);
    for (const piece of pieces) expect(piece).toHaveClass('inline-block', 'max-w-full');
    expect(container.querySelectorAll('wbr')).toHaveLength(1);
    expect(container.innerHTML.replace(/<span[^>]*>|<\/span>/g, '')).toBe(
      'byhand.g8u3@<wbr>corp-it.example.com',
    );
    expect(container.textContent).toBe('byhand.g8u3@corp-it.example.com');
  });

  it('keeps a username whole: one unbreakable piece, cut with an ellipsis, the full value in its tooltip', async () => {
    serve([ME, LONG]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-byhand.g8u3.person@corp.example.com');
    const name = within(row('byhand.g8u3.person@corp.example.com')).getByTestId('ms-user-username');
    expect(name).toHaveTextContent('byhandg8u377');
    expect(name).toHaveAttribute('title', 'byhandg8u377');
    expect(name).toHaveClass('min-w-0', 'truncate');
    // A flex item, so the ellipsis applies; the label beside it never shrinks.
    expect(name.parentElement).toHaveClass('inline-flex', 'max-w-full');
    expect(name.querySelector('wbr')).toBeNull();
    expect(name.className).not.toMatch(/break-all/);
  });

  it('keeps each date fact on one line', async () => {
    serve([ME, LONG]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-byhand.g8u3.person@corp.example.com');
    const facts = [
      ...row('byhand.g8u3.person@corp.example.com').querySelectorAll('span.whitespace-nowrap'),
    ];
    expect(facts.map((f) => f.textContent)).toEqual([
      expect.stringMatching(/^Created \S/),
      expect.stringMatching(/^Last signed in \S/),
    ]);
  });

  it('lays the actions out two to a row at phone width, as a group', async () => {
    serve([ME, LONG]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-byhand.g8u3.person@corp.example.com');
    const actions = within(row('byhand.g8u3.person@corp.example.com')).getByTestId(
      'ms-user-actions',
    );
    expect(actions).toHaveClass('grid', 'grid-cols-2', 'sm:flex');
    expect(within(actions).getAllByRole('button')).toHaveLength(4);
    // #178: every action is one cell (Edit never spans both), and Delete, last, has its own row.
    expect(actions.className).not.toMatch(/col-span-2/);
    expect(within(actions).getAllByRole('button').at(-1)).toHaveTextContent('Delete');
    expect(within(actions).getAllByRole('button').at(-1)).toHaveClass('col-span-2', 'mt-2');
  });
});

describe('MindStone > Users first-run polish (#178)', () => {
  const OFF = person({
    id: 'off',
    name: 'Off Person',
    email: 'off@example.com',
    status: 'disabled',
    createdAt: '2026-12-01T10:04:37.000Z',
    lastLoginAt: '2026-12-09T14:22:51.000Z',
  });
  const ADMIN2 = person({ id: 'a2', name: 'Second Admin', email: 'a2@example.com', role: 'ADMIN' });

  const disablePat = async () => {
    mockPost.mockResolvedValue({});
    fireEvent.click(button('pat@example.com', 'Disable')!);
    fireEvent.click(button('pat@example.com', 'Disable account')!);
    return screen.findByTestId('ms-users-banner');
  };

  it('shows the result of a change as a banner: icon, success colours, status role, dismiss', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const banner = await disablePat();
    expect(banner).toHaveTextContent('Disabled pat@example.com and signed them out everywhere.');
    expect(banner).toHaveAttribute('data-tone', 'success');
    expect(banner).toHaveClass('border-status-success-border', 'bg-status-success-subtle');
    expect(banner.querySelector('svg')).toHaveClass('text-status-success');
    expect(banner.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    // Screen readers hear the words from the page's one status region, which stays mounted; the banner and
    // its Dismiss button are outside it, so "Dismiss, button" isn't read out with every result.
    const region = screen.getByRole('status');
    expect(region).toHaveTextContent('Disabled pat@example.com and signed them out everywhere.');
    expect(region).not.toContainElement(banner);
    expect(region).toHaveClass('sr-only');
    expect(within(region).queryByRole('button')).toBeNull();
    // The same text size as the intro, not larger.
    expect(banner).toHaveClass('text-sm');
  });

  it('Dismiss removes it and moves focus to the accounts list, not the top of the page', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    await disablePat();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('ms-users-banner')).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByRole('heading', { name: 'Accounts (2)' })).toHaveFocus();
  });

  it('an error stays until dismissed: no timer hides it, and opening a form leaves it', async () => {
    jest.useFakeTimers();
    try {
      render(<MindStoneUsersView />);
      await screen.findByTestId('ms-user-pat@example.com');
      mockPost.mockRejectedValue({ response: { data: { error: 'The server said no.' } } });
      fireEvent.click(button('pat@example.com', 'Disable')!);
      fireEvent.click(button('pat@example.com', 'Disable account')!);
      const banner = await screen.findByTestId('ms-users-banner');
      expect(banner).toHaveAttribute('data-tone', 'error');
      expect(banner).toHaveClass('border-status-error-border', 'bg-status-error-subtle');
      expect(banner.querySelector('svg')).toHaveClass('text-status-error');
      jest.advanceTimersByTime(10 * 60_000);
      expect(screen.getByTestId('ms-users-banner')).toHaveTextContent('The server said no.');
      // Opening another form is not a result: the error stays.
      const add = screen.getByRole('button', { name: 'Add a user' });
      await waitFor(() => expect(add).toBeEnabled());
      fireEvent.click(add);
      expect(screen.getByRole('heading', { name: 'Add a user' })).toBeInTheDocument();
      expect(screen.getByTestId('ms-users-banner')).toHaveTextContent('The server said no.');
    } finally {
      jest.useRealTimers();
    }
  });

  it("a new action's result replaces the old banner", async () => {
    serve([ME, PAT, OFF]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    await disablePat();
    mockPost.mockResolvedValue({});
    fireEvent.click(button('off@example.com', 'Enable')!);
    await waitFor(() =>
      expect(screen.getByTestId('ms-users-banner')).toHaveTextContent('Enabled off@example.com.'),
    );
    expect(screen.getAllByTestId('ms-users-banner')).toHaveLength(1);
    expect(screen.getByTestId('ms-users-banner')).not.toHaveTextContent('Disabled pat');
  });

  it('Delete has the destructive style and is set apart; the others keep the outline style', async () => {
    serve([ME, PAT, OFF]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    for (const email of ['pat@example.com', 'off@example.com']) {
      const del = button(email, 'Delete')!;
      expect(del).toHaveClass('text-text-destructive', 'border-border-destructive');
      expect(del).not.toHaveClass('border-accent-primary');
      // Its own row at phone width, a wider gap above it.
      expect(del).toHaveClass('col-span-2', 'mt-2', 'sm:ml-auto');
      expect(button(email, 'Edit')).toHaveClass('border-accent-primary');
    }
  });

  it('for a disabled account, Enable is the primary button', async () => {
    serve([ME, PAT, OFF]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    expect(button('off@example.com', 'Enable')).toHaveClass('bg-surface-submit', 'text-white');
    expect(button('off@example.com', 'Stop running work')).toHaveClass('border-accent-primary');
    expect(button('off@example.com', 'Stop running work')).not.toHaveClass('bg-surface-submit');
  });

  it('keeps the last result on screen while the next change runs, until its result replaces it', async () => {
    serve([ME, PAT, OFF]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    await disablePat();
    let answer!: (value: unknown) => void;
    mockPost.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    fireEvent.click(button('off@example.com', 'Enable')!);
    // In flight: the old banner stays; the live region is emptied so the next words are read out.
    expect(screen.getByTestId('ms-users-banner')).toHaveTextContent('Disabled pat@example.com');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    answer({});
    await waitFor(() =>
      expect(screen.getByTestId('ms-users-banner')).toHaveTextContent('Enabled off@example.com.'),
    );
    expect(screen.getByRole('status')).toHaveTextContent('Enabled off@example.com.');
  });

  it('the accounts heading shows a focus ring when Dismiss moves focus to it', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const heading = screen.getByRole('heading', { name: 'Accounts (2)' });
    expect(heading).toHaveAttribute('tabindex', '-1');
    expect(heading).toHaveClass('focus:ring-2', 'focus:ring-ring-primary');
  });

  it('addresses in the banner, the audit list and the rows break only after "@"', async () => {
    const LONG = person({
      id: 'long',
      email: 'sam.rivera.longer-address@finance-department.example.com',
    });
    serve([ME, LONG], 1, [
      {
        id: 'e1',
        action: 'user.disabled',
        at: '2026-12-09T14:30:12.000Z',
        actor: 'me@example.com',
        target: LONG.email,
      },
    ]);
    render(<MindStoneUsersView />);
    await screen.findByTestId(`ms-user-${LONG.email}`);
    mockPost.mockResolvedValue({});
    fireEvent.click(button(LONG.email, 'Disable')!);
    fireEvent.click(button(LONG.email, 'Disable account')!);
    const banner = await screen.findByTestId('ms-users-banner');
    const entry = within(screen.getByTestId('ms-users-audit')).getAllByRole('listitem')[0];
    for (const where of [banner, entry, row(LONG.email)]) {
      const pieces = [...where.querySelectorAll('span.inline-block.max-w-full')].map(
        (p) => p.textContent,
      );
      // The domain is one piece: no line starts with a dot, and its hyphen is never a break.
      expect(pieces).toEqual(
        expect.arrayContaining(['sam.rivera.longer-address@', 'finance-department.example.com']),
      );
    }
    expect(banner).toHaveTextContent(`Disabled ${LONG.email} and signed them out everywhere.`);
    // In running text the whole address is one inline box too: it moves to the next line whole when it fits
    // there, and breaks after its "@" only when it is longer than the line.
    for (const where of [banner, entry]) {
      const whole = [...where.querySelectorAll('span.inline-block.max-w-full')].map(
        (p) => p.textContent,
      );
      expect(whole).toContain(LONG.email);
    }
  });

  it('keeps the punctuation after an address in its box, so it never starts a line', () => {
    const { container } = render(
      <p>
        {breakEmailsIn('Saved sam.rivera@finance.example.com. Then x@y.io, done (ask a@b.co)')}
      </p>,
    );
    expect([...container.querySelectorAll('p > span')].map((s) => s.textContent)).toEqual([
      'sam.rivera@finance.example.com.',
      'x@y.io,',
      'a@b.co)',
    ]);
    // The text around them is unchanged.
    expect(container.textContent).toBe(
      'Saved sam.rivera@finance.example.com. Then x@y.io, done (ask a@b.co)',
    );
  });

  it('above phone width the actions are one row in a column of one width, Edit first and Delete last', async () => {
    serve([ME, PAT, OFF]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    for (const email of ['me@example.com', 'pat@example.com', 'off@example.com']) {
      const actions = within(row(email)).getByTestId('ms-user-actions');
      // Beside the details only once the list (an inline-size container) is 50rem wide; stacked below that.
      // 31rem holds the longest set (Edit, Reset password, Enable, Stop running work, Delete) on one line, so
      // no account's actions wrap and Delete keeps one place: the end of the row (measured in the PR's renders).
      expect(actions).toHaveClass(
        '[@container(min-width:50rem)]:w-[31rem]',
        '[@container(min-width:50rem)]:shrink-0',
        'sm:justify-start',
      );
      expect(actions.className).not.toMatch(/justify-end|max-w-|sm:w-|w-\[22rem\]/);
      const buttons = within(actions).getAllByRole('button');
      expect(buttons[0]).toHaveTextContent('Edit');
      if (email !== 'me@example.com') {
        expect(buttons.at(-1)).toHaveTextContent('Delete');
        expect(buttons.at(-1)).toHaveClass('sm:ml-auto');
      }
    }
    // The longest set, on the disabled account: five actions, Delete last.
    expect(
      within(within(row('off@example.com')).getByTestId('ms-user-actions'))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Edit', 'Reset password', 'Enable', 'Stop running work', 'Delete']);
  });

  it("a form's two buttons are half-row cells at phone width, like the row actions", async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    const create = screen.getByRole('button', { name: 'Create' });
    expect(create.parentElement).toHaveClass('grid', 'grid-cols-2', 'gap-2', 'sm:flex');
    expect(create.parentElement).toContainElement(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(button('pat@example.com', 'Edit')!);
    expect(screen.getByRole('button', { name: 'Save' }).parentElement).toHaveClass(
      'grid',
      'grid-cols-2',
      'sm:flex',
    );
  });

  it('the intro and the descriptions leave no word alone on a last line', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    expect(screen.getByTestId('ms-users-intro')).toHaveClass('text-pretty');
    expect(screen.getByText(/This is your account/)).toHaveClass('text-pretty');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    expect(screen.getByText(/Make a temporary password/)).toHaveClass('text-pretty');
    expect(screen.getByText(/Type a password to give them/)).toHaveClass('text-pretty');
  });

  it('the status line leaves no word alone on its last line', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const line = within(row('pat@example.com')).getByText(/Changes password at next sign-in/);
    expect(line).toHaveClass('text-balance');
  });

  it('a lone last action fills its row at phone width; Edit never spans', async () => {
    serve([ME, PAT, OFF]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    // Edit, Reset password, Disable: three before Delete, so Disable spans the row.
    expect(button('pat@example.com', 'Disable')).toHaveClass('col-span-2', 'sm:col-span-1');
    expect(button('pat@example.com', 'Edit')!.className).not.toMatch(/col-span/);
    // Edit, Reset password, Enable, Stop running work: an even four, nothing spans.
    expect(button('off@example.com', 'Stop running work')!.className).not.toMatch(/col-span/);
  });

  it('inputs have a 3:1 border and the radios are the themed ones', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    expect(screen.getByRole('searchbox')).toHaveClass('border-border-heavy');
    expect(screen.getByRole('searchbox')).not.toHaveClass('border-border-medium');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    for (const label of ['Name', 'Email', 'Username', 'Role'])
      expect(screen.getByLabelText(label, { exact: true })).toHaveClass('border-border-heavy');
    for (const r of screen.getAllByRole('radio'))
      expect(r).toHaveClass(
        'appearance-none',
        'checked:bg-text-primary',
        'border-border-heavy',
        // The focus ring's gap is the card's surface, not white (no halo in dark mode).
        'focus-visible:ring-offset-surface-primary',
      );
  });

  it('every button is at least 44 px tall at phone width', async () => {
    serve([ME, PAT, OFF, ADMIN2], 2);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    const buttons = [
      screen.getByRole('button', { name: 'Add a user' }),
      ...within(screen.getByTestId('ms-users-list')).getAllByRole('button'),
    ];
    expect(buttons.length).toBeGreaterThan(10);
    for (const b of buttons) expect(b).toHaveClass('min-h-11', 'sm:min-h-0');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    for (const name of ['Create', 'Cancel'])
      expect(screen.getByRole('button', { name })).toHaveClass('min-h-11');
    // The form's fields too: 44 px at phone width and one height (36 px) above it, the search field's.
    for (const label of ['Name', 'Email', 'Username', 'Role'])
      expect(screen.getByLabelText(label, { exact: true })).toHaveClass('h-11', 'sm:h-9');
    expect(screen.getByRole('searchbox')).toHaveClass('h-11', 'sm:h-9');
  });

  it('Edit has the same width in every row: one grid cell, whatever the number of actions', async () => {
    serve([ME, PAT, OFF, ADMIN2], 2);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    const counts = ['me@example.com', 'pat@example.com', 'off@example.com', 'a2@example.com'].map(
      (email) => {
        const actions = within(row(email)).getByTestId('ms-user-actions');
        expect(actions).toHaveClass('grid', 'grid-cols-2');
        expect(actions.className).not.toMatch(/col-span/);
        const edit = button(email, 'Edit')!;
        expect(edit.className).not.toMatch(/col-span/);
        return within(actions).getAllByRole('button').length;
      },
    );
    // An Admin's own row (2), a disabled account (5) and the rest: Edit is the same in each.
    expect(counts).toEqual([2, 4, 5, 4]);
    const classes = new Set(
      ['me@example.com', 'pat@example.com', 'off@example.com', 'a2@example.com'].map(
        (email) => button(email, 'Edit')!.className,
      ),
    );
    expect(classes.size).toBe(1);
  });

  it('the details column shrinks and wraps, keeping a gap from the actions', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const details = within(row('pat@example.com')).getByTestId('ms-user-details');
    expect(details).toHaveClass('min-w-0', '[@container(min-width:50rem)]:flex-1');
    expect(details.parentElement).toHaveClass(
      '[@container(min-width:50rem)]:flex-row',
      '[@container(min-width:50rem)]:gap-6',
    );
    expect(details.parentElement?.className).not.toMatch(/sm:flex-row/);
    // The list is the container the rows measure.
    expect(screen.getByTestId('ms-users-list')).toHaveClass('[container-type:inline-size]');
    expect(details.parentElement?.className).not.toMatch(/flex-wrap/);
  });

  it('puts each fact on its own line at every width, so no separator hangs beside the actions', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const details = within(row('pat@example.com')).getByTestId('ms-user-details');
    const username = within(details).getByTestId('ms-user-username');
    const emailLine = username.closest('p')!;
    const dateLine = details.querySelector('span.whitespace-nowrap')!.parentElement!;
    for (const line of [emailLine, dateLine]) {
      expect(line).toHaveClass('flex', 'flex-col');
      expect(line.className).not.toMatch(/sm:block/);
      expect(line.textContent).not.toContain('·');
    }
  });

  it('labels the username line', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const name = within(row('pat@example.com')).getByTestId('ms-user-username');
    expect(name.previousElementSibling).toHaveTextContent('Username:');
    expect(name).toHaveTextContent(/^person$/);
  });

  it('shows times without seconds, with the exact time (seconds and zone) in a tooltip', async () => {
    serve([ME, OFF], 1, [
      {
        id: 'e1',
        action: 'user.disabled',
        at: '2026-12-09T14:30:12.000Z',
        actor: 'me@example.com',
        target: 'off@example.com',
      },
    ]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-off@example.com');
    const seconds = /\d:\d\d:\d\d/;
    const [created, last] = [
      ...row('off@example.com').querySelectorAll('span.whitespace-nowrap'),
    ] as HTMLElement[];
    expect(created.textContent).toMatch(/^Created \S/);
    expect(created.textContent).not.toMatch(seconds);
    expect(last.textContent).not.toMatch(seconds);
    expect(created.title).toMatch(seconds);
    expect(last.title).toMatch(seconds);
    const time = screen.getByTestId('ms-users-audit').querySelector('time')!;
    expect(time).toHaveAttribute('dateTime', '2026-12-09T14:30:12.000Z');
    expect(time.textContent).not.toMatch(seconds);
    expect(time.title).toMatch(seconds);
    // The zone is in the tooltip: it ends with a zone name (UTC, GMT+1, CET...).
    expect(time.title).toMatch(/(UTC|GMT|[A-Z]{2,5})[+-]?\d*$/);
  });

  it('the accounts heading ends level with the search field, at the same height', async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    const heading = screen.getByRole('heading', { name: 'Accounts (2)' });
    expect(heading).toHaveClass('sm:flex', 'sm:h-9', 'sm:items-center');
    expect(heading.parentElement).toHaveClass('sm:items-end');
    expect(screen.getByRole('searchbox')).toHaveClass('sm:h-9');
  });

  it("centres the Add a user form's password radios on their label's first line", async () => {
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-pat@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    for (const radio of radios)
      expect(radio.parentElement).toHaveClass('flex', 'h-5', 'items-center');
  });
});
