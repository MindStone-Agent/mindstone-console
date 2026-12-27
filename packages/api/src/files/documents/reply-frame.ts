import { SPREADSHEET_LIMITS } from './workbook';

/**
 * The spreadsheet reader's one reply to the server: a single binary frame on a socket pair at fd 3
 * (Node's `'pipe'`), not Node's IPC channel, so nothing in the server parses it but the reader
 * below.
 *
 * | Bytes | Field |
 * |---|---|
 * | 0-3 | `MSR1` |
 * | 4 | status: 0 text, 1 failed, 2 limited |
 * | 5-8 | payload length, unsigned 32-bit big-endian |
 * | 9.. | the text as UTF-8 for status 0; nothing for 1 and 2 |
 *
 * The header has a fixed size, so the server knows the payload length before it holds any of the
 * payload. The text travels as raw UTF-8, so a whole frame is never more than the text bound plus
 * the header.
 */
export const REPLY_MAGIC: Buffer = Buffer.from('MSR1', 'latin1');
export const REPLY_HEADER_BYTES = 9;
export const REPLY_STATUS = { text: 0, failed: 1, limited: 2 } as const;

export type SpreadsheetReply = { ok: true; text: string } | { ok: false; limited: boolean };

/** The frame for one reply. Text over the text bound goes as the limit answer, never as text. */
export function encodeReply(reply: SpreadsheetReply): Buffer {
  let payload = Buffer.alloc(0);
  let status: number = REPLY_STATUS.failed;
  if (reply.ok) {
    payload = Buffer.from(reply.text, 'utf8');
    status = REPLY_STATUS.text;
  } else if (reply.limited) {
    status = REPLY_STATUS.limited;
  }
  if (payload.length > SPREADSHEET_LIMITS.outputBytes) {
    payload = Buffer.alloc(0);
    status = REPLY_STATUS.limited;
  }
  const header = Buffer.alloc(REPLY_HEADER_BYTES);
  REPLY_MAGIC.copy(header, 0);
  header[4] = status;
  header.writeUInt32BE(payload.length, 5);
  return Buffer.concat([header, payload]);
}
