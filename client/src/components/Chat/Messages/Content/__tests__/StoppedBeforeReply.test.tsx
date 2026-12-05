import React from 'react';
import { Constants } from 'librechat-data-provider';
import { render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import StoppedBeforeReply, { isStoppedBeforeReply } from '../StoppedBeforeReply';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) =>
    key === 'com_ui_stopped_before_reply' ? 'Stopped before any reply' : key,
}));

const stopped = {
  messageId: 'response-1',
  parentMessageId: 'request-1',
  isCreatedByUser: false,
  unfinished: true,
  error: false,
  text: '',
  content: [],
} as unknown as TMessage;

describe('isStoppedBeforeReply', () => {
  it('matches an assistant row stopped before any content (as saved by the abort route)', () => {
    expect(isStoppedBeforeReply(stopped, false)).toBe(true);
  });

  it('matches when the only parts are blank text placeholders', () => {
    const message = {
      ...stopped,
      content: [{ type: 'text', text: '' }, null, { type: 'text', text: { value: '  ' } }],
    } as unknown as TMessage;
    expect(isStoppedBeforeReply(message, false)).toBe(true);
  });

  it('does not match a stop after some text', () => {
    const message = {
      ...stopped,
      content: [{ type: 'text', text: 'Partial answer' }],
    } as unknown as TMessage;
    expect(isStoppedBeforeReply(message, false)).toBe(false);
  });

  it('does not match a stop after a non-text part', () => {
    const message = {
      ...stopped,
      content: [{ type: 'think', think: 'Planning' }],
    } as unknown as TMessage;
    expect(isStoppedBeforeReply(message, false)).toBe(false);
  });

  it('does not match a finished message', () => {
    expect(isStoppedBeforeReply({ ...stopped, unfinished: false } as TMessage, false)).toBe(false);
  });

  it('does not match while the response is still generating', () => {
    expect(isStoppedBeforeReply(stopped, true)).toBe(false);
  });

  it('leaves errors, the tool-call limit and user rows to their own rendering', () => {
    expect(isStoppedBeforeReply({ ...stopped, error: true } as TMessage, false)).toBe(false);
    expect(
      isStoppedBeforeReply(
        { ...stopped, finish_reason: Constants.TOOL_CALL_LIMIT_FINISH_REASON } as TMessage,
        false,
      ),
    ).toBe(false);
    expect(isStoppedBeforeReply({ ...stopped, isCreatedByUser: true } as TMessage, false)).toBe(
      false,
    );
    expect(isStoppedBeforeReply(undefined, false)).toBe(false);
  });
});

describe('StoppedBeforeReply', () => {
  it('renders the muted line as plain text', () => {
    render(<StoppedBeforeReply />);
    const line = screen.getByTestId('stopped-before-reply');
    expect(line).toHaveTextContent('Stopped before any reply');
    expect(line).toHaveClass('text-text-secondary');
  });
});
