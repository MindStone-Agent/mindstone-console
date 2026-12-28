/** An approval's approve path, as the proxy checked it against its allowlist. */
const APPROVE_PATH = /^approvals\/[^/]+\/approve$/;

/** Whether the gateway's answer to an approve says it was an agent's name change (MindStone-Agent #543). */
function isAgentRename(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) {
    return false;
  }
  const result = (body as { result?: unknown }).result;
  if (typeof result !== 'object' || result === null) {
    return false;
  }
  return (result as { kind?: unknown }).kind === 'agent_rename';
}

/**
 * Which admin proxy answers change the agents' names or descriptions. The model-names route keeps
 * its answer for ten seconds, so the proxy clears it when one of these writes succeeds (2xx):
 * - a create, a change or a removal of a configured agent through the Agents page's routes
 *   (`POST agents`, `PATCH agents/<id>`, `DELETE agents/<id>`; console #250);
 * - an approved agent name change (`POST approvals/<id>/approve` whose answer's `result.kind` is
 *   `agent_rename`; MindStone-Agent #543);
 * - an agents config change (`PATCH config/agents`, such as a description saved in Settings).
 * A read, a refused or failed write, a rejected decision, an approval of any other kind, an answer
 * that isn't a JSON object, and every other admin path leave it as it was.
 *
 * `path` is the admin path as the proxy checked it against its allowlist (`agents`,
 * `agents/<id>`); `status` is the gateway's answer and `body` its parsed JSON, when there is one.
 */
export function agentWriteChangesNames({
  method,
  path,
  status,
  body,
}: {
  method: string;
  path: string;
  status: number;
  body?: unknown;
}): boolean {
  if (status < 200 || status > 299) {
    return false;
  }
  if (method === 'POST') {
    if (path === 'agents') {
      return true;
    }
    return APPROVE_PATH.test(path) && isAgentRename(body);
  }
  if (method === 'PATCH' && path === 'config/agents') {
    return true;
  }
  if (method === 'PATCH' || method === 'DELETE') {
    return /^agents\/[^/]+$/.test(path);
  }
  return false;
}
