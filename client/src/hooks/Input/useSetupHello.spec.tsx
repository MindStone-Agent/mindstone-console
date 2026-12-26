import React, { StrictMode, useRef } from 'react';
import { render } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';
import { resetSetupHello } from '~/components/MindStone/setupHello';
import useSetupHello, { useTakeSetupHello } from './useSetupHello';
import english from '~/locales/en/translation.json';
import { useChatFormContext } from '~/Providers';

jest.mock('react-router-dom', () => ({
  useLocation: jest.fn(),
  useNavigate: jest.fn(),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({}),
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
/** Whether the chat is ready at the take (`setupChatReady`), as each test sets it. */
let mockReady = true;
jest.mock('~/components/MindStone/setupChatReady', () => ({
  setupChatReady: () => mockReady,
}));
jest.mock('~/utils', () => ({
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const HELLO = 'Hi! I just finished setting you up.';
const SETUP_STATE = { mindstoneSetupHello: true };

/** What happened, in order: each change of the entry's state, each navigation, each fill and submit. */
type Event =
  | { kind: 'entry'; usr: unknown }
  | { kind: 'navigate'; to: unknown; options: unknown }
  | { kind: 'fill'; text: string }
  | { kind: 'submit'; text: string };
let events: Event[];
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
 * The chat route and its form, as ChatRoute and ChatForm call the two hooks. `form: false` is the route
 * with no chat form yet; a new `formKey` mounts the form again under the same route.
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

const submits = () => events.filter((event) => event.kind === 'submit');
const navigations = () => events.filter((event) => event.kind === 'navigate');
/** The navigation that puts the hello in the message box of `/c/new`, for the person to send. */
const PREFILL = {
  kind: 'navigate',
  to: { pathname: '/c/new', search: `?${new URLSearchParams({ prompt: HELLO }).toString()}` },
  options: { replace: true, state: null },
};

let replaceSpy: jest.SpyInstance;

beforeEach(() => {
  events = [];
  text = '';
  mockReady = true;
  submit.mockClear();
  // Nothing held over from another test: no entry taken, nothing to send.
  resetSetupHello();
  (useNavigate as jest.Mock).mockReturnValue((to: unknown, options: unknown) => {
    events.push({ kind: 'navigate', to, options });
  });
  (useChatFormContext as jest.Mock).mockReturnValue({
    setValue: (_name: string, value: string) => {
      text = value;
      events.push({ kind: 'fill', text: value });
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
});

describe("useSetupHello: setup's Start a chat sends its first hello once, from navigation state only", () => {
  it('ready at the take: sends the fixed first hello once, through the Send route', () => {
    openAt('/c/new', SETUP_STATE);
    render(<Chat />);
    expect(submits()).toEqual([{ kind: 'submit', text: HELLO }]);
    expect(HELLO).toBe(english.com_mindstone_onb_first_message);
  });

  it('takes the flag off the history entry it arrived on, before the hello is sent', () => {
    openAt('/c/new', SETUP_STATE);
    render(<Chat />);
    expect(events).toEqual([
      { kind: 'entry', usr: null },
      { kind: 'fill', text: HELLO },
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

  it('not ready at the take: the hello goes into the message box through the address, and nothing is sent', () => {
    mockReady = false;
    openAt('/c/new', SETUP_STATE);
    const { rerender } = render(<Chat form={false} />);
    rerender(<Chat />);
    rerender(<Chat />);
    expect(submits()).toEqual([]);
    expect(navigations()).toEqual([PREFILL]);
  });

  it("ready, but the chat form can't send at its mount: the hello is in the box and nothing is sent", () => {
    openAt('/c/new', SETUP_STATE);
    render(<Chat conversationId="old-chat" />);
    expect(submits()).toEqual([]);
    expect(events.filter((event) => event.kind === 'fill')).toEqual([
      { kind: 'fill', text: HELLO },
    ]);
  });

  it("ready, but no chat form by the route's next render: the hello goes into the message box", () => {
    openAt('/c/new', SETUP_STATE);
    const { rerender } = render(<Chat form={false} />);
    rerender(<Chat form={false} />);
    rerender(<Chat />);
    expect(submits()).toEqual([]);
    expect(navigations()).toEqual([PREFILL]);
  });

  it('sends exactly once when mounted twice with the same state (StrictMode)', () => {
    openAt('/c/new', SETUP_STATE);
    render(
      <StrictMode>
        <Chat />
      </StrictMode>,
    );
    expect(submits()).toHaveLength(1);
  });

  it('one history entry gives the hello once: the chat route mounted on it again sends nothing', () => {
    openAt('/c/new', SETUP_STATE);
    const first = render(<Chat />);
    first.unmount();
    // The router still holds the entry's first location (state included) until it navigates again.
    render(<Chat />);
    expect(submits()).toHaveLength(1);
  });

  it('two Start a chats in one page (two history entries) each send once', () => {
    openAt('/c/new', SETUP_STATE);
    const first = render(<Chat />);
    first.unmount();
    openAt('/c/new', SETUP_STATE);
    render(<Chat />);
    expect(submits()).toHaveLength(2);
  });

  // A unit guard: no app path was found that mounts the chat form again on /c/new after the send (the
  // address moves to the conversation's at once).
  it('after the send, the chat form mounted again on the same new chat sends nothing', () => {
    openAt('/c/new', SETUP_STATE);
    const { rerender } = render(<Chat />);
    expect(submits()).toHaveLength(1);
    rerender(<Chat formKey={1} />);
    expect(submits()).toHaveLength(1);
  });

  it('a page opened again without the state (a reload, Back or Forward after the take) sends nothing', () => {
    openAt('/c/new', null);
    render(<Chat />);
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
    expect(events).toEqual([]);
  });

  it("a state that isn't setup's flag is left alone and sends nothing", () => {
    const state = { mindstoneSetupHello: 'true', preserveSubagentAtomsFor: 'abc' };
    openAt('/c/new', state);
    render(<Chat />);
    expect(events).toEqual([]);
    expect(window.history.state.usr).toEqual(state);
  });

  it("the flag on an existing conversation's address is taken off and nothing is sent", () => {
    openAt('/c/abc123', SETUP_STATE);
    render(<Chat conversationId="abc123" />);
    expect(events).toEqual([{ kind: 'entry', usr: null }]);
  });

  it('only the primary chat pane sends it', () => {
    openAt('/c/new', SETUP_STATE);
    render(<Chat index={1} />);
    expect(submits()).toEqual([]);
  });

  it('the chat route takes the flag at its first layout effect, and the chat form only sends it (wiring)', () => {
    const fs = jest.requireActual('fs') as typeof import('fs');
    const path = jest.requireActual('path') as typeof import('path');
    const read = (file: string) => fs.readFileSync(path.join(__dirname, file), 'utf8');
    // The route's body calls the take, before its own effects push the new chat's entry.
    expect(read('../../routes/ChatRoute.tsx')).toMatch(/\n {2}useTakeSetupHello\(\);\n/);
    expect(read('../../components/Chat/Input/ChatForm.tsx')).not.toMatch(/useTakeSetupHello\(/);
    // The take runs in a layout effect, which runs before any passive effect of that commit.
    expect(read('./useSetupHello.ts')).toMatch(/useLayoutEffect\(\(\) => \{[^}]*takeSetupHello\(/);
  });
});
