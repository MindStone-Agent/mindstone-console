/** The screen a temporary password lands on (console #160). */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ChangePasswordScreen from '../ChangePasswordScreen';
import english from '~/locales/en/translation.json';

const mockPost = jest.fn();
jest.mock('librechat-data-provider', () => ({
  request: { post: (...args: unknown[]) => mockPost(...args) },
}));
const mockLogout = jest.fn();
const mockLocalize = (key: string, values?: Record<string, string>) => {
  let text = (english as Record<string, string>)[key] ?? key;
  for (const [k, v] of Object.entries(values ?? {})) text = text.split(`{{${k}}}`).join(v);
  return text;
};
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
  useAuthContext: () => ({ user: { email: 'pat@example.com' }, logout: mockLogout }),
}));

const mockOpenApp = jest.fn();
jest.mock('../openApp', () => ({ __esModule: true, default: () => mockOpenApp() }));
beforeEach(() => jest.clearAllMocks());

const fill = (current: string, next: string, again: string) => {
  fireEvent.change(screen.getByLabelText('Temporary password'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
  fireEvent.change(screen.getByLabelText('New password again'), { target: { value: again } });
  fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
};

describe('ChangePasswordScreen (console #160)', () => {
  it('says why it is here, saves the new password and opens the app', async () => {
    mockPost.mockResolvedValue({ token: 't', mustChangePassword: false });
    render(<ChangePasswordScreen />);
    expect(screen.getByTestId('ms-change-password')).toHaveTextContent(
      'Your Admin gave pat@example.com a temporary password. Choose your own to continue.',
    );
    fill('Temp-1234567', 'Mine-7654321', 'Mine-7654321');
    await waitFor(() => expect(mockOpenApp).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledWith('/api/user/password', {
      currentPassword: 'Temp-1234567',
      newPassword: 'Mine-7654321',
    });
  });

  it('two different new passwords are caught before anything is sent', () => {
    render(<ChangePasswordScreen />);
    fill('Temp-1234567', 'Mine-7654321', 'Mine-0000000');
    expect(screen.getByRole('alert')).toHaveTextContent("The two new passwords don't match.");
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('a refusal shows the server’s words and stays on the screen', async () => {
    mockPost.mockRejectedValue({
      response: { data: { message: 'Your current password is not correct.' } },
    });
    render(<ChangePasswordScreen />);
    fill('wrong-123456', 'Mine-7654321', 'Mine-7654321');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your current password is not correct.',
    );
    expect(mockOpenApp).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save password' })).toBeEnabled();
  });

  it('can sign out instead', () => {
    render(<ChangePasswordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(mockLogout).toHaveBeenCalledWith('/login?redirect=false');
  });
});
