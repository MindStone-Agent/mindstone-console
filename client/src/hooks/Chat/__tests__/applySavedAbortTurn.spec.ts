import type { TMessage, TSubmission } from 'librechat-data-provider';
import { applySavedAbortTurn } from '../abort';

/** #100: the saved rows from the abort response replace the run's in-memory
 *  rows only when exactly one unsaved reply of this run is found. */
const NO_PARENT = '00000000-0000-0000-0000-000000000000';
const prior = [
  { messageId: 'u0', parentMessageId: NO_PARENT, isCreatedByUser: true, createdAt: 't0' },
  { messageId: 'r0', parentMessageId: 'u0', isCreatedByUser: false, createdAt: 't1' },
] as unknown as TMessage[];
const user = { messageId: 'u1', parentMessageId: 'r0', isCreatedByUser: true } as TMessage;
const reply = (messageId: string) =>
  ({
    messageId,
    parentMessageId: 'u1',
    isCreatedByUser: false,
    content: [],
  }) as unknown as TMessage;
const submission = {
  userMessage: { messageId: 'u1', parentMessageId: 'r0' },
  messages: prior,
} as unknown as TSubmission;
const saved = {
  requestMessage: { messageId: 'u1', parentMessageId: 'r0', createdAt: 'c1', updatedAt: 'c1' },
  responseMessage: {
    messageId: 'saved-r1',
    parentMessageId: 'u1',
    createdAt: 'c2',
    updatedAt: 'c3',
  },
};

describe('applySavedAbortTurn', () => {
  it('moves exactly one unsaved reply onto the saved id and timestamps', () => {
    const messages = [...prior, user, reply('u1_')];
    const next = applySavedAbortTurn(messages, submission, saved);
    expect(next).not.toBe(messages);
    expect(next?.at(-1)).toMatchObject({
      messageId: 'saved-r1',
      parentMessageId: 'u1',
      unfinished: true,
      createdAt: 'c2',
      updatedAt: 'c3',
    });
    expect(next?.slice(0, 3)).toEqual(messages.slice(0, 3));
  });

  it('leaves the rows unchanged when no unsaved reply of this run is found', () => {
    const messages = [...prior, user];
    expect(applySavedAbortTurn(messages, submission, saved)).toBe(messages);
  });

  it('leaves the rows unchanged when two or more unsaved replies match', () => {
    const messages = [...prior, user, reply('u1_'), reply('u1__other')];
    expect(applySavedAbortTurn(messages, submission, saved)).toBe(messages);
  });
});
