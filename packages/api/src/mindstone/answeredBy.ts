/**
 * Who answered a reply (console #250). The gateway answers a `mindstone/<id>` model that a caller
 * can't address with its literal `default` agent, so a reply labelled with that model's own name
 * would name the wrong agent. The model-names route gives a User the rule, over their own model
 * list: a `mindstone/` model in `listed` answers as itself, any other as `otherwise`. `listed` holds
 * only ids from that User's own list, so no other agent is named.
 *
 * - An Admin gets no rule: every agent answers an Admin as itself.
 * - A list that couldn't be read gives no rule: with none, nothing is relabelled (an empty list
 *   would relabel every reply).
 *
 * The caller reads the list, for this request; this module reads, fetches and keeps nothing.
 */

/** The rule for who answered a User's replies. */
export type MindStoneAnsweredBy = { otherwise: string; listed: string[] };

/** The agent a model the caller can't address runs as: the gateway's literal `default`. */
export const MINDSTONE_ANSWERED_OTHERWISE = 'mindstone/default';

/** A MindStone agent's model id, by the names route's id rule. */
const AGENT_MODEL = /^mindstone\/[A-Za-z0-9_.-]+$/;

/**
 * The rule for this caller, from the model ids their own list gave on this request; `ids` is
 * undefined when that list couldn't be read. A new object each call, made from `ids` alone.
 */
export function answeredByFor({
  isAdmin,
  ids,
}: {
  isAdmin: boolean;
  ids: Iterable<string> | undefined;
}): MindStoneAnsweredBy | undefined {
  if (isAdmin) {
    return undefined;
  }
  if (ids === undefined) {
    return undefined;
  }
  return {
    otherwise: MINDSTONE_ANSWERED_OTHERWISE,
    listed: Array.from(ids).filter((id) => AGENT_MODEL.test(id)),
  };
}
