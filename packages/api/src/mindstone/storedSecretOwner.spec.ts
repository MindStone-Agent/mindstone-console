import { join } from 'path';
import { readFileSync } from 'fs';
import {
  STORED_SECRET_OWNER_RULE,
  ownerFix,
  secretOwnerFromName,
  storedSecretOwnerProblem,
} from './storedSecretOwner';
import { PROVIDER_KEY_TEXTS, providerKeyFix } from './localProviderKey';

/** The gateway's own copy (MindStone-Agent scripts/fixtures/stored-secret-owner-texts.json). */
const GATEWAY = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'gateway-stored-secret-owner-texts.json'), 'utf8'),
) as {
  rule: string;
  providerKeyTexts: Record<string, string>;
  names: Record<string, string | null>;
  fixes: Record<string, string>;
};

describe('the stored secret ownership texts and names', () => {
  it('the rule and the provider key texts are the gateway’s, word for word', () => {
    expect(STORED_SECRET_OWNER_RULE).toBe(GATEWAY.rule);
    expect({ ...PROVIDER_KEY_TEXTS }).toEqual(GATEWAY.providerKeyTexts);
  });

  it('each fix says where the key is entered again, in the gateway’s words', () => {
    expect(Object.keys(GATEWAY.fixes).length).toBeGreaterThanOrEqual(7);
    for (const [user, fix] of Object.entries(GATEWAY.fixes)) {
      expect([user, ownerFix(user)]).toEqual([user, fix]);
    }
  });

  it('each name gives the owner the gateway reads from it', () => {
    for (const [name, owner] of Object.entries(GATEWAY.names)) {
      expect([name, secretOwnerFromName(name) ?? null]).toEqual([name, owner]);
    }
  });
});

describe('storedSecretOwnerProblem', () => {
  const refused = (problem: string | undefined, name: string, fix: string) => {
    expect(problem).toBeDefined();
    expect(problem).toContain(name);
    expect(problem).toContain(STORED_SECRET_OWNER_RULE);
    expect(problem).toContain(`Fix: ${fix}`);
  };

  it('a local provider or Ollama Cloud registration naming another owner’s secret is refused', () => {
    for (const [preset, providerId] of [
      ['openai-compatible', 'local-openai'],
      ['lmstudio', 'lmstudio'],
      ['ollama', 'ollama'],
      ['ollama-cloud', 'ollama-cloud'],
    ]) {
      for (const name of [
        'provider-openai.key',
        'mcp-docs.token',
        'web-search-brave',
        'enterprise-azure.secret',
        'telegram-bot.token',
        'other.key',
      ]) {
        refused(
          storedSecretOwnerProblem('POST', `providers/${preset}`, { secret: name }),
          name,
          providerKeyFix(providerId),
        );
      }
      expect(
        storedSecretOwnerProblem('POST', `providers/${preset}`, { secret: `${providerId}.key` }),
      ).toBeUndefined();
    }
  });

  it('an enterprise registration naming another owner’s key or secret header is refused', () => {
    const fix = ownerFix('provider:enterprise-openai');
    refused(
      storedSecretOwnerProblem('POST', 'providers/enterprise/enterprise-openai', {
        secret: 'provider-openai.key',
      }),
      'provider-openai.key',
      fix,
    );
    refused(
      storedSecretOwnerProblem('POST', 'providers/enterprise/enterprise-openai', {
        secret: 'enterprise-openai.secret',
        headers: { 'X-A': { secret: 'mcp-docs.token' } },
      }),
      'mcp-docs.token',
      fix,
    );
    refused(
      storedSecretOwnerProblem('POST', 'providers/enterprise/bedrock', {
        bearerTokenSecret: 'enterprise-azure.secret',
      }),
      'enterprise-azure.secret',
      ownerFix('provider:enterprise-bedrock'),
    );
    expect(
      storedSecretOwnerProblem('POST', 'providers/enterprise/enterprise-openai', {
        secret: 'enterprise-openai.secret',
        headers: { 'X-A': { secret: 'enterprise-openai.header-x-a' }, 'X-B': 'plain' },
      }),
    ).toBeUndefined();
  });

  it('a hosted provider’s key, an MCP server’s token and the web search key naming another owner’s secret are refused', () => {
    refused(
      storedSecretOwnerProblem('POST', 'auth/anthropic', { secret: 'provider-openai.key' }),
      'provider-openai.key',
      ownerFix('provider:anthropic'),
    );
    expect(
      storedSecretOwnerProblem('POST', 'auth/anthropic', { secret: 'provider-anthropic.key' }),
    ).toBeUndefined();
    refused(
      storedSecretOwnerProblem('POST', 'mcp/servers/other', {
        url: 'https://x',
        secret: 'mcp-docs.token',
      }),
      'mcp-docs.token',
      ownerFix('mcp:other'),
    );
    expect(
      storedSecretOwnerProblem('POST', 'mcp/servers/docs', {
        url: 'https://x',
        secret: 'mcp-docs.token',
      }),
    ).toBeUndefined();
    refused(
      storedSecretOwnerProblem('PATCH', 'config/tools', {
        web: { search: { tokenFile: 'secrets/provider-openai.key' } },
      }),
      'provider-openai.key',
      ownerFix('web-search'),
    );
    expect(
      storedSecretOwnerProblem('PATCH', 'config/tools', {
        web: { search: { tokenFile: 'secrets/web-search-brave' } },
      }),
    ).toBeUndefined();
  });

  it('a name that gives no owner, no secret, and every other route are left to the gateway', () => {
    expect(
      storedSecretOwnerProblem('POST', 'providers/ollama', { secret: 'mine.secret' }),
    ).toBeUndefined();
    expect(
      storedSecretOwnerProblem('POST', 'providers/lmstudio', {
        baseUrl: 'http://127.0.0.1:1234/v1',
      }),
    ).toBeUndefined();
    expect(
      storedSecretOwnerProblem('POST', 'secrets/provider-openai.key', { value: 'x' }),
    ).toBeUndefined();
    expect(
      storedSecretOwnerProblem('GET', 'providers/ollama', { secret: 'provider-openai.key' }),
    ).toBeUndefined();
    expect(
      storedSecretOwnerProblem('POST', 'providers/ollama/test', { secret: 'provider-openai.key' }),
    ).toBeUndefined();
    expect(storedSecretOwnerProblem('POST', 'providers/ollama', null)).toBeUndefined();
  });
});
