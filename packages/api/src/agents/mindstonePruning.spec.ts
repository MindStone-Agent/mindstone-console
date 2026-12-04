import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { getMessagesWithinTokenLimit } from '@librechat/agents';
import { AIMessage, HumanMessage, SystemMessage } from '@librechat/agents/langchain/messages';
import type { BaseMessage } from '@librechat/agents/langchain/messages';

/**
 * MindStone-Agent #252. The Console trims a conversation to its context budget before sending it to
 * the MindStone gateway. The gateway reads a request with no history, from a client that sends
 * `x-mindstone-history: full`, as an edited first message only when the new message has no parent
 * (`x-mindstone-parent-message-id`). These tests pin the two facts that makes necessary: the pruner can
 * leave the newest message alone, and the Console's config sends the parent.
 */

/** The budget the MindStone endpoint gets: no model limit is known for `mindstone/default`, so the default 32,000 less 5%. */
const MINDSTONE_BUDGET = Math.round(32000 * 0.95);

function conversation(turns: number, tokensPerMessage: number, newestTokens: number) {
  const messages: BaseMessage[] = [new SystemMessage('You are MindStone.')];
  const counts: Record<string, number> = { 0: 20 };
  for (let i = 1; i <= turns; i += 1) {
    counts[messages.length] = tokensPerMessage;
    messages.push(new HumanMessage(`question ${i}`));
    counts[messages.length] = tokensPerMessage;
    messages.push(new AIMessage(`answer ${i}`));
  }
  counts[messages.length] = newestTokens;
  messages.push(new HumanMessage('the newest message'));
  return { messages, counts };
}

function prune(messages: BaseMessage[], counts: Record<string, number>) {
  const { context } = getMessagesWithinTokenLimit({
    messages,
    maxContextTokens: MINDSTONE_BUDGET,
    indexTokenCountMap: counts,
    tokenCounter: () => 0,
  });
  return context
    .filter((message) => message.getType() !== 'system')
    .map((message) => String(message.content));
}

describe('MindStone endpoint: context trimming (MindStone-Agent #252)', () => {
  it('a long conversation keeps its newest messages, never its start plus the newest', () => {
    const { messages, counts } = conversation(40, 1000, 500);
    const kept = prune(messages, counts);
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.length).toBeLessThan(81);
    expect(kept[kept.length - 1]).toBe('the newest message');
    // What is kept is the newest run of the conversation: never its first question.
    const all = Array.from({ length: 40 }, (_, i) => [
      `question ${i + 1}`,
      `answer ${i + 1}`,
    ]).flat();
    expect(kept[0]).not.toBe('question 1');
    expect(kept.slice(0, -1)).toEqual(all.slice(-(kept.length - 1)));
  });

  it('a large newest message late in a long conversation is sent alone', () => {
    // The newest message plus the reply before it exceeds the budget: only the newest is kept.
    const { messages, counts } = conversation(40, 1000, MINDSTONE_BUDGET - 500);
    expect(prune(messages, counts)).toEqual(['the newest message']);
  });

  it('the Console tells the gateway the whole conversation is sent, and the new message parent', () => {
    const config = readFileSync(resolve(__dirname, '../../../../mindstone/librechat.yaml'), 'utf8');
    expect(config).toMatch(/^\s+x-mindstone-history: 'full'$/m);
    expect(config).toMatch(
      /^\s+x-mindstone-parent-message-id: '\{\{LIBRECHAT_BODY_PARENTMESSAGEID\}\}'$/m,
    );
  });
});
