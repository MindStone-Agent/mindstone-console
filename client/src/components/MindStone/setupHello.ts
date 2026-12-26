/**
 * Setup's first hello travels in the chat page's navigation state (`location.state`), which only script on
 * this page can set (this app's `navigate`, or `history.pushState`). A link, a typed address or a redirect
 * opens a page with none.
 *
 * The chat route takes the flag at its first layout effect (`takeSetupHello`), off the history entry it
 * arrived on, before a new chat moves on to an entry of its own (`useNewConvo` pushes another `/c/new`).
 * Nothing is held for later: when the chat is ready, the chat form that comes with the route's new chat
 * sends the hello; otherwise the hello goes into the message box for the person to send.
 */

/** The key setup's Start a chat sets in the chat page's navigation state. */
export const SETUP_HELLO_STATE = 'mindstoneSetupHello';

const NEW_CHAT_PATH = '/c/new';

/** The navigation state setup's Start a chat opens `/c/new` with: a flag, never the text. */
export const setupHelloState = () => ({ [SETUP_HELLO_STATE]: true }) as const;

/** Whether a navigation state is setup's Start a chat. */
export const holdsSetupHello = (state: unknown): boolean =>
  typeof state === 'object' &&
  state !== null &&
  (state as Record<string, unknown>)[SETUP_HELLO_STATE] === true;

/** The history entry the flag was last taken from: one entry gives it once. */
let takenFrom: string | null = null;
/** A hello the chat form that comes with the route's new chat sends: set at the take, used at once. */
let toSend = false;

/** What the take decided: send it now, put it in the message box, or nothing to do. */
export type SetupHelloTake = 'send' | 'prefill' | null;

/**
 * Takes setup's flag from the navigation state the chat route opened with: off the history entry at once
 * (the address is kept), at most once per entry, and only on a new chat. `ready` is whether the chat can
 * send now (`setupChatReady`): then the hello is for the chat form to send, and otherwise for the message box.
 */
export function takeSetupHello(
  state: unknown,
  pathname: string,
  entryKey: string,
  ready: boolean,
): SetupHelloTake {
  if (!holdsSetupHello(state) || takenFrom === entryKey) {
    return null;
  }
  takenFrom = entryKey;
  toSend = false;
  const entry: unknown = window.history.state;
  if (
    typeof entry === 'object' &&
    entry !== null &&
    holdsSetupHello((entry as { usr?: unknown }).usr)
  ) {
    window.history.replaceState({ ...entry, usr: null }, '');
  }
  if (pathname !== NEW_CHAT_PATH) {
    return null;
  }
  if (ready) {
    toSend = true;
    return 'send';
  }
  return 'prefill';
}

/** Whether a hello waits for the chat form that comes with the route's new chat. */
export const setupHelloToSend = (): boolean => toSend;

/** Uses the hello: true once. */
export function consumeSetupHello(): boolean {
  const was = toSend;
  toSend = false;
  return was;
}

/** Forgets every take, for tests: each test starts with nothing taken. */
export function resetSetupHello(): void {
  takenFrom = null;
  toSend = false;
}
