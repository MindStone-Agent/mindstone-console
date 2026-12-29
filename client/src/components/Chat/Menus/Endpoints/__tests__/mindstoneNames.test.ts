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
  mindStoneOnlyModel,
  mindStoneOnlyModelDescription,
  mindStoneMenuModels,
  withMindStoneMenuModels,
  mindStoneMenuDescriptions,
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

  it('reads a name holding bidi controls in order without them, and as its id when nothing else is left', () => {
    /** Every bidi embedding, override and isolate control (U+202A to U+202E, U+2066 to U+2069). */
    const controls = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
    const held = {
      'mindstone/analyst': `${controls}Threat\u2067 Analyst\u2069\u202E`,
      'mindstone/blank': controls,
    };
    expect(mentionModelLabel('MindStone', 'mindstone/analyst', held)).toEqual({
      label: 'Threat Analyst',
      model: 'mindstone/analyst',
    });
    expect(mentionModelLabel('MindStone', 'mindstone/blank', held).label).toBe('mindstone/blank');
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

describe('MindStone agent descriptions', () => {
  const names = { 'mindstone/default': 'Juniper', 'mindstone/analyst': 'Threat Analyst' };
  const descriptions = { 'mindstone/default': 'Answers questions about the plant.' };

  it('gives the menu descriptions for MindStone and for no other endpoint', () => {
    expect(mindStoneMenuDescriptions('MindStone', descriptions)).toBe(descriptions);
    expect(mindStoneMenuDescriptions('openAI', descriptions)).toBeUndefined();
    expect(mindStoneMenuDescriptions('agents', descriptions)).toBeUndefined();
    expect(mindStoneMenuDescriptions(undefined, descriptions)).toBeUndefined();
    expect(mindStoneMenuDescriptions('MindStone', undefined)).toBeUndefined();
  });

  it('adds the description to a mention row for a MindStone agent that has one', () => {
    expect(mentionModelLabel('MindStone', 'mindstone/default', names, descriptions)).toEqual({
      label: 'Juniper',
      model: 'mindstone/default',
      description: 'Answers questions about the plant.',
    });
    // An agent without one, and another endpoint's model with the same id, get no description key at all.
    expect(
      Object.keys(mentionModelLabel('MindStone', 'mindstone/analyst', names, descriptions)),
    ).toEqual(['label', 'model']);
    expect(
      Object.keys(mentionModelLabel('openAI', 'mindstone/default', names, descriptions)),
    ).toEqual(['label', 'model']);
  });
});

describe('MindStone with one agent', () => {
  const one = {
    value: 'MindStone',
    models: [{ name: 'mindstone/default' }],
    modelDescriptions: { 'mindstone/default': 'Answers questions about the plant.' },
  };
  const two = { ...one, models: [{ name: 'mindstone/default' }, { name: 'mindstone/analyst' }] };
  const other = {
    value: 'openAI',
    models: [{ name: 'gpt-x' }],
    modelDescriptions: { 'gpt-x': 'x' },
  };
  const selected = { endpoint: 'MindStone', model: 'mindstone/default', modelSpec: '' };

  it('names the one model MindStone lists, and none for two, for no list, or for another endpoint', () => {
    expect(mindStoneOnlyModel(one)).toBe('mindstone/default');
    expect(mindStoneOnlyModel(two)).toBeUndefined();
    expect(mindStoneOnlyModel({ value: 'MindStone', models: [] })).toBeUndefined();
    expect(mindStoneOnlyModel({ value: 'MindStone' })).toBeUndefined();
    expect(mindStoneOnlyModel(other)).toBeUndefined();
    expect(mindStoneOnlyModel(undefined)).toBeUndefined();
  });

  it('gives the selected-model button the description of the one agent while it is selected', () => {
    expect(mindStoneOnlyModelDescription([other, one], selected)).toBe(
      'Answers questions about the plant.',
    );
    expect(mindStoneOnlyModelDescription([two], selected)).toBeUndefined();
    expect(
      mindStoneOnlyModelDescription([{ ...one, modelDescriptions: {} }], selected),
    ).toBeUndefined();
    expect(
      mindStoneOnlyModelDescription([one], { ...selected, modelSpec: 'a-spec' }),
    ).toBeUndefined();
    expect(mindStoneOnlyModelDescription([one], { ...selected, model: 'other' })).toBeUndefined();
    expect(
      mindStoneOnlyModelDescription([one, other], {
        endpoint: 'openAI',
        model: 'gpt-x',
        modelSpec: '',
      }),
    ).toBeUndefined();
    expect(mindStoneOnlyModelDescription([], selected)).toBeUndefined();
  });
});
