import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Endpoint, SelectedValues } from '~/common';
import { EndpointItem } from '../EndpointItem';

const mockHandleSelectEndpoint = jest.fn();
const mockHandleSelectModel = jest.fn();
const mockHandleOpenKeyDialog = jest.fn();
const mockSetEndpointSearchValue = jest.fn();

let mockSelectedValues: SelectedValues = { endpoint: '', model: '', modelSpec: '' };
let mockModelSpecs: Array<{ name: string; group?: string }> = [];

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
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
    };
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
      const row = screen.getByRole('button', { name: 'MindStone' });
      expect(row).not.toHaveAttribute('aria-selected');
      fireEvent.click(row);
      expect(mockHandleSelectModel).toHaveBeenCalledTimes(1);
      expect(mockHandleSelectModel).toHaveBeenCalledWith(oneAgent, 'mindstone/default');
      expect(mockHandleSelectEndpoint).not.toHaveBeenCalled();
    });

    it('marks that row selected when the agent is the selected model', () => {
      mockSelectedValues = { endpoint: 'MindStone', model: 'mindstone/default', modelSpec: '' };
      render(<EndpointItem endpoint={oneAgent} endpointIndex={0} />);
      expect(screen.getByRole('button', { name: /MindStone/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it('keeps the menu for MindStone with two agents', () => {
      render(<EndpointItem endpoint={twoAgents} endpointIndex={0} />);
      expect(screen.getByTestId('submenu')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'MindStone' })).toBeNull();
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
