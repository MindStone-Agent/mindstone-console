/**
 * Shared pieces for the Agents page's write UI specs: the English strings a reader sees, and a
 * request stub that answers the agents routes by method and path and records every call.
 */
import english from '~/locales/en/translation.json';

const en = english as Record<string, string>;

/** useLocalize, answering in English, with {{n}} filled in. */
export function localizeEnglish(key: string, values?: Record<string, string>): string {
  let text = en[key] ?? key;
  for (const [name, value] of Object.entries(values ?? {})) {
    text = text.split(`{{${name}}}`).join(value);
  }
  return text;
}

export type Call = { method: string; url: string; body?: unknown };

type Answer = unknown | ((call: Call) => unknown);

/** A refusal as axios throws it. */
export function refusal(status: number, data: unknown) {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
}

/**
 * The request helper's stub: `answers` maps "METHOD url" (the url with its query) to what the
 * gateway answers, or to a function of the call. A thrown refusal is returned as `refusal(...)`
 * wrapped in `{ throws }`. A call nobody answers fails the test loudly.
 */
export function stubRequests(answers: Record<string, Answer>) {
  const calls: Call[] = [];
  const answer = async (method: string, url: string, body?: unknown) => {
    const call = { method, url, ...(body !== undefined ? { body } : {}) };
    calls.push(call);
    const key = `${method} ${url}`;
    if (!(key in answers)) throw new Error(`unexpected ${key}`);
    const value = answers[key];
    const result = typeof value === 'function' ? (value as (c: Call) => unknown)(call) : value;
    const settled = await result;
    if (settled && typeof settled === 'object' && 'throws' in (settled as object)) {
      throw (settled as { throws: unknown }).throws;
    }
    return settled;
  };
  return {
    calls,
    writes: () => calls.filter((call) => call.method !== 'GET'),
    request: {
      get: (url: string) => answer('GET', url),
      post: (url: string, body?: unknown) => answer('POST', url, body),
      put: (url: string, body?: unknown) => answer('PUT', url, body),
      patch: (url: string, body?: unknown) => answer('PATCH', url, body),
      delete: (url: string) => answer('DELETE', url),
    },
  };
}
