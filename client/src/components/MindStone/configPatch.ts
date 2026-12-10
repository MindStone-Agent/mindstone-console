/**
 * What the Settings page's section editor sends: a JSON merge patch (RFC 7396) of what the admin changed, not the
 * whole section back. A value equal to what the page loaded is left out (it is unchanged either way under a merge
 * patch), so a setting only the gateway host sets, shown in the section (a connector's token file or env var name,
 * Synapse's base URL, the spool directory), isn't sent back and refused (#150 and MindStone-Agent #415 review, round 3).
 * A key the admin removed from the draft is left out too, as before (it keeps its stored value); `null` deletes.
 */
const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function changedOnly(loaded: unknown, draft: unknown): unknown {
  if (!isObject(loaded) || !isObject(draft)) return draft;
  // No prototype, so a key named "__proto__" is a key like any other (sent, and refused downstream), never dropped.
  const out: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(draft)) {
    const was = Object.hasOwn(loaded, key) ? loaded[key] : undefined;
    if (JSON.stringify(was) === JSON.stringify(value)) continue;
    out[key] = isObject(was) && isObject(value) ? changedOnly(was, value) : value;
  }
  return out;
}
