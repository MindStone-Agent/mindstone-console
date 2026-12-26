import { tQueryParamsSchema } from 'librechat-data-provider';

export const REDIRECT_PARAM = 'redirect_to';
export const SESSION_KEY = 'post_login_redirect_to';

/** Matches `/login` as a full path segment, with optional basename prefix (e.g. `/librechat/login/2fa`) */
const LOGIN_PATH_RE = /(?:^|\/)login(?:\/|$)/;

/** Validates that a redirect target is a safe relative path (not an absolute or protocol-relative URL) */
export function isSafeRedirect(url: string): boolean {
  if (!url.startsWith('/') || url.startsWith('//') || url.includes('\\')) {
    return false;
  }
  const path = url.split('?')[0].split('#')[0];
  return !LOGIN_PATH_RE.test(path);
}

/**
 * Resolves the post-login redirect from URL params and sessionStorage,
 * cleans up both sources, and returns the validated target (or null).
 */
export function getPostLoginRedirect(searchParams: URLSearchParams): string | null {
  const urlRedirect = searchParams.get(REDIRECT_PARAM);
  const storedRedirect = sessionStorage.getItem(SESSION_KEY);

  const target = urlRedirect ?? storedRedirect;

  if (storedRedirect) {
    sessionStorage.removeItem(SESSION_KEY);
  }

  if (target == null || !isSafeRedirect(target)) {
    return null;
  }

  return target;
}

export function persistRedirectToSession(value: string): void {
  if (isSafeRedirect(value)) {
    sessionStorage.setItem(SESSION_KEY, value);
  }
}

/** The account this browser tab was last signed in as (console #268). */
export const SIGNED_IN_ACCOUNT_KEY = 'signed_in_account';

/** The signed-in user's id as text, whichever of `id` and `_id` the answer holds; empty when it holds neither. */
export function accountIdOf(user: { id?: unknown; _id?: unknown } | null | undefined): string {
  const id = user?.id ?? user?._id;
  return id == null ? '' : String(id);
}

/** `user` with its `id` set from `accountIdOf`, so every reader of the signed-in user finds it (console #268). */
export function withAccountId<T extends { id?: unknown; _id?: unknown }>(
  user: T | undefined,
): T | undefined {
  if (user == null) return user;
  const id = accountIdOf(user);
  return id === '' || user.id === id ? user : { ...user, id };
}

/** How a signed-in account relates to the one this tab was last signed in as. */
export type TabAccount = 'same' | 'other' | 'unknown';

/**
 * Remembers `userId` as this tab's account and says how it relates to the last one (console #268): `unknown` when
 * the tab has none remembered (a first sign-in in it, such as a new tab opened with a sign-in link) or its storage
 * can't be read.
 */
export function recordSignedInAccount(userId: string | null | undefined): TabAccount {
  if (!userId) return 'unknown';
  try {
    const last = sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY);
    sessionStorage.setItem(SIGNED_IN_ACCOUNT_KEY, userId);
    if (last == null) return 'unknown';
    return last === userId ? 'same' : 'other';
  } catch {
    return 'unknown';
  }
}

/**
 * Whether `user` is another account than the one this browser tab was last signed in as (console #268), without
 * remembering it. A tab with no account remembered, or whose storage can't be read, has no last account to differ
 * from. Once one is remembered, an answer without an account id is never that same account.
 */
export function isOtherTabAccount(
  user: { id?: unknown; _id?: unknown } | null | undefined,
): boolean {
  let last: string | null;
  try {
    last = sessionStorage.getItem(SIGNED_IN_ACCOUNT_KEY);
  } catch {
    return false;
  }
  if (last == null) return false;
  const id = accountIdOf(user);
  return last === '' || id === '' || last !== id;
}

/** The query keys that set up a new chat (console #268). */
const CHAT_SETTING_KEYS = new Set<string>([
  ...Object.keys(tQueryParamsSchema.shape),
  'prompt',
  'q',
  'submit',
]);

/** `target` without the chat settings its query holds (console #268). */
export function withoutChatSettings(target: string): string {
  const hashAt = target.indexOf('#');
  const hash = hashAt < 0 ? '' : target.slice(hashAt);
  const beforeHash = hashAt < 0 ? target : target.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  if (queryAt < 0) return target;
  const params = new URLSearchParams(beforeHash.slice(queryAt + 1));
  for (const key of Array.from(params.keys())) {
    if (CHAT_SETTING_KEYS.has(key)) params.delete(key);
  }
  const rest = params.toString();
  return `${beforeHash.slice(0, queryAt)}${rest ? `?${rest}` : ''}${hash}`;
}
