/**
 * The MindStone model menu's request (MindStone-Agent #394): `fetchModels` resolves the MindStone
 * endpoint's headers for the signed-in user and signs them with no model, `chat` scope, as the
 * gateway's `GET /v1/models` takes them.
 */
import axios from 'axios';
import yaml from 'js-yaml';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  IDENTITY_SIGNATURE_HEADER,
  MINDSTONE_IDENTITY_KEY_ENV,
  resetMindStoneIdentityKey,
} from '~/utils/mindstoneIdentity';
import {
  parseSignature,
  receivedValues,
  testIdentityKey,
  verifiesFor,
} from '~/utils/__tests__/helpers/identity';
import { fetchModels } from './models';

jest.mock('axios');
jest.mock('~/auth', () => ({
  validateEndpointURL: jest.fn().mockResolvedValue(undefined),
  createSSRFSafeAgents: jest.fn(() => ({})),
}));
jest.mock('~/cache', () => ({
  standardCache: jest.fn(() => ({ get: jest.fn().mockResolvedValue(undefined), set: jest.fn() })),
  tokenConfigCache: jest.fn(() => ({
    get: jest.fn().mockResolvedValue(undefined),
    set: jest.fn(),
  })),
}));
jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockedAxios = axios as jest.Mocked<typeof axios>;
const config = yaml.load(
  readFileSync(join(__dirname, '..', '..', '..', '..', 'mindstone', 'librechat.yaml'), 'utf8'),
) as { endpoints: { custom: { name: string; headers: Record<string, string> }[] } };
const HEADERS = config.endpoints.custom.find((e) => e.name === 'MindStone')!.headers;

beforeEach(() => {
  mockedAxios.get.mockReset().mockResolvedValue({ data: { data: [{ id: 'mindstone/default' }] } });
  delete process.env[MINDSTONE_IDENTITY_KEY_ENV];
  resetMindStoneIdentityKey();
});

it('the model list is signed for the signed-in user, with no model, and valid for what is sent', async () => {
  const { privateKey, publicKey } = testIdentityKey();
  process.env[MINDSTONE_IDENTITY_KEY_ENV] = privateKey;
  const models = await fetchModels({
    user: '6650f1c2a9b3e4d5f6a7b8c9',
    userObject: { id: '6650f1c2a9b3e4d5f6a7b8c9', role: 'ADMIN' },
    apiKey: 'service-token-synthetic',
    baseURL: 'http://gateway.test:19789/v1',
    name: 'MindStone',
    headers: { ...HEADERS },
  });
  expect(models).toEqual(['mindstone/default']);
  const [url, options] = mockedAxios.get.mock.calls[0];
  expect(url).toBe('http://gateway.test:19789/v1/models');
  const sent = Object.fromEntries(
    Object.entries(options!.headers as Record<string, string>).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  const header = sent[IDENTITY_SIGNATURE_HEADER];
  expect(typeof header).toBe('string');
  expect(parseSignature(header)).toMatchObject({ scope: 'chat', model: null, nonce: null });
  expect(sent['x-mindstone-user-id']).toBe('6650f1c2a9b3e4d5f6a7b8c9');
  expect(sent['x-mindstone-user-role']).toBe('ADMIN');
  expect(verifiesFor(header, publicKey, { values: receivedValues(sent) })).toBe(true);
  expect(process.env[MINDSTONE_IDENTITY_KEY_ENV]).toBeUndefined();
});

it('another endpoint’s model list gets no signature, and a configured one is dropped', async () => {
  const { privateKey } = testIdentityKey();
  process.env[MINDSTONE_IDENTITY_KEY_ENV] = privateKey;
  await fetchModels({
    user: 'u1',
    userObject: { id: 'u1' },
    apiKey: 'k',
    baseURL: 'https://api.example.com/v1',
    name: 'Other',
    headers: { 'X-User': '{{LIBRECHAT_USER_ID}}', [IDENTITY_SIGNATURE_HEADER]: 'v1;forged' },
  });
  const [, options] = mockedAxios.get.mock.calls[0];
  const names = Object.keys(options!.headers as Record<string, string>).map((n) => n.toLowerCase());
  expect(names).not.toContain(IDENTITY_SIGNATURE_HEADER);
  expect((options!.headers as Record<string, string>)['X-User']).toBe('u1');
});
