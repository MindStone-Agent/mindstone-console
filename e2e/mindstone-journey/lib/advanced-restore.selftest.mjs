// Offline self-test of restoreUnderGrant (lib/advanced-restore.js), against a fake gateway with the real rule:
// turning memory.autoRecall off is free, turning it on needs advanced settings. It requires that
// - J9's throw path (recall turned off, the control step throws, advanced settings off) still ends with recall on
//   and advanced settings off, as found;
// - with advanced settings on, the write goes through once, with no grant;
// - a refusal that isn't for advanced settings (409, 412) is returned as it is, with no grant;
// - a 403 with advanced settings already on is returned, not retried;
// - a grant the gateway refuses leaves the write refused (the caller records it), and still turns them off again;
// - a write that throws after the grant still turns advanced settings off again.
// Run by run-journey.sh with X5.
//
//   node advanced-restore.selftest.mjs
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { restoreUnderGrant } = require('./advanced-restore.js');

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

/** A gateway with the rule: recall off is free, recall on needs advanced settings. */
function gateway({ advanced = false, recall = true, grantRefused = false } = {}) {
  const g = { advanced, recall, grants: 0 };
  g.setRecall = async (on) => {
    if (on && !g.recall && !g.advanced)
      return { status: 403, json: { error: 'needs the advanced-settings permission' } };
    g.recall = on;
    return { status: 200 };
  };
  g.io = (write) => ({
    write,
    advancedOn: async () => g.advanced,
    setAdvanced: async (on) => {
      if (on && grantRefused) return { status: 400 };
      if (on) g.grants += 1;
      g.advanced = on;
      return { status: 200 };
    },
  });
  return g;
}

// J9's throw path.
{
  const g = gateway({ advanced: false, recall: true });
  await g.setRecall(false);
  let threw = false;
  try {
    try {
      throw new Error('the control chat failed');
    } finally {
      const { result, granted } = await restoreUnderGrant(g.io(() => g.setRecall(true)));
      check(
        result.status === 200 && granted,
        'J9 throw path: the refused restore is written under a grant',
      );
    }
  } catch {
    threw = true;
  }
  check(threw, 'J9 throw path: the step still fails with its own error');
  check(g.recall === true, 'J9 throw path: recall ends on, as found');
  check(g.advanced === false, 'J9 throw path: advanced settings end off, as found');
}
// Advanced settings on: one write, no grant.
{
  const g = gateway({ advanced: true, recall: false });
  const { result, granted } = await restoreUnderGrant(g.io(() => g.setRecall(true)));
  check(
    result.status === 200 && !granted && g.grants === 0 && g.advanced === true,
    'advanced settings on: written once, no grant, left on',
  );
}
// A refusal for another reason.
for (const status of [409, 412]) {
  const g = gateway();
  const { result, granted } = await restoreUnderGrant(g.io(async () => ({ status })));
  check(
    result.status === status && !granted && g.grants === 0,
    `a ${status} is returned as it is, with no grant`,
  );
}
// A 403 with advanced settings already on.
{
  const g = gateway({ advanced: true });
  let writes = 0;
  const { result, granted, log } = await restoreUnderGrant(
    g.io(async () => {
      writes += 1;
      return { status: 403 };
    }),
  );
  check(
    result.status === 403 &&
      !granted &&
      writes === 1 &&
      /not a permission problem/.test(log.join(' ')),
    'a 403 with advanced settings on is returned, not retried',
  );
}
// The grant refused.
{
  const g = gateway({ advanced: false, recall: false, grantRefused: true });
  const { result } = await restoreUnderGrant(g.io(() => g.setRecall(true)));
  check(
    result.status === 403 && g.recall === false && g.advanced === false,
    'a refused grant leaves the write refused for the caller to record, and advanced settings off',
  );
}
// The write throws after the grant.
{
  const g = gateway({ advanced: false, recall: false });
  let first = true;
  let threw = false;
  try {
    await restoreUnderGrant(
      g.io(async () => {
        if (first) {
          first = false;
          return { status: 403 };
        }
        throw new Error('network');
      }),
    );
  } catch {
    threw = true;
  }
  check(
    threw && g.advanced === false,
    'a write that throws after the grant still turns advanced settings off again',
  );
}

console.log(
  `advanced restore self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`,
);
process.exit(failures ? 1 : 0);
