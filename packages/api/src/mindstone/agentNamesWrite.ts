/**
 * Which admin proxy answers change the agents' names (console #250). The model-names route keeps
 * its answer for ten seconds; a create, a change or a removal of a configured agent through the
 * Agents page's routes can change that answer, so the proxy clears it when one succeeds. A read, a
 * refused or failed write, and every other admin path leave it as it was.
 *
 * `path` is the admin path as the proxy checked it against its allowlist (`agents`,
 * `agents/<id>`); `status` is the gateway's answer.
 */
export function agentWriteChangesNames({
  method,
  path,
  status,
}: {
  method: string;
  path: string;
  status: number;
}): boolean {
  if (status < 200 || status > 299) {
    return false;
  }
  if (method === 'POST') {
    return path === 'agents';
  }
  if (method === 'PATCH' || method === 'DELETE') {
    return /^agents\/[^/]+$/.test(path);
  }
  return false;
}
