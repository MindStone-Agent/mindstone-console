/**
 * MindStone agents in the model menu (#53): each is listed as
 * mindstone/<agentId>; the menu, the selected label and search use the
 * agent's name, and selection still uses the id.
 */
import type { useLocalize } from '~/hooks';
import type { Endpoint } from '~/common';
import {
  mentionModelLabel,
  mentionOptionModel,
  mindStoneMenuModels,
  withMindStoneMenuModels,
} from '~/hooks/Endpoint/useMindStoneModelNames';
import { filterItems, filterModels, getDisplayValue, modelDisplayName } from '../utils';

const mindstone: Endpoint = {
  value: 'MindStone',
  label: 'MindStone',
  hasModels: true,
  icon: null,
  models: [{ name: 'mindstone/default' }, { name: 'mindstone/analyst' }],
  modelNames: { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' },
};
const localize = ((key: string) => key) as ReturnType<typeof useLocalize>;

describe('MindStone agent names in the model menu (#53)', () => {
  it('shows the name, and the id when there is no name', () => {
    expect(modelDisplayName(mindstone, 'mindstone/default')).toBe('Juniper');
    expect(modelDisplayName(mindstone, 'mindstone/other')).toBe('mindstone/other');
    expect(modelDisplayName(undefined, 'mindstone/default')).toBe('mindstone/default');
  });

  it('shows the selected agent by name', () => {
    expect(
      getDisplayValue({
        localize,
        mappedEndpoints: [mindstone],
        modelSpecs: [],
        selectedValues: { endpoint: 'MindStone', model: 'mindstone/analyst', modelSpec: null },
      }),
    ).toBe('Threat Analyst');
  });

  it('finds the endpoint and the agent by name, and still by id', () => {
    expect(filterItems([mindstone], 'juniper', undefined, undefined)).toEqual([mindstone]);
    expect(filterItems([mindstone], 'nobody', undefined, undefined)).toEqual([]);
    const ids = mindstone.models!.map((m) => m.name);
    expect(filterModels(mindstone, ids, 'threat', undefined, undefined)).toEqual([
      'mindstone/analyst',
    ]);
    expect(filterModels(mindstone, ids, 'mindstone/def', undefined, undefined)).toEqual([
      'mindstone/default',
    ]);
  });
});

describe('the models the menu lists for MindStone (#63)', () => {
  it('lists the agents and leaves out the provider ids they run on', () => {
    expect(
      mindStoneMenuModels([
        'mindstone/default',
        'mindstone/analyst',
        'ollama/some-model:tag',
        'openai/gpt-x',
      ]),
    ).toEqual(['mindstone/default', 'mindstone/analyst']);
  });

  it('keeps the list as it is when it holds no agent, so the menu is never empty', () => {
    expect(mindStoneMenuModels(['ollama/some-model:tag'])).toEqual(['ollama/some-model:tag']);
    expect(mindStoneMenuModels([])).toEqual([]);
  });

  it('goes by the id prefix, not by the word', () => {
    expect(mindStoneMenuModels(['mindstone/default', 'ollama/mindstone-tuned'])).toEqual([
      'mindstone/default',
    ]);
  });

  it("cuts only MindStone's list in a set of endpoints' lists", () => {
    const fetched = {
      MindStone: ['mindstone/default', 'ollama/some-model:tag'],
      openAI: ['gpt-x', 'mindstone/looks-like-one'],
    };
    expect(withMindStoneMenuModels(fetched)).toEqual({
      MindStone: ['mindstone/default'],
      openAI: ['gpt-x', 'mindstone/looks-like-one'],
    });
    expect(withMindStoneMenuModels(undefined)).toBeUndefined();
    expect(withMindStoneMenuModels({ openAI: ['gpt-x'] })).toEqual({ openAI: ['gpt-x'] });
  });
});

describe('a model in the "@" mention list', () => {
  const names = { 'mindstone/default': 'Juniper' };

  it("reads as the agent's name for MindStone and still selects its id", () => {
    expect(mentionModelLabel('MindStone', 'mindstone/default', names)).toEqual({
      label: 'Juniper',
      model: 'mindstone/default',
    });
  });

  it('reads as its id when there is no name, and for any other endpoint', () => {
    expect(mentionModelLabel('MindStone', 'mindstone/other', names)).toEqual({
      label: 'mindstone/other',
      model: 'mindstone/other',
    });
    expect(mentionModelLabel('MindStone', 'mindstone/default', undefined).label).toBe(
      'mindstone/default',
    );
    expect(mentionModelLabel('openAI', 'mindstone/default', names)).toEqual({
      label: 'mindstone/default',
      model: 'mindstone/default',
    });
  });
});

describe('what a mention row selects', () => {
  it('is the model id, never the display name', () => {
    const row = {
      value: 'MindStone',
      type: 'model',
      ...mentionModelLabel('MindStone', 'mindstone/default', { 'mindstone/default': 'Juniper' }),
    };
    expect(row.label).toBe('Juniper');
    expect(mentionOptionModel(row)).toBe('mindstone/default');
  });

  it('is the label for a row that carries no id of its own', () => {
    expect(mentionOptionModel({ label: 'gpt-x' })).toBe('gpt-x');
  });
});
