import { useMemo } from 'react';
import { QueryKeys, request } from 'librechat-data-provider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';

/** The Console's gateway endpoint, as named in mindstone/librechat.yaml. */
export const MINDSTONE_ENDPOINT = 'MindStone';

/**
 * How many characters of an agent's name the chat shows on a reply, in the
 * header and in the conversation list (MindStone-Agent #417). A longer name
 * is cut with an ellipsis and given whole in a tooltip. The names route
 * already cuts at 80; this is the display cap on top of it.
 */
export const AGENT_NAME_DISPLAY_MAX = 40;

/**
 * Characters that show nothing or change how the text around them shows: controls (Cc), formatting characters (Cf:
 * bidi marks, overrides and isolates, the Arabic letter mark, zero-width characters, the BOM, the soft hyphen, tag
 * characters), line and paragraph separators, and the blank letters the names route also refuses in descriptions
 * (the Hangul fillers and the braille blank). The route takes some of them out of names; they are all taken out
 * where a name is shown, so a name can't reorder or hide the text around it, read as blank, or pass for another.
 */
const HIDDEN_IN_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0\u2800]/gu;

/**
 * Half of a surrogate pair with no other half: the route cuts names at 80 UTF-16
 * units, which can end one in the middle of an emoji. Shown, it is a box.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The " (id)" the route adds to tell two agents of the same name apart: kept when a name is cut. */
const ID_SUFFIX = / \([A-Za-z0-9_.-]+\)$/;

/** An agent's name as shown: `text` within the display cap, `full` for the tooltip. */
export type AgentDisplayName = { text: string; full: string; capped: boolean };

let graphemeSegmenter: Intl.Segmenter | null | undefined;

/**
 * The characters of a text as a user sees them (grapheme clusters), so a cut
 * never splits a flag, a skin tone or a letter from its accents. Code points
 * where the runtime has no Intl.Segmenter.
 */
export function graphemes(text: string): string[] {
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter =
      typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null;
  }
  if (!graphemeSegmenter) return Array.from(text);
  return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
}

/**
 * A name made fit to show: hidden characters and lone surrogates out, runs of
 * white space made one space, and cut to {@link AGENT_NAME_DISPLAY_MAX}
 * characters as the user sees them (grapheme clusters) with an ellipsis. A
 * name ending in the route's " (id)" keeps it when cut, so two agents whose
 * names differ only there still read differently. It is text for React to
 * render, never markup. A name with nothing left gives nothing.
 */
export function agentDisplayName(name: string | null | undefined): AgentDisplayName | undefined {
  if (typeof name !== 'string') return undefined;
  const full = name
    .replace(HIDDEN_IN_NAME, '')
    .replace(LONE_SURROGATE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!full) return undefined;
  const chars = graphemes(full);
  if (chars.length <= AGENT_NAME_DISPLAY_MAX) return { text: full, full, capped: false };
  const suffix = ID_SUFFIX.exec(full)?.[0] ?? '';
  const suffixLength = graphemes(suffix).length;
  // A suffix that would leave the name itself almost no room is cut with the rest.
  const kept = suffixLength > 0 && suffixLength <= AGENT_NAME_DISPLAY_MAX / 2 ? suffix : '';
  const room = AGENT_NAME_DISPLAY_MAX - 1 - graphemes(kept).length;
  const text = `${chars.slice(0, room).join('').trimEnd()}…${kept}`;
  return { text, full, capped: true };
}

/**
 * The name a MindStone agent's model (mindstone/<agentId>) shows as, from the
 * names route. Nothing for another endpoint, or while the name isn't known:
 * the caller then shows what it showed before (the sender, "MindStone"). The
 * route already gives "MindStone" for an agent still on setup's placeholder.
 *
 * A model the names don't hold reads as the sender, never as another agent's
 * name (console #263), for Users and Admins alike: the names hold the agents
 * the viewer may use, so such a model is an agent that was removed, a User
 * agent that was deleted, or one the viewer can't use. Its earlier replies
 * were that agent's, and a turn sent to it now gets the gateway's refusal, or
 * the default agent's answer for an id the viewer can't use; the Console can't
 * tell which without saying whether the agent existed.
 */
export function mindStoneAgentName(
  endpoint: string | null | undefined,
  model: string | null | undefined,
  names: Record<string, string> | undefined,
): AgentDisplayName | undefined {
  if (endpoint !== MINDSTONE_ENDPOINT || !model) return undefined;
  const name = names?.[model];
  // The gateway falls back to the agent's id when IDENTITY.md has no "# " title: that is no name.
  if (name === model.slice(`${MINDSTONE_ENDPOINT.toLowerCase()}/`.length)) return undefined;
  return agentDisplayName(name);
}

/** The bidi embedding, override and isolate controls (U+202A to U+202E, U+2066 to U+2069). */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

/**
 * A name as the picker, the favorites and the mention list show it (console #268): without the bidi controls, so a
 * name never reorders the text around it. A name with nothing left is no name.
 */
export function withoutBidiControls(name: string | null | undefined): string | undefined {
  if (typeof name !== 'string') return undefined;
  const text = name.replace(BIDI_CONTROLS, '');
  return text.trim() ? text : undefined;
}

/** The names as the picker shows them (console #268): each `withoutBidiControls`, and one with nothing left is left out. */
export function pickerNames(
  names: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!names) return names;
  const shown: Record<string, string> = {};
  for (const [model, name] of Object.entries(names)) {
    const text = withoutBidiControls(name);
    if (text) shown[model] = text;
  }
  return shown;
}

/**
 * The models the menu lists for MindStone: its agents (mindstone/<agentId>).
 * The gateway's list also carries the provider ids its agents run on, for
 * clients configured against them; in the menu each would be a second row
 * that runs the default agent under a raw id (#63). If the list has no agent
 * at all it is left as it is, so the menu is never empty.
 */
export function mindStoneMenuModels(models: string[]): string[] {
  const agents = models.filter((model) => model.startsWith('mindstone/'));
  return agents.length > 0 ? agents : models;
}

/**
 * A User agent's model (console #268): one of the caller's own agents, `mindstone/ua-<id>`, as the gateway forms
 * its id (MindStone-Agent index.ts ROUTE_USER_AGENT_ID). The gateway's `/v1/models` lists only the caller's own.
 */
const OWN_AGENT_MODEL = /^mindstone\/ua-[a-z0-9]{1,61}$/;

export function isOwnAgentModel(model: string | null | undefined): boolean {
  return typeof model === 'string' && OWN_AGENT_MODEL.test(model);
}

/**
 * MindStone's menu models without the caller's own agents whose names aren't known yet: such an agent is never a
 * row under its raw id. It is listed once the names give it (each names read, every ten seconds, or right after
 * a write). Every other model is kept, named or not.
 */
export function withoutUnnamedOwnAgents(
  models: string[],
  names: Record<string, string> | undefined,
): string[] {
  return models.filter((model) => !isOwnAgentModel(model) || !!agentDisplayName(names?.[model]));
}

/** Every endpoint's model list as fetched, with MindStone's cut to what its menu lists. */
export function withMindStoneMenuModels<T extends Record<string, string[]> | undefined>(
  config: T,
): T {
  const listed = config?.[MINDSTONE_ENDPOINT];
  if (!config || !Array.isArray(listed)) return config;
  return { ...config, [MINDSTONE_ENDPOINT]: mindStoneMenuModels(listed) };
}

/**
 * How a model reads in the "@" mention list and what it selects: a MindStone
 * agent by its name, as in the model menu, and still by its id underneath.
 * Any other model reads as its id, and so does a name with nothing left
 * without its bidi controls.
 */
export function mentionModelLabel(
  endpoint: string | undefined,
  model: string,
  names: Record<string, string> | undefined,
  descriptions?: Record<string, string>,
): { label: string; model: string; description?: string } {
  const isMindStone = endpoint === MINDSTONE_ENDPOINT;
  const name = isMindStone ? withoutBidiControls(names?.[model]) : undefined;
  const description = isMindStone ? descriptions?.[model] : undefined;
  return description
    ? { label: name ?? model, model, description }
    : { label: name ?? model, model };
}

/**
 * The descriptions the model menu shows under its rows for an endpoint:
 * MindStone's agents have them, no other endpoint's models do.
 */
export function mindStoneMenuDescriptions(
  endpoint: string | undefined,
  descriptions: Record<string, string> | undefined,
): Record<string, string> | undefined {
  return endpoint === MINDSTONE_ENDPOINT ? descriptions : undefined;
}

/**
 * The one model MindStone lists, when it lists exactly one. Its row in the
 * model menu then selects that model: a menu of one inside it adds nothing.
 * No other endpoint has this, however many models it lists.
 */
export function mindStoneOnlyModel(
  endpoint: { value: string; models?: Array<{ name: string }> } | undefined,
): string | undefined {
  if (endpoint?.value !== MINDSTONE_ENDPOINT || endpoint.models?.length !== 1) return undefined;
  return endpoint.models[0].name;
}

/**
 * The description beside the name on the selected-model button: that of
 * MindStone's one agent while it is the selected model. With a single agent
 * its row in the menu has no menu of its own: the description is on that row
 * and, while the agent is selected, here.
 */
export function mindStoneOnlyModelDescription(
  endpoints: Array<{
    value: string;
    models?: Array<{ name: string }>;
    modelDescriptions?: Record<string, string>;
  }>,
  selected: { endpoint?: string | null; model?: string | null; modelSpec?: string | null },
): string | undefined {
  const endpoint = endpoints.find((entry) => entry.value === MINDSTONE_ENDPOINT);
  const only = mindStoneOnlyModel(endpoint);
  if (!only || selected.modelSpec || selected.endpoint !== MINDSTONE_ENDPOINT) return undefined;
  return selected.model === only ? endpoint?.modelDescriptions?.[only] : undefined;
}

/** The model id a mention row selects: its own id when it is shown by a display name, else its label. */
export function mentionOptionModel(option: { label?: string; model?: string }): string | undefined {
  return option.model ?? option.label;
}

/**
 * Display names for MindStone's models (#53): each agent is listed as
 * mindstone/<agentId>, and the model menu shows the agent's name instead.
 * Any signed-in user may read them; a failure just leaves the ids.
 */
export default function useMindStoneModelNames(enabled: boolean) {
  return useMindStoneModelInfo(enabled)?.names;
}

/**
 * The one-line description of each MindStone agent that has one, by model id.
 * It comes with the names, in the same request: asking for both costs one read.
 */
export function useMindStoneModelDescriptions(enabled: boolean) {
  return useMindStoneModelInfo(enabled)?.descriptions;
}

type MindStoneModelInfo = {
  names: Record<string, string>;
  /** Absent from a server that does not send descriptions yet. */
  descriptions?: Record<string, string>;
};

/** The agents the names last gave, when they gave any: one memory per page (per query client). */
const lastAgents = new WeakMap<QueryClient, string>();
/** Set when the names came empty after a set was remembered: the gateway may have been unreadable. */
const maybeUnreadable = new WeakSet<QueryClient>();
/** Set while a re-read of the models is in flight. */
const rereading = new WeakSet<QueryClient>();

/**
 * An agent added or removed on the gateway shows in the model menu without a
 * reload: the names are read again every ten seconds, the models only once.
 * The agent ids (mindstone/<agentId>) of each names answer are compared with
 * a set remembered per query client. Only the ids count: a renamed agent or a
 * changed description does nothing here. A failed read of the names does not
 * get here at all. The rule, for each names answer:
 *
 * - Empty or missing names (a gateway that can't be read gives none): if a set
 *   is remembered, it is noted that the gateway may have been unreadable.
 *   Nothing else is done.
 * - Names with agents and nothing remembered: the set is remembered. Nothing
 *   else is done.
 * - The same set as remembered, and no note: nothing is done.
 * - Otherwise (the set changed, or the names came back after being empty) the
 *   models are marked stale so they are read again. The names coming back
 *   count because the server answers a models read with a default list while
 *   it can't read the gateway, and a page that took that list has to read
 *   again once the gateway is back.
 *
 * The new set is remembered, and the note dropped, only after that re-read
 * answered. If it failed, the old memory and the note stay, so the next names
 * answer asks again: a failing /api/models is retried at most once per names
 * answer, which is once every ten seconds, and that is acceptable. A models
 * query nothing is using is only marked stale, and that counts as answered:
 * it is read when something uses it. While a re-read is in flight further
 * names answers start no other. An empty answer during the flight is still
 * noted and the note outlives that re-read, since the re-read may have got the
 * default list.
 *
 * The names are not compared with the models list, because the two differ for
 * good reasons and can stay different: a regular user's names hold only the
 * agents in that user's own model list (#204), but the models can hold
 * mindstone/ ids that are not agents (a routing default, or mindstone/default
 * when no agents are configured). A comparison would ask
 * for the models again for as long as the page is open.
 */
export function refreshModelsWhenAgentsChange(
  queryClient: QueryClient,
  names: Record<string, string> | undefined,
): void {
  const agents = Object.keys(names ?? {})
    .filter((model) => model.startsWith('mindstone/'))
    .sort();
  if (agents.length === 0) {
    if (lastAgents.has(queryClient)) maybeUnreadable.add(queryClient);
    return;
  }
  const seen = JSON.stringify(agents);
  const last = lastAgents.get(queryClient);
  if (last === undefined) {
    lastAgents.set(queryClient, seen);
    return;
  }
  const cameBack = maybeUnreadable.has(queryClient);
  if (last === seen && !cameBack) return;
  if (rereading.has(queryClient)) return;
  rereading.add(queryClient);
  // The note is taken down for the flight and put back if the re-read fails, so that one
  // made during the flight is told apart from the one this re-read answers.
  maybeUnreadable.delete(queryClient);
  // With throwOnError a failed read of a models query in use rejects here.
  void queryClient
    .invalidateQueries([QueryKeys.models], undefined, { throwOnError: true })
    .then(
      () => {
        lastAgents.set(queryClient, seen);
      },
      () => {
        if (cameBack) maybeUnreadable.add(queryClient);
      },
    )
    .finally(() => {
      rereading.delete(queryClient);
    });
}

/**
 * The shown name of the agent behind a reply, a conversation or the selected
 * model (MindStone-Agent #417), or nothing when it isn't a MindStone agent
 * with a known name.
 * It reads the names already fetched for the model menu and does not poll:
 * a message list has a row per reply, and each polling on its own clock would
 * be a request per row every ten seconds. {@link useMindStoneNamesRefresh}
 * polls once for the page, so a rename reaches every row with the next read.
 */
export function useMindStoneAgentName(
  endpoint: string | null | undefined,
  model: string | null | undefined,
): AgentDisplayName | undefined {
  const isMindStone = endpoint === MINDSTONE_ENDPOINT && !!model;
  const info = useMindStoneModelInfo(isMindStone, false);
  const names = info?.names;
  return useMemo(() => mindStoneAgentName(endpoint, model, names), [endpoint, model, names]);
}

/**
 * Keeps the names fresh for the whole page: one poll, every ten seconds, while
 * signed in to a Console that has the MindStone endpoint. The model menu polls
 * too, but only where it is shown; the conversation list and the replies are
 * also shown where it isn't (a MindStone page, search, a read-only thread).
 */
export function useMindStoneNamesRefresh(enabled: boolean): void {
  // It only polls: the page's root never re-renders for the names it fetched.
  useMindStoneModelInfo(enabled, true, []);
}

function useMindStoneModelInfo(enabled: boolean, poll = true, notifyOnChangeProps?: []) {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['mindstoneModelNames'],
    // The check runs here, once for each read of the names, however many components use them.
    queryFn: async () => {
      const info = await request.get<MindStoneModelInfo>('/api/mindstone-model-names');
      refreshModelsWhenAgentsChange(queryClient, info?.names);
      return info;
    },
    enabled,
    // With the server's ten seconds: a renamed agent shows within about twenty (#56),
    // in a page that stays open too. The interval waits while the tab is hidden.
    staleTime: 10_000,
    refetchInterval: poll ? 10_000 : false,
    retry: false,
    notifyOnChangeProps,
  });
  return data;
}
