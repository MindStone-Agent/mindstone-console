import { atom } from 'jotai';

/**
 * A MindStone gateway status about the reply being streamed (MindStone-Agent #416), for example "Writing a
 * proposal for your approval…" while the gateway holds back a proposal block. Shown as a line under the
 * streaming reply until its next text arrives or the reply ends; never stored with the message.
 */
export type MindStoneReplyStatus = {
  text: string;
  conversationId?: string;
  messageId?: string;
};

/** The SSE event the Console server sends for a reply status (`MINDSTONE_REPLY_STATUS_EVENT` in @librechat/api). */
export const MINDSTONE_REPLY_STATUS_EVENT = 'mindstone_reply_status';

export const mindstoneReplyStatusAtom = atom<MindStoneReplyStatus | null>(null);
