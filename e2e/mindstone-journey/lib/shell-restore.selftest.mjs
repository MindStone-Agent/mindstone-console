// Offline self-test of J15's restore plan (lib/shell-restore.js); no Console, no gateway. It requires that
// - a J15 that failed in S0, after turning advanced settings off, turns them back on and touches no mode (no false
//   restore failure, no refused PUT);
// - a J15 that failed before changing anything does nothing at all;
// - a changed mode goes back, under a grant when advanced settings are off, and the grant is undone when they
//   were off at the start; the grant always comes before the PUT;
// - a mode J15 couldn't read counts as changed;
// - a mode edited by hand ("custom") that changed is reported, never PUT; one that didn't change is left alone;
// - advanced settings always end as J15 found them.
// Run by run-journey.sh with X5.
//
//   node shell-restore.selftest.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { j15RestorePlan } = require('./shell-restore.js');

let failures = 0;
let checks = 0;
function check(ok, what) {
  checks += 1;
  if (ok) console.log(`ok   ${what}`);
  else {
    failures += 1;
    console.log(`FAIL ${what}`);
  }
}
const kinds = (plan) => plan.map((a) => (a.do === 'put' ? `put:${a.mode}` : a.do)).join(',');

/** Runs a plan against a fake gateway and returns where it ends: advanced settings and the mode. */
function simulate(start, plan) {
  let { advanced, mode } = start;
  const refused = [];
  for (const action of plan) {
    if (action.do === 'grant') advanced = true;
    else if (action.do === 'revoke') advanced = false;
    else if (action.do === 'put') {
      if (!advanced) refused.push(action.mode);
      else mode = action.mode;
    }
  }
  return { advanced, mode, refused };
}

// S2-2: S0 failed after turning advanced settings off (they were on), before the card turned them on again.
{
  const plan = j15RestorePlan({
    previous: 'sandbox',
    advancedBefore: true,
    advancedNow: false,
    modeNow: 'sandbox',
  });
  check(
    kinds(plan) === 'grant',
    `S0 failed with advanced settings off: grant only (${kinds(plan)})`,
  );
  check(
    !plan.some((a) => a.do === 'report' || a.do === 'put'),
    'S0 failed: no mode PUT and no restore failure',
  );
}
// Failed before anything changed, advanced settings off from the start.
check(
  kinds(
    j15RestorePlan({ previous: 'off', advancedBefore: false, advancedNow: false, modeNow: 'off' }),
  ) === '',
  'nothing changed: nothing to do',
);
// The usual pass: advanced settings on from the start, S1 changed the mode.
check(
  kinds(
    j15RestorePlan({
      previous: 'off',
      advancedBefore: true,
      advancedNow: true,
      modeNow: 'sandbox',
    }),
  ) === 'put:off',
  'pass with advanced settings on: the mode goes back, nothing else',
);
// Advanced settings off at the start: S0 granted them on the card, S1 changed the mode.
check(
  kinds(
    j15RestorePlan({
      previous: 'off',
      advancedBefore: false,
      advancedNow: true,
      modeNow: 'server',
    }),
  ) === 'put:off,revoke',
  'off at the start: the mode goes back, then advanced settings go off again',
);
// The grant ran out (or S0 left them off) after S1 changed the mode.
{
  const plan = j15RestorePlan({
    previous: 'sandbox',
    advancedBefore: true,
    advancedNow: false,
    modeNow: 'server',
  });
  check(
    kinds(plan) === 'grant,put:sandbox',
    `mode changed with advanced settings off: grant, then PUT (${kinds(plan)})`,
  );
}
{
  const plan = j15RestorePlan({
    previous: 'off',
    advancedBefore: false,
    advancedNow: false,
    modeNow: 'server',
  });
  check(
    kinds(plan) === 'grant,put:off,revoke',
    `off at both ends, mode changed: grant, PUT, revoke (${kinds(plan)})`,
  );
}
// A mode J15 couldn't read counts as changed.
check(
  kinds(
    j15RestorePlan({
      previous: 'off',
      advancedBefore: true,
      advancedNow: true,
      modeNow: undefined,
    }),
  ) === 'put:off',
  'an unreadable mode counts as changed: PUT',
);
// Edited by hand ("custom").
{
  const plan = j15RestorePlan({
    previous: 'custom',
    advancedBefore: true,
    advancedNow: true,
    modeNow: 'sandbox',
  });
  check(
    kinds(plan) === 'report' && /edited by hand/.test(plan[0]?.what ?? ''),
    'custom, changed: reported, never PUT',
  );
}
check(
  kinds(
    j15RestorePlan({
      previous: 'custom',
      advancedBefore: true,
      advancedNow: false,
      modeNow: 'custom',
    }),
  ) === 'grant',
  'custom, unchanged (S0 failed): advanced settings back on, nothing reported',
);
check(
  /couldn't be read/.test(
    j15RestorePlan({
      previous: 'custom',
      advancedBefore: true,
      advancedNow: true,
      modeNow: undefined,
    })[0]?.what ?? '',
  ),
  'custom, unreadable now: reported as unreadable',
);

// Every combination: no PUT is ever refused, the mode ends as found (or is reported), advanced settings end as found.
const modes = ['off', 'sandbox', 'server', 'custom'];
let combos = 0;
let bad = [];
for (const previous of modes)
  for (const modeNow of [...modes, undefined])
    for (const advancedBefore of [true, false])
      for (const advancedNow of [true, false]) {
        combos += 1;
        const plan = j15RestorePlan({ previous, advancedBefore, advancedNow, modeNow });
        const end = simulate({ advanced: advancedNow, mode: modeNow }, plan);
        const reported = plan.some((a) => a.do === 'report');
        if (end.refused.length)
          bad.push(`${previous}/${modeNow}/${advancedBefore}/${advancedNow}: PUT refused`);
        if (end.advanced !== advancedBefore)
          bad.push(
            `${previous}/${modeNow}/${advancedBefore}/${advancedNow}: advanced ends ${end.advanced}`,
          );
        if (end.mode !== previous && !reported)
          bad.push(
            `${previous}/${modeNow}/${advancedBefore}/${advancedNow}: mode ends ${end.mode}, unreported`,
          );
        if (reported && modeNow === previous)
          bad.push(`${previous}/${modeNow}: reported though unchanged`);
      }
check(
  bad.length === 0,
  `all ${combos} combinations: no refused PUT, advanced settings and mode end as found or reported${bad.length ? ` (${bad.slice(0, 3).join('; ')})` : ''}`,
);

console.log(
  `shell restore self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`,
);
process.exit(failures ? 1 : 0);
