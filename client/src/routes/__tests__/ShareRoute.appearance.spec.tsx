import { render, screen } from '@testing-library/react';
import ShareRoute from '../ShareRoute';

jest.mock('~/hooks/AuthContext', () => ({
  AuthContextProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('~/components/Share/ShareView', () => () => <div data-testid="share-view" />);
jest.mock('~/components/MindStone/appearance/AppearanceServerSync', () => () => (
  <div data-testid="appearance-sync" />
));

/** The shared-chat page offers Theme and Mode, so a signed-in person's change there must be saved. */
describe('ShareRoute (console #154)', () => {
  it('mounts the appearance sync beside the shared chat, inside its auth context', () => {
    render(<ShareRoute />);
    expect(screen.getByTestId('share-view')).toBeInTheDocument();
    expect(screen.getByTestId('appearance-sync')).toBeInTheDocument();
  });
});
