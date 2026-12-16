/**
 * The stored secret ownership rule (MindStone-Agent): a stored secret is used only by what stored it. The gateway
 * records a secret's owner when it is stored, else reads it from the secret's name, else the secret has no owner and
 * nothing uses it. The admin proxy refuses a registration that names a secret whose NAME gives another owner, before
 * the gateway is asked; a name that gives no owner (`<name>.secret`) goes on to the gateway, which decides by its
 * records. The message gives the rule and the fix, never a value.
 *
 * The names and the rule are MindStone-Agent's (core's secret-owners.ts); the provider key texts it gives as a
 * fix are PROVIDER_KEY_TEXTS (localProviderKey.ts). The spec compares them with a committed copy of the gateway's
 * fixture (__fixtures__/gateway-stored-secret-owner-texts.json, MindStone-Agent's
 * scripts/fixtures/stored-secret-owner-texts.json): a change here fails until the copy is updated, but a change on
 * the gateway side is caught only by the gateway's own copy, so update both repos together.
 */
import { MINDSTONE_LOCAL_PROVIDER_PRESETS, providerKeyFix } from './localProviderKey';

/** The local providers' ids (Ollama Cloud is pinned too, but not local). */
const LOCAL_IDS = new Set(Object.values(MINDSTONE_LOCAL_PROVIDER_PRESETS));

/** The rule, in the gateway's words. */
export const STORED_SECRET_OWNER_RULE =
  'a stored secret is used only by what stored it, and sent only to the address it was entered for (the stored secret ownership rule)';

/** The connector token names the Console's cards write, and their connector. */
const CONNECTOR_SECRET_NAMES: Readonly<Record<string, string>> = Object.freeze({
  'telegram-bot.token': 'telegram',
  'slack-bot.token': 'slack',
  'slack-app.token': 'slack',
  'discord-bot.token': 'discord',
  'teams-app.secret': 'teams',
});

const ENTERPRISE_FIELD =
  /^(enterprise-(?:azure|bedrock|vertex|openai))\.(secret|bearerTokenSecret|serviceAccountSecret|header-[a-z0-9-]{1,64})$/;

/**
 * The owner a secret's name gives (`provider:<id>`, `mcp:<id>`, `web-search` or `connector:<id>`), or undefined
 * for a name that gives none. The same table as the gateway's secretOwnerFromName.
 */
export function secretOwnerFromName(name: string): string | undefined {
  const hosted = /^provider-([a-z0-9][a-z0-9-]{0,63})\.key$/.exec(name);
  if (hosted) return `provider:${hosted[1]}`;
  const enterprise = ENTERPRISE_FIELD.exec(name);
  if (enterprise) return `provider:${enterprise[1]}`;
  const mcp = /^mcp-([a-z0-9][a-z0-9-]{0,31})\.token$/.exec(name);
  if (mcp) return `mcp:${mcp[1]}`;
  if (name === 'web-search-brave') return 'web-search';
  if (Object.prototype.hasOwnProperty.call(CONNECTOR_SECRET_NAMES, name)) {
    return `connector:${CONNECTOR_SECRET_NAMES[name]}`;
  }
  const key = /^([a-z0-9][a-z0-9-]{0,63})\.key$/.exec(name);
  if (key) return `provider:${key[1]}`;
  return undefined;
}

/** The owner in a sentence, as the gateway words it. */
function describe(owner: string): string {
  if (owner === 'web-search') return 'the web search tool';
  const [kind, id] = owner.split(':');
  return kind === 'mcp' ? `MCP server ${id}` : `${kind} ${id}`;
}

/** The enterprise kinds the gateway registers, and the provider id each one is. */
const ENTERPRISE_PROVIDERS: Readonly<Record<string, string>> = Object.freeze({
  'azure-openai': 'enterprise-azure',
  bedrock: 'enterprise-bedrock',
  vertex: 'enterprise-vertex',
  'enterprise-openai': 'enterprise-openai',
});
const ENTERPRISE_KEY_FIELD: Readonly<Record<string, string>> = Object.freeze({
  'enterprise-azure': 'secret',
  'enterprise-bedrock': 'bearerTokenSecret',
  'enterprise-vertex': 'secret',
  'enterprise-openai': 'secret',
});

/** The name a user's own key is stored under when it is entered in its own setting. */
function ownSecretName(user: string): string {
  if (user === 'web-search') return 'web-search-brave';
  const [kind, id] = user.split(':');
  if (kind === 'mcp') return `mcp-${id}.token`;
  if (Object.prototype.hasOwnProperty.call(ENTERPRISE_KEY_FIELD, id)) {
    return `${id}.${ENTERPRISE_KEY_FIELD[id]}`;
  }
  if (LOCAL_IDS.has(id) || id === 'ollama-cloud') return `${id}.key`;
  return `provider-${id}.key`;
}

/** The fix for a user that named another owner's secret (the gateway's secretOwnerFix). */
/**
 * The fix for a user that named another owner's secret, naming where its key is entered again (the gateway's
 * secretOwnerFix): the Console's Model providers page (hosted providers, enterprise endpoints), its MCP servers page,
 * its Web search and pages settings, or, for a local provider (no key field in the Console), mindstone config or the
 * admin API.
 */
export function ownerFix(user: string): string {
  const [kind, id] = user.split(':');
  if (kind === 'provider' && (LOCAL_IDS.has(id) || id === 'ollama-cloud')) {
    return providerKeyFix(id);
  }
  const own = ownSecretName(user);
  if (user === 'web-search') {
    return `enter the Brave key again in the Console's settings (Web search and pages), which stores it as ${own}, or store it with POST /admin/secrets/${own}`;
  }
  if (kind === 'mcp') {
    return `enter the token again for ${id} on the Console's MCP servers page, which stores it as ${own} and saves the server again, or store it with POST /admin/secrets/${own} and save the server with POST /admin/mcp/servers/${id}`;
  }
  const enterpriseKind = Object.entries(ENTERPRISE_PROVIDERS).find(
    ([, providerId]) => providerId === id,
  )?.[0];
  if (enterpriseKind) {
    return `enter the key again in the Enterprise endpoints form on the Console's Model providers page, which stores it as ${own} and registers ${id} again, or store it with POST /admin/secrets/${own} and call POST /admin/providers/enterprise/${enterpriseKind}`;
  }
  return `enter the key again under Hosted providers (API key) on the Console's Model providers page, which stores it as ${own} and sets it for ${id}, or store it with POST /admin/secrets/${own} and call POST /admin/auth/${id}`;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Each stored secret name a request's body gives as a key, and who would send it. */
function namedSecrets(
  method: string,
  path: string,
  body: Record<string, unknown>,
): { user: string; names: unknown[] } | undefined {
  if (method === 'POST') {
    const preset = /^providers\/([a-z][a-z-]{0,39})$/.exec(path)?.[1];
    if (preset !== undefined) {
      const providerId = Object.prototype.hasOwnProperty.call(
        MINDSTONE_LOCAL_PROVIDER_PRESETS,
        preset,
      )
        ? MINDSTONE_LOCAL_PROVIDER_PRESETS[preset]
        : preset;
      return { user: `provider:${providerId}`, names: [body.secret] };
    }
    const kind = /^providers\/enterprise\/([a-z-]{1,40})$/.exec(path)?.[1];
    if (kind !== undefined && Object.prototype.hasOwnProperty.call(ENTERPRISE_PROVIDERS, kind)) {
      const headers =
        body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
          ? Object.values(body.headers as Record<string, unknown>).map((value) =>
              value && typeof value === 'object'
                ? (value as { secret?: unknown }).secret
                : undefined,
            )
          : [];
      return {
        user: `provider:${ENTERPRISE_PROVIDERS[kind]}`,
        names: [body.secret, body.bearerTokenSecret, body.serviceAccountSecret, ...headers],
      };
    }
    const hosted = /^auth\/([a-z0-9][a-z0-9-]{0,59})$/.exec(path)?.[1];
    if (hosted !== undefined) return { user: `provider:${hosted}`, names: [body.secret] };
    const server = /^mcp\/servers\/([a-z0-9][a-z0-9-]{0,31})$/.exec(path)?.[1];
    if (server !== undefined) return { user: `mcp:${server}`, names: [body.secret] };
  }
  if (method === 'PATCH' && path === 'config/tools') {
    const web = (body as { web?: { search?: { tokenFile?: unknown } } }).web;
    const tokenFile = web && typeof web === 'object' ? web.search?.tokenFile : undefined;
    const name =
      typeof tokenFile === 'string' && tokenFile.startsWith('secrets/')
        ? tokenFile.slice('secrets/'.length)
        : undefined;
    return { user: 'web-search', names: [name] };
  }
  return undefined;
}

/**
 * Why the proxy refuses this admin request, or undefined: it names, as a key, a stored secret whose name gives
 * another owner (a provider registration, an enterprise endpoint's key or secret header, a hosted provider's key,
 * an MCP server's token, the web search key). The message gives the rule and the fix.
 */
export function storedSecretOwnerProblem(
  method: string,
  path: string,
  body: unknown,
): string | undefined {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }
  const named = namedSecrets(method, path, body as Record<string, unknown>);
  if (!named) {
    return undefined;
  }
  for (const name of named.names) {
    if (typeof name !== 'string' || !NAME.test(name)) continue;
    const owner = secretOwnerFromName(name);
    if (owner === undefined || owner === named.user) continue;
    return `the stored secret ${name} belongs to ${describe(owner)}, so ${describe(named.user)} can't use it: ${STORED_SECRET_OWNER_RULE}. Fix: ${ownerFix(named.user)}`;
  }
  return undefined;
}
