/**
 * Each scope's view of "Talks to my other agents", mapped to the one input TalksWithChoice takes,
 * and the control's chosen state turned back into what a save sends. An Admin's configured agents
 * and a User's own agents show the same switch and the same pair rows (MindStone-Agent #534, the
 * one-model condition); only where the state comes from differs.
 */
import type {
  AgentOptions,
  AgentPairView,
  AgentView,
  TalksDraft,
  TalksInput,
  UpdateAgentBody,
  UserAgentView,
} from './types';

/** An Admin's agent: its switch, its pairs as the gateway reads them, and the install's switches. */
export function adminTalksInput(agent: AgentView, options?: AgentOptions): TalksInput {
  return {
    talks: agent.talks.state,
    ...(agent.talks.reason ? { talksReason: agent.talks.reason } : {}),
    pairs: agent.pairView.map((pair) => ({ ...pair })),
    available: options?.delegationAvailable ?? { ok: true },
  };
}

/**
 * A new configured agent: the switch on and a pair with every other agent, on. A pair with an
 * agent whose own switch is off (as the agents list reads it) starts off and can't be turned on
 * here: the new agent joins only the lists of agents whose switch is on. A pair with an agent whose
 * switch is set in the config is left to the config: locked, unchecked and never sent (the form
 * doesn't show that agent's own list, so it leaves the pair to that agent's config).
 */
export function adminNewTalksInput(options?: AgentOptions, listed: AgentView[] = []): TalksInput {
  const switches = new Map(listed.map((agent) => [agent.id, agent.talks.state]));
  return {
    talks: 'on',
    pairs: (options?.agents ?? []).map((agent): AgentPairView => {
      const theirs = switches.get(agent.id);
      if (theirs === 'config') {
        return { id: agent.id, name: agent.name, state: 'off', otherSwitchConfig: true };
      }
      return theirs === undefined || theirs === 'on'
        ? { id: agent.id, name: agent.name, state: 'on' }
        : { id: agent.id, name: agent.name, state: 'off', otherSwitchOff: true };
    }),
    available: options?.delegationAvailable ?? { ok: true },
    isNew: true,
  };
}

/**
 * A User's agent: its switch (absent means on), a pair with each of the owner's other agents, and
 * why the switch can't change, if it can't. When the Admin manages the setting, the control shows
 * it and never changes it.
 *
 * A User's pair choices are kept apart from the switch (talksOffWith), so the switch only pauses
 * them: with the switch on, a pair is on when the gateway lists it in talksWith; with the switch
 * off, a pair shows the choice kept for it (on unless talksOffWith names it), which turning the
 * switch back on brings back.
 */
export function userTalksInput(agent: UserAgentView, ownAgents: UserAgentView[]): TalksInput {
  const talksWith = new Set(agent.talksWith ?? []);
  const offWith = new Set(agent.talksOffWith ?? []);
  const switchOn = agent.talks !== false;
  const available = agent.talksAvailable ?? { ok: true };
  const managed = available.code === 'policy';
  return {
    talks: switchOn ? 'on' : 'off',
    pairs: ownAgents
      .filter((other) => other.id !== agent.id)
      .map(
        (other): AgentPairView => ({
          id: other.id,
          name: other.name,
          // Read as the gateway reads a pair: off when either side has it off.
          state: (
            switchOn
              ? talksWith.has(other.id)
              : !(offWith.has(other.id) || (other.talksOffWith ?? []).includes(agent.id))
          )
            ? 'on'
            : 'off',
        }),
      ),
    available: managed
      ? { ok: false, managed: true, ...(available.reason ? { reason: available.reason } : {}) }
      : { ok: available.ok, ...(available.reason ? { reason: available.reason } : {}) },
    remembersPairs: true,
  };
}

/** The control's starting state: what the input shows. */
export function draftFromInput(input: TalksInput): TalksDraft {
  return {
    talks: input.talks,
    pairs: Object.fromEntries(input.pairs.map((pair) => [pair.id, pair.state])),
    confirmOneWay: false,
  };
}

/**
 * The pairs' states a save is compared with. For an Admin's agent, turning the switch on from off
 * (or from a state set in config) restores the fresh agent's default, every pair on, so the pairs
 * are compared with that. A User's agent keeps its pair choices, so they are compared as they are.
 */
function baselinePairs(
  input: TalksInput,
  draft: TalksDraft,
): Record<string, AgentPairView['state']> {
  const switchedOn = draft.talks === 'on' && input.talks !== 'on' && !input.remembersPairs;
  return Object.fromEntries(
    input.pairs.map((pair) => [pair.id, switchedOn ? ('on' as const) : pair.state]),
  );
}

/**
 * What a change sends: `talks` when the switch changed, `pairs` naming only the pairs the control
 * changed (so an agent made after the page loaded stays paired), and `confirmOneWay` when a one-way
 * pair or a switch set in config was rewritten. Nothing when nothing changed.
 */
export function talksChanges(
  input: TalksInput,
  draft: TalksDraft,
): Pick<UpdateAgentBody, 'talks' | 'pairs' | 'confirmOneWay'> {
  const body: Pick<UpdateAgentBody, 'talks' | 'pairs' | 'confirmOneWay'> = {};
  if (draft.talks !== input.talks && draft.talks !== 'config') {
    body.talks = draft.talks === 'on';
  }
  if (draft.talks === 'on') {
    const baseline = baselinePairs(input, draft);
    const on: string[] = [];
    const off: string[] = [];
    for (const pair of input.pairs) {
      const chosen = draft.pairs[pair.id];
      if (chosen === undefined || chosen === baseline[pair.id] || chosen === 'one-way') continue;
      (chosen === 'on' ? on : off).push(pair.id);
    }
    if (on.length > 0 || off.length > 0) {
      body.pairs = { ...(on.length > 0 ? { on } : {}), ...(off.length > 0 ? { off } : {}) };
    }
  }
  if (draft.confirmOneWay && (body.talks !== undefined || body.pairs !== undefined)) {
    body.confirmOneWay = true;
  }
  return body;
}

/**
 * What a new agent sends: the switch, and the pairs turned off, if any. A pair that starts off
 * because the other agent's own switch is off, or is set in the config, isn't a choice, so it isn't
 * sent.
 */
export function talksForCreate(
  input: TalksInput,
  draft: TalksDraft,
): { talks: boolean; pairs?: { off: string[] } } {
  const talks = draft.talks !== 'off';
  const fixed = new Set(
    input.pairs
      .filter((pair) => pair.otherSwitchOff || pair.otherSwitchConfig)
      .map((pair) => pair.id),
  );
  const off = Object.entries(draft.pairs)
    .filter(([id, state]) => state === 'off' && !fixed.has(id))
    .map(([id]) => id);
  return talks && off.length > 0 ? { talks, pairs: { off } } : { talks };
}
