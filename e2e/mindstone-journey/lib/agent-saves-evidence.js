/**
 * J24's judging (MindStone-Agent #407: the agent saves what the owner tells it to), shared with
 * lib/agent-saves.selftest.mjs so the self-test runs the same code.
 *
 * - savedQuotesReasons: every quote the owner gave is a learned memory the agent saved itself (`source: agent_save`,
 *   the gateway's admin route GET /admin/memory/learned through the Console), quoted whole as the gateway writes it
 *   ("The owner said, in their own words: "<quote>""), and this conversation's transcript holds a saved (or
 *   duplicate, for a quote an earlier run already saved) `agent_memory_save` event per quote. A quote that only
 *   appears inside another memory's text does not count.
 * - earlierSaveReasons: the quote was saved on a later turn from the owner's earlier message: its `agent_memory_save`
 *   event says `from: "earlier"` and its `sourceMessageIds` is exactly that earlier message's transcript id, and the
 *   quote was not already saved on the turn it was typed (then "from earlier" was never exercised).
 */

const LEAD_IN = 'The owner said, in their own words: ';

/** The learned memory whose text is exactly this quote's, from the list's items (excerpt, source). */
function itemForQuote(items, quote) {
  const want = `${LEAD_IN}"${quote}"`;
  return (items ?? []).find((item) => item && item.source === 'agent_save' && typeof item.excerpt === 'string' && item.excerpt === want);
}

/** The conversation's agent_memory_save events (transcript entries), in order. */
function saveEvents(entries) {
  return (entries ?? []).filter((entry) => entry?.role === 'event' && entry?.metadata?.event === 'agent_memory_save').map((entry) => entry.metadata);
}

function savedQuotesReasons({ items, entries, quotes }) {
  const reasons = [];
  if (!Array.isArray(items)) return ['the learned-memory list has no items (the route did not answer a list)'];
  const events = saveEvents(entries);
  for (const quote of quotes) {
    const item = itemForQuote(items, quote);
    if (!item) {
      reasons.push(`no learned memory the agent saved holds exactly ${JSON.stringify(quote)}`);
      continue;
    }
    const event = events.find((e) => (e.outcome === 'saved' || e.outcome === 'duplicate') && e.learnedId === item.id);
    if (!event) reasons.push(`the conversation's transcript has no saved or duplicate agent_memory_save event for ${JSON.stringify(quote)} (learned id ${item.id})`);
  }
  const capped = events.filter((e) => e.reason === 'over_cap' || e.outcome === 'capped');
  if (capped.length) reasons.push(`${capped.length} call(s) hit the per-turn cap`);
  return reasons;
}

function earlierSaveReasons({ items, entries, quote, earlierMessageId, savedBeforeAsk }) {
  const reasons = [];
  if (!earlierMessageId) return [`the owner's earlier message holding ${JSON.stringify(quote)} is not in the transcript`];
  if (savedBeforeAsk) return [`${JSON.stringify(quote)} was already saved on the turn it was typed, so saving from an earlier message was not exercised`];
  const item = itemForQuote(items, quote);
  if (!item) return [`no learned memory the agent saved holds exactly ${JSON.stringify(quote)}`];
  const event = saveEvents(entries).find((e) => e.outcome === 'saved' && e.learnedId === item.id);
  if (!event) return [`no saved agent_memory_save event for ${JSON.stringify(quote)} (learned id ${item.id})`];
  if (event.from !== 'earlier') reasons.push(`the save's event says from ${JSON.stringify(event.from)}, not "earlier"`);
  if (JSON.stringify(event.sourceMessageIds) !== JSON.stringify([earlierMessageId])) {
    reasons.push(`the save cites ${JSON.stringify(event.sourceMessageIds)}, not the owner's earlier message ${earlierMessageId}`);
  }
  return reasons;
}

module.exports = { LEAD_IN, itemForQuote, saveEvents, savedQuotesReasons, earlierSaveReasons };
