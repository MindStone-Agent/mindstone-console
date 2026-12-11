// Offline self-test of restoreUnderGrant (lib/advanced-restore.js), against a fake gateway with the real rule:
// turning memory.autoRecall off is free, turning it on needs advanced settings. It requires that
// - J9's throw path (recall turned off, the control step throws, advanced settings off) still ends with recall on
//   and advanced settings off, as found;
// - with advanced settings on, the write goes through once, with no grant;
// - a refusal that isn't for advanced settings (409, 412) is returned as it is, with no grant;
// - a 403 with advanced settings already on is returned, not retried;
// - a grant the gateway refuses leaves the write refused (the caller records it), and still turns them off again;
// - a write that throws after the grant is returned as status 0, and advanced settings still end off;
// - a grant that times out after the gateway applied it is still undone;
// - an undo that is refused, or throws, returns advancedRestored false with a log line that says so, and the helper
//   doesn't throw;
// - an undo that answers 200 while advanced settings stay on, or a read-back that throws, counts as left on (the
//   log says "unknown" when the read-back failed, even with an empty error message, and "failed" for an undo that
//   threw, never "answered").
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
// The write throws after the grant: no throw out of the helper, and advanced settings still end off.
{
  const g = gateway({ advanced: false, recall: false });
  let first = true;
  let threw = false;
  let out;
  try {
    out = await restoreUnderGrant(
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
    !threw && out?.result.status === 0 && out?.advancedRestored === true && g.advanced === false,
    'a write that throws after the grant is returned as status 0, and advanced settings end off',
  );
}
// The grant throws after the gateway applied it (a timeout): it is still undone.
{
  const g = gateway({ advanced: false, recall: false });
  const io = g.io(() => g.setRecall(true));
  const setAdvanced = io.setAdvanced;
  io.setAdvanced = async (on) => {
    if (on) {
      g.advanced = true;
      throw new Error('STALL: POST /api/mindstone/admin/permissions/advanced no response in 30s');
    }
    return setAdvanced(on);
  };
  const out = await restoreUnderGrant(io).catch((error) => ({ threw: error }));
  check(
    !out.threw && g.advanced === false && out.advancedRestored === true && out.result.status === 0,
    'a grant that timed out after it was applied is still undone, and the write is reported as not made',
  );
}
// The undo is refused (502): reported, not logged as done.
{
  const g = gateway({ advanced: false, recall: false });
  const io = g.io(() => g.setRecall(true));
  const setAdvanced = io.setAdvanced;
  io.setAdvanced = async (on) => (on ? setAdvanced(on) : { status: 502 });
  const out = await restoreUnderGrant(io).catch((error) => ({ threw: error, log: [] }));
  check(
    !out.threw &&
      out.advancedRestored === false &&
      g.advanced === true &&
      /NOT turned off again \(HTTP 502\)/.test(out.log.join(' ')) &&
      !/turned off again, as they were/.test(out.log.join(' ')),
    'a refused undo returns advancedRestored false, with a log line that says so',
  );
}
// The undo throws: reported, the log kept, and no throw out of the helper.
{
  const g = gateway({ advanced: false, recall: false });
  const io = g.io(() => g.setRecall(true));
  const setAdvanced = io.setAdvanced;
  io.setAdvanced = async (on) => {
    if (!on) throw new Error('no access token from /api/auth/refresh');
    return setAdvanced(on);
  };
  let threw = false;
  let out;
  try {
    out = await restoreUnderGrant(io);
  } catch {
    threw = true;
  }
  check(
    !threw &&
      out?.advancedRestored === false &&
      /written again: HTTP 200/.test(out.log.join(' ')) &&
      /NOT turned off again \(HTTP 0: no access token/.test(out.log.join(' ')),
    'an undo that throws returns advancedRestored false and keeps the log',
  );
}

// The undo answers 200 but the gateway kept them on: only the read-back can tell.
{
  const g = gateway({ advanced: false, recall: false });
  const io = g.io(() => g.setRecall(true));
  const setAdvanced = io.setAdvanced;
  io.setAdvanced = async (on) => (on ? setAdvanced(on) : { status: 200 });
  const out = await restoreUnderGrant(io).catch((error) => ({ threw: error, log: [] }));
  check(
    !out.threw &&
      out.advancedRestored === false &&
      g.advanced === true &&
      /NOT turned off again \(HTTP 200\)/.test(out.log.join(' ')),
    'an undo that answers 200 but leaves them on is caught by the read-back',
  );
}
// The read-back throws: counted as left on, and the log says it is unknown, not that they are on.
{
  const g = gateway({ advanced: false, recall: false });
  const io = g.io(() => g.setRecall(true));
  const advancedOn = io.advancedOn;
  let reads = 0;
  io.advancedOn = async () => {
    reads += 1;
    if (reads > 1)
      throw new Error('STALL: GET /api/mindstone/admin/permissions no response in 30s');
    return advancedOn();
  };
  const out = await restoreUnderGrant(io).catch((error) => ({ threw: error, log: [] }));
  const text = out.log.join(' ');
  check(
    !out.threw &&
      out.advancedRestored === false &&
      g.advanced === false &&
      /advanced settings unknown: the undo answered HTTP 200, but the read-back failed \(STALL/.test(
        text,
      ) &&
      !/NOT turned off again/.test(text),
    'a read-back that throws counts as left on, and the log says it is unknown',
  );
}

// The read-back throws an error with no message: still "unknown", never "NOT turned off again".
{
  const g = gateway({ advanced: false, recall: false });
  const io = g.io(() => g.setRecall(true));
  const advancedOn = io.advancedOn;
  let reads = 0;
  io.advancedOn = async () => {
    reads += 1;
    if (reads > 1) throw new Error('');
    return advancedOn();
  };
  const out = await restoreUnderGrant(io).catch((error) => ({ threw: error, log: [] }));
  const text = out.log.join(' ');
  check(
    !out.threw &&
      out.advancedRestored === false &&
      g.advanced === false &&
      /advanced settings unknown: the undo answered HTTP 200, but the read-back failed \(Error\)/.test(
        text,
      ) &&
      !/NOT turned off again/.test(text),
    'a read-back error with an empty message is still logged as unknown',
  );
}
// The undo throws and the read-back throws: the log says the undo failed, not that it "answered".
{
  const g = gateway({ advanced: false, recall: false });
  const io = g.io(() => g.setRecall(true));
  const setAdvanced = io.setAdvanced;
  const advancedOn = io.advancedOn;
  let reads = 0;
  io.setAdvanced = async (on) => {
    if (!on)
      throw new Error('STALL: POST /api/mindstone/admin/permissions/advanced no response in 30s');
    return setAdvanced(on);
  };
  io.advancedOn = async () => {
    reads += 1;
    if (reads > 1)
      throw new Error('STALL: GET /api/mindstone/admin/permissions no response in 30s');
    return advancedOn();
  };
  const out = await restoreUnderGrant(io).catch((error) => ({ threw: error, log: [] }));
  const text = out.log.join(' ');
  check(
    !out.threw &&
      out.advancedRestored === false &&
      /advanced settings unknown: the undo failed \(STALL: POST [^)]*\), but the read-back failed \(STALL: GET/.test(
        text,
      ) &&
      !/answered/.test(text),
    'an undo that throws is logged as failed, not as answered',
  );
}

console.log(
  `advanced restore self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`,
);
process.exit(failures ? 1 : 0);
