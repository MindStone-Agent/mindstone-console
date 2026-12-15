/**
 * The available-models list and who follows the default model (MindStone-Agent #534), read the way
 * the gateway reads them: mindstone-core config/model-allowlist.ts (modelAllowlist, modelAllowed) and
 * chat/run.ts (isAgentModelAlias, resolveAgentModelId).
 */
import {
  modelAllowed,
  isAgentModelAlias,
  followsDefaultModel,
  readAvailableModels,
  readAvailableChoice,
  availableModelsPatch,
  AVAILABLE_MODELS_MAX,
  availableModelsProblem,
} from '../modelSettings';
import { AGENTS_PAGE, agentsPageLink } from '../agentsPage';

const withList = (availableModels: unknown) => ({ routing: { availableModels } });

describe('readAvailableModels', () => {
  it('reads unset as every model, and a list as its ids', () => {
    expect(readAvailableModels(null)).toBeNull();
    expect(readAvailableModels({ routing: {} })).toBeNull();
    expect(readAvailableModels(withList(['a/b', 'c/d:1']))).toEqual(['a/b', 'c/d:1']);
  });

  it("reads a value the gateway can't read as a list as every model, as the gateway does", () => {
    expect(readAvailableModels(withList([]))).toBeNull();
    expect(readAvailableModels(withList('a/b'))).toBeNull();
    expect(readAvailableModels(withList(['a/b', 'no-slash']))).toBeNull();
    expect(readAvailableModels(withList(['a/b', 'a/with space']))).toBeNull();
    expect(readAvailableModels(withList(['a/b', 'a/zero​width']))).toBeNull();
    expect(readAvailableModels(withList(['a/b', 7]))).toBeNull();
    expect(readAvailableModels(withList([`a/${'x'.repeat(199)}`]))).toBeNull();
    expect(readAvailableModels(withList([`a/${'x'.repeat(198)}`]))).toHaveLength(1);
    const many = Array.from({ length: AVAILABLE_MODELS_MAX + 1 }, (_, i) => `p/m${i}`);
    expect(readAvailableModels(withList(many))).toBeNull();
    expect(readAvailableModels(withList(many.slice(1)))).toHaveLength(AVAILABLE_MODELS_MAX);
  });
});

describe('modelAllowed', () => {
  it('allows every model with no list, and exactly the listed ids with one', () => {
    expect(modelAllowed(null, 'any/model')).toBe(true);
    expect(modelAllowed(['a/b'], 'a/b')).toBe(true);
    expect(modelAllowed(['a/b'], 'A/b')).toBe(false);
    expect(modelAllowed(['a/b'], 'a/b ')).toBe(false);
  });
});

describe('the Available models patch', () => {
  it('sends nothing when nothing changed', () => {
    expect(availableModelsPatch(null, readAvailableChoice(null))).toBeUndefined();
    const config = withList(['a/b', 'c/d']);
    expect(availableModelsPatch(config, readAvailableChoice(config))).toBeUndefined();
    expect(availableModelsPatch(config, { every: false, ids: ['c/d', 'a/b'] })).toBeUndefined();
  });

  it('removes the list (null) to allow every model, an unreadable stored value included', () => {
    expect(availableModelsPatch(withList(['a/b']), { every: true, ids: [] })).toEqual({
      availableModels: null,
    });
    expect(availableModelsPatch(withList([]), { every: true, ids: [] })).toEqual({
      availableModels: null,
    });
  });

  it('writes the chosen ids once each', () => {
    expect(availableModelsPatch(null, { every: false, ids: ['a/b', 'a/b', 'c/d'] })).toEqual({
      availableModels: ['a/b', 'c/d'],
    });
    expect(availableModelsPatch(withList(['a/b']), { every: false, ids: ['a/b', 'c/d'] })).toEqual({
      availableModels: ['a/b', 'c/d'],
    });
  });

  it('flags an empty list, which the gateway refuses', () => {
    expect(availableModelsProblem({ every: false, ids: [] })).toBe('empty');
    expect(availableModelsProblem({ every: true, ids: [] })).toBeUndefined();
    expect(availableModelsProblem({ every: false, ids: ['a/b'] })).toBeUndefined();
  });
});

describe('followsDefaultModel', () => {
  const config = {
    routing: { defaultModel: 'a/b', defaultAgentId: 'main' },
    agents: {
      main: {},
      none: {},
      blank: { defaultModel: '' },
      own: { defaultModel: 'c/d' },
      placeholder: { defaultModel: 'mindstone/default' },
      routed: { defaultModel: 'mindstone/main' },
      sibling: { defaultModel: 'mindstone/own' },
      mock: { defaultModel: 'mindstone/echo' },
    },
  };

  it('follows the default with no model of its own, or only an agent alias', () => {
    for (const id of ['main', 'none', 'blank', 'placeholder', 'routed', 'sibling', 'missing']) {
      expect([id, followsDefaultModel(config, id)]).toEqual([id, true]);
    }
  });

  it('keeps its own model, a mindstone/ id that names no agent included', () => {
    expect(followsDefaultModel(config, 'own')).toBe(false);
    expect(followsDefaultModel(config, 'mock')).toBe(false);
    expect(isAgentModelAlias('mindstone/echo', config)).toBe(false);
    expect(isAgentModelAlias('mindstone/default', null)).toBe(true);
    expect(isAgentModelAlias('mindstone/main', { routing: { defaultAgentId: 'main' } })).toBe(true);
    expect(isAgentModelAlias('mindstone/bad id', config)).toBe(false);
  });
});

describe('agentsPageLink', () => {
  it('links only once the MindStone section lists the Agents page', () => {
    expect(agentsPageLink([{ to: '/mindstone/models' }])).toBeUndefined();
    expect(agentsPageLink([{ to: '/mindstone/models' }, { to: AGENTS_PAGE }])).toBe(
      '/mindstone/agents',
    );
  });
});
