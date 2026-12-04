/**
 * MCP servers: the outside tool servers the agent may use, and the tools on
 * each that an admin has allowed. Nothing is allowed until someone allows it
 * here, one tool at a time. Allowing a tool records what the server says
 * about it at that moment; the agent is given that recorded text. Every
 * change needs advanced settings. A server's token is typed once, stored on
 * the gateway and never shown again.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

export type McpAllowedTool = {
  name: string;
  agentName: string;
  description: string;
  schemaHash: string;
  allowedAt?: string;
  allowedBy?: string;
};
export type McpServer = {
  id: string;
  url: string;
  secret?: string;
  tools: McpAllowedTool[];
};
export type McpServerTool = {
  name: string;
  description: string;
  agentName: string;
  allowed: boolean;
  changed?: boolean;
};
type McpInfo = {
  servers: McpServer[];
  limits?: { servers?: number; toolsPerServer?: number; callsPerTurn?: number };
};

const BASE = '/api/mindstone/admin';
/** A server's name: what the gateway takes as its id. */
export const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The stored secret that holds a server's token. */
export function mcpSecretName(serverId: string): string {
  return `mcp-${serverId}.token`;
}

function errorText(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { error?: unknown } } })?.response?.data;
  return typeof data?.error === 'string' ? data.error : undefined;
}

export default function MindStoneMcpView() {
  const localize = useLocalize();
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [listed, setListed] = useState<Record<string, McpServerTool[]>>({});
  const [listing, setListing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [mcp, permissions] = await Promise.all([
        request.get<McpInfo>(`${BASE}/mcp`),
        request.get<{ permissions: { advancedSettings: boolean } }>(`${BASE}/permissions`),
      ]);
      setInfo(mcp);
      setAdvanced(permissions.permissions.advancedSettings);
    } catch (error) {
      setMessage({
        ok: false,
        text: errorText(error) ?? localize('com_mindstone_gateway_unreachable'),
      });
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  const fail = (error: unknown) =>
    setMessage({ ok: false, text: errorText(error) ?? localize('com_mindstone_not_changed') });

  const serverName = name.trim();
  const nameOk = MCP_SERVER_NAME.test(serverName);
  const canAdd = advanced && !busy && nameOk && address.trim() !== '';

  const addServer = async () => {
    setBusy(true);
    try {
      const typed = token.trim();
      if (typed) {
        await request.post(`${BASE}/secrets/${encodeURIComponent(mcpSecretName(serverName))}`, {
          value: typed,
        });
      }
      await request.post(`${BASE}/mcp/servers/${encodeURIComponent(serverName)}`, {
        url: address.trim(),
        ...(typed ? { secret: mcpSecretName(serverName) } : {}),
      });
      // The typed token is gone once it is stored.
      setToken('');
      setName('');
      setAddress('');
      setMessage({ ok: true, text: localize('com_mindstone_mcp_added', { 0: serverName }) });
      await load();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const listTools = async (serverId: string) => {
    setListing(serverId);
    try {
      const result = (await request.post(
        `${BASE}/mcp/servers/${encodeURIComponent(serverId)}/discover`,
        {},
      )) as { tools: McpServerTool[] };
      setListed((current) => ({ ...current, [serverId]: result.tools }));
      setMessage(null);
    } catch (error) {
      fail(error);
    } finally {
      setListing(null);
    }
  };

  const changeTool = async (serverId: string, toolName: string, allow: boolean) => {
    setBusy(true);
    try {
      await request.post(
        `${BASE}/mcp/servers/${encodeURIComponent(serverId)}/tools${allow ? '' : '/remove'}`,
        { name: toolName },
      );
      setMessage({
        ok: true,
        text: localize(
          allow ? 'com_mindstone_mcp_tool_allowed' : 'com_mindstone_mcp_tool_removed',
          {
            0: toolName,
            1: serverId,
          },
        ),
      });
      setListed((current) =>
        current[serverId]
          ? {
              ...current,
              [serverId]: current[serverId].map((tool) =>
                tool.name === toolName ? { ...tool, allowed: allow, changed: false } : tool,
              ),
            }
          : current,
      );
      await load();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const removeServer = async (serverId: string) => {
    setBusy(true);
    try {
      await request.delete(`${BASE}/mcp/servers/${encodeURIComponent(serverId)}`);
      setConfirming(null);
      setListed(({ [serverId]: _gone, ...rest }) => rest);
      setMessage({ ok: true, text: localize('com_mindstone_mcp_removed', { 0: serverId }) });
      await load();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';
  const danger = 'rounded bg-red-600 px-3 py-1 text-white disabled:opacity-50';
  const primary = 'rounded bg-surface-submit px-3 py-1 text-white disabled:opacity-50';
  const secondary = 'rounded border border-border-medium px-3 py-1 disabled:opacity-50';
  const field = 'w-full rounded border border-border-medium bg-surface-secondary p-2';

  return (
    <div className="h-full overflow-y-auto p-6 text-text-primary">
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold">{localize('com_mindstone_mcp_title')}</h1>
          <Link to="/mindstone" className="text-sm underline">
            {localize('com_mindstone_sec_back')}
          </Link>
        </div>
        <p className="text-sm text-text-secondary">{localize('com_mindstone_mcp_intro')}</p>
        <p className="text-sm text-text-secondary">{localize('com_mindstone_mcp_trust')}</p>
        {!advanced && (
          <p className="text-sm text-text-secondary" data-testid="ms-mcp-need-advanced">
            {localize('com_mindstone_mcp_need_advanced')}
          </p>
        )}
        {message && (
          <p role="status" className={message.ok ? 'text-green-600' : 'text-red-600'}>
            {message.text}
          </p>
        )}

        <section className={card} aria-labelledby="ms-mcp-list">
          <h2 id="ms-mcp-list" className="mb-2 text-lg font-medium">
            {localize('com_mindstone_mcp_list', { 0: String(info?.servers.length ?? 0) })}
          </h2>
          {info?.servers.length === 0 && (
            <p className="text-sm text-text-secondary">{localize('com_mindstone_mcp_none')}</p>
          )}
          <ul className="flex flex-col divide-y divide-border-light">
            {info?.servers.map((server) => (
              <li
                key={server.id}
                className="flex flex-col gap-2 py-3"
                data-testid={`ms-mcp-server-${server.id}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-medium">{server.id}</span>
                    <div className="break-words text-xs text-text-secondary [overflow-wrap:anywhere]">
                      {server.url} ·{' '}
                      {localize(
                        server.secret
                          ? 'com_mindstone_mcp_token_stored'
                          : 'com_mindstone_mcp_no_token',
                      )}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={secondary}
                      disabled={!advanced || listing !== null}
                      onClick={() => void listTools(server.id)}
                    >
                      {localize(
                        listing === server.id
                          ? 'com_mindstone_mcp_listing'
                          : 'com_mindstone_mcp_show_tools',
                      )}
                    </button>
                    {confirming !== server.id && (
                      <button
                        type="button"
                        className={secondary}
                        disabled={!advanced || busy}
                        onClick={() => setConfirming(server.id)}
                      >
                        {localize('com_mindstone_mcp_remove_server')}
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-medium">
                    {localize('com_mindstone_mcp_allowed_tools', {
                      0: String(server.tools.length),
                    })}
                  </h3>
                  {server.tools.length === 0 && (
                    <p className="text-sm text-text-secondary">
                      {localize('com_mindstone_mcp_none_allowed')}
                    </p>
                  )}
                  <ul className="flex flex-col gap-1">
                    {server.tools.map((tool) => (
                      <li
                        key={tool.name}
                        className="flex flex-wrap items-start justify-between gap-2 rounded bg-surface-secondary p-2 text-sm"
                        data-testid={`ms-mcp-allowed-${server.id}-${tool.name}`}
                      >
                        <div className="min-w-0">
                          <span className="font-medium">{tool.name}</span>{' '}
                          <span className="font-mono text-xs text-text-secondary">
                            {tool.agentName}
                          </span>
                          <div className="break-words text-xs text-text-secondary [overflow-wrap:anywhere]">
                            {tool.description}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={secondary}
                          disabled={!advanced || busy}
                          onClick={() => void changeTool(server.id, tool.name, false)}
                        >
                          {localize('com_mindstone_mcp_remove_tool')}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>

                {listed[server.id] && (
                  <div data-testid={`ms-mcp-tools-${server.id}`}>
                    <h3 className="text-sm font-medium">
                      {localize('com_mindstone_mcp_server_tools', {
                        0: String(listed[server.id].length),
                      })}
                    </h3>
                    <ul className="flex flex-col gap-1">
                      {listed[server.id].map((tool) => (
                        <li
                          key={tool.name}
                          className="flex flex-wrap items-start justify-between gap-2 rounded border border-border-light p-2 text-sm"
                        >
                          <div className="min-w-0">
                            <span className="font-medium">{tool.name}</span>
                            <div className="break-words text-xs text-text-secondary [overflow-wrap:anywhere]">
                              {tool.description}
                            </div>
                            {tool.allowed && tool.changed && (
                              <div className="text-xs text-red-600">
                                {localize('com_mindstone_mcp_tool_changed')}
                              </div>
                            )}
                          </div>
                          {tool.allowed ? (
                            <span className="text-xs text-text-secondary">
                              {localize('com_mindstone_mcp_allowed')}
                            </span>
                          ) : (
                            <button
                              type="button"
                              className={primary}
                              disabled={!advanced || busy}
                              onClick={() => void changeTool(server.id, tool.name, true)}
                            >
                              {localize('com_mindstone_mcp_allow_tool')}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {confirming === server.id && (
                  <div className="flex flex-col gap-2 rounded bg-surface-secondary p-2">
                    <p className="text-sm">
                      {localize('com_mindstone_mcp_confirm', { 0: server.id })}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={danger}
                        disabled={busy}
                        onClick={() => void removeServer(server.id)}
                      >
                        {localize('com_mindstone_mcp_confirm_remove')}
                      </button>
                      <button
                        type="button"
                        className={secondary}
                        disabled={busy}
                        onClick={() => setConfirming(null)}
                      >
                        {localize('com_mindstone_sec_cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className={card} aria-labelledby="ms-mcp-add">
          <h2 id="ms-mcp-add" className="mb-2 text-lg font-medium">
            {localize('com_mindstone_mcp_add_title')}
          </h2>
          <div className="flex flex-col gap-2" data-testid="ms-mcp-add-form">
            <label className="flex flex-col gap-1 text-sm">
              {localize('com_mindstone_mcp_name')}
              <input
                className={field}
                value={name}
                disabled={!advanced}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
              />
              <span className="text-xs text-text-secondary">
                {localize('com_mindstone_mcp_name_hint')}
              </span>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {localize('com_mindstone_mcp_address')}
              <input
                className={field}
                value={address}
                disabled={!advanced}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="https://"
                autoComplete="off"
              />
              <span className="text-xs text-text-secondary">
                {localize('com_mindstone_mcp_address_hint')}
              </span>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {localize('com_mindstone_mcp_token')}
              <input
                className={field}
                type="password"
                value={token}
                disabled={!advanced}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="new-password"
              />
              <span className="text-xs text-text-secondary">
                {localize('com_mindstone_mcp_token_hint')}
              </span>
            </label>
            <div>
              <button
                type="button"
                className={primary}
                disabled={!canAdd}
                onClick={() => void addServer()}
              >
                {localize('com_mindstone_mcp_add')}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
