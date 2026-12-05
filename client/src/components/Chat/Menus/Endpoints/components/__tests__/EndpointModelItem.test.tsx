import { render, screen } from '@testing-library/react';
import type { Endpoint, SelectedValues } from '~/common';
import { EndpointModelItem } from '../EndpointModelItem';

const mockHandleSelectModel = jest.fn();
let mockSelectedValues: SelectedValues;

jest.mock('~/components/Chat/Menus/Endpoints/ModelSelectorContext', () => ({
  useModelSelectorContext: () => ({
    handleSelectModel: mockHandleSelectModel,
    selectedValues: mockSelectedValues,
  }),
}));

jest.mock('~/components/Chat/Menus/Endpoints/CustomMenu', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    CustomMenuItem: React.forwardRef(function MockMenuItem(
      { children, ...rest }: { children?: React.ReactNode },
      ref: React.Ref<HTMLDivElement>,
    ) {
      return React.createElement('div', { ref, role: 'menuitem', ...rest }, children);
    }),
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/components/Chat/Menus/Endpoints/useActiveItem', () => ({
  __esModule: true,
  default: () => ({ ref: { current: null }, isActive: false }),
}));

const renderItem = (props: Partial<React.ComponentProps<typeof EndpointModelItem>> = {}) =>
  render(
    <EndpointModelItem
      modelId="claude-opus-4-6"
      endpoint={baseEndpoint}
      isFavorite={false}
      onToggleFavorite={jest.fn()}
      {...props}
    />,
  );

const baseEndpoint: Endpoint = {
  value: 'anthropic',
  label: 'Anthropic',
  hasModels: true,
  models: [{ name: 'claude-opus-4-6' }],
  icon: null,
};

describe('EndpointModelItem', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders checkmark when model and endpoint match with no active spec', () => {
    mockSelectedValues = { endpoint: 'anthropic', model: 'claude-opus-4-6', modelSpec: '' };
    renderItem();

    const menuItem = screen.getByRole('menuitem');
    expect(menuItem).toHaveAttribute('aria-selected', 'true');
  });

  it('does NOT render checkmark when a model spec is active even if endpoint and model match', () => {
    mockSelectedValues = {
      endpoint: 'anthropic',
      model: 'claude-opus-4-6',
      modelSpec: 'my-anthropic-spec',
    };
    renderItem();

    const menuItem = screen.getByRole('menuitem');
    expect(menuItem).not.toHaveAttribute('aria-selected');
  });

  it('does NOT render checkmark when model matches but endpoint differs', () => {
    mockSelectedValues = { endpoint: 'openai', model: 'claude-opus-4-6', modelSpec: '' };
    renderItem();

    const menuItem = screen.getByRole('menuitem');
    expect(menuItem).not.toHaveAttribute('aria-selected');
  });

  it('does NOT render checkmark when endpoint matches but model differs', () => {
    mockSelectedValues = { endpoint: 'anthropic', model: 'claude-sonnet-4-5', modelSpec: '' };
    renderItem();

    const menuItem = screen.getByRole('menuitem');
    expect(menuItem).not.toHaveAttribute('aria-selected');
  });

  describe('a model description (MindStone agents)', () => {
    const mindstone: Endpoint = {
      value: 'MindStone',
      label: 'MindStone',
      hasModels: true,
      icon: null,
      models: [{ name: 'mindstone/default' }, { name: 'mindstone/analyst' }],
      modelNames: { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' },
      modelDescriptions: { 'mindstone/default': 'Answers questions about the plant.' },
    };
    beforeEach(() => {
      mockSelectedValues = { endpoint: 'openai', model: 'gpt-x', modelSpec: '' };
    });

    it('shows the description under the name of a MindStone agent that has one', () => {
      renderItem({ modelId: 'mindstone/default', endpoint: mindstone });
      expect(screen.getByText('Juniper')).toBeInTheDocument();
      const description = screen.getByTestId('model-description');
      expect(description).toHaveTextContent('Answers questions about the plant.');
      // One line, cut by CSS; the text itself is whole and is not hidden from a screen reader.
      expect(description).toHaveClass('truncate');
      expect(description).not.toHaveAttribute('aria-hidden');
      expect(screen.getByRole('menuitem')).toHaveTextContent(
        'JuniperAnswers questions about the plant.',
      );
    });

    it('shows nothing extra for an agent without one', () => {
      renderItem({ modelId: 'mindstone/analyst', endpoint: mindstone });
      expect(screen.getByText('Threat Analyst')).toBeInTheDocument();
      expect(screen.queryByTestId('model-description')).toBeNull();
      expect(screen.getByRole('menuitem').textContent).toBe('Threat Analyst');
    });

    it("shows nothing for another endpoint's model", () => {
      renderItem();
      expect(screen.queryByTestId('model-description')).toBeNull();
      expect(screen.getByRole('menuitem').textContent).toBe('claude-opus-4-6');
    });

    it('shows markup characters as the text they are', () => {
      const text = '<img src=x onerror="alert(1)"> <b>bold</b> & more';
      const { container } = renderItem({
        modelId: 'mindstone/default',
        endpoint: { ...mindstone, modelDescriptions: { 'mindstone/default': text } },
      });
      expect(screen.getByTestId('model-description').textContent).toBe(text);
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('b')).toBeNull();
    });

    it('keeps a one-line row to one line and still gives the description to a screen reader', () => {
      renderItem({ modelId: 'mindstone/default', endpoint: mindstone, singleLine: true });
      expect(screen.queryByTestId('model-description')).toBeNull();
      expect(screen.getByRole('menuitem')).toHaveTextContent('Answers questions about the plant.');
    });
  });
});
