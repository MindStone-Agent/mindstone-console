/**
 * The MindStone Console's gateway endpoint, as named in mindstone/librechat.yaml.
 */
export const MINDSTONE_ENDPOINT_NAME = 'MindStone';

/** A MindStone agent's model id: `mindstone/<agentId>`, by the gateway's id rule. */
const AGENT_MODEL = /^mindstone\/[A-Za-z0-9_.-]+$/;

/**
 * The gateway's own models (MindStone-Agent #205, #275): a title and a summary, never a chat's agent. A removed agent
 * whose id is `title` or `summary` still takes the old path (it switches to the first model, or logs the violation
 * from the list); MindStone-Agent #731 reserves those ids.
 */
const GATEWAY_OWN_MODELS: ReadonlySet<string> = new Set(['mindstone/title', 'mindstone/summary']);

/**
 * Whether a chat on this endpoint may send this model even when the user's model list doesn't
 * name it (console #263): a MindStone agent's `mindstone/<id>`, a User agent's `ua-` id included,
 * on the MindStone endpoint. A chat that names an agent which has since left the list (removed,
 * deleted, or one the user can't use) then sends that id, and the gateway answers it: the reply
 * says the agent was removed, the default agent answers an id the user can't use, and an id with
 * no agent the user may use gets the gateway's refusal. The gateway's title and summary models are
 * never a chat's model.
 */
export function isMindStoneAgentModel(
  endpoint: string | null | undefined,
  model: string | null | undefined,
): boolean {
  return (
    endpoint === MINDSTONE_ENDPOINT_NAME &&
    typeof model === 'string' &&
    AGENT_MODEL.test(model) &&
    !GATEWAY_OWN_MODELS.has(model)
  );
}
