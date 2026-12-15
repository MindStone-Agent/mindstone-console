import {
  MINDSTONE_LOCAL_PROVIDER_PRESETS,
  MINDSTONE_OLLAMA_CLOUD_KEY_ENV_NAMES,
  localProviderKeyEnvName,
  localProviderKeySourceProblem,
} from './localProviderKey';

/** Each local preset, the provider id the gateway registers it as, and that provider's own variable (MindStone-Agent's names). */
const LOCAL = [
  ['ollama', 'ollama', 'MINDSTONE_LOCAL_OLLAMA_API_KEY'],
  ['lmstudio', 'lmstudio', 'MINDSTONE_LOCAL_LMSTUDIO_API_KEY'],
  ['openai-compatible', 'local-openai', 'MINDSTONE_LOCAL_LOCAL_OPENAI_API_KEY'],
] as const;

/** Ollama Cloud's two variables (MindStone-Agent's names). */
const CLOUD = ['OLLAMA_API_KEY', 'MINDSTONE_OLLAMA_CLOUD_API_KEY'] as const;

/** Sources a local provider's key may never come from (Ollama Cloud's variables included). */
const REFUSED = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'EMBEDDER_API_KEY',
  'FOO_API_KEY',
  '${ANTHROPIC_API_KEY}',
  '$MINDSTONE_LOCAL_OLLAMA_API_KEY',
  '!printf key',
  'mindstone_local_ollama_api_key',
  ...CLOUD,
  42,
  null,
  ['MINDSTONE_LOCAL_OLLAMA_API_KEY'],
];

/** Sources Ollama Cloud's key may never come from. */
const CLOUD_REFUSED = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'EMBEDDER_API_KEY',
  'FOO_API_KEY',
  '${OLLAMA_API_KEY}',
  '$OLLAMA_API_KEY',
  '!printf key',
  'ollama_api_key',
  ...LOCAL.map(([, , name]) => name),
  42,
  null,
  ['OLLAMA_API_KEY'],
];

describe('localProviderKeyEnvName', () => {
  it('is MINDSTONE_LOCAL_<ID>_API_KEY, the id upper-cased with every other character as _', () => {
    expect(LOCAL.map(([, id]) => localProviderKeyEnvName(id))).toEqual(
      LOCAL.map(([, , name]) => name),
    );
    expect(localProviderKeyEnvName('my.server-2')).toBe('MINDSTONE_LOCAL_MY_SERVER_2_API_KEY');
  });

  it('the preset table names the three local providers as the gateway does', () => {
    expect(Object.entries(MINDSTONE_LOCAL_PROVIDER_PRESETS)).toEqual(
      LOCAL.map(([preset, id]) => [preset, id]),
    );
  });
});

describe('localProviderKeySourceProblem', () => {
  it.each(LOCAL)('%s: only its own variable is taken', (preset, providerId, own) => {
    expect(
      localProviderKeySourceProblem('POST', `providers/${preset}`, { env: own }),
    ).toBeUndefined();
    for (const env of REFUSED) {
      const problem = localProviderKeySourceProblem('POST', `providers/${preset}`, { env });
      expect([env, problem?.includes(`rename the variable to ${own}`)]).toEqual([env, true]);
    }
    // Another local provider's own variable is refused too.
    for (const [, otherId, other] of LOCAL) {
      if (otherId === providerId) continue;
      expect(localProviderKeySourceProblem('POST', `providers/${preset}`, { env: other })).toEqual(
        expect.stringContaining(own),
      );
    }
  });

  it('ollama-cloud: only OLLAMA_API_KEY or MINDSTONE_OLLAMA_CLOUD_API_KEY is taken', () => {
    expect(MINDSTONE_OLLAMA_CLOUD_KEY_ENV_NAMES).toEqual(CLOUD);
    for (const env of CLOUD) {
      expect(
        localProviderKeySourceProblem('POST', 'providers/ollama-cloud', { env }),
      ).toBeUndefined();
    }
    for (const env of CLOUD_REFUSED) {
      const problem = localProviderKeySourceProblem('POST', 'providers/ollama-cloud', { env });
      expect([
        env,
        problem?.includes(
          'rename the variable to OLLAMA_API_KEY or MINDSTONE_OLLAMA_CLOUD_API_KEY',
        ),
      ]).toEqual([env, true]);
    }
  });

  it('a stored secret, no key, and every other route are left to the gateway', () => {
    expect(
      localProviderKeySourceProblem('POST', 'providers/ollama', { secret: 'ollama.key' }),
    ).toBeUndefined();
    expect(
      localProviderKeySourceProblem('POST', 'providers/lmstudio', {
        baseUrl: 'http://127.0.0.1:1234/v1',
      }),
    ).toBeUndefined();
    expect(
      localProviderKeySourceProblem('POST', 'providers/ollama-cloud', { secret: 'cloud.key' }),
    ).toBeUndefined();
    expect(
      localProviderKeySourceProblem('POST', 'providers/enterprise/azure-openai', {
        env: { X: 'y' },
      }),
    ).toBeUndefined();
    expect(
      localProviderKeySourceProblem('POST', 'providers/ollama/test', { env: 'FOO_API_KEY' }),
    ).toBeUndefined();
    expect(
      localProviderKeySourceProblem('PATCH', 'providers/ollama', { env: 'FOO_API_KEY' }),
    ).toBeUndefined();
  });

  it('a preset that is neither local nor Ollama Cloud takes no env', () => {
    const refused = expect.stringMatching(/only for a local provider/);
    expect(localProviderKeySourceProblem('POST', 'providers/nope', { env: 'FOO_API_KEY' })).toEqual(
      refused,
    );
    expect(
      localProviderKeySourceProblem('POST', 'providers/constructor', { env: 'FOO_API_KEY' }),
    ).toEqual(refused);
  });

  it('never quotes the value sent', () => {
    const problem = localProviderKeySourceProblem('POST', 'providers/ollama', {
      env: 'SENTINEL_VALUE_API_KEY',
    });
    expect(problem).toBeDefined();
    expect(problem).not.toContain('SENTINEL_VALUE');
  });
});
