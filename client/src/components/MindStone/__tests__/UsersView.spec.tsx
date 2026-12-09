/**
 * MindStone > Users (console #160), with the English strings a reader sees.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UserItem } from '../UsersView';
import MindStoneUsersView, { breakableEmail } from '../UsersView';
import english from '~/locales/en/translation.json';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    deleteWithOptions: (...args: unknown[]) => mockDelete(...args),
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

function serve(users: UserItem[], enabledAdmins = 1, entries: unknown[] = []) {
  mockGet.mockImplementation(async (url: string) =>
    url.includes('/audit') ? { entries } : { users, total: users.length, enabledAdmins },
  );
}

const row = (email: string) => screen.getByTestId(`ms-user-${email}`);
const button = (email: string, name: string) => within(row(email)).queryByRole('button', { name });

beforeEach(() => {
  jest.clearAllMocks();
  serve([ME, PAT]);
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
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(4));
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
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(4));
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

  it('lets an email wrap only after its @ or before a dot', () => {
    const { container } = render(<>{breakableEmail('byhand.g8u3@corp.example.com')}</>);
    expect(container.innerHTML).toBe('byhand<wbr>.g8u3@<wbr>corp<wbr>.example<wbr>.com');
    expect(container.textContent).toBe('byhand.g8u3@corp.example.com');
  });

  it('keeps a username whole: one unbreakable piece, cut with an ellipsis, the full value in its tooltip', async () => {
    serve([ME, LONG]);
    render(<MindStoneUsersView />);
    await screen.findByTestId('ms-user-byhand.g8u3.person@corp.example.com');
    const name = within(row('byhand.g8u3.person@corp.example.com')).getByTestId('ms-user-username');
    expect(name).toHaveTextContent('byhandg8u377');
    expect(name).toHaveAttribute('title', 'byhandg8u377');
    expect(name).toHaveClass('inline-block', 'truncate');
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
    // With an odd number of actions the first spans both columns, so Delete, last, is never alone.
    expect(actions).toHaveClass('[&>:first-child:nth-last-child(odd)]:col-span-2');
    expect(within(actions).getAllByRole('button').at(-1)).toHaveTextContent('Delete');
  });
});
