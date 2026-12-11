/**
 * J15 (shell tools): what its `finally` puts back, decided from what J15 found and what is true now, so a step
 * that failed part-way is cleaned up without a false restore failure (#178). Shared with
 * lib/shell-restore.selftest.mjs.
 *
 * J15 may change two things: advanced settings (S0 turns them off when an earlier step left them on, and the
 * card turns them on again), and the shell tools mode (S1). The gateway refuses a shell tools PUT without
 * advanced settings, so the mode goes back first, under a grant if one is needed, and advanced settings are
 * left as J15 found them last.
 *
 * j15RestorePlan returns the actions to run, in order:
 * - { do: 'grant', why }: turn advanced settings on (POST permissions/advanced with the phrase);
 * - { do: 'put', mode }: put the shell tools mode back (PUT tools/shell);
 * - { do: 'revoke', why }: turn advanced settings off;
 * - { do: 'report', what }: a restore failure to record, with no request (a mode edited by hand, "custom", that
 *   the route can't set again).
 * The mode is put back only when it differs from what J15 found (a mode it couldn't read counts as changed), so
 * a J15 that failed before S1 changes nothing and records nothing about the mode.
 */

const MODES = ['off', 'sandbox', 'server'];

/**
 * @param {{ previous: string, advancedBefore: boolean, advancedNow: boolean, modeNow: string | undefined }} state
 * previous and advancedBefore as J15 found them; advancedNow and modeNow as read in the `finally`.
 */
function j15RestorePlan({ previous, advancedBefore, advancedNow, modeNow }) {
  const actions = [];
  let advanced = advancedNow === true;
  const changed = modeNow !== previous;
  if (changed && MODES.includes(previous)) {
    if (!advanced) {
      actions.push({
        do: 'grant',
        why: 'putting the shell tools mode back needs advanced settings',
      });
      advanced = true;
    }
    actions.push({ do: 'put', mode: previous });
  } else if (changed) {
    actions.push({
      do: 'report',
      what:
        modeNow === undefined
          ? `the shell tools setting couldn't be read, and the previous one was ${previous} (edited by hand), which the shell tools route can't put back`
          : `shell tools left at ${modeNow}: the previous setting was ${previous} (edited by hand), which the shell tools route can't put back`,
    });
  }
  if (advancedBefore && !advanced)
    actions.push({ do: 'grant', why: 'they were on when J15 started' });
  if (!advancedBefore && advanced)
    actions.push({ do: 'revoke', why: 'they were off when J15 started' });
  return actions;
}

module.exports = { MODES, j15RestorePlan };
