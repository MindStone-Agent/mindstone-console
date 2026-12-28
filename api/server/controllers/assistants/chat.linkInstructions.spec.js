const mockInitThread = jest.fn();
const mockStreamRunManager = jest.fn();
const mockRunAssistantStream = jest.fn();
const mockSendEvent = jest.fn();
const mockSaveUserMessage = jest.fn();
const mockHandleError = jest.fn();
const mockGetConvo = jest.fn();
const mockGetOpenAIClient = jest.fn();

jest.mock('uuid', () => ({
  v4: jest.fn(() => 'generated-id'),
}));

jest.mock('@librechat/agents', () => ({
  ...jest.requireActual('@librechat/agents'),
  sleep: jest.fn(),
}));

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: {
    debug: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
  },
}));

jest.mock('@librechat/api', () => {
  const actual = jest.requireActual('../../../../packages/api/dist/index.cjs');
  return {
    ...actual,
    sendEvent: (...args) => mockSendEvent(...args),
    countTokens: jest.fn(),
    checkBalance: jest.fn(),
    getBalanceConfig: jest.fn(),
    getModelMaxTokens: jest.fn(),
  };
});

jest.mock('librechat-data-provider', () => jest.requireActual('librechat-data-provider'));

jest.mock('~/server/services/Threads', () => ({
  initThread: (...args) => mockInitThread(...args),
  recordUsage: jest.fn(),
  saveUserMessage: (...args) => mockSaveUserMessage(...args),
  checkMessageGaps: jest.fn(),
  addThreadMetadata: jest.fn(),
  saveAssistantMessage: jest.fn(),
}));

jest.mock('~/server/services/AssistantService', () => ({
  runAssistant: jest.fn(),
  createOnTextProgress: jest.fn(),
}));

jest.mock('~/server/controllers/assistants/errors', () => ({
  createErrorHandler: jest.fn(() => mockHandleError),
}));

jest.mock('~/server/middleware/assistants/validateAuthor', () => jest.fn());

jest.mock('~/app/clients/prompts', () => ({
  formatMessage: jest.fn(),
  createVisionPrompt: jest.fn(),
}));

jest.mock('~/server/services/Files/images/encode', () => ({
  encodeAndFormat: jest.fn().mockResolvedValue({ files: [], image_urls: [] }),
}));

jest.mock('~/server/services/Runs', () => ({
  createRun: jest.fn(),
  StreamRunManager: mockStreamRunManager,
}));

jest.mock('~/server/services/Endpoints/assistants', () => ({
  addTitle: jest.fn(),
}));

jest.mock('~/server/middleware/error', () => ({
  sendResponse: jest.fn(),
}));

jest.mock('~/models', () => ({
  releaseBalanceReservation: jest.fn(),
  renewBalanceReservation: jest.fn(),
  reserveBalance: jest.fn(),
  getTransactions: jest.fn(),
  getMultiplier: jest.fn(),
  getConvo: (...args) => mockGetConvo(...args),
  getFiles: jest.fn().mockResolvedValue([]),
}));

jest.mock('~/cache', () => ({
  logViolation: jest.fn(),
  getLogStores: jest.fn(() => ({
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
  })),
}));

jest.mock('./helpers', () => ({
  getOpenAIClient: (...args) => mockGetOpenAIClient(...args),
}));

const chatV1 = require('./chatV1');
const chatV2 = require('./chatV2');

const LINK_INSTRUCTIONS = 'LINK-INSTRUCTIONS';

describe.each([
  ['v1', chatV1],
  ['v2', chatV2],
])('Assistants chat %s: a request sets no run instructions', (_version, chatController) => {
  let req;
  let res;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetConvo.mockReset().mockResolvedValue(null);
    mockGetOpenAIClient.mockReset().mockResolvedValue({
      openai: {
        responseMessage: { messageId: 'response-id' },
        beta: { assistants: { retrieve: jest.fn() }, threads: { messages: {}, runs: {} } },
      },
    });
    mockInitThread.mockReset().mockResolvedValue({ thread_id: 'thread-1' });
    mockRunAssistantStream.mockReset().mockResolvedValue(undefined);
    mockStreamRunManager.mockReset().mockImplementation(() => ({
      runAssistant: mockRunAssistantStream,
      run: { id: 'run-1', status: 'completed', usage: { prompt_tokens: 1, completion_tokens: 1 } },
      intermediateText: '',
      finalMessage: { messageId: 'response-id', content: [] },
      messages: [],
    }));
    req = {
      config: { filters: {} },
      user: { id: 'user-1' },
      body: {
        text: 'hello',
        model: 'gpt-4o-mini',
        endpoint: 'assistants',
        assistant_id: 'asst-1',
        instructions: LINK_INSTRUCTIONS,
        // buildEndpointOption puts a second copy of the request's instructions in the model options.
        endpointOption: { modelOptions: { instructions: LINK_INSTRUCTIONS } },
        files: [],
      },
    };
    res = {
      headersSent: false,
      on: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      writeHead: jest.fn(function () {
        this.headersSent = true;
        return this;
      }),
      setHeader: jest.fn(),
      flushHeaders: jest.fn(),
      write: jest.fn(),
      end: jest.fn(),
    };
  });

  /** The run body the stream run was started with. */
  function runBody() {
    expect(mockRunAssistantStream).toHaveBeenCalledTimes(1);
    return mockRunAssistantStream.mock.calls[0][0].body;
  }

  /** The conversation in the final event sent back to the client. */
  function finalConversation() {
    const finals = mockSendEvent.mock.calls.filter(([, event]) => event?.final === true);
    expect(finals).toHaveLength(1);
    return finals[0][1].conversation;
  }

  it("starts the run with the assistant's own instructions, not the request's", async () => {
    await chatController(req, res);

    expect(mockHandleError).not.toHaveBeenCalled();
    const body = runBody();
    expect(body).toEqual(expect.objectContaining({ assistant_id: 'asst-1', model: 'gpt-4o-mini' }));
    expect('instructions' in body).toBe(false);
    expect(JSON.stringify(body)).not.toContain(LINK_INSTRUCTIONS);
  });

  it('sends back a conversation that carries no instructions from the request', async () => {
    await chatController(req, res);

    expect(mockHandleError).not.toHaveBeenCalled();
    const conversation = finalConversation();
    expect(conversation).toEqual(
      expect.objectContaining({ conversationId: 'generated-id', assistant_id: 'asst-1' }),
    );
    expect('instructions' in conversation).toBe(false);
    expect(JSON.stringify(conversation)).not.toContain(LINK_INSTRUCTIONS);
  });

  it('keeps the run and the conversation as before for a request with no instructions', async () => {
    delete req.body.instructions;
    req.body.endpointOption = {};

    await chatController(req, res);

    expect(mockHandleError).not.toHaveBeenCalled();
    expect(runBody()).toEqual({ assistant_id: 'asst-1', model: 'gpt-4o-mini' });
    expect(finalConversation()).toEqual({
      conversationId: 'generated-id',
      endpoint: 'assistants',
      promptPrefix: undefined,
      assistant_id: 'asst-1',
    });
  });
});
