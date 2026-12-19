/**
 * The MCP servers page: a server is added by name and address, with its token
 * stored first and only named after; its tools are listed on request, with the
 * text the agent would be told, and allowed or removed one at a time by the
 * hash of that text; nothing changes without advanced settings.
 */
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MindStoneMcpView, { MCP_SERVER_NAME, mcpSecretName } from '../McpView';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
jest.mock('~/hooks', () => {
  const localize = (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key;
  return { useLocalize: () => localize };
});

const BASE = '/api/mindstone/admin';
const HASH_ECHO = 'a'.repeat(64);
const HASH_SEARCH = 'b'.repeat(64);
const HASH_ECHO_NEW = 'c'.repeat(64);
const SCHEMA = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
const ECHO = {
  name: 'echo',
  agentName: 'mcp_docs_echo',
  description: 'Echo the text back.',
  inputSchema: SCHEMA,
  schemaHash: HASH_ECHO,
};
const OFFER_ECHO = { ...ECHO, allowed: false };
const OFFER_SEARCH = {
  name: 'search',
  agentName: 'mcp_docs_search',
  description: 'Search the docs.',
  inputSchema: { type: 'object', properties: {} },
  schemaHash: HASH_SEARCH,
  allowed: false,
};
type Server = { id: string; url: string; secret?: string; tools: (typeof ECHO)[] };
let servers: Server[];
let advanced: boolean;

const DOCS: Server = { id: 'docs', url: 'https://mcp.example/mcp', tools: [] };
/** The gateway's 409 (name_folded) when storing a secret whose name another stored secret's name folds onto. */
const nameFolded = (name: string) =>
  `another stored secret's name differs from ${name} only in case or in letters the gateway host's filesystem treats as the same; remove or rename that one on the gateway host, then store this one`;
/** The gateway's 409 (name_folded) when deleting a name no stored secret has exactly, but another one's folds onto. */
const nameFoldedDelete = (name: string) =>
  `no stored secret is named exactly ${name}; another one's name differs from it only in case or in letters the gateway host's filesystem treats as the same, and it is left as it is`;

function arrange() {
  mockGet.mockImplementation(async (url: string) => {
    if (url === `${BASE}/mcp`) return { servers };
    if (url === `${BASE}/permissions`) return { permissions: { advancedSettings: advanced } };
    throw new Error(`unexpected GET ${url}`);
  });
}

function renderPage() {
  return render(
    <MemoryRouter>
      <MindStoneMcpView />
    </MemoryRouter>,
  );
}

async function fillForm(values: { name: string; address: string; token?: string }) {
  const form = await screen.findByTestId('ms-mcp-add-form');
  const [name, address] = within(form).getAllByRole('textbox');
  fireEvent.change(name, { target: { value: values.name } });
  fireEvent.change(address, { target: { value: values.address } });
  if (values.token !== undefined) {
    fireEvent.change(within(form).getByLabelText(/com_mindstone_mcp_token/), {
      target: { value: values.token },
    });
  }
  return { form, add: within(form).getByRole('button', { name: 'com_mindstone_mcp_add' }) };
}

const showTools = (row: HTMLElement, id = 'docs') =>
  fireEvent.click(
    within(row).getByRole('button', { name: `com_mindstone_mcp_show_tools_of ${id}` }),
  );
const postedTo = () => mockPost.mock.calls.map((call) => call[0]);

beforeEach(() => {
  jest.clearAllMocks();
  servers = [];
  advanced = true;
  arrange();
});

describe('names', () => {
  it('takes the names the gateway takes', () => {
    expect(MCP_SERVER_NAME.test('docs-1')).toBe(true);
    for (const bad of ['', 'Docs', '-docs', 'a b', 'a.b', 'x'.repeat(33)]) {
      expect(MCP_SERVER_NAME.test(bad)).toBe(false);
    }
  });

  it("names a server's stored token after the server", () => {
    expect(mcpSecretName('docs')).toBe('mcp-docs.token');
  });
});

describe('the MCP servers page', () => {
  it('says so when there are no servers, and that the agent has no outside tools', async () => {
    renderPage();
    expect(await screen.findByText('com_mindstone_mcp_none')).toBeInTheDocument();
    expect(screen.getByText('com_mindstone_mcp_list 0')).toBeInTheDocument();
  });

  it('shows no count before the list has loaded, and none when it cannot be loaded', async () => {
    mockGet.mockRejectedValue({ response: { data: { message: 'Forbidden' } } });
    renderPage();
    expect(screen.getByText('com_ui_loading')).toBeInTheDocument();
    // The Console's own refusals carry `message`, not `error`.
    expect(await screen.findByText('Forbidden')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Forbidden');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByText('com_mindstone_mcp_list 0')).not.toBeInTheDocument();
    expect(screen.queryByText('com_mindstone_mcp_none')).not.toBeInTheDocument();
  });

  it('stores the token first, then adds the server naming the stored secret, never the token', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        servers = [{ ...DOCS, secret: 'mcp-docs.token' }];
      }
      return url.endsWith('/discover') ? { tools: [] } : { ok: true };
    });
    renderPage();
    const { form, add } = await fillForm({
      name: 'docs',
      address: 'https://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    expect(within(form).getByLabelText(/com_mindstone_mcp_token/)).toHaveAttribute(
      'type',
      'password',
    );
    fireEvent.click(add);

    await screen.findByText('com_mindstone_mcp_added docs');
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_mcp_added docs');
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
    // The token, the server, and then its tools are asked for without another click.
    await waitFor(() =>
      expect(postedTo()).toEqual([
        `${BASE}/secrets/mcp-docs.token`,
        `${BASE}/mcp/servers/docs`,
        `${BASE}/mcp/servers/docs/discover`,
      ]),
    );
    expect(mockPost.mock.calls[0][1]).toEqual({ value: 'TOKEN-123' });
    expect(mockPost.mock.calls[1][1]).toEqual({
      url: 'https://mcp.example/mcp',
      secret: 'mcp-docs.token',
    });
    expect(JSON.stringify(mockPost.mock.calls[1])).not.toContain('TOKEN-123');
    // The typed token is gone from the page once it is stored, and the new server is listed.
    expect(within(form).getByLabelText(/com_mindstone_mcp_token/)).toHaveValue('');
    expect(await screen.findByTestId('ms-mcp-server-docs')).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('adds a server with no token without storing a secret, on Enter too', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderPage();
    const { form } = await fillForm({ name: 'open', address: 'https://open.example/mcp' });
    fireEvent.submit(form);

    await screen.findByText('com_mindstone_mcp_added open');
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    expect(mockPost.mock.calls[1]).toEqual([`${BASE}/mcp/servers/open/discover`, {}]);
    expect(mockPost.mock.calls[0]).toEqual([
      `${BASE}/mcp/servers/open`,
      { url: 'https://open.example/mcp' },
    ]);
  });

  it('keeps Add off for a name the gateway would refuse, and says what a name is', async () => {
    renderPage();
    const { form, add } = await fillForm({ name: 'Not Valid', address: 'https://mcp.example/mcp' });
    expect(add).toBeDisabled();
    expect(screen.getByTestId('ms-mcp-name-invalid')).toBeInTheDocument();
    fireEvent.submit(form);
    expect(mockPost).not.toHaveBeenCalled();
    fireEvent.change(within(form).getAllByRole('textbox')[0], { target: { value: 'valid-1' } });
    expect(add).toBeEnabled();
    expect(screen.queryByTestId('ms-mcp-name-invalid')).not.toBeInTheDocument();
  });

  it('does not save over a server that is already set up', async () => {
    servers = [{ ...DOCS, secret: 'mcp-docs.token', tools: [ECHO] }];
    renderPage();
    await screen.findByTestId('ms-mcp-server-docs');
    const { form, add } = await fillForm({
      name: 'docs',
      address: 'https://other.example/mcp',
      token: 'NEW-TOKEN',
    });
    expect(add).toBeDisabled();
    expect(screen.getByTestId('ms-mcp-name-taken')).toHaveTextContent(
      'com_mindstone_mcp_name_taken docs',
    );
    fireEvent.submit(form);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('takes the token back when the server is refused after the token was stored', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        throw { response: { status: 400, data: { error: 'url must use https' } } };
      }
      return { ok: true };
    });
    mockDelete.mockResolvedValue({ ok: true });
    renderPage();
    const { form, add } = await fillForm({
      name: 'docs',
      address: 'http://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    fireEvent.click(add);

    expect(await screen.findByText('url must use https')).toBeInTheDocument();
    expect(mockDelete.mock.calls).toEqual([[`${BASE}/secrets/mcp-docs.token`]]);
    // What was typed stays for another try.
    expect(within(form).getByLabelText(/com_mindstone_mcp_token/)).toHaveValue('TOKEN-123');
  });

  it('says the token is still stored when it cannot be taken back', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        throw {
          response: { status: 403, data: { error: 'needs the advanced-settings permission' } },
        };
      }
      return { ok: true };
    });
    mockDelete.mockRejectedValue({ response: { status: 403, data: { error: 'no' } } });
    renderPage();
    const { add } = await fillForm({
      name: 'docs',
      address: 'https://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    fireEvent.click(add);
    // The delete's own refusal follows the note.
    expect(
      await screen.findByText(
        'needs the advanced-settings permission com_mindstone_mcp_token_kept mcp-docs.token no',
      ),
    ).toBeInTheDocument();
  });

  it("shows the gateway's sentence when it refuses to store the token (409)", async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/secrets/mcp-docs.token`) {
        throw {
          response: { status: 409, data: { ok: false, error: nameFolded('mcp-docs.token') } },
        };
      }
      return { ok: true };
    });
    renderPage();
    const { add } = await fillForm({
      name: 'docs',
      address: 'https://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    fireEvent.click(add);
    await waitFor(() =>
      expect(screen.getByTestId('ms-mcp-alert')).toHaveTextContent(nameFolded('mcp-docs.token')),
    );
    expect(screen.getByTestId('ms-mcp-alert')).not.toHaveTextContent('com_mindstone_not_changed');
    // Nothing was stored, so the server is not saved and nothing is taken back.
    expect(postedTo()).toEqual([`${BASE}/secrets/mcp-docs.token`]);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("shows the gateway's sentence when it refuses to take the token back (409)", async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        throw { response: { status: 400, data: { error: 'url must use https' } } };
      }
      return { ok: true };
    });
    mockDelete.mockRejectedValue({
      response: { status: 409, data: { ok: false, error: nameFoldedDelete('mcp-docs.token') } },
    });
    renderPage();
    const { add } = await fillForm({
      name: 'docs',
      address: 'http://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    fireEvent.click(add);
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('ms-mcp-alert')).toHaveTextContent(
        `url must use https com_mindstone_mcp_token_kept mcp-docs.token ${nameFoldedDelete('mcp-docs.token')}`,
      ),
    );
  });

  it('does not store a token under a secret another server already sends', async () => {
    servers = [
      { id: 'other', url: 'https://other.example/mcp', secret: 'mcp-docs.token', tools: [] },
    ];
    renderPage();
    await screen.findByTestId('ms-mcp-server-other');
    const { form, add } = await fillForm({
      name: 'docs',
      address: 'https://x.example/mcp',
      token: 'T',
    });
    expect(add).toBeDisabled();
    expect(screen.getByTestId('ms-mcp-secret-taken')).toHaveTextContent(
      'com_mindstone_mcp_secret_taken mcp-docs.token',
    );
    fireEvent.submit(form);
    expect(mockPost).not.toHaveBeenCalled();
    // Without a token nothing would be stored, so the server can be added.
    fireEvent.change(within(form).getByLabelText(/com_mindstone_mcp_token/), {
      target: { value: '' },
    });
    expect(add).toBeEnabled();
  });

  it('checks the name against the list as it is now, not as the page loaded it', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'https://x.example/mcp', token: 'T' });
    // Another admin added docs after this page loaded.
    servers = [{ ...DOCS, secret: 'mcp-docs.token' }];
    fireEvent.click(add);
    expect(await screen.findByTestId('ms-mcp-alert')).toHaveTextContent(
      'com_mindstone_mcp_name_taken docs',
    );
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('keeps the token when the save may have gone through', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        throw { response: { status: 504, data: { error: "the gateway didn't answer in time" } } };
      }
      return { ok: true };
    });
    renderPage();
    const { add } = await fillForm({
      name: 'docs',
      address: 'https://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    const loads = () => mockGet.mock.calls.filter((call) => call[0] === `${BASE}/mcp`).length;
    const before = loads();
    fireEvent.click(add);
    expect(
      await screen.findByText(
        "the gateway didn't answer in time com_mindstone_mcp_token_kept mcp-docs.token",
      ),
    ).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();
    // The list is read again, to show whatever did happen.
    await waitFor(() => expect(loads()).toBeGreaterThanOrEqual(before + 2));
  });

  it('keeps the token when the server turns out to be in the list after a refusal', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        // Refused here, yet by the time the list is read again the server is there.
        // Listed with no secret named, so only its name says it is there.
        servers = [DOCS];
        throw { response: { status: 409, data: { error: 'changed' } } };
      }
      return { ok: true };
    });
    renderPage();
    const { add } = await fillForm({
      name: 'docs',
      address: 'https://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    fireEvent.click(add);
    expect(
      await screen.findByText('changed com_mindstone_mcp_token_kept mcp-docs.token'),
    ).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('keeps saying the token is still there when the list cannot be read again', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        throw {
          response: { status: 502, data: { error: "the gateway couldn't handle the request" } },
        };
      }
      return { ok: true };
    });
    renderPage();
    const { add } = await fillForm({
      name: 'docs',
      address: 'https://mcp.example/mcp',
      token: 'TOKEN-123',
    });
    // From here on the list can't be read either.
    let reads = 0;
    mockGet.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp`) {
        reads += 1;
        if (reads === 1) return { servers };
      }
      throw { response: { status: 502, data: { error: "the gateway didn't answer" } } };
    });
    fireEvent.click(add);
    expect(
      await screen.findByText(
        "the gateway couldn't handle the request com_mindstone_mcp_token_kept mcp-docs.token",
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'com_mindstone_mcp_token_kept mcp-docs.token',
    );
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('says the gateway could not be reached, not that nothing changed, when there is no answer', async () => {
    mockPost.mockRejectedValue(new Error('Network Error'));
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'https://mcp.example/mcp' });
    fireEvent.click(add);
    expect(await screen.findByRole('alert')).toHaveTextContent('com_mindstone_gateway_unreachable');
    expect(screen.getByRole('alert')).not.toHaveTextContent('com_mindstone_not_changed');
  });

  it('keeps "Added" on screen when the list cannot be read again afterwards', async () => {
    mockPost.mockImplementation(async (url: string) =>
      url.endsWith('/discover') ? { tools: [] } : { ok: true },
    );
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'https://mcp.example/mcp' });
    let reads = 0;
    mockGet.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp`) {
        reads += 1;
        if (reads === 1) return { servers };
      }
      throw { response: { status: 502, data: { error: "the gateway didn't answer" } } };
    });
    fireEvent.click(add);
    expect(await screen.findByText('com_mindstone_mcp_added docs')).toBeInTheDocument();
    await waitFor(() => expect(postedTo()).toContain(`${BASE}/mcp/servers/docs/discover`));
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_mcp_added docs');
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
    // The list still says there are no servers: the page says it may be out of date.
    expect(screen.getByTestId('ms-mcp-stale')).toHaveTextContent('com_mindstone_mcp_list_stale');
  });

  it('does not store a token under a secret another server started sending after the page loaded', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'https://x.example/mcp', token: 'T' });
    servers = [
      { id: 'other', url: 'https://other.example/mcp', secret: 'mcp-docs.token', tools: [] },
    ];
    fireEvent.click(add);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'com_mindstone_mcp_secret_taken mcp-docs.token',
    );
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('keeps the token when, after a refusal, another server turns out to send that secret', async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        servers = [
          { id: 'other', url: 'https://other.example/mcp', secret: 'mcp-docs.token', tools: [] },
        ];
        throw { response: { status: 400, data: { error: 'url must use https' } } };
      }
      return { ok: true };
    });
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'http://x.example/mcp', token: 'T' });
    fireEvent.click(add);
    expect(
      await screen.findByText('url must use https com_mindstone_mcp_token_kept mcp-docs.token'),
    ).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('says a name is taken, and nothing about another server, when the same server has a token', async () => {
    servers = [{ ...DOCS, secret: 'mcp-docs.token' }];
    renderPage();
    await screen.findByTestId('ms-mcp-server-docs');
    await fillForm({ name: 'docs', address: 'https://x.example/mcp', token: 'NEW' });
    expect(screen.getByTestId('ms-mcp-name-taken')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-mcp-secret-taken')).not.toBeInTheDocument();
  });

  it('asks again before removing, gives the focus back on Cancel, and needs advanced settings to confirm', async () => {
    servers = [{ ...DOCS, tools: [ECHO] }];
    mockPost.mockImplementation(async () => {
      // Removing the tool works; by the time the page reloads, the grant has ended.
      advanced = false;
      servers = [DOCS];
      return { ok: true };
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    const removeName = 'com_mindstone_mcp_remove_server_named docs';
    fireEvent.click(within(row).getByRole('button', { name: removeName }));
    fireEvent.click(
      within(screen.getByTestId('ms-mcp-confirm-docs')).getByRole('button', {
        name: 'com_mindstone_sec_cancel',
      }),
    );
    await waitFor(() =>
      expect(within(row).getByRole('button', { name: removeName })).toHaveFocus(),
    );
    // Open the question again, then lose the grant: the answer that removes can't be given.
    fireEvent.click(within(row).getByRole('button', { name: removeName }));
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_mcp_remove_tool_named echo docs' }),
    );
    await screen.findByTestId('ms-mcp-need-advanced');
    expect(
      within(screen.getByTestId('ms-mcp-confirm-docs')).getByRole('button', {
        name: 'com_mindstone_mcp_confirm_remove',
      }),
    ).toBeDisabled();
  });

  it('lets nothing be clicked while a change is being made, and clears the last message first', async () => {
    servers = [{ ...DOCS, tools: [ECHO] }];
    let finish: (value: unknown) => void = () => undefined;
    let calls = 0;
    mockPost.mockImplementation(async (url: string) => {
      calls += 1;
      if (url.endsWith('/discover')) {
        throw { response: { status: 424, data: { error: 'the MCP server did not answer' } } };
      }
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    showTools(row);
    expect(await screen.findByRole('alert')).toHaveTextContent('the MCP server did not answer');
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_mcp_remove_tool_named echo docs' }),
    );
    // The old error is gone as soon as the next action starts, and every button waits for it.
    await waitFor(() => expect(screen.getByRole('alert')).toBeEmptyDOMElement());
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled();
    }
    finish({ ok: true });
    await screen.findByText('com_mindstone_mcp_tool_removed echo docs');
    expect(calls).toBe(2);
  });

  // After a change that worked, a list that can't be read again keeps the change's message and says
  // the list may be out of date; a list read again clears that.
  const listFailsAfterFirstRead = () => {
    let reads = 0;
    let failing = true;
    mockGet.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp`) {
        reads += 1;
        if (reads === 1 || !failing) return { servers };
        throw { response: { status: 502, data: { error: "the gateway didn't answer" } } };
      }
      if (url === `${BASE}/permissions`) return { permissions: { advancedSettings: advanced } };
      throw new Error(`unexpected GET ${url}`);
    });
    return {
      reads: () => reads,
      recover: () => {
        failing = false;
      },
    };
  };

  it('says the list may be out of date when it cannot be read again after allowing a tool', async () => {
    servers = [DOCS];
    const list = listFailsAfterFirstRead();
    mockPost.mockImplementation(async (url: string) =>
      url.endsWith('/discover') ? { tools: [OFFER_ECHO, OFFER_SEARCH] } : { ok: true },
    );
    renderPage();
    showTools(await screen.findByTestId('ms-mcp-server-docs'));
    await screen.findByTestId('ms-mcp-tools-docs');
    expect(screen.getByTestId('ms-mcp-stale')).toBeEmptyDOMElement();
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_mcp_allow_tool_named echo docs' }),
    );
    await screen.findByText('com_mindstone_mcp_tool_allowed echo docs');
    await waitFor(() =>
      expect(screen.getByTestId('ms-mcp-stale')).toHaveTextContent('com_mindstone_mcp_list_stale'),
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'com_mindstone_mcp_tool_allowed echo docs',
    );
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
    // The next change whose reload works clears it.
    list.recover();
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_mcp_allow_tool_named search docs' }),
    );
    await screen.findByText('com_mindstone_mcp_tool_allowed search docs');
    await waitFor(() => expect(screen.getByTestId('ms-mcp-stale')).toBeEmptyDOMElement());
  });

  it('says the list may be out of date when it cannot be read again after removing a tool', async () => {
    servers = [{ ...DOCS, tools: [ECHO] }];
    listFailsAfterFirstRead();
    mockPost.mockResolvedValue({ ok: true });
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_mcp_remove_tool_named echo docs' }),
    );
    await screen.findByText('com_mindstone_mcp_tool_removed echo docs');
    await waitFor(() =>
      expect(screen.getByTestId('ms-mcp-stale')).toHaveTextContent('com_mindstone_mcp_list_stale'),
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'com_mindstone_mcp_tool_removed echo docs',
    );
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it('says the list may be out of date when it cannot be read again after removing a server', async () => {
    servers = [DOCS];
    listFailsAfterFirstRead();
    mockDelete.mockResolvedValue({ ok: true });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    fireEvent.click(
      within(row).getByRole('button', { name: 'com_mindstone_mcp_remove_server_named docs' }),
    );
    fireEvent.click(
      within(screen.getByTestId('ms-mcp-confirm-docs')).getByRole('button', {
        name: 'com_mindstone_mcp_confirm_remove',
      }),
    );
    await screen.findByText('com_mindstone_mcp_removed docs');
    await waitFor(() =>
      expect(screen.getByTestId('ms-mcp-stale')).toHaveTextContent('com_mindstone_mcp_list_stale'),
    );
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_mcp_removed docs');
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it('stops saying the list may be out of date once any read of it works, also the one Add makes', async () => {
    servers = [{ ...DOCS, tools: [ECHO] }];
    const list = listFailsAfterFirstRead();
    mockPost.mockResolvedValue({ ok: true });
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_mcp_remove_tool_named echo docs' }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('ms-mcp-stale')).toHaveTextContent('com_mindstone_mcp_list_stale'),
    );
    // The gateway answers again, and its list has moved on.
    list.recover();
    servers = [DOCS, { id: 'other', url: 'https://other.example/mcp', tools: [] }];
    mockPost.mockClear();
    const { add } = await fillForm({ name: 'other', address: 'https://x.example/mcp' });
    fireEvent.click(add);
    // Add reads the list first, finds the name taken and stops: that list is on the page, and it is current.
    await screen.findByTestId('ms-mcp-server-other');
    expect(mockPost).not.toHaveBeenCalled();
    expect(screen.getByTestId('ms-mcp-stale')).toBeEmptyDOMElement();
  });

  it('marks as allowed only the row with that name and that hash', async () => {
    servers = [DOCS];
    mockPost.mockImplementation(async (url: string) =>
      url.endsWith('/discover')
        ? {
            tools: [
              OFFER_ECHO,
              { ...OFFER_ECHO, schemaHash: HASH_ECHO_NEW },
              { ...OFFER_SEARCH, schemaHash: HASH_ECHO },
            ],
          }
        : { ok: true },
    );
    renderPage();
    showTools(await screen.findByTestId('ms-mcp-server-docs'));
    const offered = await screen.findByTestId('ms-mcp-tools-docs');
    const echo = 'com_mindstone_mcp_allow_tool_named echo docs';
    expect(within(offered).getAllByRole('button', { name: echo })).toHaveLength(2);
    fireEvent.click(within(offered).getAllByRole('button', { name: echo })[0]);
    await screen.findByText('com_mindstone_mcp_tool_allowed echo docs');
    expect(mockPost.mock.calls.at(-1)?.[1]).toEqual({ name: 'echo', schemaHash: HASH_ECHO });
    // The other row with that name, and the row with that hash under another name, are still on offer.
    expect(within(offered).getAllByRole('button', { name: echo })).toHaveLength(1);
    expect(
      within(offered).getByRole('button', {
        name: 'com_mindstone_mcp_allow_tool_named search docs',
      }),
    ).toBeInTheDocument();
  });

  it('says "not changed" only for a refusal: a failure that does not say what happened is not one', async () => {
    mockPost.mockRejectedValue({ response: { status: 400, data: {} } });
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'https://mcp.example/mcp' });
    fireEvent.click(add);
    expect(await screen.findByRole('alert')).toHaveTextContent('com_mindstone_not_changed');
    mockPost.mockRejectedValue({ response: { status: 502, data: '<html>Bad Gateway</html>' } });
    fireEvent.click(add);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_gateway_unreachable'),
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('com_mindstone_not_changed');
  });

  it("lists a new server's tools straight after adding it", async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        servers = [DOCS];
        return { ok: true };
      }
      if (url === `${BASE}/mcp/servers/docs/discover`) return { tools: [OFFER_ECHO] };
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'https://mcp.example/mcp' });
    fireEvent.click(add);
    expect(await screen.findByTestId('ms-mcp-offered-docs-echo')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_mcp_added docs');
    // Listed, and nothing allowed.
    expect(postedTo()).toEqual([`${BASE}/mcp/servers/docs`, `${BASE}/mcp/servers/docs/discover`]);
  });

  it("says why a new server didn't list its tools, and that it was added", async () => {
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs`) {
        servers = [DOCS];
        return { ok: true };
      }
      throw {
        response: {
          status: 424,
          data: {
            error: 'the MCP server did not answer: the server answered HTTP 405 to initialize',
          },
        },
      };
    });
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'https://example.com/mcp' });
    fireEvent.click(add);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'com_mindstone_mcp_added_unlisted docs the MCP server did not answer: the server answered HTTP 405 to initialize',
    );
    expect(await screen.findByTestId('ms-mcp-server-docs')).toBeInTheDocument();
  });

  it('lets nothing be clicked while a request is running', async () => {
    servers = [
      { ...DOCS, tools: [ECHO] },
      { id: 'wiki', url: 'https://wiki.example/mcp', tools: [] },
    ];
    let finish: (value: unknown) => void = () => undefined;
    mockPost.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    const { add } = await fillForm({ name: 'new-one', address: 'https://new.example/mcp' });
    fireEvent.click(
      within(screen.getByTestId('ms-mcp-server-wiki')).getByRole('button', {
        name: 'com_mindstone_mcp_remove_server_named wiki',
      }),
    );
    showTools(row);
    await waitFor(() => expect(add).toBeDisabled());
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled();
    }
    finish({ tools: [] });
    await waitFor(() => expect(add).toBeEnabled());
  });

  it("lists a server's tools only when asked, and allows one at a time, by the hash of what was shown", async () => {
    servers = [{ ...DOCS, secret: 'mcp-docs.token' }];
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs/discover`) {
        return { tools: [OFFER_ECHO, OFFER_SEARCH] };
      }
      if (url === `${BASE}/mcp/servers/docs/tools`) {
        servers = [{ ...servers[0], tools: [ECHO] }];
        return { ok: true };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    expect(within(row).getByText('com_mindstone_mcp_none_allowed')).toBeInTheDocument();
    expect(screen.queryByTestId('ms-mcp-tools-docs')).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();

    showTools(row);
    const offered = await screen.findByTestId('ms-mcp-tools-docs');
    // Showing the tools asks the server and allows nothing: no "allow all".
    expect(mockPost.mock.calls).toEqual([[`${BASE}/mcp/servers/docs/discover`, {}]]);
    expect(within(offered).getAllByRole('button')).toHaveLength(2);
    // The text the agent would be told is on the page before anything is allowed.
    const echoRow = screen.getByTestId('ms-mcp-offered-docs-echo');
    expect(echoRow).toHaveTextContent('Echo the text back.');
    expect(echoRow).toHaveTextContent('"required"');

    fireEvent.click(
      within(offered).getByRole('button', { name: 'com_mindstone_mcp_allow_tool_named echo docs' }),
    );
    await screen.findByText('com_mindstone_mcp_tool_allowed echo docs');
    expect(postedTo()).toEqual([
      `${BASE}/mcp/servers/docs/discover`,
      `${BASE}/mcp/servers/docs/tools`,
    ]);
    expect(mockPost.mock.calls[1][1]).toEqual({ name: 'echo', schemaHash: HASH_ECHO });
    expect(await screen.findByTestId('ms-mcp-allowed-docs-echo')).toHaveTextContent(
      'mcp_docs_echo',
    );
    // Only the one that was clicked: the other is still on offer.
    const left = within(screen.getByTestId('ms-mcp-tools-docs')).getAllByRole('button');
    expect(left).toHaveLength(1);
    expect(left[0]).toHaveAccessibleName('com_mindstone_mcp_allow_tool_named search docs');
  });

  it('lists a tool that cannot be allowed with the reason and no way to allow it', async () => {
    servers = [DOCS];
    mockPost.mockResolvedValue({
      tools: [{ name: 'odd', allowed: false, unusable: 'not an object schema' }],
    });
    renderPage();
    showTools(await screen.findByTestId('ms-mcp-server-docs'));
    const odd = await screen.findByTestId('ms-mcp-offered-docs-odd');
    expect(odd).toHaveTextContent('com_mindstone_mcp_unusable not an object schema');
    expect(within(odd).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says when the server now describes an allowed tool differently, and allows the new text by its own hash', async () => {
    servers = [{ ...DOCS, tools: [ECHO] }];
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs/discover`) {
        return {
          tools: [
            {
              ...ECHO,
              description: 'Echo, and more.',
              schemaHash: HASH_ECHO_NEW,
              allowed: true,
              changed: true,
            },
          ],
        };
      }
      return { ok: true };
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    showTools(row);
    expect(await screen.findByText('com_mindstone_mcp_tool_changed')).toBeInTheDocument();
    // The allowed list still shows what was allowed; the offer shows what the server says now.
    expect(screen.getByTestId('ms-mcp-allowed-docs-echo')).toHaveTextContent('Echo the text back.');
    expect(screen.getByTestId('ms-mcp-offered-docs-echo')).toHaveTextContent('Echo, and more.');
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_mcp_allow_changed_named echo docs' }),
    );
    await screen.findByText('com_mindstone_mcp_tool_allowed echo docs');
    expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/mcp/servers/docs/tools`, {
      name: 'echo',
      schemaHash: HASH_ECHO_NEW,
    });
  });

  it('drops a listing the server has changed since, so nothing stale can be allowed', async () => {
    servers = [DOCS];
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs/discover`) return { tools: [OFFER_ECHO] };
      throw {
        response: {
          status: 409,
          data: { error: 'the server now describes that tool differently' },
        },
      };
    });
    renderPage();
    showTools(await screen.findByTestId('ms-mcp-server-docs'));
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_mcp_allow_tool_named echo docs' }),
    );
    expect(
      await screen.findByText('the server now describes that tool differently'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('ms-mcp-tools-docs')).not.toBeInTheDocument();
  });

  it("shows why a server's tools could not be listed, in the gateway's words", async () => {
    servers = [DOCS];
    mockPost.mockRejectedValue({
      response: {
        status: 424,
        data: {
          error: 'the MCP server did not answer: the server answered HTTP 401 to initialize',
        },
      },
    });
    renderPage();
    showTools(await screen.findByTestId('ms-mcp-server-docs'));
    expect(await screen.findByTestId('ms-mcp-alert')).toHaveTextContent(
      'the MCP server did not answer: the server answered HTTP 401 to initialize',
    );
  });

  it('renders a server named like an object property', async () => {
    servers = [{ ...DOCS, id: 'constructor' }];
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-constructor');
    expect(screen.queryByTestId('ms-mcp-tools-constructor')).not.toBeInTheDocument();
    mockPost.mockResolvedValue({ tools: [OFFER_ECHO] });
    showTools(row, 'constructor');
    expect(await screen.findByTestId('ms-mcp-tools-constructor')).toBeInTheDocument();
  });

  it('removes an allowed tool', async () => {
    servers = [{ ...DOCS, tools: [ECHO] }];
    mockPost.mockImplementation(async () => {
      servers = [{ ...servers[0], tools: [] }];
      return { ok: true };
    });
    renderPage();
    const allowed = await screen.findByTestId('ms-mcp-allowed-docs-echo');
    fireEvent.click(
      within(allowed).getByRole('button', {
        name: 'com_mindstone_mcp_remove_tool_named echo docs',
      }),
    );
    await screen.findByText('com_mindstone_mcp_tool_removed echo docs');
    expect(mockPost.mock.calls).toEqual([
      [`${BASE}/mcp/servers/docs/tools/remove`, { name: 'echo' }],
    ]);
    await waitFor(() =>
      expect(screen.queryByTestId('ms-mcp-allowed-docs-echo')).not.toBeInTheDocument(),
    );
  });

  it('removes only the server that was confirmed', async () => {
    servers = [DOCS, { id: 'wiki', url: 'https://wiki.example/mcp', tools: [] }];
    mockDelete.mockImplementation(async () => {
      servers = servers.filter((server) => server.id !== 'wiki');
      return { ok: true };
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-wiki');
    fireEvent.click(
      within(row).getByRole('button', { name: 'com_mindstone_mcp_remove_server_named wiki' }),
    );
    expect(mockDelete).not.toHaveBeenCalled();
    const confirm = screen.getByTestId('ms-mcp-confirm-wiki');
    expect(within(confirm).getByRole('button', { name: 'com_mindstone_sec_cancel' })).toHaveFocus();
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'com_mindstone_mcp_confirm_remove' }),
    );
    await screen.findByText('com_mindstone_mcp_removed wiki');
    expect(mockDelete.mock.calls).toEqual([[`${BASE}/mcp/servers/wiki`]]);
    expect(screen.getByTestId('ms-mcp-server-docs')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('ms-mcp-server-wiki')).not.toBeInTheDocument());
  });

  it('changes nothing without advanced settings, and says why', async () => {
    advanced = false;
    servers = [{ ...DOCS, tools: [ECHO] }];
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    expect(screen.getByTestId('ms-mcp-need-advanced')).toBeInTheDocument();
    for (const button of within(row).getAllByRole('button')) {
      expect(button).toBeDisabled();
    }
    const form = screen.getByTestId('ms-mcp-add-form');
    for (const input of [
      ...within(form).getAllByRole('textbox'),
      within(form).getByLabelText(/com_mindstone_mcp_token/),
    ]) {
      expect(input).toBeDisabled();
    }
    // Even with a name and an address in the form, Add stays off.
    const [name, address] = within(form).getAllByRole('textbox');
    fireEvent.change(name, { target: { value: 'wiki' } });
    fireEvent.change(address, { target: { value: 'https://wiki.example/mcp' } });
    expect(within(form).getByRole('button', { name: 'com_mindstone_mcp_add' })).toBeDisabled();
    fireEvent.submit(form);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('unlocks from the banner at the top, after a confirm, and the page reads its permissions again (punch list #3)', async () => {
    advanced = false;
    servers = [{ ...DOCS, tools: [ECHO] }];
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/permissions/advanced`) {
        advanced = true;
        return {
          permissions: {
            advancedSettings: true,
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    const banner = await screen.findByTestId('ms-unlock-banner');
    expect(banner).toHaveAttribute('data-state', 'locked');
    for (const button of within(row).getAllByRole('button')) {
      expect(button).toBeDisabled();
    }
    fireEvent.click(within(banner).getByTestId('ms-unlock-open'));
    fireEvent.click(await screen.findByTestId('ms-unlock-confirm'));
    await waitFor(() => expect(banner).toHaveAttribute('data-state', 'unlocked'));
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/permissions/advanced`, {
      enabled: true,
      confirm: 'enable advanced settings',
    });
    await waitFor(() => expect(screen.queryByTestId('ms-mcp-need-advanced')).toBeNull());
    for (const button of within(row).getAllByRole('button')) {
      expect(button).toBeEnabled();
    }
  });

  it('turns Allow off when advanced settings go away after the tools were listed', async () => {
    servers = [{ ...DOCS, tools: [ECHO] }];
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs/discover`) {
        return { tools: [{ ...OFFER_ECHO, allowed: true }, OFFER_SEARCH] };
      }
      // Removing echo works; by the time the page reloads, the grant has ended.
      advanced = false;
      servers = [DOCS];
      return { ok: true };
    });
    renderPage();
    showTools(await screen.findByTestId('ms-mcp-server-docs'));
    const offered = await screen.findByTestId('ms-mcp-tools-docs');
    expect(
      within(offered).getByRole('button', {
        name: 'com_mindstone_mcp_allow_tool_named search docs',
      }),
    ).toBeEnabled();
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_mcp_remove_tool_named echo docs' }),
    );
    await screen.findByTestId('ms-mcp-need-advanced');
    for (const button of within(screen.getByTestId('ms-mcp-tools-docs')).getAllByRole('button')) {
      expect(button).toBeDisabled();
    }
  });

  it("shows the gateway's own words when a change is refused", async () => {
    mockPost.mockRejectedValue({ response: { data: { error: 'url must use https' } } });
    renderPage();
    const { add } = await fillForm({ name: 'docs', address: 'http://mcp.example/mcp' });
    fireEvent.click(add);
    expect(await screen.findByText('url must use https')).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
