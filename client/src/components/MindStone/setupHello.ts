/**
 * Setup's first hello travels in the chat page's navigation state (`location.state`), which only script on
 * this page can set (this app's `navigate`, or `history.pushState`). A link, a typed address or a redirect
 * opens a page with none.
 *
 * The chat route takes the flag at its first layout effect (`takeSetupHello`): it takes it off the
 * history entry it came in on, before a new chat moves on to an entry of its own (`useNewConvo` pushes
 * another `/c/new`), and holds it here, in memory, for the chat form to use once
 * (`consumeSetupHello`). A reload starts with nothing held, and Back or Forward find the entry cleared.
 */

/** The key setup's Start a chat sets in the chat page's navigation state. */
export const SETUP_HELLO_STATE = 'mindstoneSetupHello';

/** How long a taken hello waits for the chat form, at most. */
export const SETUP_HELLO_WAIT_MS = 10_000;

const NEW_CHAT_PATH = '/c/new';

/** The navigation state setup's Start a chat opens `/c/new` with: a flag, never the text. */
export const setupHelloState = () => ({ [SETUP_HELLO_STATE]: true }) as const;

/** Whether a navigation state is setup's Start a chat. */
export const holdsSetupHello = (state: unknown): boolean =>
  typeof state === 'object' &&
  state !== null &&
  (state as Record<string, unknown>)[SETUP_HELLO_STATE] === true;

/** When the flag was taken, while the chat form hasn't used it. */
let takenAt: number | null = null;
/** The history entry the flag was last taken from: one entry gives it once. */
let takenFrom: string | null = null;

/**
 * Takes setup's flag from the navigation state the chat route opened with: off the history entry at
 * once (the address is kept), and held for the chat form only when that entry is a new chat.
 */
export function takeSetupHello(
  state: unknown,
  pathname: string,
  entryKey: string,
  now: number = Date.now(),
): void {
  if (!holdsSetupHello(state) || takenFrom === entryKey) {
    return;
  }
  takenFrom = entryKey;
  const entry: unknown = window.history.state;
  if (
    typeof entry === 'object' &&
    entry !== null &&
    holdsSetupHello((entry as { usr?: unknown }).usr)
  ) {
    window.history.replaceState({ ...entry, usr: null }, '');
  }
  takenAt = pathname === NEW_CHAT_PATH ? now : null;
}

/**
 * The chat route that took the flag has gone, or has left the new chat, before the chat form used it (the
 * person left): the hold is dropped, so no later chat sends it.
 */
export function dropSetupHello(entryKey: string): void {
  if (takenFrom === entryKey && takenAt !== null) {
    takenAt = null;
    takenFrom = null;
  }
}

/** Forgets every take, for tests: each test starts with nothing held and no entry taken. */
export function resetSetupHello(): void {
  takenAt = null;
  takenFrom = null;
}

/** Whether a taken hello waits for the chat form. */
export const setupHelloWaiting = (): boolean => takenAt !== null;

/** Uses the taken hello: true once, and only within SETUP_HELLO_WAIT_MS of the take. */
export function consumeSetupHello(now: number = Date.now()): boolean {
  const at = takenAt;
  takenAt = null;
  return at !== null && now - at <= SETUP_HELLO_WAIT_MS;
}
