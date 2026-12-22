/**
 * The MindStone endpoint's fetch turns the gateway's `agent_unavailable` refusal into the reply (console #263), built
 * from the endpoint's real configuration (mindstone/librechat.yaml) and the real `initializeCustom`, with
 * the chat model class a run uses, against a local stub that refuses every chat as the gateway refuses a User agent
 * the caller doesn't own.
 */
import yaml from 'js-yaml';
import http from 'node:http';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { Providers, getChatModelClass } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { AddressInfo } from 'node:net';
import type { BaseInitializeParams } from '~/types';
import { initializeCustom } from '~/endpoints/custom/initialize';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

type Endpoint = { name: string; headers: Record<string, string> };
const config = yaml.load(
  readFileSync(join(__dirname, '..', '..', '..', '..', 'mindstone', 'librechat.yaml'), 'utf8'),
) as { endpoints: { custom: Endpoint[] } };
const MINDSTONE = config.endpoints.custom.find((endpoint) => endpoint.name === 'MindStone')!;

let server: http.Server;
let baseURL: string;
let chats = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        chats += 1;
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'there is no agent with that id that this request can use',
              type: 'invalid_request_error',
              code: 'agent_unavailable',
            },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [] }));
    });
  });
  // Inside an assigned range when MINDSTONE_SMOKE_PORT_BASE gives one (the base plus 40); else any free port.
  const portBase = Number(process.env.MINDSTONE_SMOKE_PORT_BASE);
  const port = Number.isInteger(portBase) && portBase > 0 ? portBase + 40 : 0;
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const env = { ...process.env };
beforeEach(() => {
  chats = 0;
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_GATEWAY_URL = baseURL;
});
afterEach(() => {
  process.env = { ...env };
});

async function chatModel(model: string, streaming: boolean) {
  const options = await initializeCustom({
    req: {
      user: { id: 'u1', role: 'USER' },
      body: { conversationId: 'c1' },
      config: { endpoints: { custom: [MINDSTONE] } } as unknown as AppConfig,
    } as unknown as BaseInitializeParams['req'],
    endpoint: MINDSTONE.name,
    model_parameters: { model },
    db: {} as BaseInitializeParams['db'],
  });
  const ChatModel = getChatModelClass(Providers.OPENAI);
  return new ChatModel({
    ...options.llmConfig,
    configuration: options.configOptions,
    streaming,
  } as never);
}

const TEXT = "The agent ua-other000001 isn't available. Start a new chat with another agent.";

describe("the MindStone endpoint and the gateway's agent_unavailable refusal (console #263)", () => {
  it('a chat the gateway refuses is answered with the sentence, not a provider failure', async () => {
    // A provider failure is caught and compared, so it fails the assertion rather than the test's run.
    const reply = await (await chatModel('mindstone/ua-other000001', false))
      .invoke('hello')
      .catch((error: Error) => ({ content: `failed: ${error.message}` }));
    expect(chats).toBe(1);
    expect(reply.content).toBe(TEXT);
  });

  it('the same for a streamed chat', async () => {
    let text = '';
    try {
      for await (const chunk of await (
        await chatModel('mindstone/ua-other000001', true)
      ).stream('hello')) {
        text += typeof chunk.content === 'string' ? chunk.content : '';
      }
    } catch (error) {
      text = `failed: ${(error as Error).message}`;
    }
    expect(chats).toBe(1);
    expect(text).toBe(TEXT);
  });
});
