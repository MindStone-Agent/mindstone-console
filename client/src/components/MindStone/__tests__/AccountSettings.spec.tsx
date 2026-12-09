import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AccountDetails, AccountPassword } from '../AccountSettings';
import english from '~/locales/en/translation.json';

const mockPost = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: { post: (...args: unknown[]) => mockPost(...args) },
}));
const mockOpenApp = jest.fn();
jest.mock('../openApp', () => ({ __esModule: true, default: () => mockOpenApp() }));
const mockUser = {
  name: 'Pat Example',
  email: 'pat@example.com',
  username: 'pat',
  provider: 'local',
};
const mockLocalize = (key: string) => (english as Record<string, string>)[key] ?? key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: mockUser }),
}));

beforeEach(() => jest.clearAllMocks());

describe('Settings > Account (console #169)', () => {
  it('shows who you are signed in as, and who changes it', () => {
    render(<AccountDetails />);
    const details = screen.getByTestId('ms-account-details');
    expect(details).toHaveTextContent('NamePat Example');
    expect(details).toHaveTextContent('Emailpat@example.com');
    expect(details).toHaveTextContent('Usernamepat');
    expect(details).toHaveTextContent('An Admin changes these on MindStone > Users.');
  });

  it('opens the password form on Change password, asking for the current password', () => {
    render(<AccountPassword />);
    expect(screen.queryByTestId('ms-account-password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    const form = screen.getByTestId('ms-account-password');
    expect(form).toHaveTextContent(
      'each is signed out when its sign-in token expires, 15 minutes by default',
    );
    expect(screen.getByLabelText('Current password')).toHaveAttribute('type', 'password');
    expect(screen.queryByLabelText('Temporary password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('ms-account-password')).toBeNull();
  });

  it('sends the current and new password, then reloads the app', async () => {
    mockPost.mockResolvedValue({ token: 't', mustChangePassword: false });
    render(<AccountPassword />);
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'old-pass-1' },
    });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-pass-22' } });
    fireEvent.change(screen.getByLabelText('New password again'), {
      target: { value: 'new-pass-22' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    await waitFor(() => expect(mockOpenApp).toHaveBeenCalled());
    expect(mockPost).toHaveBeenCalledWith('/api/user/password', {
      currentPassword: 'old-pass-1',
      newPassword: 'new-pass-22',
    });
  });

  it("refuses two new passwords that don't match, without sending, and shows the server's reason", async () => {
    render(<AccountPassword />);
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'old-pass-1' },
    });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-pass-22' } });
    fireEvent.change(screen.getByLabelText('New password again'), { target: { value: 'other' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "The two new passwords don't match.",
    );
    expect(mockPost).not.toHaveBeenCalled();

    mockPost.mockRejectedValue({
      response: { data: { message: 'Your current password is not correct.' } },
    });
    fireEvent.change(screen.getByLabelText('New password again'), {
      target: { value: 'new-pass-22' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Your current password is not correct.'),
    );
    expect(mockOpenApp).not.toHaveBeenCalled();
  });
});
