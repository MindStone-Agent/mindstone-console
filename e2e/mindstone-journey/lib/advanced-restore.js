/**
 * A journey step's clean-up write that the gateway may refuse for advanced settings (#178): turning
 * memory.autoRecall back on needs them (MindStone-Agent admin-api.ts, "Turning it back on ... still needs the
 * permission"), while turning it off doesn't. So a step that turned recall off and then failed, on a run where
 * advanced settings were off, could not put it back, and every later journey found recall off (J9 -> J10).
 *
 * restoreUnderGrant runs the write; if it is refused for advanced settings and they are off, it turns them on,
 * writes again, and turns them off again, so the run ends with advanced settings as they were. It never throws on
 * a refusal: the caller reads the result and records a restore failure. Shared with
 * lib/advanced-restore.selftest.mjs.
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
 * @returns {Promise<{ result: { status: number, json?: unknown }, granted: boolean, log: string[] }>}
 */
async function restoreUnderGrant({
  write,
  advancedOn,
  setAdvanced,
  isRefusedForAdvanced = refusedForAdvanced,
}) {
  const log = [];
  let result = await write();
  if (!isRefusedForAdvanced(result)) return { result, granted: false, log };
  if (await advancedOn()) {
    log.push(`refused (HTTP ${result.status}) with advanced settings on: not a permission problem`);
    return { result, granted: false, log };
  }
  const on = await setAdvanced(true);
  log.push(`refused for advanced settings: turned them on for the write (HTTP ${on.status})`);
  try {
    result = await write();
    log.push(`written again: HTTP ${result.status}`);
  } finally {
    const off = await setAdvanced(false);
    log.push(`advanced settings turned off again, as they were (HTTP ${off.status})`);
  }
  return { result, granted: true, log };
}

module.exports = { refusedForAdvanced, restoreUnderGrant };
