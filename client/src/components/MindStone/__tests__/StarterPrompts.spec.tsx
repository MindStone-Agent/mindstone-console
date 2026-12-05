import { act, fireEvent, render, screen, within } from '@testing-library/react';
import MindStoneStarterPrompts from '../StarterPrompts';

let mockRole: string | undefined;
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: mockRole ? { id: 'u1', role: mockRole } : undefined }),
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
let mockOwnStarters: string[] = [];
jest.mock('~/components/Chat/Input/ConversationStarters', () => ({
  useConversationStarterList: () => mockOwnStarters,
}));
const mockSetValue = jest.fn();
const mockSubmit = jest.fn();
jest.mock('~/Providers', () => ({
  useChatFormContext: () => ({ setValue: mockSetValue, handleSubmit: mockSubmit }),
}));

describe('welcome-screen starter prompts (punch list #18)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOwnStarters = [];
  });

  it('offers an admin four starters, web search included', () => {
    mockRole = 'ADMIN';
    render(<MindStoneStarterPrompts />);
    const group = screen.getByRole('group', { name: 'com_mindstone_starters' });
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      'com_mindstone_starter_memory_label',
      'com_mindstone_starter_notes_label',
      'com_mindstone_starter_email_label',
      'com_mindstone_starter_search_label',
    ]);
  });

  it('leaves web search out for a regular user, whose chats have no web tool', () => {
    mockRole = 'USER';
    render(<MindStoneStarterPrompts />);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.queryByText('com_mindstone_starter_search_label')).toBeNull();
  });

  it('fills the composer with the prompt and sends nothing', () => {
    mockRole = 'USER';
    const textarea = document.createElement('textarea');
    textarea.id = 'prompt-textarea';
    document.body.appendChild(textarea);
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    render(<MindStoneStarterPrompts />);
    act(() => {
      fireEvent.click(screen.getByText('com_mindstone_starter_notes_label'));
    });
    expect(mockSetValue).toHaveBeenCalledWith('text', 'com_mindstone_starter_notes', {
      shouldDirty: true,
    });
    expect(document.activeElement).toBe(textarea);
    expect(mockSubmit).not.toHaveBeenCalled();
    textarea.remove();
  });

  it('shows nothing before the user is known', () => {
    mockRole = undefined;
    const { container } = render(<MindStoneStarterPrompts />);
    expect(container).toBeEmptyDOMElement();
  });

  it("gives way to the model spec's own starters, so there is one set", () => {
    mockRole = 'ADMIN';
    mockOwnStarters = ['Plan my week'];
    const { container } = render(<MindStoneStarterPrompts />);
    expect(container).toBeEmptyDOMElement();
  });
});
