/**
 * The shapes the Agents page reads and writes, for both scopes: an Admin's configured agents
 * (GET /api/mindstone/admin/agents, MindStone-Agent #534) and a User's own agents
 * (GET /api/mindstone/agents, MindStone-Agent #391). The write bodies follow the gateway's agents
 * write routes; where those aren't in a release yet, each field the page depends on is named here.
 */

/** One agent's model, as the gateway resolves it for a turn. */
export type AgentModelView = {
  id: string | null;
  provider?: string | null;
  contextWindowTokens?: number | null;
  /** The context window in pages of about 650 tokens, rounded down. */
  pages?: number | null;
  follows?: 'own' | 'install-default';
  /** Whether routing.availableModels still offers it. */
  allowed?: boolean;
  /** Whether Pi lists the model and its provider is configured. */
  available: boolean;
};

/**
 * Which setting makes a pair one-way: the install's list of agents that can be asked
 * (routing.delegation.agents), an agent's askable switch, or one side's mayAsk list. Sent by the
 * gateway's agents write release beside the reason sentence; the page keys on it, never on the
 * sentence.
 */
export type PairReasonCode = 'install_list' | 'not_askable' | 'may_ask';

/** Another agent as this one sees it: what it may ask, and why not when it's limited by the config. */
export type AgentPairView = {
  id: string;
  name: string;
  state: 'on' | 'off' | 'one-way';
  reason?: string;
  reasonCode?: PairReasonCode;
  /** A new agent's pair with an agent whose own switch isn't on: off until that switch is on. */
  otherSwitchOff?: boolean;
  /**
   * A new agent's pair with an agent whose switch is set in the config: that agent may still ask
   * others, so the form neither shows the pair as chosen nor sends it.
   */
  otherSwitchConfig?: boolean;
};

/** One configured agent, as GET /admin/agents returns it. */
export type AgentView = {
  id: string;
  kind?: string;
  owner?: null;
  name: string;
  nameIsPlaceholder: boolean;
  purpose: string;
  model: AgentModelView;
  persona: { id: string; name: string } | null;
  access: 'admins' | 'everyone' | 'always';
  talks: { state: 'on' | 'off' | 'config'; reason?: string };
  pairView: AgentPairView[];
  askSelf: boolean;
  identity?: 'formed' | 'pending' | 'missing';
  isDefault: boolean;
  answersConnectors: boolean;
  addressable: boolean;
  etag: string;
  removable?: { ok: boolean; reason?: 'default' | 'connectors' | 'running' };
};

/** Why a User's agents can't talk to each other, as the User routes say it. */
export type TalksAvailable = {
  ok: boolean;
  reason?: string;
  /** delegation_off, route, policy (the Admin manages it) or one_agent. */
  code?: string;
};

/** One of a User's own agents, as GET /user/agents returns it. */
export type UserAgentView = {
  id: string;
  kind: 'owned';
  owner: 'you';
  name: string;
  purpose: string;
  model: {
    id: string | null;
    provider: string | null;
    follows: 'own' | 'install-default';
    contextWindowTokens?: number;
    pages?: number;
  };
  rankedRecall: boolean;
  createdAt: string;
  updatedAt: string;
  etag: string;
  persona: null;
  /** Absent means on. */
  talks?: boolean;
  /** The owner's other agents this one talks with now. */
  talksWith?: string[];
  /** The owner's other agents this one's pairs are turned off with, kept while its switch is off. */
  talksOffWith?: string[];
  talksAvailable?: TalksAvailable;
};

export type AnyAgentView = AgentView | UserAgentView;

/** A model a new agent may use, as the options list it. */
export type AgentModelOption = {
  id: string;
  provider: string;
  name?: string;
  contextWindowTokens?: number;
  pages?: number;
  /** Absent from the User options until they carry it. */
  readsImages?: boolean;
};

export type PersonaOption = { id: string; name: string; skills: string[] };

/** GET .../agents/options, both scopes; fields a scope doesn't send are absent. */
export type AgentOptions = {
  ok?: boolean;
  models: AgentModelOption[];
  defaultModelForNew: string | null;
  personas?: PersonaOption[];
  agents?: { id: string; name: string }[];
  limits?: { max: number | null; remaining: number | null };
  canCreate: boolean;
  reason?: string;
  code?: string;
  nameRule?: string;
  idRule?: string;
  modelNote?: string;
  delegationAvailable?: { ok: boolean; reason?: string };
  talksAvailable?: TalksAvailable;
  rankedRecallDefault?: boolean;
};

export type AgentsScope = 'admin' | 'user';

export type StarterIdentity = { mode: 'starter'; text: string } | { mode: 'formation' };

/** POST .../agents. The User routes take name, purpose and model only. */
export type CreateAgentBody = {
  name: string;
  purpose: string;
  model: string;
  persona?: string | null;
  access?: 'admins' | 'everyone';
  talks?: boolean;
  pairs?: { off?: string[] };
  askSelf?: boolean;
  identity?: StarterIdentity;
};

/** PATCH .../agents/<id>: only the fields that changed. */
export type UpdateAgentBody = {
  name?: string;
  purpose?: string;
  persona?: string | null;
  access?: 'admins' | 'everyone';
  talks?: boolean;
  pairs?: { on?: string[]; off?: string[] };
  askSelf?: boolean;
  confirmOneWay?: true;
  model?: string;
  confirmModelChange?: true;
};

/** What the "Talks to my other agents" control shows, the same for both scopes. */
export type TalksInput = {
  talks: 'on' | 'off' | 'config';
  talksReason?: string;
  pairs: AgentPairView[];
  available: {
    ok: boolean;
    reason?: string;
    /** The Admin manages this User's setting: shown, never changed. */
    managed?: boolean;
  };
  /** The pair choices outlive the switch (a User's agents): turning it back on brings them back. */
  remembersPairs?: boolean;
  /** A new agent: it joins every pair. */
  isNew?: boolean;
};

/** The control's chosen state. */
export type TalksDraft = {
  talks: 'on' | 'off' | 'config';
  pairs: Record<string, AgentPairView['state']>;
  /** A one-way pair or a switch set in config was rewritten, after the confirm. */
  confirmOneWay: boolean;
};
