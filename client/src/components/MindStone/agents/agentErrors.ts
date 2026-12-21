/**
 * The agents routes' refusals, read for the form. The gateway answers a refused write with
 * `{ ok: false, error, code, field? }` (a multi-field 422 with `errors: [{ field, error }]`), and the
 * Console's proxy turns any 5xx into a generic 502. The form puts each sentence under the field it
 * names and everything else above Save.
 */
import type { useLocalize } from '~/hooks';
import { visibleText } from '../visibleText';

type Localize = ReturnType<typeof useLocalize>;

export type AgentRefusal = {
  status?: number;
  code?: string;
  field?: string;
  error?: string;
  errors?: { field?: string; error: string }[];
  /** A User agent's removal answered 202 before it finished. */
  finished?: boolean;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The refusal's status and body, whatever shape the request helper threw. */
export function readRefusal(error: unknown): AgentRefusal {
  const response = asRecord(asRecord(error)?.response);
  const status = typeof response?.status === 'number' ? response.status : undefined;
  const data = asRecord(response?.data);
  // The gateway says `error`; the Console's own refusals (its Forbidden, say) say `message`.
  const said = [data?.error, data?.message].find((value) => typeof value === 'string');
  const text = said as string | undefined;
  const errors = Array.isArray(data?.errors)
    ? (data.errors as unknown[])
        .map(asRecord)
        .filter((item): item is Record<string, unknown> => typeof item?.error === 'string')
        .map((item) => {
          // The contract names `field`; a write route that still says `path` is read the same way.
          const field = [item.field, item.path].find((value) => typeof value === 'string');
          return {
            ...(field !== undefined ? { field: field as string } : {}),
            error: item.error as string,
          };
        })
    : undefined;
  return {
    status,
    ...(typeof data?.code === 'string' ? { code: data.code } : {}),
    ...(typeof data?.field === 'string' ? { field: data.field } : {}),
    ...(text !== undefined ? { error: text } : {}),
    ...(errors && errors.length > 0 ? { errors } : {}),
    ...(typeof data?.finished === 'boolean' ? { finished: data.finished } : {}),
  };
}

/**
 * Whether the gateway refused a save because it needs advanced settings: a 403 with the code
 * `advanced`. A 403 without it (the Console's own `{ message: 'Forbidden' }`, say) is not, so no
 * unlock is offered for it.
 */
export function isAdvancedRefusal(error: unknown): boolean {
  const refusal = readRefusal(error);
  return refusal.status === 403 && refusal.code === 'advanced';
}

/** What the form shows for a refused save. */
export type FormErrors = {
  /** A sentence under each field the refusal names. */
  fields: Record<string, string>;
  /** A sentence above Save, for anything that names no field the form shows. */
  general?: string;
  /** The agent changed since the page read it (412): Reload reads it again. */
  stale?: boolean;
  /** The save needs advanced settings: the unlock is offered under Who can use it. */
  advanced?: boolean;
};

/**
 * The refusal as the form shows it. `known` are the fields the form shows; a sentence for any other
 * field goes above Save. Every sentence is shown as plain text.
 */
export function formErrors(
  error: unknown,
  known: readonly string[],
  localize: Localize,
): FormErrors {
  const refusal = readRefusal(error);
  if (refusal.status === 412) {
    return { fields: {}, general: localize('com_mindstone_agents_stale'), stale: true };
  }
  // The unlock lives under Who can use it; a form without it (a User's) shows the sentence instead.
  if (isAdvancedRefusal(error) && known.includes('access')) {
    return { fields: {}, advanced: true };
  }
  if (refusal.status === undefined || refusal.status >= 500) {
    return { fields: {}, general: localize('com_mindstone_agents_save_failed') };
  }
  const fields: Record<string, string> = {};
  const loose: string[] = [];
  const place = (field: string | undefined, text: string) => {
    const shown = visibleText(text);
    if (field !== undefined && known.includes(field)) {
      fields[field] = fields[field] ? `${fields[field]} ${shown}` : shown;
    } else {
      loose.push(shown);
    }
  };
  if (refusal.errors) {
    for (const item of refusal.errors) place(item.field, item.error);
  } else if (refusal.error !== undefined) {
    place(refusal.field, refusal.error);
  }
  if (Object.keys(fields).length === 0 && loose.length === 0) {
    loose.push(localize('com_mindstone_not_changed'));
  }
  return { fields, ...(loose.length > 0 ? { general: loose.join(' ') } : {}) };
}
