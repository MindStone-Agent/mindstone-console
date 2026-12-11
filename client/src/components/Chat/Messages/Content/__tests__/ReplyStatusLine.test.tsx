import React from 'react';
import { createStore, Provider } from 'jotai';
import { Constants, StepEvents } from 'librechat-data-provider';
import { act, render, screen } from '@testing-library/react';
import { applyMindStoneReplyStatusEvent } from '~/hooks/SSE/mindstoneReplyStatus';
import { MINDSTONE_REPLY_STATUS_EVENT, mindstoneReplyStatusAtom } from '~/store/replyStatus';
import ReplyStatusLine from '../ReplyStatusLine';

const statusEvent = (text: string, conversationId = 'convo-1') => ({
  event: MINDSTONE_REPLY_STATUS_EVENT,
  data: { status: 'reply_held', text, conversationId, messageId: 'reply-1' },
});

function renderLine(store: ReturnType<typeof createStore>, conversationId?: string | null) {
  return render(
    <Provider store={store}>
      <ReplyStatusLine conversationId={conversationId} />
    </Provider>,
  );
}

describe('the reply status line (MindStone-Agent #416)', () => {
  it('a reply status sets the line, and the event goes no further', () => {
    const store = createStore();
    expect(
      applyMindStoneReplyStatusEvent(store, statusEvent('Writing a proposal for your approval…')),
    ).toBe(true);
    expect(store.get(mindstoneReplyStatusAtom)).toEqual({
      text: 'Writing a proposal for your approval…',
      conversationId: 'convo-1',
      messageId: 'reply-1',
    });
  });

  it.each([
    [
      'the next text of the reply',
      { event: StepEvents.ON_MESSAGE_DELTA, data: { id: 's1', delta: {} } },
    ],
    ['the end of the reply', { final: true }],
    ['a new reply', { created: true }],
  ])('%s clears it, and the event goes on as before', (_name, event) => {
    const store = createStore();
    applyMindStoneReplyStatusEvent(store, statusEvent('Still writing…'));
    expect(applyMindStoneReplyStatusEvent(store, event)).toBe(false);
    expect(store.get(mindstoneReplyStatusAtom)).toBeNull();
  });

  it('thinking and other events leave it', () => {
    const store = createStore();
    applyMindStoneReplyStatusEvent(store, statusEvent('Still writing…'));
    expect(
      applyMindStoneReplyStatusEvent(store, { event: StepEvents.ON_REASONING_DELTA, data: {} }),
    ).toBe(false);
    expect(applyMindStoneReplyStatusEvent(store, { event: 'title' })).toBe(false);
    expect(applyMindStoneReplyStatusEvent(store, null)).toBe(false);
    expect(store.get(mindstoneReplyStatusAtom)?.text).toBe('Still writing…');
  });

  it('shows the status as a line, and hides it when the next text clears it', () => {
    const store = createStore();
    applyMindStoneReplyStatusEvent(store, statusEvent('Writing a proposal for your approval…'));
    renderLine(store, 'convo-1');
    expect(screen.getByRole('status')).toHaveTextContent('Writing a proposal for your approval…');
    act(() => {
      applyMindStoneReplyStatusEvent(store, { event: StepEvents.ON_MESSAGE_DELTA, data: {} });
    });
    expect(screen.queryByTestId('reply-status')).toBeNull();
  });

  it("shows another conversation's status only while this one has no id yet", () => {
    const store = createStore();
    applyMindStoneReplyStatusEvent(store, statusEvent('Still writing…', 'convo-2'));
    const { unmount } = renderLine(store, 'convo-1');
    expect(screen.queryByTestId('reply-status')).toBeNull();
    unmount();
    renderLine(store, Constants.NEW_CONVO);
    expect(screen.getByTestId('reply-status')).toHaveTextContent('Still writing…');
  });

  it('an empty status shows nothing', () => {
    const store = createStore();
    applyMindStoneReplyStatusEvent(store, statusEvent('  \n'));
    renderLine(store, 'convo-1');
    expect(screen.queryByTestId('reply-status')).toBeNull();
  });
});
