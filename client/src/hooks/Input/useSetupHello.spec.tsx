import React, { StrictMode, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { render } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { resetSetupHello } from '~/components/MindStone/setupHello';
import useSetupHello, { useTakeSetupHello } from './useSetupHello';
import english from '~/locales/en/translation.json';
import { useChatFormContext } from '~/Providers';

jest.mock('react-router-dom', () => ({
  useLocation: jest.fn(),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: jest.fn(),
}));
jest.mock('~/Providers', () => ({
  useChatFormContext: jest.fn(),
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => {
    const mockEnglish = jest.requireActual('~/locales/en/translation.json') as Record<
      string,
      string
    >;
    return mockEnglish[key] ?? key;
  },
}));
jest.mock('~/data-provider', () => ({
  startupConfigKey: (loggedIn: boolean) => ['startupConfig', loggedIn],
}));
jest.mock('~/utils', () => ({
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const HELLO = 'Hi! I just finished setting you up.';
const SETUP_STATE = { mindstoneSetupHello: true };

/** What happened, in order: each change of the history entry's state, and each submit. */
let events: Array<{ kind: 'entry'; usr: unknown } | { kind: 'submit'; text: string }>;
let startupConfig: unknown;
let text: string;
let entryKey = 0;

/**
 * The page as the router opened it: `path`, with `state` in the location and in the history entry
 * (as React Router keeps it: `{ usr, key, idx }`). Each call is a new history entry.
 */
function openAt(path: string, state: unknown) {
  entryKey += 1;
  const key = `k${entryKey}`;
  const url = new URL(path, window.location.origin);
  window.history.replaceState(
    { usr: state, key, idx: 1 },
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
  (useLocation as jest.Mock).mockReturnValue({
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    state,
    key,
  });
  return key;
}

const submit = jest.fn((data: { text: string }) => {
  events.push({ kind: 'submit', text: data.text });
});

function ChatForm({ conversationId, index }: { conversationId: string; index: number }) {
  const textAreaRef = useRef<HTMLTextAreaElement>(null);
  useSetupHello({ index, textAreaRef, conversationId, submit });
  return <textarea ref={textAreaRef} />;
}

/**
 * The chat route and its form, as ChatRoute and ChatForm call the two hooks. `form: false` is the route still
 * loading (no form yet); a new `formKey` mounts the form again under the same route.
 */
function Chat({
  conversationId = 'new',
  index = 0,
  form = true,
  formKey = 0,
}: {
  conversationId?: string;
  index?: number;
  form?: boolean;
  formKey?: number;
}) {
  useTakeSetupHello();
  return form ? <ChatForm key={formKey} conversationId={conversationId} index={index} /> : null;
}

/** The chat route alone, with no form. */
function RouteOnly() {
  useTakeSetupHello();
  return null;
}

const submits = () => events.filter((event) => event.kind === 'submit');

let replaceSpy: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  events = [];
  text = '';
  startupConfig = { interface: {} };
  submit.mockClear();
  // Nothing held over from another test: no hold, and no entry taken.
  resetSetupHello();
  (useQueryClient as jest.Mock).mockReturnValue({ getQueryData: () => startupConfig });
  (useChatFormContext as jest.Mock).mockReturnValue({
    setValue: (_name: string, value: string) => {
      text = value;
    },
    handleSubmit: (onValid: (data: { text: string }) => void) => () => onValid({ text }),
  });
  const replace = window.history.replaceState.bind(window.history);
  replaceSpy = jest
    .spyOn(window.history, 'replaceState')
    .mockImplementation((data, unused, url) => {
      replace(data, unused, url);
      if (url === undefined) {
        events.push({ kind: 'entry', usr: (data as { usr?: unknown } | null)?.usr });
      }
    });
});

afterEach(() => {
  replaceSpy.mockRestore();
  jest.useRealTimers();
});

describe("useSetupHello: setup's Start a chat sends its first hello once, from navigation state only", () => {
  it('sends the fixed first hello once, through the Send route, on a new chat', () => {
    openAt('/c/new', SETUP_STATE);
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toEqual([{ kind: 'submit', text: HELLO }]);
    expect(HELLO).toBe(english.com_mindstone_onb_first_message);
  });

  it('takes the flag off the history entry it arrived on, before the hello is sent', () => {
    openAt('/c/new', SETUP_STATE);
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(events).toEqual([
      { kind: 'entry', usr: null },
      { kind: 'submit', text: HELLO },
    ]);
  });

  it('keeps the address and the entry key when it takes the flag off', () => {
    const key = openAt('/c/new?projectId=p1#end', SETUP_STATE);
    render(<Chat />);
    expect(window.history.state).toEqual({ usr: null, key, idx: 1 });
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
      '/c/new?projectId=p1#end',
    );
  });

  it('sends exactly once when mounted twice with the same state (StrictMode)', () => {
    openAt('/c/new', SETUP_STATE);
    render(
      <StrictMode>
        <Chat />
      </StrictMode>,
    );
    jest.advanceTimersByTime(10_000);
    expect(submits()).toHaveLength(1);
  });

  it('one history entry gives the hello once: the chat route mounted on it again sends nothing', () => {
    openAt('/c/new', SETUP_STATE);
    const first = render(<Chat />);
    jest.advanceTimersByTime(10_000);
    first.unmount();
    // The router still holds the entry's first location (state included) until it navigates again.
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toHaveLength(1);
  });

  it('a page opened again without the state (a reload, Back or Forward after the take) sends nothing', () => {
    openAt('/c/new', null);
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(events).toEqual([]);
  });

  it.each([
    '/c/new?prompt=Hello&submit=true',
    '/c/new?prompt=Hello&SUBMIT=TRUE',
    '/c/new?prompt=Hello&Submit=True&submit=1',
    '/c/new?prompt=Hello&submit=true&submit=true',
    '/c/new?q=Hello&submit=true',
    '/c/new?prompt=A&prompt=Hello&submit=true',
    '/c/new?%70rompt=Hello&%73ubmit=%74rue',
    '/c/new?prompt=Hello%26submit%3Dtrue',
    '/c/new?PROMPT=Hello&submit=true',
    '/c/new?mindstoneSetupHello=true&prompt=Hello&submit=true',
    '/c/new#mindstoneSetupHello',
  ])('an address with no navigation state never sends: %s', (path) => {
    openAt(path, null);
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(events).toEqual([]);
  });

  it("a state that isn't setup's flag is left alone and sends nothing", () => {
    const state = { mindstoneSetupHello: 'true', preserveSubagentAtomsFor: 'abc' };
    openAt('/c/new', state);
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(events).toEqual([]);
    expect(window.history.state.usr).toEqual(state);
  });

  it("the flag on an existing conversation's address is taken off and nothing is sent", () => {
    openAt('/c/abc123', SETUP_STATE);
    render(<Chat conversationId="abc123" />);
    jest.advanceTimersByTime(10_000);
    expect(events).toEqual([{ kind: 'entry', usr: null }]);
  });

  it('only the primary chat pane sends it', () => {
    openAt('/c/new', SETUP_STATE);
    render(<Chat index={1} />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toEqual([]);
  });

  it('waits until the new chat is ready, then sends once', () => {
    startupConfig = undefined;
    openAt('/c/new', SETUP_STATE);
    const { rerender } = render(<Chat conversationId="old-chat" />);
    jest.advanceTimersByTime(1_000);
    expect(submits()).toEqual([]);
    startupConfig = { interface: {} };
    rerender(<Chat conversationId="new" />);
    jest.advanceTimersByTime(1_000);
    expect(submits()).toEqual([{ kind: 'submit', text: HELLO }]);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toHaveLength(1);
  });

  it('gives up after 5 seconds when the chat never gets ready, and sends nothing', () => {
    startupConfig = undefined;
    openAt('/c/new', SETUP_STATE);
    render(<Chat />);
    jest.advanceTimersByTime(5_100);
    startupConfig = { interface: {} };
    jest.advanceTimersByTime(10_000);
    expect(submits()).toEqual([]);
  });

  it('a hello the chat form finds more than 10 seconds after it was taken is not sent', () => {
    openAt('/c/new', SETUP_STATE);
    // The route stays on the new chat, and its form comes only after 10 seconds (the chat page's lists were slow).
    const { rerender } = render(<Chat form={false} />);
    jest.advanceTimersByTime(10_001);
    rerender(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toEqual([]);
  });
  it('Start a chat, left before the send, then a new chat of your own: nothing is sent', () => {
    openAt('/c/new', SETUP_STATE);
    const route = render(<RouteOnly />);
    jest.advanceTimersByTime(500);
    route.unmount();
    jest.advanceTimersByTime(1_500);
    openAt('/c/new', null);
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toEqual([]);
  });

  it('Start a chat, then an existing conversation before the send, then New chat: nothing is sent', () => {
    startupConfig = undefined;
    openAt('/c/new', SETUP_STATE);
    const { rerender } = render(<Chat />);
    jest.advanceTimersByTime(500);
    openAt('/c/existing', null);
    rerender(<Chat conversationId="existing" />);
    jest.advanceTimersByTime(1_500);
    openAt('/c/new', null);
    startupConfig = { interface: {} };
    rerender(<Chat conversationId="new" />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toEqual([]);
  });

  it('two Start a chats in one page (two history entries) each send once', () => {
    openAt('/c/new', SETUP_STATE);
    const first = render(<Chat />);
    jest.advanceTimersByTime(10_000);
    first.unmount();
    openAt('/c/new', SETUP_STATE);
    render(<Chat />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toHaveLength(2);
  });

  it('after the send, the chat form mounted again on the same new chat sends nothing', () => {
    openAt('/c/new', SETUP_STATE);
    const { rerender } = render(<Chat />);
    jest.advanceTimersByTime(200);
    expect(submits()).toHaveLength(1);
    rerender(<Chat formKey={1} />);
    jest.advanceTimersByTime(10_000);
    expect(submits()).toHaveLength(1);
  });

  it('the chat route takes the flag at its first layout effect, and the chat form only sends it (wiring)', () => {
    const fs = jest.requireActual('fs') as typeof import('fs');
    const path = jest.requireActual('path') as typeof import('path');
    const read = (file: string) => fs.readFileSync(path.join(__dirname, file), 'utf8');
    // The route's body calls the take, before its own effects push the new chat's entry.
    expect(read('../../routes/ChatRoute.tsx')).toMatch(/\n {2}useTakeSetupHello\(\);\n/);
    expect(read('../../components/Chat/Input/ChatForm.tsx')).not.toMatch(/useTakeSetupHello\(/);
    // The take runs in a layout effect, which runs before any passive effect of that commit.
    expect(read('./useSetupHello.ts')).toMatch(/useLayoutEffect\(\(\) => \{\n\s+takeSetupHello\(/);
  });
});
