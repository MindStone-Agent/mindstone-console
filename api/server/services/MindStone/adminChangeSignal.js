/**
 * MindStone-Agent #786: a signal that who may decide approvals may have changed, for code that can't load
 * the Teams Admin list's sender (teamsAdmins.js) itself without a load cycle (api/cache/banViolation.js:
 * the cache loads it, and the sender loads the ban check, which loads the cache). This module loads
 * nothing. The sender listens, and pushes the list on each signal.
 */
const listeners = new Set();

/** Calls `listener` on every adminChanged(). Returns a function that stops it. */
function onAdminChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells every listener; a listener that throws never stops the others or the caller. */
function adminChanged() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // the sender's own push never throws; nothing else listens
    }
  }
}

module.exports = { onAdminChange, adminChanged };
