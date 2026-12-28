/**
 * A MindStone run and its one `chat` signature (MindStone-Agent #394), with the MindStone endpoint's
 * real configuration (`mindstone/librechat.yaml`), the real client config builder and the real chat
 * model class the run uses, against a stub gateway that records what arrives on the wire.
 *
 * - One signature per run: a run's header map is resolved once, and every call of the run (a
 *   self-summary, the chat, a second call) carries the same signature.
 * - The window bound, computed: the gateway accepts a `chat` signature for 300 s. A run's calls are
 *   at most a summary and then the chat (the gateway returns no tool calls), so the gap from the
 *   signature to the start of the last call is the summary's limit plus whatever retries add:
 *   gap = summary limit + timeout x maxRetries + backoff, which must be at most 270 s (30 s margin).
 *   maxRetries, the timeout and the backoff are read from the model the configuration builds.
 *   One path is outside this bound: the agents package's context-overflow recovery can summarize
 *   and call the model again in the same run (at most twice). A call that starts after the window
 *   is refused by the gateway with identity_signature_expired, and the user sends it again: it
 *   fails closed, never accepted late.
 * - The measured run: a summary that takes a while, then the chat; the gap is measured at the stub.
 *   MINDSTONE_WINDOW_MEASURE_MS sets the summary's delay (default 1500 ms; the PR body records a run
 *   at the gateway's full 180 s).
 */
import yaml from 'js-yaml';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Providers, getChatModelClass } from '@librechat/agents';
import type { AddressInfo } from 'node:net';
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
import { getOpenAIConfig } from '~/endpoints/openai/config';
import { resolveConfigHeaders } from '~/utils/headers';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

/**
 * The gateway's limit on a summary request: MindStone-Agent's `SUMMARY_TIMEOUT_MS` in
 * packages/mindstone-gateway/src/index.ts, 180_000 at the gateway release this Console is built against (#559 at
 * 1e7401d5, line 1600). Pinned here; with MINDSTONE_AGENT_DIR set to a gateway checkout, the test below reads the
 * constant from its source and fails if it differs, so a change on the gateway can't pass unnoticed.
 */
const SUMMARY_LIMIT_S = 180;
/** The gateway's `chat` window, back from now (docs/gateway/SIGNED_IDENTITY.md section 4). */
const CHAT_WINDOW_S = 300;
/** The most the computed gap may be: the window less a 30 s margin for local overhead. */
const GAP_MAX_S = 270;
/** LangChain's retry backoff (p-retry): 1 s, doubling, each wait up to 2x with randomize on. */
const BACKOFF_MIN_MS = 1000;
const BACKOFF_FACTOR = 2;
const BACKOFF_RANDOMIZE_MAX = 2;

type Endpoint = {
  name: string;
  baseURL: string;
  apiKey: string;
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

/** The OpenAI client the agents package builds on, for its default timeout. */
const openAIDefaultTimeoutMs = async (): Promise<number> => {
  const agentsDir = dirname(require.resolve('@librechat/agents'));
  const openai = (await import(require.resolve('openai', { paths: [agentsDir] }))) as {
    OpenAI: { DEFAULT_TIMEOUT: number };
  };
  return openai.OpenAI.DEFAULT_TIMEOUT;
};

/**
 * The run's model parameters, as the MindStone custom endpoint builds them: the real
 * getOpenAIConfig with the endpoint's addParams and header templates (custom/initialize.ts).
 */
function runModelParameters(baseURL: string, model = 'mindstone/default'): Record<string, unknown> {
  const { llmConfig, configOptions } = getOpenAIConfig(
    'service-token-synthetic',
    {
      modelOptions: { model, user: 'u1' },
      reverseProxyUrl: baseURL,
      addParams: MINDSTONE.addParams,
      headers: { ...MINDSTONE.headers },
    },
    MINDSTONE.name,
  );
  return { ...llmConfig, configuration: configOptions };
}

type Arrival = { at: number; model: string; headers: http.IncomingHttpHeaders };
let server: http.Server;
let baseURL: string;
let arrivals: Arrival[];
let summaryDelayMs = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      arrivals.push({ at: Date.now(), model: body.model, headers: req.headers });
      const answer = () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'c1',
            object: 'chat.completion',
            created: 1,
            model: body.model,
            choices: [
              { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      };
      if (body.model === config.summarization.model && summaryDelayMs > 0) {
        setTimeout(answer, summaryDelayMs);
      } else {
        answer();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

let publicKey: ReturnType<typeof testIdentityKey>['publicKey'];
beforeEach(() => {
  arrivals = [];
  summaryDelayMs = 0;
  const key = testIdentityKey();
  publicKey = key.publicKey;
  process.env[MINDSTONE_IDENTITY_KEY_ENV] = key.privateKey;
  resetMindStoneIdentityKey();
});
afterEach(() => {
  delete process.env[MINDSTONE_IDENTITY_KEY_ENV];
  resetMindStoneIdentityKey();
});

const user = { id: '6650f1c2a9b3e4d5f6a7b8c9', role: 'USER' };
const requestBody = {
  conversationId: '3f0c2b9e-8d1a-4c57-9e0b-6a2f1d4c8b7e',
  userParentMessageId: '00000000-0000-0000-0000-000000000000',
};

/** Resolves a run's headers once (run.ts), then builds its chat model and its self-summary's. */
function resolvedRun() {
  const modelParameters = runModelParameters(baseURL);
  resolveConfigHeaders({
    llmConfig: modelParameters as never,
    user,
    body: requestBody,
  });
  const ChatModel = getChatModelClass(Providers.OPENAI);
  const chatOptions = { ...modelParameters, streaming: false };
  // The self-summary reuses the agent's client options and names its own model (the agents
  // package's buildSummarizationClientConfig: `{ ...agentContext.clientOptions }`, then model).
  const summaryOptions = {
    ...chatOptions,
    model: config.summarization.model,
    modelName: config.summarization.model,
  };
  return {
    modelParameters,
    chat: new ChatModel(chatOptions as never),
    summary: new ChatModel(summaryOptions as never),
  };
}

describe('one signature per run', () => {
  it('a self-summary, the chat and a second call all carry the one signature, valid for what was sent', async () => {
    const { chat, summary } = resolvedRun();
    await summary.invoke('summarize');
    await chat.invoke('hello');
    await chat.invoke('hello again');
    expect(arrivals).toHaveLength(3);
    const signatures = arrivals.map((arrival) => arrival.headers[IDENTITY_SIGNATURE_HEADER]);
    expect(new Set(signatures).size).toBe(1);
    for (const arrival of arrivals) {
      expect(
        verifiesFor(arrival.headers[IDENTITY_SIGNATURE_HEADER], publicKey, {
          values: receivedValues(arrival.headers),
        }),
      ).toBe(true);
    }
    expect(receivedValues(arrivals[1].headers)).toEqual([
      user.id,
      'USER',
      requestBody.conversationId,
      'full',
      requestBody.userParentMessageId,
    ]);
  });

  it('records the model a self-summary carries: the chat’s, while its body names the summary model', async () => {
    const { summary } = resolvedRun();
    await summary.invoke('summarize');
    expect(arrivals[0].model).toBe('mindstone/summary');
    // The gateway's summary predicate exempts this request from the model rule.
    expect(parseSignature(arrivals[0].headers[IDENTITY_SIGNATURE_HEADER])?.model).toBe(
      'mindstone/default',
    );
  });
});

describe('the window bound, computed from the configuration the run uses', () => {
  it(`summary limit + timeout x maxRetries + backoff <= ${GAP_MAX_S} s`, async () => {
    const { chat } = resolvedRun();
    const model = chat as unknown as { caller: { maxRetries: number }; timeout?: number };
    const maxRetries = model.caller.maxRetries;
    const timeoutMs = model.timeout ?? (await openAIDefaultTimeoutMs());
    let backoffMs = 0;
    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      backoffMs += BACKOFF_MIN_MS * BACKOFF_FACTOR ** attempt * BACKOFF_RANDOMIZE_MAX;
    }
    const gapS = SUMMARY_LIMIT_S + (timeoutMs / 1000) * maxRetries + backoffMs / 1000;
    // The inputs, for the record.
    process.stdout.write(
      `window bound inputs: summaryLimit=${SUMMARY_LIMIT_S}s timeout=${timeoutMs / 1000}s maxRetries=${maxRetries} backoff=${backoffMs / 1000}s gap=${gapS}s (max ${GAP_MAX_S}s of the ${CHAT_WINDOW_S}s window)\n`,
    );
    expect(gapS).toBeLessThanOrEqual(GAP_MAX_S);
  });

  it('maxRetries for the MindStone endpoint is a client option, never sent to the gateway', async () => {
    let sentBody = '';
    const recorder = http.createServer((req, res) => {
      req.on('data', (chunk) => (sentBody += chunk));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'c1',
            object: 'chat.completion',
            created: 1,
            model: 'm',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => recorder.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(recorder.address() as AddressInfo).port}/v1`;
    const ChatModel = getChatModelClass(Providers.OPENAI);
    const params = runModelParameters(url);
    await new ChatModel({ ...params, streaming: false } as never).invoke('hi');
    await new Promise((resolve) => recorder.close(resolve));
    expect(sentBody).not.toMatch(/maxRetries|max_retries/);
  });
});

const gatewayDir = process.env.MINDSTONE_AGENT_DIR;
/** Runs only with MINDSTONE_AGENT_DIR set to a MindStone-Agent checkout. */
const describeWithGateway = gatewayDir ? describe : describe.skip;
describeWithGateway('the summary limit is the gateway’s', () => {
  it('SUMMARY_LIMIT_S equals the gateway source’s SUMMARY_TIMEOUT_MS', () => {
    const source = readFileSync(
      join(gatewayDir as string, 'packages', 'mindstone-gateway', 'src', 'index.ts'),
      'utf8',
    );
    const match = /const SUMMARY_TIMEOUT_MS = ([0-9_]+);/.exec(source);
    expect(match).not.toBeNull();
    expect(Number((match as RegExpExecArray)[1].replace(/_/g, '')) / 1000).toBe(SUMMARY_LIMIT_S);
  });
});

describe('the measured run (a summary, then the chat)', () => {
  const delayMs = Number(process.env.MINDSTONE_WINDOW_MEASURE_MS ?? 1500);
  it(
    `the chat starts within the window: measured with a ${delayMs} ms summary`,
    async () => {
      summaryDelayMs = delayMs;
      const { chat, summary } = resolvedRun();
      await summary.invoke('summarize');
      await chat.invoke('hello');
      const ts = parseSignature(arrivals[1].headers[IDENTITY_SIGNATURE_HEADER])!.ts;
      const gapS = (arrivals[1].at - ts * 1000) / 1000;
      const overheadS = gapS - delayMs / 1000;
      process.stdout.write(
        `measured run: summary ${delayMs} ms, chat started ${gapS.toFixed(3)} s after the signature's ts (overhead ${overheadS.toFixed(3)} s; at the ${SUMMARY_LIMIT_S} s limit: ${(SUMMARY_LIMIT_S + overheadS).toFixed(3)} s)\n`,
      );
      // ts is whole seconds, so up to 1 s of the gap is rounding.
      expect(overheadS).toBeLessThan(5);
      expect(SUMMARY_LIMIT_S + overheadS).toBeLessThanOrEqual(GAP_MAX_S);
      expect(gapS).toBeLessThanOrEqual(CHAT_WINDOW_S);
    },
    delayMs + 30_000,
  );
});
