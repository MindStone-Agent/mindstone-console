/**
 * A journey step's clean-up write that the gateway may refuse for advanced settings (#178): turning
 * memory.autoRecall back on needs them (MindStone-Agent admin-api.ts, "Turning it back on ... still needs the
 * permission"), while turning it off doesn't. So a step that turned recall off and then failed, on a run where
 * advanced settings were off, could not put it back, and every later journey found recall off (J9 -> J10).
 *
 * restoreUnderGrant runs the write; if it is refused for advanced settings and they are off, it turns them on,
 * writes again, turns them off again and reads them back. It throws only when the first write or the first read of
 * advanced settings throws (before any grant); otherwise it returns, and `advancedRestored` says whether advanced
 * settings ended off. The caller records a restore failure for a write still refused and for advanced settings
 * left on. Shared with lib/advanced-restore.selftest.mjs.
 */

/** A 403: the Console proxy and the gateway refuse a write that needs advanced settings with one. */
const refusedForAdvanced = (result) => result != null && result.status === 403;

/**
 * @param {{
 *   write: () => Promise<{ status: number, json?: unknown }>,
 *   advancedOn: () => Promise<boolean>,
 *   setAdvanced: (on: boolean) => Promise<{ status: number }>,
 *   isRefusedForAdvanced?: (result: { status: number, json?: unknown }) => boolean,
 * }} io
 * @returns {Promise<{ result: { status: number, json?: unknown }, granted: boolean, advancedRestored: boolean, log: string[] }>}
 */
async function restoreUnderGrant({
  write,
  advancedOn,
  setAdvanced,
  isRefusedForAdvanced = refusedForAdvanced,
}) {
  const log = [];
  let result = await write();
  if (!isRefusedForAdvanced(result)) return { result, granted: false, advancedRestored: true, log };
  if (await advancedOn()) {
    log.push(`refused (HTTP ${result.status}) with advanced settings on: not a permission problem`);
    return { result, granted: false, advancedRestored: true, log };
  }
  let granted = false;
  try {
    // Inside the try: a grant that timed out may still have been applied, so it is always undone below.
    const on = await setAdvanced(true);
    granted = on.status < 300;
    log.push(`refused for advanced settings: turned them on for the write (HTTP ${on.status})`);
    result = await write();
    log.push(`written again: HTTP ${result.status}`);
  } catch (error) {
    result = { status: 0, json: { error: error instanceof Error ? error.message : String(error) } };
    log.push(`the grant or the write under it failed: ${result.json.error}`);
  }
  // Undo the grant, then read it back: the run ends with advanced settings off, as they were, or says it doesn't.
  const off = await setAdvanced(false).catch((error) => ({
    status: 0,
    error: error instanceof Error ? error.message : String(error),
  }));
  // A read-back that fails counts as left on (fail closed), and the log says it is unknown, not that they are on.
  let unread = null;
  const advancedRestored = await advancedOn().then(
    (on) => !on,
    (error) => {
      unread =
        (error instanceof Error ? error.message || error.name : String(error)) || 'no reason given';
      return false;
    },
  );
  let line = `advanced settings turned off again, as they were (HTTP ${off.status})`;
  if (unread !== null)
    line = `advanced settings unknown: the undo ${off.error ? `failed (${off.error})` : `answered HTTP ${off.status}`}, but the read-back failed (${unread}); counted as left on`;
  else if (!advancedRestored)
    line = `advanced settings NOT turned off again (HTTP ${off.status}${off.error ? `: ${off.error}` : ''}): left on`;
  log.push(line);
  return { result, granted, advancedRestored, log };
}

module.exports = { refusedForAdvanced, restoreUnderGrant };
