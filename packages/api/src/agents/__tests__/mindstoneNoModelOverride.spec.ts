/**
 * What the Console sends the MindStone gateway for a chat turn, a title and a summary (console #250):
 * each body names the agent's own model (`mindstone/<id>`, `mindstone/title`, `mindstone/summary`)
 * and carries no second model anywhere (no `metadata.model`, no model under any other key). The
 * gateway decides which provider model an agent runs on; a body that named one would be asking it to
 * run another.
 *
 * Built from the MindStone endpoint's real configuration (`mindstone/librechat.yaml`) and the real
 * builders, against a local stub that records each body whole:
 * - the chat: the custom endpoint's own builder (`initializeCustom`) with the yaml's MindStone entry,
 *   then the chat model class a run uses;
 * - the title: the options built as the agents client's title step builds them (the endpoint's
 *   builder with the yaml's `titleModel`, the title-only options left out), then `Run.generateTitle`
 *   with the yaml's `titleMethod` on a run made with `Run.create`;
 * - the summary: the chat's options with the yaml's `summarization.model`, as the agents package's
 *   summarization does.
 * What this does not cover: a field the full run graph alone adds to a chat request. The live check
 * of a whole turn is the journey test's.
 */
import yaml from 'js-yaml';
import http from 'node:http';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { Providers, Run, getChatModelClass } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { TitleMethod } from '@librechat/agents';
import type { AddressInfo } from 'node:net';
import type { BaseInitializeParams } from '~/types';
import { initializeCustom } from '~/endpoints/custom/initialize';
import { getOpenAIConfig } from '~/endpoints/openai/config';
import { omitTitleOptions } from '~/agents/client';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

type Endpoint = {
  name: string;
  baseURL: string;
  apiKey: string;
  titleModel?: string;
  titleMethod?: TitleMethod;
  addParams?: Record<string, unknown>;
  headers: Record<string, string>;
};
const config = yaml.load(
  readFileSync(
    join(__dirname, '..', '..', '..', '..', '..', 'mindstone', 'librechat.yaml'),
    'utf8',
  ),
) as { endpoints: { custom: Endpoint[] }; summarization: { model: string } };
const MINDSTONE = config.endpoints.custom.find((endpoint) => endpoint.name === 'MindStone')!;

let server: http.Server;
let baseURL: string;
/** The body of each chat completion request the stub received, whole. */
let bodies: Record<string, unknown>[];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      // The builder also reads the endpoint's model list (GET /models): only the requests count.
      if (req.method === 'POST' && req.url === '/v1/chat/completions') bodies.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'c1',
          object: 'chat.completion',
          created: 1,
          model: body.model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Pump checks' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const env = { ...process.env };
beforeEach(() => {
  bodies = [];
  process.env.MINDSTONE_GATEWAY_TOKEN = 'service-token-synthetic';
  process.env.MINDSTONE_GATEWAY_URL = baseURL;
});
afterEach(() => {
  process.env = { ...env };
});

/** The request the agents client gives an endpoint's builder: the app config holds the yaml's entry. */
function initializeParams(model: string): BaseInitializeParams {
  const appConfig = {
    endpoints: { custom: [MINDSTONE] },
  } as unknown as AppConfig;
  return {
    req: {
      user: { id: 'u1', role: 'USER' },
      body: { conversationId: 'c1' },
      config: appConfig,
    } as unknown as BaseInitializeParams['req'],
    endpoint: MINDSTONE.name,
    model_parameters: { model },
    db: {} as BaseInitializeParams['db'],
  };
}

/** The client options a run's model is made from: the builder's llmConfig and its configuration. */
async function builtOptions(model: string): Promise<Record<string, unknown>> {
  const options = await initializeCustom(initializeParams(model));
  return { ...options.llmConfig, configuration: options.configOptions };
}

/** Every path in a body at which a key named `model` sits, other than the top-level one. */
function nestedModelKeys(value: unknown, path = ''): string[] {
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => {
    const here = path ? `${path}.${key}` : key;
    const own = key === 'model' && path !== '' ? [here] : [];
    return [...own, ...nestedModelKeys(inner, here)];
  });
}

/** The one body the stub saw: its model, and no other model anywhere in it. */
function expectOnlyModel(expected: string) {
  expect(bodies).toHaveLength(1);
  const [body] = bodies;
  expect(body.model).toBe(expected);
  expect((body.metadata as { model?: unknown } | undefined)?.model).toBeUndefined();
  expect(nestedModelKeys(body)).toEqual([]);
}

describe('no model override on the wire (#250)', () => {
  it('a chat turn names mindstone/researcher and sends no model override', async () => {
    const ChatModel = getChatModelClass(Providers.OPENAI);
    const options = await builtOptions('mindstone/researcher');
    await new ChatModel({ ...options, streaming: false } as never).invoke('hello');
    expect(bodies).toHaveLength(1);
    expectOnlyModel('mindstone/researcher');
  });

  it('a title request names mindstone/title and sends no model override', async () => {
    expect(MINDSTONE.titleModel).toBeDefined();
    const built = await builtOptions(MINDSTONE.titleModel as string);
    const clientOptions = Object.fromEntries(
      Object.entries(built).filter(([key]) => !omitTitleOptions.has(key)),
    );
    const run = await Run.create({
      runId: 'title-run',
      graphConfig: {
        type: 'standard',
        llmConfig: { ...built, provider: Providers.OPENAI } as never,
        tools: [],
        instructions: '',
      },
      returnContent: true,
    });
    const { title } = await run.generateTitle({
      provider: Providers.OPENAI,
      clientOptions: clientOptions as never,
      inputText: 'How do I check the pumps?',
      contentParts: [{ type: 'text', text: 'Check the pressure first.' }] as never,
      titleMethod: MINDSTONE.titleMethod,
      chainOptions: { runName: 'TitleRun', configurable: { thread_id: 'c1', user_id: 'u1' } },
    });
    expect(title).toBe('Pump checks');
    expectOnlyModel('mindstone/title');
  });

  it('a summary request names mindstone/summary and sends no model override', async () => {
    const ChatModel = getChatModelClass(Providers.OPENAI);
    const options = await builtOptions('mindstone/default');
    // The agents package's summarization reuses the agent's client options and names its own model.
    const summary = {
      ...options,
      streaming: false,
      model: config.summarization.model,
      modelName: config.summarization.model,
    };
    await new ChatModel(summary as never).invoke('summarize');
    expect(bodies).toHaveLength(1);
    expectOnlyModel('mindstone/summary');
  });

  it('the capture sees an override when one is sent', async () => {
    const { llmConfig, configOptions } = getOpenAIConfig(
      'service-token-synthetic',
      {
        modelOptions: { model: 'mindstone/default', user: 'u1' },
        reverseProxyUrl: baseURL,
        addParams: { ...MINDSTONE.addParams, metadata: { model: 'provider/model-x' } },
      },
      MINDSTONE.name,
    );
    const ChatModel = getChatModelClass(Providers.OPENAI);
    await new ChatModel({
      ...llmConfig,
      configuration: configOptions,
      streaming: false,
    } as never).invoke('hello');
    expect(bodies).toHaveLength(1);
    expect((bodies[0].metadata as { model?: unknown } | undefined)?.model).toBe('provider/model-x');
    expect(nestedModelKeys(bodies[0])).toEqual(['metadata.model']);
  });
});
