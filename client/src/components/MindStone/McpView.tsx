/**
 * MCP servers: the outside tool servers the agent may use, and the tools on
 * each that an admin has allowed. Nothing is allowed until someone allows it
 * here, one tool at a time. A server's tools are listed with the text the
 * agent would be told about each; allowing a tool sends back the hash of that
 * text, so what is recorded is what was shown. Every change needs advanced
 * settings. A server's token is typed once, stored on the gateway and never
 * shown again.
 */
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

export type McpAllowedTool = {
  name: string;
  agentName: string;
  description: string;
  inputSchema?: unknown;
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
/** A tool as the server lists it now. One that can't be allowed has `unusable` and no hash. */
export type McpServerTool = {
  name: string;
  description?: string;
  agentName?: string;
  inputSchema?: unknown;
  schemaHash?: string;
  allowed: boolean;
  changed?: boolean;
  unusable?: string;
};
type McpInfo = { servers: McpServer[] };

const BASE = '/api/mindstone/admin';
/** A server's name: what the gateway takes as its id. */
export const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The stored secret that holds a server's token. */
export function mcpSecretName(serverId: string): string {
  return `mcp-${serverId}.token`;
}

type Refusal = { response?: { status?: number; data?: { error?: unknown; message?: unknown } } };

function errorText(error: unknown): string | undefined {
  const data = (error as Refusal)?.response?.data;
  if (typeof data?.error === 'string') {
    return data.error;
  }
  return typeof data?.message === 'string' ? data.message : undefined;
}

export default function MindStoneMcpView() {
  const localize = useLocalize();
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  // Keyed by server name in a Map: a server may be named "constructor".
  const [listed, setListed] = useState<Map<string, McpServerTool[]>>(new Map());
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
    } finally {
      setLoaded(true);
    }
  }, [localize]);

  useEffect(() => {
    void load();
  }, [load]);

  const fail = (error: unknown, extra?: string) => {
    const text = errorText(error) ?? localize('com_mindstone_not_changed');
    setMessage({ ok: false, text: extra ? `${text} ${extra}` : text });
  };

  const forget = (serverId: string) =>
    setListed((current) => {
      const next = new Map(current);
      next.delete(serverId);
      return next;
    });

  const serverName = name.trim();
  const nameOk = MCP_SERVER_NAME.test(serverName);
  // A name that is already set up is not saved over: that would drop its token or its allowed tools without a word.
  const nameTaken = info?.servers.some((server) => server.id === serverName) ?? false;
  const working = busy || listing !== null;
  const canAdd = advanced && !working && nameOk && !nameTaken && address.trim() !== '';

  const addServer = async (event: FormEvent) => {
    event.preventDefault();
    if (!canAdd) {
      return;
    }
    setBusy(true);
    const typed = token.trim();
    const secret = mcpSecretName(serverName);
    let stored = false;
    try {
      if (typed) {
        await request.post(`${BASE}/secrets/${encodeURIComponent(secret)}`, { value: typed });
        stored = true;
      }
      await request.post(`${BASE}/mcp/servers/${encodeURIComponent(serverName)}`, {
        url: address.trim(),
        ...(typed ? { secret } : {}),
      });
      // The typed token is gone once it is stored.
      setToken('');
      setName('');
      setAddress('');
      setMessage({ ok: true, text: localize('com_mindstone_mcp_added', { 0: serverName }) });
      await load();
    } catch (error) {
      // The server wasn't added, so the token stored for it a moment ago is taken back,
      // unless another server already sends that secret. If it can't be, the admin is told it is there.
      let kept = stored;
      if (stored && !info?.servers.some((server) => server.secret === secret)) {
        try {
          await request.delete(`${BASE}/secrets/${encodeURIComponent(secret)}`);
          kept = false;
        } catch {
          kept = true;
        }
      }
      fail(error, kept ? localize('com_mindstone_mcp_token_kept', { 0: secret }) : undefined);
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
      setListed((current) => new Map(current).set(serverId, result.tools));
      setMessage(null);
    } catch (error) {
      fail(error);
    } finally {
      setListing(null);
    }
  };

  /** Allows one tool exactly as it is listed here: the hash names the text that was shown. */
  const allowTool = async (serverId: string, tool: McpServerTool) => {
    if (!tool.schemaHash) {
      return;
    }
    setBusy(true);
    try {
      await request.post(`${BASE}/mcp/servers/${encodeURIComponent(serverId)}/tools`, {
        name: tool.name,
        schemaHash: tool.schemaHash,
      });
      setMessage({
        ok: true,
        text: localize('com_mindstone_mcp_tool_allowed', { 0: tool.name, 1: serverId }),
      });
      setListed((current) => {
        const tools = current.get(serverId);
        return tools
          ? new Map(current).set(
              serverId,
              tools.map((each) =>
                each.name === tool.name ? { ...each, allowed: true, changed: false } : each,
              ),
            )
          : current;
      });
      await load();
    } catch (error) {
      // The server changed the tool after it was listed: what is on screen is out of date.
      if ((error as Refusal)?.response?.status === 409) {
        forget(serverId);
      }
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const removeTool = async (serverId: string, toolName: string) => {
    setBusy(true);
    try {
      await request.post(`${BASE}/mcp/servers/${encodeURIComponent(serverId)}/tools/remove`, {
        name: toolName,
      });
      setMessage({
        ok: true,
        text: localize('com_mindstone_mcp_tool_removed', { 0: toolName, 1: serverId }),
      });
      setListed((current) => {
        const tools = current.get(serverId);
        return tools
          ? new Map(current).set(
              serverId,
              tools.map((each) =>
                each.name === toolName ? { ...each, allowed: false, changed: undefined } : each,
              ),
            )
          : current;
      });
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
      forget(serverId);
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
  const small = 'break-words text-xs text-text-secondary [overflow-wrap:anywhere]';

  const schemaOf = (tool: { inputSchema?: unknown }) =>
    tool.inputSchema === undefined ? null : (
      <details className="text-xs text-text-secondary">
        <summary className="cursor-pointer">{localize('com_mindstone_mcp_schema')}</summary>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-surface-secondary p-2 [overflow-wrap:anywhere]">
          {JSON.stringify(tool.inputSchema, null, 2)}
        </pre>
      </details>
    );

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
        {loaded && !advanced && (
          <p className="text-sm text-text-secondary" data-testid="ms-mcp-need-advanced">
            {localize('com_mindstone_mcp_need_advanced')}
          </p>
        )}
        {/* Both regions stay mounted, so a screen reader announces text that arrives in them. */}
        <p role="status" className="text-green-600" data-testid="ms-mcp-status">
          {message?.ok ? message.text : ''}
        </p>
        <p role="alert" className="text-red-600" data-testid="ms-mcp-alert">
          {message && !message.ok ? message.text : ''}
        </p>

        <section className={card} aria-labelledby="ms-mcp-list">
          <h2 id="ms-mcp-list" className="mb-2 text-lg font-medium">
            {info
              ? localize('com_mindstone_mcp_list', { 0: String(info.servers.length) })
              : localize('com_mindstone_mcp_list_title')}
          </h2>
          {!loaded && <p className="text-sm text-text-secondary">{localize('com_ui_loading')}</p>}
          {info?.servers.length === 0 && (
            <p className="text-sm text-text-secondary">{localize('com_mindstone_mcp_none')}</p>
          )}
          <ul className="flex flex-col divide-y divide-border-light">
            {info?.servers.map((server) => {
              const offered = listed.get(server.id);
              return (
                <li
                  key={server.id}
                  className="flex flex-col gap-2 py-3"
                  data-testid={`ms-mcp-server-${server.id}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-medium">{server.id}</span>
                      <div className={small}>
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
                        disabled={!advanced || working}
                        aria-label={localize('com_mindstone_mcp_show_tools_of', { 0: server.id })}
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
                          disabled={!advanced || working}
                          aria-label={localize('com_mindstone_mcp_remove_server_named', {
                            0: server.id,
                          })}
                          onClick={() => setConfirming(server.id)}
                        >
                          {localize('com_mindstone_mcp_remove_server')}
                        </button>
                      )}
                    </div>
                  </div>

                  {confirming === server.id && (
                    <div
                      className="flex flex-col gap-2 rounded bg-surface-secondary p-2"
                      data-testid={`ms-mcp-confirm-${server.id}`}
                    >
                      <p className="text-sm">
                        {localize('com_mindstone_mcp_confirm', { 0: server.id })}
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className={danger}
                          disabled={working}
                          onClick={() => void removeServer(server.id)}
                        >
                          {localize('com_mindstone_mcp_confirm_remove')}
                        </button>
                        <button
                          type="button"
                          className={secondary}
                          disabled={working}
                          // eslint-disable-next-line jsx-a11y/no-autofocus -- the question just appeared; focus goes to its safe answer
                          autoFocus
                          onClick={() => setConfirming(null)}
                        >
                          {localize('com_mindstone_sec_cancel')}
                        </button>
                      </div>
                    </div>
                  )}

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
                            <div className={small}>{tool.description}</div>
                            {schemaOf(tool)}
                          </div>
                          <button
                            type="button"
                            className={secondary}
                            disabled={!advanced || working}
                            aria-label={localize('com_mindstone_mcp_remove_tool_named', {
                              0: tool.name,
                              1: server.id,
                            })}
                            onClick={() => void removeTool(server.id, tool.name)}
                          >
                            {localize('com_mindstone_mcp_remove_tool')}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {offered && (
                    <div data-testid={`ms-mcp-tools-${server.id}`}>
                      <h3 className="text-sm font-medium">
                        {localize('com_mindstone_mcp_server_tools', {
                          0: String(offered.length),
                        })}
                      </h3>
                      <ul className="flex flex-col gap-1">
                        {offered.map((tool) => (
                          <li
                            key={tool.name}
                            className="flex flex-wrap items-start justify-between gap-2 rounded border border-border-light p-2 text-sm"
                            data-testid={`ms-mcp-offered-${server.id}-${tool.name}`}
                          >
                            <div className="min-w-0">
                              <span className="font-medium">{tool.name}</span>
                              {tool.description !== undefined && (
                                <div className={small}>{tool.description}</div>
                              )}
                              {schemaOf(tool)}
                              {tool.unusable && (
                                <div className="text-xs text-red-600">
                                  {localize('com_mindstone_mcp_unusable', { 0: tool.unusable })}
                                </div>
                              )}
                              {tool.allowed && tool.changed && (
                                <div className="text-xs text-red-600">
                                  {localize('com_mindstone_mcp_tool_changed')}
                                </div>
                              )}
                            </div>
                            {tool.allowed && !tool.changed && (
                              <span className="text-xs text-text-secondary">
                                {localize('com_mindstone_mcp_allowed')}
                              </span>
                            )}
                            {tool.schemaHash && (!tool.allowed || tool.changed) && (
                              <button
                                type="button"
                                className={primary}
                                disabled={!advanced || working}
                                aria-label={localize(
                                  tool.allowed
                                    ? 'com_mindstone_mcp_allow_changed_named'
                                    : 'com_mindstone_mcp_allow_tool_named',
                                  { 0: tool.name, 1: server.id },
                                )}
                                onClick={() => void allowTool(server.id, tool)}
                              >
                                {localize(
                                  tool.allowed
                                    ? 'com_mindstone_mcp_allow_changed'
                                    : 'com_mindstone_mcp_allow_tool',
                                )}
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <section className={card} aria-labelledby="ms-mcp-add">
          <h2 id="ms-mcp-add" className="mb-2 text-lg font-medium">
            {localize('com_mindstone_mcp_add_title')}
          </h2>
          <form
            className="flex flex-col gap-2"
            data-testid="ms-mcp-add-form"
            onSubmit={(event) => void addServer(event)}
          >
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
              {serverName !== '' && !nameOk && (
                <span className="text-xs text-red-600" data-testid="ms-mcp-name-invalid">
                  {localize('com_mindstone_mcp_name_invalid')}
                </span>
              )}
              {nameTaken && (
                <span className="text-xs text-red-600" data-testid="ms-mcp-name-taken">
                  {localize('com_mindstone_mcp_name_taken', { 0: serverName })}
                </span>
              )}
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
              <button type="submit" className={primary} disabled={!canAdd}>
                {localize('com_mindstone_mcp_add')}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
