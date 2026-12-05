import { render, screen } from '@testing-library/react';
import MindStoneMobileHeader from '../MobileHeader';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/components/Chat/Menus', () => ({
  OpenSidebar: ({ testId }: { testId?: string }) => <button type="button" data-testid={testId} />,
  NewChat: () => <a href="/c/new" data-testid="header-new-chat-button" aria-label="new chat" />,
}));

describe('MindStone pages on a phone (punch list #7)', () => {
  it('has the sidebar toggle and a new chat, like the chat header, and only below md', () => {
    render(<MindStoneMobileHeader />);
    const header = screen.getByTestId('mindstone-mobile-header');
    expect(header).toHaveClass('md:hidden');
    expect(screen.getByTestId('mindstone-open-sidebar-button')).toBeInTheDocument();
    expect(screen.getByTestId('header-new-chat-button')).toHaveAttribute('href', '/c/new');
    expect(header).toHaveTextContent('com_mindstone_nav');
  });
});
