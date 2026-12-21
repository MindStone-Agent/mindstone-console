import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { Endpoint, SelectedValues } from '~/common';
import { EndpointItem } from '../EndpointItem';

const mockHandleSelectEndpoint = jest.fn();
const mockHandleSelectModel = jest.fn();
const mockHandleOpenKeyDialog = jest.fn();
const mockSetEndpointSearchValue = jest.fn();

let mockSelectedValues: SelectedValues = { endpoint: '', model: '', modelSpec: '' };
let mockModelSpecs: Array<{ name: string; group?: string }> = [];

const mockIsFavoriteModel = jest.fn((_model: string, _endpoint: string) => false);
const mockToggleFavoriteModel = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  /** A User: an Admin's MindStone menu is the agent picker (EndpointItem.agentPicker.spec.tsx). */
  useAuthContext: () => ({ user: { role: 'USER' } }),
  useFavorites: () => ({
    isFavoriteModel: (model: string, endpoint: string) => mockIsFavoriteModel(model, endpoint),
    toggleFavoriteModel: (favorite: { model: string; endpoint: string }) =>
      mockToggleFavoriteModel(favorite),
    isFavoriteAgent: () => false,
    toggleFavoriteAgent: jest.fn(),
  }),
}));

jest.mock('~/components/Chat/Menus/Endpoints/ModelSelectorContext', () => ({
  useModelSelectorContext: () => ({
    agentsMap: undefined,
    assistantsMap: undefined,
    modelSpecs: mockModelSpecs,
    selectedValues: mockSelectedValues,
    endpointSearchValues: {},
    handleOpenKeyDialog: mockHandleOpenKeyDialog,
    handleSelectEndpoint: mockHandleSelectEndpoint,
    handleSelectModel: mockHandleSelectModel,
    setEndpointSearchValue: mockSetEndpointSearchValue,
    endpointRequiresUserKey: () => false,
  }),
}));

jest.mock('~/components/Chat/Menus/Endpoints/CustomMenu', () => {
  const React = jest.requireActual<typeof import('react')>('react');

  return {
    // The menu of an endpoint's models, closed: its rows are mounted only when it opens.
    CustomMenu: ({ label }: { label?: React.ReactNode }) =>
      React.createElement('div', { 'data-testid': 'submenu' }, label),
    CustomMenuItem: React.forwardRef(function MockMenuItem(
      { children, ...rest }: { children?: React.ReactNode },
      ref: React.Ref<HTMLButtonElement>,
    ) {
      return React.createElement('button', { ref, type: 'button', ...rest }, children);
    }),
    CustomMenuSeparator: () => React.createElement('hr'),
  };
});

const disabledAgentsEndpoint: Endpoint = {
  value: 'agents',
  label: 'My Agents',
  hasModels: false,
  icon: null,
};

const customEndpoint: Endpoint = {
  value: 'custom',
  label: 'Custom',
  hasModels: false,
  icon: null,
};

describe('EndpointItem', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSelectedValues = { endpoint: '', model: '', modelSpec: '' };
    mockModelSpecs = [];
    mockIsFavoriteModel.mockImplementation(() => false);
  });

  it('does not render agents as a leaf endpoint when no selectable rows exist', () => {
    render(<EndpointItem endpoint={disabledAgentsEndpoint} endpointIndex={0} />);

    expect(screen.queryByText('My Agents')).not.toBeInTheDocument();
    expect(mockHandleSelectEndpoint).not.toHaveBeenCalled();
  });

  it('keeps non-agent endpoints without models selectable', () => {
    render(<EndpointItem endpoint={customEndpoint} endpointIndex={0} />);

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));

    expect(mockHandleSelectEndpoint).toHaveBeenCalledWith(customEndpoint);
  });

  describe('an endpoint with one model', () => {
    const oneAgent: Endpoint = {
      value: 'MindStone',
      label: 'MindStone',
      hasModels: true,
      icon: null,
      models: [{ name: 'mindstone/default' }],
      modelNames: { 'mindstone/default': 'Juniper' },
      modelDescriptions: { 'mindstone/default': 'Answers <b>plant</b> & "pump" questions.' },
    };
    /** The row itself: its name for assistive technology now holds more than the agent's name. */
    const directRow = () => document.getElementById('endpoint-MindStone-menu') as HTMLElement;
    const twoAgents: Endpoint = {
      ...oneAgent,
      models: [{ name: 'mindstone/default' }, { name: 'mindstone/analyst' }],
    };
    const otherWithOne: Endpoint = {
      value: 'openAI',
      label: 'OpenAI',
      hasModels: true,
      icon: null,
      models: [{ name: 'gpt-x' }],
    };

    it('gives MindStone with one agent a row that selects the agent, with no menu inside', () => {
      render(<EndpointItem endpoint={oneAgent} endpointIndex={0} />);
      expect(screen.queryByTestId('submenu')).toBeNull();
      const row = directRow();
      expect(row).not.toHaveAttribute('aria-selected');
      fireEvent.click(row);
      expect(mockHandleSelectModel).toHaveBeenCalledTimes(1);
      expect(mockHandleSelectModel).toHaveBeenCalledWith(oneAgent, 'mindstone/default');
      expect(mockHandleSelectEndpoint).not.toHaveBeenCalled();
    });

    it("names that row for the agent, as the selected-model button does, with the agent's description under it", () => {
      render(<EndpointItem endpoint={oneAgent} endpointIndex={0} />);
      const row = directRow();
      const name = within(row).getByText('Juniper');
      expect(name).toHaveClass('truncate');
      expect(within(row).queryByText('MindStone')).toBeNull();
      const description = within(row).getByTestId('model-description');
      // Text, with its markup characters as typed: nothing is parsed.
      expect(description.textContent).toBe('Answers <b>plant</b> & "pump" questions.');
      expect(description.querySelector('b')).toBeNull();
      expect(description).toHaveClass('truncate', 'text-xs');
      // Read by assistive technology with the row.
      expect(description).not.toHaveAttribute('aria-hidden');
      expect(row).toHaveAccessibleName(/Juniper.*Answers <b>plant<\/b> & "pump" questions\./);
    });

    it("names that row for the endpoint when the agent's name is not known, and shows no description when there is none", () => {
      const bare: Endpoint = { ...oneAgent, modelNames: undefined, modelDescriptions: undefined };
      render(<EndpointItem endpoint={bare} endpointIndex={0} />);
      expect(within(directRow()).getByText('MindStone')).toBeInTheDocument();
      expect(screen.queryByTestId('model-description')).toBeNull();
    });

    it('marks that row selected when the agent is the selected model', () => {
      mockSelectedValues = { endpoint: 'MindStone', model: 'mindstone/default', modelSpec: '' };
      render(<EndpointItem endpoint={oneAgent} endpointIndex={0} />);
      expect(directRow()).toHaveAttribute('aria-selected', 'true');
    });

    describe('pinning the one agent', () => {
      const pin = (name = 'com_ui_pin') => within(directRow()).getByRole('button', { name });

      it('has a pin on that row that adds the agent to the favourites without selecting it', () => {
        render(<EndpointItem endpoint={oneAgent} endpointIndex={0} />);
        expect(mockIsFavoriteModel).toHaveBeenCalledWith('mindstone/default', 'MindStone');
        fireEvent.click(pin());
        expect(mockToggleFavoriteModel).toHaveBeenCalledTimes(1);
        expect(mockToggleFavoriteModel).toHaveBeenCalledWith({
          model: 'mindstone/default',
          endpoint: 'MindStone',
        });
        expect(mockHandleSelectModel).not.toHaveBeenCalled();
        expect(mockHandleSelectEndpoint).not.toHaveBeenCalled();
      });

      it('reads as unpin, and stays in view, once the agent is a favourite', () => {
        mockIsFavoriteModel.mockImplementation(() => true);
        render(<EndpointItem endpoint={oneAgent} endpointIndex={0} />);
        expect(pin('com_ui_unpin')).toHaveClass('visible');
        fireEvent.click(pin('com_ui_unpin'));
        expect(mockToggleFavoriteModel).toHaveBeenCalledWith({
          model: 'mindstone/default',
          endpoint: 'MindStone',
        });
        expect(mockHandleSelectModel).not.toHaveBeenCalled();
      });

      it.each([['Enter'], [' ']])(
        'toggles once on the %p key, and the key does not reach the row',
        (key) => {
          const onRowKeyDown = jest.fn();
          render(
            <div onKeyDown={onRowKeyDown}>
              <EndpointItem endpoint={oneAgent} endpointIndex={0} />
            </div>,
          );
          // Not prevented, the browser would follow the key with a click: a second toggle.
          expect(fireEvent.keyDown(pin(), { key })).toBe(false);
          expect(fireEvent.keyUp(pin(), { key })).toBe(key === 'Enter');
          expect(mockToggleFavoriteModel).toHaveBeenCalledTimes(1);
          expect(onRowKeyDown).not.toHaveBeenCalled();
          expect(mockHandleSelectModel).not.toHaveBeenCalled();
        },
      );

      it('leaves other keys to the menu', () => {
        const onRowKeyDown = jest.fn();
        render(
          <div onKeyDown={onRowKeyDown}>
            <EndpointItem endpoint={oneAgent} endpointIndex={0} />
          </div>,
        );
        expect(fireEvent.keyDown(pin(), { key: 'ArrowDown' })).toBe(true);
        expect(onRowKeyDown).toHaveBeenCalledTimes(1);
        expect(mockToggleFavoriteModel).not.toHaveBeenCalled();
      });

      it('has no pin on the row of an endpoint without models, or on a row that opens a menu', () => {
        const { unmount } = render(<EndpointItem endpoint={customEndpoint} endpointIndex={0} />);
        expect(screen.queryByRole('button', { name: 'com_ui_pin' })).toBeNull();
        unmount();
        render(<EndpointItem endpoint={twoAgents} endpointIndex={0} />);
        expect(screen.queryByRole('button', { name: 'com_ui_pin' })).toBeNull();
      });
    });

    it('keeps the menu for MindStone with two agents', () => {
      render(<EndpointItem endpoint={twoAgents} endpointIndex={0} />);
      expect(screen.getByTestId('submenu')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'MindStone' })).toBeNull();
      // The endpoint's own label, and no description beside it: those are on the rows inside.
      expect(screen.getByText('MindStone')).toBeInTheDocument();
      expect(screen.queryByText('Juniper')).toBeNull();
      expect(screen.queryByTestId('model-description')).toBeNull();
      expect(mockHandleSelectModel).not.toHaveBeenCalled();
    });

    it('keeps the menu for MindStone with one agent when specs are grouped under it', () => {
      mockModelSpecs = [{ name: 'spec-one', group: 'MindStone' }];
      render(<EndpointItem endpoint={oneAgent} endpointIndex={0} />);
      expect(screen.getByTestId('submenu')).toBeInTheDocument();
    });

    it('keeps the menu for another endpoint with one model', () => {
      render(<EndpointItem endpoint={otherWithOne} endpointIndex={0} />);
      expect(screen.getByTestId('submenu')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'OpenAI' })).toBeNull();
    });
  });
});
