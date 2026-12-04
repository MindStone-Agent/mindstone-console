/**
 * The MCP servers page: a server is added by name and address, with its token
 * stored first and only named after; its tools are listed on request and
 * allowed or removed one at a time; nothing changes without advanced settings.
 */
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MindStoneMcpView, { MCP_SERVER_NAME, mcpSecretName } from '../McpView';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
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
const ECHO = {
  name: 'echo',
  agentName: 'mcp_docs_echo',
  description: 'Echo the text back.',
  schemaHash: 'a'.repeat(64),
};
let servers: Array<{ id: string; url: string; secret?: string; tools: (typeof ECHO)[] }>;
let advanced: boolean;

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

  it('stores the token first, then adds the server naming the stored secret, never the token', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderPage();
    const form = await screen.findByTestId('ms-mcp-add-form');
    const [name, address] = within(form).getAllByRole('textbox');
    fireEvent.change(name, { target: { value: 'docs' } });
    fireEvent.change(address, { target: { value: 'https://mcp.example/mcp' } });
    fireEvent.change(within(form).getByLabelText(/com_mindstone_mcp_token/), {
      target: { value: 'TOKEN-123' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'com_mindstone_mcp_add' }));

    await screen.findByText('com_mindstone_mcp_added docs');
    expect(mockPost.mock.calls.map((call) => call[0])).toEqual([
      `${BASE}/secrets/mcp-docs.token`,
      `${BASE}/mcp/servers/docs`,
    ]);
    expect(mockPost.mock.calls[0][1]).toEqual({ value: 'TOKEN-123' });
    expect(mockPost.mock.calls[1][1]).toEqual({
      url: 'https://mcp.example/mcp',
      secret: 'mcp-docs.token',
    });
    expect(JSON.stringify(mockPost.mock.calls[1])).not.toContain('TOKEN-123');
    // The typed token is gone from the page once it is stored.
    expect(within(form).getByLabelText(/com_mindstone_mcp_token/)).toHaveValue('');
  });

  it('adds a server with no token without storing a secret', async () => {
    mockPost.mockResolvedValue({ ok: true });
    renderPage();
    const form = await screen.findByTestId('ms-mcp-add-form');
    const [name, address] = within(form).getAllByRole('textbox');
    fireEvent.change(name, { target: { value: 'open' } });
    fireEvent.change(address, { target: { value: 'https://open.example/mcp' } });
    fireEvent.click(within(form).getByRole('button', { name: 'com_mindstone_mcp_add' }));

    await screen.findByText('com_mindstone_mcp_added open');
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost.mock.calls[0]).toEqual([
      `${BASE}/mcp/servers/open`,
      { url: 'https://open.example/mcp' },
    ]);
  });

  it('keeps Add off for a name the gateway would refuse', async () => {
    renderPage();
    const form = await screen.findByTestId('ms-mcp-add-form');
    const [name, address] = within(form).getAllByRole('textbox');
    fireEvent.change(address, { target: { value: 'https://mcp.example/mcp' } });
    fireEvent.change(name, { target: { value: 'Not Valid' } });
    expect(within(form).getByRole('button', { name: 'com_mindstone_mcp_add' })).toBeDisabled();
    fireEvent.change(name, { target: { value: 'valid-1' } });
    expect(within(form).getByRole('button', { name: 'com_mindstone_mcp_add' })).toBeEnabled();
  });

  it("lists a server's tools only when asked, and allows one at a time", async () => {
    servers = [{ id: 'docs', url: 'https://mcp.example/mcp', secret: 'mcp-docs.token', tools: [] }];
    mockPost.mockImplementation(async (url: string) => {
      if (url === `${BASE}/mcp/servers/docs/discover`) {
        return {
          tools: [
            {
              name: 'echo',
              description: 'Echo the text back.',
              agentName: 'mcp_docs_echo',
              allowed: false,
            },
            {
              name: 'search',
              description: 'Search the docs.',
              agentName: 'mcp_docs_search',
              allowed: false,
            },
          ],
        };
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

    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_mcp_show_tools' }));
    const offered = await screen.findByTestId('ms-mcp-tools-docs');
    const allowButtons = within(offered).getAllByRole('button', {
      name: 'com_mindstone_mcp_allow_tool',
    });
    expect(allowButtons).toHaveLength(2);

    fireEvent.click(allowButtons[0]);
    await screen.findByText('com_mindstone_mcp_tool_allowed echo docs');
    expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/mcp/servers/docs/tools`, { name: 'echo' });
    expect(await screen.findByTestId('ms-mcp-allowed-docs-echo')).toHaveTextContent(
      'mcp_docs_echo',
    );
    // Only the one that was clicked: the other is still on offer.
    expect(
      within(screen.getByTestId('ms-mcp-tools-docs')).getAllByRole('button', {
        name: 'com_mindstone_mcp_allow_tool',
      }),
    ).toHaveLength(1);
  });

  it('says when the server now describes an allowed tool differently', async () => {
    servers = [{ id: 'docs', url: 'https://mcp.example/mcp', tools: [ECHO] }];
    mockPost.mockResolvedValue({
      tools: [
        {
          name: 'echo',
          description: 'Echo, and more.',
          agentName: 'mcp_docs_echo',
          allowed: true,
          changed: true,
        },
      ],
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_mcp_show_tools' }));
    expect(await screen.findByText('com_mindstone_mcp_tool_changed')).toBeInTheDocument();
    // The allowed list still shows what was allowed.
    expect(screen.getByTestId('ms-mcp-allowed-docs-echo')).toHaveTextContent('Echo the text back.');
  });

  it('removes an allowed tool', async () => {
    servers = [{ id: 'docs', url: 'https://mcp.example/mcp', tools: [ECHO] }];
    mockPost.mockImplementation(async () => {
      servers = [{ ...servers[0], tools: [] }];
      return { ok: true };
    });
    renderPage();
    const allowed = await screen.findByTestId('ms-mcp-allowed-docs-echo');
    fireEvent.click(within(allowed).getByRole('button', { name: 'com_mindstone_mcp_remove_tool' }));
    await screen.findByText('com_mindstone_mcp_tool_removed echo docs');
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/mcp/servers/docs/tools/remove`, {
      name: 'echo',
    });
    await waitFor(() =>
      expect(screen.queryByTestId('ms-mcp-allowed-docs-echo')).not.toBeInTheDocument(),
    );
  });

  it('removes a server only after a confirmation', async () => {
    servers = [{ id: 'docs', url: 'https://mcp.example/mcp', tools: [] }];
    mockDelete.mockImplementation(async () => {
      servers = [];
      return { ok: true };
    });
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_mcp_remove_server' }));
    expect(mockDelete).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_mcp_confirm_remove' }));
    await screen.findByText('com_mindstone_mcp_removed docs');
    expect(mockDelete).toHaveBeenCalledWith(`${BASE}/mcp/servers/docs`);
  });

  it('changes nothing without advanced settings, and says why', async () => {
    advanced = false;
    servers = [{ id: 'docs', url: 'https://mcp.example/mcp', tools: [ECHO] }];
    renderPage();
    const row = await screen.findByTestId('ms-mcp-server-docs');
    expect(screen.getByTestId('ms-mcp-need-advanced')).toBeInTheDocument();
    for (const button of within(row).getAllByRole('button')) {
      expect(button).toBeDisabled();
    }
    expect(
      within(screen.getByTestId('ms-mcp-add-form')).getByRole('button', {
        name: 'com_mindstone_mcp_add',
      }),
    ).toBeDisabled();
  });

  it("shows the gateway's own words when a change is refused", async () => {
    mockPost.mockRejectedValue({ response: { data: { error: 'url must use https' } } });
    renderPage();
    const form = await screen.findByTestId('ms-mcp-add-form');
    const [name, address] = within(form).getAllByRole('textbox');
    fireEvent.change(name, { target: { value: 'docs' } });
    fireEvent.change(address, { target: { value: 'http://mcp.example/mcp' } });
    fireEvent.click(within(form).getByRole('button', { name: 'com_mindstone_mcp_add' }));
    expect(await screen.findByText('url must use https')).toBeInTheDocument();
  });
});
