/**
 * A model provider's key source at registration (MindStone-Agent: local providers' keys only from a stored
 * secret or the local-provider namespace; Ollama Cloud's only from a stored secret or its two variables). A local
 * provider (Ollama, LM Studio, a local OpenAI-compatible server) runs at an address the Admin chooses, so its key
 * comes only from a key the Admin enters (stored as a secret) or from the provider's own environment variable,
 * `MINDSTONE_LOCAL_<ID>_API_KEY`, where `<ID>` is the provider id upper-cased with every character other than a
 * letter or digit as `_`. Ollama Cloud's key comes only from a stored secret, `OLLAMA_API_KEY` or
 * `MINDSTONE_OLLAMA_CLOUD_API_KEY`. The gateway refuses any other `env` in a registration; the admin proxy
 * refuses it too, before the gateway is asked. Keep the preset table and the name rules the same as
 * MindStone-Agent's (`LOCAL_PROVIDER_PRESETS`, `localProviderKeyEnvName` and `OLLAMA_CLOUD_KEY_ENV_NAMES` in
 * mindstone-core's provider/local-models.ts).
 */

/** The local presets the gateway registers at `POST /admin/providers/<preset>`, and the provider id each one is. */
export const MINDSTONE_LOCAL_PROVIDER_PRESETS: Readonly<Record<string, string>> = Object.freeze({
  ollama: 'ollama',
  lmstudio: 'lmstudio',
  'openai-compatible': 'local-openai',
});

/** The variables Ollama Cloud's key (preset `ollama-cloud`) may come from. */
export const MINDSTONE_OLLAMA_CLOUD_KEY_ENV_NAMES: readonly string[] = Object.freeze([
  'OLLAMA_API_KEY',
  'MINDSTONE_OLLAMA_CLOUD_API_KEY',
]);

/** The one environment variable a local provider's key may come from: `MINDSTONE_LOCAL_<ID>_API_KEY`. */
export function localProviderKeyEnvName(providerId: string): string {
  return `MINDSTONE_LOCAL_${providerId.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_API_KEY`;
}

const REGISTRATION_PATH = /^providers\/([a-z][a-z-]{0,39})$/;

/**
 * Why the proxy refuses this admin request, or undefined: a provider registration (`POST providers/<preset>`)
 * whose body names an `env` other than that local provider's own variable, or, for Ollama Cloud, other than one
 * of its two variables. Any other preset with an `env` is refused, since it names no local provider or Ollama
 * Cloud. The message gives the rule and the fix, never the value sent.
 */
export function localProviderKeySourceProblem(
  method: string,
  path: string,
  body: unknown,
): string | undefined {
  if (method !== 'POST') {
    return undefined;
  }
  const match = REGISTRATION_PATH.exec(path);
  if (!match || body == null || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }
  if ((body as { env?: unknown }).env === undefined) {
    return undefined;
  }
  const preset = match[1];
  const env = (body as { env?: unknown }).env;
  if (preset === 'ollama-cloud') {
    if (typeof env === 'string' && MINDSTONE_OLLAMA_CLOUD_KEY_ENV_NAMES.includes(env)) {
      return undefined;
    }
    const names = MINDSTONE_OLLAMA_CLOUD_KEY_ENV_NAMES.join(' or ');
    return `env must be ${names}: Ollama Cloud's key comes only from a key entered in setup or the Console (stored as a secret) or the variables ${names}; enter the key again, or rename the variable to ${names}`;
  }
  const providerId = Object.prototype.hasOwnProperty.call(MINDSTONE_LOCAL_PROVIDER_PRESETS, preset)
    ? MINDSTONE_LOCAL_PROVIDER_PRESETS[preset]
    : undefined;
  if (providerId === undefined) {
    return `env isn't taken for ${preset}: a key from an environment variable is only for a local provider or Ollama Cloud`;
  }
  const own = localProviderKeyEnvName(providerId);
  if (env === own) {
    return undefined;
  }
  return `env must be ${own}: a local provider's key comes only from a key entered in setup or the Console (stored as a secret) or the variable ${own}; enter the key again, or rename the variable to ${own}`;
}
