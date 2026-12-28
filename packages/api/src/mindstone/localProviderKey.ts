/**
 * A model provider's key source at registration (MindStone-Agent: local providers' keys only from a stored
 * secret or the local-provider namespace; Ollama Cloud's only from a stored secret or its two variables). A local
 * provider (Ollama, LM Studio, a local OpenAI-compatible server) runs at an address the Admin chooses, so its key
 * comes only from a key entered with mindstone config, a stored secret it owns, or the provider's own environment variable,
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

/**
 * A pinned provider's key rule and fix, one template each (the gateway's PROVIDER_KEY_TEXTS): the doctor, every
 * refusal and the docs use these words. Placeholders: <id>, <preset>, <VARIABLE>.
 */
export const PROVIDER_KEY_TEXTS: Readonly<{
  localRule: string;
  localFix: string;
  cloudRule: string;
  cloudFix: string;
}> = Object.freeze({
  localRule:
    "a local provider's key comes only from a key entered with mindstone config, a stored secret it owns (<id>.key), or the variable <VARIABLE>",
  localFix:
    'register it again: run mindstone config --section routing on the gateway host and enter the key, or call POST /admin/providers/<preset> with "secret" naming <id>.key (stored first with POST /admin/secrets/<id>.key) or with "env" naming <VARIABLE> (set in the gateway\'s environment, then restart the gateway, which reads it only at start). Renaming the variable alone isn\'t enough: models.json keeps the old name until the provider is registered again. The Console has no key field for a local provider',
  cloudRule:
    "Ollama Cloud's key comes only from a key entered in the Console or with mindstone config, a stored secret it owns (<id>.key), or the variables <VARIABLE>",
  cloudFix:
    "register it again: in the Console's model setup choose Ollama Cloud and paste the key, or run mindstone config --section routing on the gateway host, or call POST /admin/providers/<preset> with \"env\" naming <VARIABLE> (set in the gateway's environment, then restart the gateway, which reads it only at start). Renaming the variable alone isn't enough: models.json keeps the old name until the provider is registered again",
});

/** The variables a pinned provider's key may come from, as the texts name them. */
function variablesText(providerId: string): string {
  return providerId === 'ollama-cloud'
    ? MINDSTONE_OLLAMA_CLOUD_KEY_ENV_NAMES.join(' or ')
    : localProviderKeyEnvName(providerId);
}

/** Whether a provider is a local one (Ollama Cloud is pinned too, but not local). */
function isLocal(providerId: string): boolean {
  return Object.values(MINDSTONE_LOCAL_PROVIDER_PRESETS).includes(providerId);
}

/** A PROVIDER_KEY_TEXTS template with this provider's id, preset and variable(s) filled in. */
export function fillProviderKeyText(template: string, providerId: string): string {
  const preset =
    Object.entries(MINDSTONE_LOCAL_PROVIDER_PRESETS).find(([, id]) => id === providerId)?.[0] ??
    providerId;
  return template
    .replace(/<id>/g, providerId)
    .replace(/<preset>/g, preset)
    .replace(/<VARIABLE>/g, variablesText(providerId));
}

/** A pinned provider's rule (a local provider's, or Ollama Cloud's). */
export function providerKeyRule(providerId: string): string {
  return fillProviderKeyText(
    isLocal(providerId) ? PROVIDER_KEY_TEXTS.localRule : PROVIDER_KEY_TEXTS.cloudRule,
    providerId,
  );
}

/** A pinned provider's fix: where its key is entered again. */
export function providerKeyFix(providerId: string): string {
  return fillProviderKeyText(
    isLocal(providerId) ? PROVIDER_KEY_TEXTS.localFix : PROVIDER_KEY_TEXTS.cloudFix,
    providerId,
  );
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
    return `env must be ${names}: ${providerKeyRule('ollama-cloud')}; ${providerKeyFix('ollama-cloud')}`;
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
  return `env must be ${own}: ${providerKeyRule(providerId)}; ${providerKeyFix(providerId)}`;
}
