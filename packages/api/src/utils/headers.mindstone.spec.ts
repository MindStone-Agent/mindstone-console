/**
 * The MindStone identity signature at the model calls' final header pass (MindStone-Agent #394):
 * `resolveModelHeaders` (and `resolveConfigHeaders`, which uses it) signs the MindStone endpoint's
 * headers from `mindstone/librechat.yaml` after every placeholder, tenant included, is substituted.
 */
import yaml from 'js-yaml';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import type { RunLLMConfig } from '~/types';
import {
  IDENTITY_SIGNATURE_HEADER,
  MINDSTONE_IDENTITY_KEY_ENV,
  loadMindStoneIdentityKey,
  resetMindStoneIdentityKey,
} from './mindstoneIdentity';
import {
  parseSignature,
  receivedValues,
  testIdentityKey,
  verifiesFor,
} from './__tests__/helpers/identity';
import { resolveConfigHeaders, resolveModelHeaders } from './headers';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

type Endpoint = { name: string; headers: Record<string, string> };
const mindstoneYaml = yaml.load(
  readFileSync(join(__dirname, '..', '..', '..', '..', 'mindstone', 'librechat.yaml'), 'utf8'),
) as { endpoints: { custom: Endpoint[] } };
const MINDSTONE_HEADERS = mindstoneYaml.endpoints.custom.find(
  (e) => e.name === 'MindStone',
)!.headers;

const user = { id: '6650f1c2a9b3e4d5f6a7b8c9', role: 'USER' };
const body = {
  conversationId: '3f0c2b9e-8d1a-4c57-9e0b-6a2f1d4c8b7e',
  userParentMessageId: '00000000-0000-0000-0000-000000000000',
};

let publicKey: ReturnType<typeof testIdentityKey>['publicKey'];
let privateKey: string;

beforeEach(() => {
  ({ privateKey, publicKey } = testIdentityKey());
  process.env[MINDSTONE_IDENTITY_KEY_ENV] = privateKey;
  resetMindStoneIdentityKey();
});
afterEach(() => {
  delete process.env[MINDSTONE_IDENTITY_KEY_ENV];
  resetMindStoneIdentityKey();
});

/** The five values as the gateway would receive them from this header map. */
const valuesOf = (headers: Record<string, string>) =>
  receivedValues(Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])));

describe('resolveModelHeaders signs the MindStone endpoint’s headers', () => {
  it('a chat call: signed over the model and the values exactly as resolved', () => {
    const resolved = resolveModelHeaders({
      headers: { ...MINDSTONE_HEADERS },
      user,
      body,
      model: 'mindstone/default',
    });
    expect(resolved['x-mindstone-user-id']).toBe(user.id);
    expect(resolved['x-mindstone-user-role']).toBe('USER');
    expect(resolved['x-mindstone-conversation-id']).toBe(body.conversationId);
    const header = resolved[IDENTITY_SIGNATURE_HEADER];
    expect(typeof header).toBe('string');
    expect(parseSignature(header)).toMatchObject({ scope: 'chat', model: 'mindstone/default' });
    expect(verifiesFor(header, publicKey, { values: valuesOf(resolved) })).toBe(true);
  });

  it('another endpoint’s headers are left unsigned', () => {
    const resolved = resolveModelHeaders({
      headers: {
        'X-Conversation-Id': '{{LIBRECHAT_BODY_CONVERSATIONID}}',
        'X-User-Id': '{{LIBRECHAT_USER_ID}}',
      },
      user,
      body,
      model: 'gpt-4o',
    });
    expect(resolved).toEqual({ 'X-Conversation-Id': body.conversationId, 'X-User-Id': user.id });
  });

  it('a signature header set in the config is replaced by the Console’s own', () => {
    const resolved = resolveModelHeaders({
      headers: {
        ...MINDSTONE_HEADERS,
        'X-Mindstone-Identity-Signature': 'v1;kid=0000000000000000;forged',
      },
      user,
      body,
      model: 'mindstone/default',
    });
    const names = Object.keys(resolved).filter(
      (n) => n.toLowerCase() === IDENTITY_SIGNATURE_HEADER,
    );
    expect(names).toEqual([IDENTITY_SIGNATURE_HEADER]);
    expect(
      verifiesFor(resolved[IDENTITY_SIGNATURE_HEADER], publicKey, { values: valuesOf(resolved) }),
    ).toBe(true);
  });

  it('signs after tenant substitution: the signature covers the tenant as sent', () => {
    const resolved = resolveModelHeaders({
      headers: {
        ...MINDSTONE_HEADERS,
        'x-mindstone-conversation-id':
          '{{LIBRECHAT_USER_TENANT_ID}}-{{LIBRECHAT_BODY_CONVERSATIONID}}',
      },
      user,
      tenantId: 'tenant-7',
      body,
      model: 'mindstone/default',
    });
    expect(resolved['x-mindstone-conversation-id']).toBe(`tenant-7-${body.conversationId}`);
    expect(
      verifiesFor(resolved[IDENTITY_SIGNATURE_HEADER], publicKey, { values: valuesOf(resolved) }),
    ).toBe(true);
  });
});

describe('resolveConfigHeaders', () => {
  const config = (model: string) =>
    ({
      model,
      configuration: { defaultHeaders: { ...MINDSTONE_HEADERS } },
    }) as unknown as RunLLMConfig;
  const headersOf = (llmConfig: RunLLMConfig) =>
    (llmConfig.configuration as { defaultHeaders: Record<string, string> }).defaultHeaders;

  it('signs a title call with the title model', () => {
    const llmConfig = config('mindstone/title');
    resolveConfigHeaders({ llmConfig, user, body });
    expect(parseSignature(headersOf(llmConfig)[IDENTITY_SIGNATURE_HEADER])?.model).toBe(
      'mindstone/title',
    );
  });

  it('falls back to modelName, and to no model', () => {
    const named = {
      modelName: 'mindstone/research',
      configuration: { defaultHeaders: { ...MINDSTONE_HEADERS } },
    } as unknown as RunLLMConfig;
    resolveConfigHeaders({ llmConfig: named, user, body });
    expect(parseSignature(headersOf(named)[IDENTITY_SIGNATURE_HEADER])?.model).toBe(
      'mindstone/research',
    );
    const none = {
      configuration: { defaultHeaders: { ...MINDSTONE_HEADERS } },
    } as unknown as RunLLMConfig;
    resolveConfigHeaders({ llmConfig: none, user, body });
    expect(parseSignature(headersOf(none)[IDENTITY_SIGNATURE_HEADER])?.model).toBeNull();
  });

  it('one signature per run: a config resolved again keeps the same map and signature', () => {
    const llmConfig = config('mindstone/default');
    resolveConfigHeaders({ llmConfig, user, body });
    const first = headersOf(llmConfig);
    const signature = first[IDENTITY_SIGNATURE_HEADER];
    resolveConfigHeaders({ llmConfig, user, body });
    expect(headersOf(llmConfig)).toBe(first);
    expect(headersOf(llmConfig)[IDENTITY_SIGNATURE_HEADER]).toBe(signature);
  });

  it('a conversation id of ${MINDSTONE_IDENTITY_SIGNING_KEY} stays literal, and the key is gone from process.env', () => {
    const llmConfig = {
      model: 'mindstone/default',
      configuration: {
        defaultHeaders: {
          ...MINDSTONE_HEADERS,
          // An admin-written template naming the variable: it must not expand to the key either.
          'x-probe': '${MINDSTONE_IDENTITY_SIGNING_KEY}',
        },
      },
    } as unknown as RunLLMConfig;
    resolveConfigHeaders({
      llmConfig,
      user,
      body: { ...body, conversationId: '${MINDSTONE_IDENTITY_SIGNING_KEY}' },
    });
    const headers = headersOf(llmConfig);
    expect(headers['x-mindstone-conversation-id']).toBe('${MINDSTONE_IDENTITY_SIGNING_KEY}');
    const seed = privateKey.slice('ed25519-priv:'.length);
    for (const value of Object.values(headers)) {
      expect(value).not.toContain(seed);
    }
    expect(process.env[MINDSTONE_IDENTITY_KEY_ENV]).toBeUndefined();
    expect(
      verifiesFor(headers[IDENTITY_SIGNATURE_HEADER], publicKey, { values: valuesOf(headers) }),
    ).toBe(true);
  });

  it('after the server loads the key, nothing can read it from process.env', () => {
    expect(loadMindStoneIdentityKey()).toBe('loaded');
    expect(process.env[MINDSTONE_IDENTITY_KEY_ENV]).toBeUndefined();
  });
});
