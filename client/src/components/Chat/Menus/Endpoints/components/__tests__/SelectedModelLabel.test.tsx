/**
 * What the selected-model button reads: the selected model's name and, for
 * MindStone's one agent while it is selected, its description beside it, as
 * text, on screens with room for it.
 */
import { render, screen } from '@testing-library/react';
import type { Endpoint, SelectedValues } from '~/common';
import { SelectedModelLabel } from '../SelectedModelLabel';

const TEXT = 'Answers <b>x</b> & "plant" questions.';
const oneAgent: Endpoint = {
  value: 'MindStone',
  label: 'MindStone',
  hasModels: true,
  icon: null,
  models: [{ name: 'mindstone/default' }],
  modelNames: { 'mindstone/default': 'Juniper' },
  modelDescriptions: { 'mindstone/default': TEXT, 'mindstone/analyst': 'Reads reports.' },
};
const twoAgents: Endpoint = {
  ...oneAgent,
  models: [{ name: 'mindstone/default' }, { name: 'mindstone/analyst' }],
};
const other: Endpoint = {
  value: 'openAI',
  label: 'OpenAI',
  hasModels: true,
  icon: null,
  models: [{ name: 'gpt-x' }],
  modelDescriptions: { 'gpt-x': 'Not shown.' },
};
const selected: SelectedValues = {
  endpoint: 'MindStone',
  model: 'mindstone/default',
  modelSpec: '',
};

const show = (endpoints: Endpoint[], selectedValues: SelectedValues, displayValue = 'Juniper') =>
  render(
    <button type="button" data-testid="trigger">
      <SelectedModelLabel
        displayValue={displayValue}
        endpoints={endpoints}
        selectedValues={selectedValues}
      />
    </button>,
  );
const description = () => screen.queryByTestId('model-selector-description');

describe('SelectedModelLabel', () => {
  it("shows the one agent's description beside its name, as text", () => {
    show([other, oneAgent], selected);
    expect(screen.getByText('Juniper')).toHaveClass('truncate');
    const shown = description() as HTMLElement;
    expect(shown).toBeInTheDocument();
    // The markup characters are on the page as typed: nothing is parsed.
    expect(shown.textContent).toBe(TEXT);
    expect(shown.innerHTML).toBe('Answers &lt;b&gt;x&lt;/b&gt; &amp; "plant" questions.');
    expect(shown.querySelector('b')).toBeNull();
    expect(shown.children).toHaveLength(0);
    // Part of what the button reads out, in its place after the name.
    expect(shown).not.toHaveAttribute('aria-hidden');
    expect(screen.getByTestId('trigger').textContent).toBe(`Juniper${TEXT}`);
  });

  it('hides the description below the sm breakpoint, and lets it give way before the name', () => {
    show([oneAgent], selected);
    expect(description()).toHaveClass('hidden', 'sm:inline', 'truncate', 'min-w-0', 'text-xs');
    expect(description()?.className).toContain('shrink-[100]');
  });

  it.each<[string, Endpoint[], SelectedValues]>([
    ['MindStone lists two agents', [twoAgents], selected],
    [
      'another agent is selected',
      [twoAgents],
      { endpoint: 'MindStone', model: 'mindstone/analyst', modelSpec: '' },
    ],
    [
      'another endpoint is selected',
      [other, oneAgent],
      { endpoint: 'openAI', model: 'gpt-x', modelSpec: '' },
    ],
    [
      'another endpoint is selected with a model of the same id',
      [other, oneAgent],
      { endpoint: 'openAI', model: 'mindstone/default', modelSpec: '' },
    ],
    ['a spec is selected', [oneAgent], { ...selected, modelSpec: 'spec-one' }],
    ['nothing is selected', [oneAgent], { endpoint: '', model: '', modelSpec: '' }],
    ['the one agent has no description', [{ ...oneAgent, modelDescriptions: undefined }], selected],
    ['there are no endpoints', [], selected],
  ])('shows the name alone when %s', (_case, endpoints, selectedValues) => {
    show(endpoints, selectedValues, 'Shown name');
    expect(screen.getByText('Shown name')).toBeInTheDocument();
    expect(description()).toBeNull();
    expect(screen.getByTestId('trigger').textContent).toBe('Shown name');
  });
});
