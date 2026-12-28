/**
 * Plain labels for an approval card (punch list #5): the kind, where it came
 * from and its status, in words instead of the gateway's ids.
 */
import type { TranslationKeys } from '~/hooks';

export type ApprovalKind =
  | 'connector_send'
  | 'connector_mutation'
  | 'memory_write'
  | 'persona_create'
  | 'skill_install'
  | 'workflow_create'
  | 'persona_kb_create'
  | 'sandbox_egress'
  | 'agent_rename';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export const KIND_LABELS: Record<ApprovalKind, TranslationKeys> = {
  connector_send: 'com_mindstone_appr_kind_connector_send',
  connector_mutation: 'com_mindstone_appr_kind_connector_mutation',
  memory_write: 'com_mindstone_appr_kind_memory_write',
  persona_create: 'com_mindstone_appr_kind_persona_create',
  skill_install: 'com_mindstone_appr_kind_skill_install',
  workflow_create: 'com_mindstone_appr_kind_workflow_create',
  persona_kb_create: 'com_mindstone_appr_kind_persona_kb_create',
  sandbox_egress: 'com_mindstone_appr_kind_sandbox_egress',
  agent_rename: 'com_mindstone_appr_kind_agent_rename',
};

export const STATUS_LABELS: Record<ApprovalStatus, TranslationKeys> = {
  pending: 'com_mindstone_appr_status_pending',
  approved: 'com_mindstone_appr_status_approved',
  rejected: 'com_mindstone_appr_status_rejected',
};

/** The pill colours, on the shared status roles. */
export const STATUS_CLASSES: Record<ApprovalStatus, string> = {
  pending: 'border-status-warning-border bg-status-warning-subtle text-status-warning',
  approved: 'border-status-success-border bg-status-success-subtle text-status-success',
  rejected: 'border-status-neutral-border bg-status-neutral-subtle text-status-neutral',
};

/** A status this Console doesn't know (from a newer gateway): shown as it is, in a neutral pill. */
export const UNKNOWN_STATUS_CLASS =
  'border-status-neutral-border bg-status-neutral-subtle text-status-neutral';

/**
 * The gateway names a proposal made in a Console chat by the channel it came
 * in on, "openai" (its OpenAI-compatible API), which reads like the vendor.
 */
const CONSOLE_CHAT = 'openai';

const CONNECTOR_LABELS: Record<string, TranslationKeys> = {
  telegram: 'com_mindstone_appr_source_telegram',
  slack: 'com_mindstone_appr_source_slack',
  discord: 'com_mindstone_appr_source_discord',
  email: 'com_mindstone_appr_source_email',
  calendar: 'com_mindstone_appr_source_calendar',
  gateway: 'com_mindstone_appr_source_gateway',
};

/** Kinds the gateway takes only from the owner's turns, which in the Console is an admin. */
const OWNER_ONLY: ReadonlySet<ApprovalKind> = new Set([
  'persona_create',
  'skill_install',
  'workflow_create',
  'persona_kb_create',
  'sandbox_egress',
  'agent_rename',
]);

export type SourceLabel = { key: TranslationKeys } | { raw: string };

export function sourceLabel(connectorId: string, kind: ApprovalKind): SourceLabel {
  if (connectorId === CONSOLE_CHAT) {
    return {
      key: OWNER_ONLY.has(kind)
        ? 'com_mindstone_appr_source_console_admin'
        : 'com_mindstone_appr_source_console',
    };
  }
  const key = CONNECTOR_LABELS[connectorId];
  return key ? { key } : { raw: connectorId };
}

/**
 * The gateway's one-line summary, without its "<kind> proposal from <channel>: "
 * opening when that names the card's own channel, since the row shows both.
 */
export function plainSummary(summary: string, connectorId: string): string {
  for (const opening of [
    'persona proposal from ',
    'memory write proposal from ',
    'name change proposal from ',
  ]) {
    const prefix = `${opening}${connectorId}: `;
    if (summary.startsWith(prefix) && summary.length > prefix.length) {
      return summary.slice(prefix.length);
    }
  }
  return summary;
}
