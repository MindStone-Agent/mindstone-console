// Offline self-test of the user journeys' scaffolding (MindStone-Agent #388, epic #387) and of the gate wiring for
// its flags; no Console, no gateway. It requires that
// - probeReasons passes a probe only with the expected status (or, for a refusal, 401 or 403; a 404 only with
//   notFoundOk; never a 2xx, a redirect or an error status), the expected body fields, and none of the excluded
//   strings in the body; a probe with no status or no expectation never passes;
// - J0's own probes (scaffoldExpectations) pass on a correct Console's answers and fail on a Console that lets a
//   non-admin into the MindStone admin proxy, or says the second account is an admin; its positive control (the
//   Admin on the same route, 200) fails on a route that isn't there, so User 2's refusal can't be a missing route;
// - the deliberately broken assertion (UAT_SELFTEST_BREAK_SCAFFOLD=1's) fails on a correct Console. And run with
//   UAT_SELFTEST_BREAK_SCAFFOLD=1 itself, this self-test judges J0's probes the way J0 then would, so it FAILS: the
//   proof that the switch breaks an assertion that fires;
// - stackModeDecision runs J17 onward (and J0) only on the stack install; natively a journey with its flag on FAILs
//   and one without is PENDING;
// - lib/gate.sh: J0 is a required row on the stack install and uncounted natively; each user-journey flag adds exactly
//   its journeys to the gate and nothing else, and leaves them uncounted when off; a flag for a journey that isn't
//   written yet fails the gate by name ("expected J17, but it isn't implemented"), as does a flag off the stack
//   install; all of them are known rows and never in the DEMO SUBSET, which is unchanged; the other flags' wiring is
//   unchanged;
// - J15 (shell tools, UAT_EXPECT_SHELL_TOOLS) and the user journeys in one run: with J15's flag and any user-journey
//   flag, both are required and the unwritten journey fails by name; with every flag off neither is counted; and no
//   journey id collides (J15 is never in GATE_USER_JOURNEYS).
// - j16RouteReasons passes J16's route only when it is the run's own model on pi-session: the enterprise stub an
//   earlier journey left (J11), the mock, another model and no route each fail, naming why; no model chosen in J2
//   fails rather than passing; a mock run has nothing to check.
// - J16 (Users, console #160) is required on the stack install and with UAT_EXPECT_USERS=1, uncounted otherwise, and is
//   never an unwritten journey; UAT_EXPECT_WEB_ACCESS names J25. Through row_reasons and pw_explained_by, as the run
//   uses them: a stack run with J16 FAIL or PENDING is GATE NOT PASSED, one with no J16 row fails as "J16 MISSING"
//   (never a skip), and Playwright's exit from J16 alone is excused only natively without the flag.
// - redactAuthBody leaves no token in J16's evidence: token keys at any depth and any JWT become "(token)", the cut
//   comes after redacting, and a body without a token is unchanged.
// Run by run-journey.sh with X5 (always without UAT_SELFTEST_BREAK_SCAFFOLD).
//
//   node user-journey.selftest.mjs
//   UAT_SELFTEST_BREAK_SCAFFOLD=1 node user-journey.selftest.mjs   # must FAIL
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { REFUSED_STATUSES, NOT_FOUND, stackModeDecision, probeReasons, scaffoldExpectations, stoppedReplyReasons, j16RouteReasons, redactAuthBody } = require('./user-journey.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));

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

const probe = (status, json = {}, route = '/api/x') => ({ method: 'GET', path: route, status, json });
const passes = (result, expectation) => probeReasons(result, expectation).length === 0;

// --- stoppedReplyReasons (J16, console #164): the gateway's record of a stopped reply ---
const end = (text) => /^\W*(?:1000|DONE)\b/m.test(text);
const user = { sessionKey: 'k:c1', role: 'user', text: 'Count from 1 to 1000, one number per line, then write DONE.' };
const stoppedEntry = { sessionKey: 'k:c1', role: 'assistant', text: '1\n2\n3\n4', metadata: { stopped: true } };
const finished = { sessionKey: 'k:c1', role: 'assistant', text: '1\n2\n...\n999\n1000\nDONE', metadata: {} };
const capped = { sessionKey: 'k:c1', role: 'assistant', text: '1\n2\n3\n4\n5', metadata: {} };
check(stoppedReplyReasons([user, stoppedEntry], end).length === 0, 'stopped reply: an assistant entry marked stopped, short of the end, passes');
check(stoppedReplyReasons([user, { ...stoppedEntry, text: "Sure, here's 1 to 1000, then DONE:\n1\n2" }], end).length === 0, 'stopped reply: a preamble that names 1000 and DONE is not the end');
check(/no assistant entry is marked stopped/.test(stoppedReplyReasons([user, finished], end)[0] ?? '') && stoppedReplyReasons([user, finished], end).length === 2, 'stopped reply: a reply that finished fails, unmarked and at its end');
check(/no assistant entry is marked stopped/.test(stoppedReplyReasons([user, capped], end).join()), 'stopped reply: a reply cut short without a stop (an output cap) fails');
check(/no entries/.test(stoppedReplyReasons([], end)[0] ?? '') && /no entries/.test(stoppedReplyReasons(undefined, end)[0] ?? ''), 'stopped reply: no transcript fails, naming UAT_TRANSCRIPT_DIR');
check(/no assistant entry is marked stopped/.test(stoppedReplyReasons([user], end)[0] ?? ''), 'stopped reply: a turn with no reply fails');
check(/no assistant entry is marked stopped/.test(stoppedReplyReasons([user, { ...stoppedEntry, metadata: { stopped: 'true' } }], end).join()), 'stopped reply: stopped must be exactly true');
check(/reached the reply's end/.test(stoppedReplyReasons([user, { ...stoppedEntry, text: '1\n2\n1000\nDONE' }], end).join()), "stopped reply: a stopped entry that holds the end fails (the stop came too late to prove anything)");
check(/reached the reply's end/.test(stoppedReplyReasons([user, stoppedEntry, finished], end).join()), 'stopped reply: a stopped entry beside a finished one fails');
check(['1\n2\n1000.', '- 999\n- 1000', '1\n2\nDONE.'].every((text) => /reached the reply's end/.test(stoppedReplyReasons([user, { ...stoppedEntry, text }], end).join())), 'stopped reply: the end with punctuation or a list mark still counts as the end');

// --- redactAuthBody (console #166: no token reaches J16's evidence) ---
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjY1MTIzIn0.c2lnbmF0dXJlLXZhbHVlLTEyMw';
const noToken = (out) => !out.includes('eyJ') && !out.includes('c2lnbmF0dXJl');
const login = redactAuthBody(JSON.stringify({ token: jwt, user: { email: 'u@example.com', role: 'USER' } }));
check(noToken(login) && login.includes('"token":"(token)"') && login.includes('u@example.com'), 'redact: a sign-in body keeps its fields, never its token');
const changed = redactAuthBody(JSON.stringify({ token: jwt, mustChangePassword: false }));
check(noToken(changed) && changed.includes('"mustChangePassword":false'), "redact: the password change's answer (a new token) is redacted, its flag kept");
const nested = redactAuthBody(JSON.stringify({ data: { session: { refreshToken: 'opaque-refresh-value', access_token: 'opaque-access' } }, list: [{ idToken: 'opaque-id' }] }));
check(!/opaque-/.test(nested) && (nested.match(/\(token\)/g) ?? []).length === 3, 'redact: token keys at any depth, in arrays too, are redacted (opaque values included)');
check(noToken(redactAuthBody(`Bearer ${jwt} was refused`)) && redactAuthBody(`Bearer ${jwt}`).includes('(token)'), 'redact: a JWT in a text body is redacted');
check(noToken(redactAuthBody(JSON.stringify({ message: `bad ${jwt}` }))), 'redact: a JWT inside another field is redacted');
const long = redactAuthBody(JSON.stringify({ message: 'x'.repeat(280), token: jwt }), 300);
check(noToken(long) && long.length <= 301 && long.endsWith('…'), 'redact: the cut comes after redacting, so no part of a token survives it');
const refusal = '{"message":"This account is disabled. Ask your Admin to enable it.","code":"account_disabled","status":403}';
check(redactAuthBody(refusal) === refusal, 'redact: a body without a token is unchanged (the disabled refusal stays readable)');
check(redactAuthBody('Too many\n  login attempts') === 'Too many login attempts' && redactAuthBody(undefined) === '', 'redact: whitespace folds to one line; no body is empty');

// --- j16RouteReasons (console #166: J16 runs only on the run's real model) ---
const real = 'anthropic/claude-sonnet-4-5';
const route = (defaultModel, mode = 'pi-session') => ({ mode, defaultModel });
const why = (r) => j16RouteReasons({ provider: 'anthropic', chosen: real, route: r }).join('; ');
check(j16RouteReasons({ provider: 'anthropic', chosen: real, route: route(real) }).length === 0, "J16 route: the run's own model on pi-session passes");
check(/enterprise endpoint enterprise-azure\/gpt-stub/.test(why(route('enterprise-azure/gpt-stub'))), "J16 route: the enterprise stub J11 left fails, naming it");
check(/the mock/.test(why(route('mindstone/mock', 'mock'))) && /the mock/.test(why(route('mindstone/mock'))), 'J16 route: the mock fails, by mode or by model');
check(/not the run's model/.test(why(route('openai/gpt-5'))), 'J16 route: another real model fails (J12 left its alternate)');
check(/not the run's model/.test(why(route(undefined))) && /not pi-session/.test(why(undefined)), 'J16 route: no route at all fails');
check(/not pi-session/.test(why(route(real, 'direct'))), 'J16 route: the right model on another mode fails');
check(/no model was chosen in setup/.test(j16RouteReasons({ provider: 'anthropic', chosen: undefined, route: route(real) }).join()), 'J16 route: no model chosen in J2 fails, never passes vacuously');
check(j16RouteReasons({ provider: 'mock', chosen: undefined, route: route('mindstone/mock', 'mock') }).length === 0, 'J16 route: a mock run has nothing to check');

// --- probeReasons ---
check(passes(probe(200), { status: 200 }), 'probe: the expected status passes');
check(passes(probe(201), { status: [200, 201] }), 'probe: one of several expected statuses passes');
check(!passes(probe(500), { status: 200 }) && /expected 200, got 500/.test(probeReasons(probe(500), { status: 200 })[0]), 'probe: another status fails, naming both');
check(REFUSED_STATUSES.join() === '401,403' && passes(probe(401), { refused: true }) && passes(probe(403), { refused: true }), 'probe: 401 and 403 are refusals');
check(NOT_FOUND === 404 && !passes(probe(404), { refused: true }), 'probe: a 404 fails a plain refusal (it may be no such route: a typo, a rename)');
check(/404 is no such route unless notFoundOk/.test(probeReasons(probe(404), { refused: true })[0] ?? ''), 'probe: the 404 failure says why');
check(passes(probe(404), { refused: true, notFoundOk: true }), 'probe: a 404 passes with notFoundOk (an ownership check that hides the resource)');
check(passes(probe(403), { refused: true, notFoundOk: true }) && passes(probe(401), { refused: true, notFoundOk: true }), 'probe: notFoundOk still accepts 401 and 403');
check(!passes(probe(200), { refused: true }) && !passes(probe(200), { refused: true, notFoundOk: true }), 'probe: a 200 fails a refusal, with or without notFoundOk');
check(!passes(probe(404), { refused: true, notFoundOk: 'yes' }), 'probe: notFoundOk must be exactly true');
check([200, 204, 302, 400, 500, 502].every((s) => !passes(probe(s), { refused: true }) && !passes(probe(s), { refused: true, notFoundOk: true })), 'probe: a 2xx, a redirect, a 400 or an error status is not a refusal, with or without notFoundOk');
check(!passes({ method: 'GET', path: '/x' }, { status: 200 }) && !passes(probe(undefined), { refused: true }), 'probe: no status never passes');
check(!passes(probe(200), {}) && !passes(probe(200), undefined), 'probe: no expectation never passes');
check(passes(probe(200, { role: 'USER', email: 'a@example.com' }), { status: 200, body: { role: 'USER' } }), 'probe: a body field that matches passes');
check(!passes(probe(200, { role: 'ADMIN' }), { status: 200, body: { role: 'USER' } }), 'probe: a body field that differs fails');
check(!passes(probe(200, {}), { status: 200, body: { role: 'USER' } }), 'probe: a missing body field fails');
check(!passes(probe(200, '<html>app</html>'), { status: 200, body: { role: 'USER' } }), 'probe: a text body where JSON fields are expected fails');
check(passes(probe(200, { items: [{ text: 'other' }] }), { status: 200, excludes: ['marker-123'] }), 'probe: a body without the excluded string passes');
check(!passes(probe(200, { items: [{ text: 'has marker-123 inside' }] }), { status: 200, excludes: ['marker-123'] }), 'probe: the excluded string nested in the body fails');
check(!passes(probe(404, 'not found: marker-123'), { refused: true, excludes: ['marker-123'] }), 'probe: a refusal whose text body holds the excluded string fails');

// --- J0's probes on a correct Console, and on broken ones ---
const email = 'uat-user2-abc@example.com';
const correct = {
  control: probe(200, { config: {} }, '/api/mindstone/admin/config'),
  own: probe(200, { id: 'u2', email, role: 'USER' }, '/api/user'),
  admin: probe(403, { message: 'Forbidden' }, '/api/mindstone/admin/config'),
};
const judge = (answers, broken) => {
  const { allowed, control, refused } = scaffoldExpectations({ email, broken });
  return [
    ...probeReasons(answers.control, control.expectation),
    ...probeReasons(answers.own, allowed.expectation),
    ...probeReasons(answers.admin, refused.expectation),
  ];
};
check(judge(correct, false).length === 0, 'J0: a correct Console passes the control and both probes');
check(judge({ ...correct, admin: probe(200, { config: {} }, '/api/mindstone/admin/config') }, false).length === 1, 'J0: a Console that opens the admin proxy to User 2 fails');
check(judge({ ...correct, own: probe(200, { id: 'u2', email, role: 'ADMIN' }, '/api/user') }, false).length === 1, 'J0: a second account that is an admin fails');
check(judge({ ...correct, own: probe(200, { id: 'u1', email: 'uat-admin@example.com', role: 'USER' }, '/api/user') }, false).length === 1, "J0: another account's details (not User 2's) fail");
check(judge(correct, true).length === 1 && /expected 200, got 403/.test(judge(correct, true)[0]), 'J0: the deliberately broken assertion fails on a correct Console (the switch fires)');
const { refused, control } = scaffoldExpectations({ email });
check(refused.path === '/api/mindstone/admin/config' && refused.expectation.refused === true && refused.expectation.notFoundOk !== true, 'J0: unbroken, the admin proxy must refuse User 2 with 401 or 403 (no notFoundOk)');
check(control.path === refused.path && control.expectation.status === 200, 'J0: the positive control is the same route, as the Admin, answering 200');
const missing = { control: probe(404, 'Not Found', '/api/mindstone/admin/config'), own: correct.own, admin: probe(404, 'Not Found', '/api/mindstone/admin/config') };
check(judge(missing, false).length === 2, 'J0: a route that is not there fails the positive control and the refusal (never a pass)');
check(judge({ ...correct, control: probe(403, {}, '/api/mindstone/admin/config') }, false).length === 1, 'J0: the Admin refused the same route fails the positive control');

// The switch itself: with UAT_SELFTEST_BREAK_SCAFFOLD=1 this judges J0's probes as J0 then would, on a correct
// Console, and the broken assertion makes it fail (so the whole self-test exits 1).
const breakOn = process.env.UAT_SELFTEST_BREAK_SCAFFOLD === '1';
if (breakOn) console.log('UAT_SELFTEST_BREAK_SCAFFOLD=1: J0 is judged with its broken assertion, so the next check must FAIL');
const asJ0 = judge(correct, breakOn);
check(asJ0.length === 0, `J0 as it runs now${breakOn ? ' (broken on purpose)' : ''}: a correct Console passes${asJ0.length ? ` (${asJ0.join('; ')})` : ''}`);

// --- stackModeDecision ---
const dec = (installMode, flagOn, flag = 'UAT_EXPECT_MULTIUSER') => stackModeDecision({ journey: 'J17', installMode, flag, flagOn }).verdict;
check(dec('stack', true) === 'run' && dec('stack', false) === 'run', 'stack mode: the stack install runs the journey, flag or not');
check(dec('native', true) === 'fail' && /UAT_EXPECT_MULTIUSER=1 requires it/.test(stackModeDecision({ journey: 'J17', installMode: 'native', flag: 'UAT_EXPECT_MULTIUSER', flagOn: true }).why), 'stack mode: natively, a journey with its flag on FAILs, naming the flag');
check(dec('native', false) === 'pending' && dec(undefined, false) === 'pending', 'stack mode: natively (or unset), a journey without its flag is PENDING');
check(stackModeDecision({ journey: 'J0', installMode: 'native' }).verdict === 'pending' && stackModeDecision({ journey: 'J0', installMode: 'stack' }).verdict === 'run', 'stack mode: J0 (no flag) is PENDING natively and runs on the stack install');

// --- lib/gate.sh ---
const sh = (script) => spawnSync('bash', ['-c', `set -Eeuo pipefail; source "${path.join(HERE, 'gate.sh')}"; ${script}`], { encoding: 'utf8' });
const out = (script) => sh(script).stdout.trim();
const lines = (script) => sh(script).stdout.split('\n').filter(Boolean);
const has = (list, id) => ` ${list} `.includes(` ${id} `);
const OFF = '0 0 0 0 0 0 0';
const FLAGS = [
  ['UAT_EXPECT_WEB_ACCESS', ['J25'], '#389'],
  ['UAT_EXPECT_MULTIUSER', ['J17', 'J18'], '#391'],
  ['UAT_EXPECT_USER_POLICY', ['J19'], '#395'],
  ['UAT_EXPECT_USER_SKILLS', ['J20', 'J21'], '#397'],
  ['UAT_EXPECT_PERSONA_REQUESTS', ['J22'], '#398'],
  ['UAT_EXPECT_SIGNIN_PROVIDER', ['J23'], '#393'],
  ['UAT_EXPECT_AGENT_SANDBOX', ['J24'], '#396'],
];
const ALL_USER = FLAGS.flatMap(([, j]) => j);
const only = (i) => FLAGS.map((_, k) => (k === i ? 1 : 0)).join(' ');
check(sh('true').status === 0, 'gate.sh: sources cleanly');
check(out(`gate_user_required stack ${OFF}`) === 'J0' && out(`gate_user_required native ${OFF}`) === '', 'gate.sh: J0 is required on the stack install, not natively; no flag adds nothing');
check(out(`gate_user_required stack`) === 'J0' && out(`gate_user_uncounted native`).split(' ').length === 1 + ALL_USER.length, 'gate.sh: every user-journey flag defaults to off');
check(out(`gate_user_uncounted native ${OFF}`) === ['J0', ...ALL_USER].join(' ') && out(`gate_user_uncounted stack ${OFF}`) === ALL_USER.join(' '), 'gate.sh: with every flag off, J17 to J25 are uncounted, and J0 natively');
FLAGS.forEach(([flag, journeys, issue], i) => {
  check(out(`gate_user_required stack ${only(i)}`) === ['J0', ...journeys].join(' '), `gate.sh: ${flag}=1 adds ${journeys.join(' and ')}, and nothing else`);
  check(out(`gate_user_uncounted stack ${only(i)}`) === ALL_USER.filter((j) => !journeys.includes(j)).join(' '), `gate.sh: ${flag}=1 takes ${journeys.join(' and ')} out of the uncounted, and nothing else`);
  const why = lines(`gate_user_reasons stack ${only(i)}`);
  check(
    why.length === journeys.length && journeys.every((j, n) => why[n] === `${flag}=1 expected ${j}, but it isn't implemented (MindStone-Agent ${issue})`),
    `gate.sh: ${flag}=1 fails the gate while ${journeys.join(' and ')} ${journeys.length > 1 ? "aren't" : "isn't"} written ("expected ${journeys[0]}, but it isn't implemented")`,
  );
});
check(lines(`gate_user_reasons stack ${OFF}`).length === 0 && lines(`gate_user_reasons native ${OFF}`).length === 0, 'gate.sh: no flag on, no reason');
check(lines(`gate_user_reasons native ${only(1)}`).some((l) => l === 'UAT_EXPECT_MULTIUSER=1 needs UAT_INSTALL=stack (J17, J18 run on the stack install only)'), 'gate.sh: a flag on off the stack install fails the gate, naming UAT_INSTALL=stack');
check(lines(`GATE_UNWRITTEN_JOURNEYS="J18"; gate_user_reasons stack ${only(1)}`).length === 1 && lines(`GATE_UNWRITTEN_JOURNEYS=""; gate_user_reasons stack ${only(1)}`).length === 0, 'gate.sh: a journey taken out of GATE_UNWRITTEN_JOURNEYS (written) no longer fails by name; the row itself must then PASS');
check(out('gate_user_required stack 1 1 1 1 1 1 1') === ['J0', ...ALL_USER].join(' ') && out('gate_user_uncounted stack 1 1 1 1 1 1 1') === '', 'gate.sh: every flag on requires every user journey');
const optional = out('echo "$GATE_OPTIONAL_STEPS"');
const demoOut = out('echo "$GATE_DEMO_UNCOUNTED"');
check(['J0', ...ALL_USER].every((j) => has(optional, j) && has(demoOut, j)), 'gate.sh: J0 and J17 to J25 are always known rows, and always uncounted by the demo');
check(['J10', 'J11', 'J12', 'J14', 'J15'].every((j) => has(optional, j) && has(demoOut, j)), "gate.sh: the other optional steps (J15, shell tools, included) are still known rows the demo leaves out");
check(out('gate_demo_steps') === 'S0 S1 S2 S3 S5 C0 C1 C2 C3 C4 J1 J2 J3 J4 J5 J6 J9 J13 X1 X2 X3 X4 X5', 'gate.sh: the DEMO SUBSET is unchanged, never a user journey');
const BASE = 'S0 S1 S2 S3 S5 C0 C1 C2 C3 C4 J1 J2 J3 J4 J5 J6 J7 J8 J9 J13 X1 X2 X3 X4 X5';
check(out('gate_required_steps 0 0 0 0 0') === BASE && out('gate_uncounted 0 0 0 0 0') === 'J10 J11 J12 J14 J15', "gate.sh: the other flags' functions are main's (J15 is shell tools; no user journey in them)");

// --- J15 (shell tools, UAT_EXPECT_SHELL_TOOLS) and the user journeys in one run ---
// run-journey.sh joins the two: REQUIRED_STEPS is gate_required_steps(... shell tools) then gate_user_required, and
// GATE_UNCOUNTED is gate_uncounted(... shell tools) then gate_user_uncounted.
const words = (text) => text.split(/\s+/).filter(Boolean);
const run = (shell, install, flags) => ({
  required: words(`${out(`gate_required_steps 0 0 0 0 ${shell}`)} ${out(`gate_user_required ${install} ${flags}`)}`),
  uncounted: words(`${out(`gate_uncounted 0 0 0 0 ${shell}`)} ${out(`gate_user_uncounted ${install} ${flags}`)}`),
  reasons: lines(`gate_user_reasons ${install} ${flags}`),
});
FLAGS.forEach(([flag, journeys, issue], i) => {
  const r = run(1, 'stack', only(i));
  const once = (id) => r.required.filter((x) => x === id).length === 1;
  check(
    once('J15') && journeys.every(once) && !r.uncounted.includes('J15') && journeys.every((j) => !r.uncounted.includes(j)),
    `J15 with ${flag}: UAT_EXPECT_SHELL_TOOLS=1 counts J15 as required, and ${journeys.join(' and ')} too, each once`,
  );
  check(
    r.reasons.length === journeys.length &&
      r.reasons[0] === `${flag}=1 expected ${journeys[0]}, but it isn't implemented (MindStone-Agent ${issue})` &&
      r.reasons.every((l) => !/\bJ15\b/.test(l)),
    `J15 with ${flag}: the user journey fails as "expected ${journeys[0]}, but it isn't implemented", and J15 is never named`,
  );
});
const multi = run(1, 'stack', only(1)).reasons;
check(multi[0] === "UAT_EXPECT_MULTIUSER=1 expected J17, but it isn't implemented (MindStone-Agent #391)", 'J15 with UAT_EXPECT_MULTIUSER: "expected J17, but it isn\'t implemented"');
const off = run(0, 'stack', OFF);
check(!off.required.includes('J15') && off.uncounted.includes('J15'), 'all flags off: J15 is not counted');
check(ALL_USER.join(' ') === 'J25 J17 J18 J19 J20 J21 J22 J23 J24' && ALL_USER.every((j) => !off.required.includes(j) && off.uncounted.includes(j)), 'all flags off: J17 to J25 are not counted');
check(off.reasons.length === 0, 'all flags off: no user-journey reason');

// --- No journey id collision: J15 is shell tools (main's), never a user journey ---
const listed = out('echo "$GATE_USER_JOURNEYS"').split(/\s+/).flatMap((entry) => (entry.split(':')[1] ?? '').split(','));
const unwritten = words(out('echo "$GATE_UNWRITTEN_JOURNEYS"'));
check(listed.length === ALL_USER.length && listed.join(' ') === ALL_USER.join(' '), 'collision: GATE_USER_JOURNEYS lists exactly J17 to J25 (J25 first: UAT_EXPECT_WEB_ACCESS keeps its place in the flag order)');
check(!listed.includes('J15') && !unwritten.includes('J15'), 'collision: J15 never appears in GATE_USER_JOURNEYS or GATE_UNWRITTEN_JOURNEYS');
const flagged = ['J10', 'J11', 'J12', 'J14', 'J15'];
check(listed.every((j) => !flagged.includes(j)) && new Set(listed).size === listed.length, 'collision: no user journey shares an id with a flag-gated step (J10, J11, J12, J14, J15), and none repeats');
const known = words(optional);
check(known.filter((j) => j === 'J15').length === 1 && new Set(known).size === known.length, 'collision: every known row is listed once (J15 once)');

// --- J16, the Users journey (console #160): in the gate on the stack install, and anywhere with UAT_EXPECT_USERS=1 ---
check(out('gate_users_required stack 0') === 'J16' && out('gate_users_uncounted stack 0') === '', 'J16: required on the stack install without its flag, and not uncounted');
check(out('gate_users_required native 0') === '' && out('gate_users_uncounted native 0') === 'J16', 'J16: off the stack install without its flag, uncounted');
check(out('gate_users_required native 1') === 'J16' && out('gate_users_uncounted native 1') === '', 'J16: UAT_EXPECT_USERS=1 requires it off the stack install too');
check(out('gate_users_required stack 1') === 'J16' && out('gate_users_uncounted stack 1') === '', 'J16: the flag on the stack install changes nothing');
check(out('gate_users_required native') === '' && out('gate_users_uncounted native') === 'J16', 'J16: UAT_EXPECT_USERS defaults to off');
check(!listed.includes('J16') && !unwritten.includes('J16'), 'J16: written, so not in GATE_UNWRITTEN_JOURNEYS, and not behind a stack-only user-journey flag');
check(unwritten.includes('J25') && lines(`gate_user_reasons stack ${only(0)}`)[0] === "UAT_EXPECT_WEB_ACCESS=1 expected J25, but it isn't implemented (MindStone-Agent #389)", 'J25: browser access (#389), still unwritten; UAT_EXPECT_WEB_ACCESS=1 fails by name for J25, never J16');
check(has(optional, 'J16') && has(demoOut, 'J16') && !has(out('gate_demo_steps'), 'J16'), 'J16: a known row everywhere, never in the DEMO SUBSET');
check(lines(`gate_user_reasons native ${OFF}`).length === 0 && !lines(`gate_user_reasons stack ${only(0)}`).some((l) => /\bJ16\b/.test(l)), 'J16: never named by the user-journey flag reasons');

// The verdict a stack run reaches, through the same row_reasons and pw_explained_by run-journey.sh uses.
const stackRequired = words(`${out('gate_required_steps 0 0 0 0 0')} ${out(`gate_user_required stack ${OFF}`)} ${out('gate_users_required stack 0')}`);
const stackUncounted = words(`${out('gate_uncounted 0 0 0 0 0')} ${out(`gate_user_uncounted stack ${OFF}`)} ${out('gate_users_uncounted stack 0')}`);
const nativeRequired = words(`${out('gate_required_steps 0 0 0 0 0')} ${out(`gate_user_required native ${OFF}`)} ${out('gate_users_required native 0')}`);
check(stackRequired.filter((j) => j === 'J16').length === 1 && !stackUncounted.includes('J16') && !nativeRequired.includes('J16'), 'verdict: a stack run requires J16 once and never excuses it; a native run without the flag does not require it');
const vdir = fs.mkdtempSync(path.join(os.tmpdir(), 'uat-user-journey-gate-'));
try {
  const tsv = path.join(vdir, 'steps.tsv');
  const rows = (status) => stackRequired.map((id) => `${id}\t${status(id)}\t${id} title\t\t`).join('\n') + '\n';
  const reasons = () => lines(`row_reasons "${tsv}" ${stackRequired.join(' ')}`);
  fs.writeFileSync(tsv, rows(() => 'PASS'));
  check(reasons().length === 0, 'verdict: a stack run with every required row PASS, J16 included, has no row reason');
  fs.writeFileSync(tsv, rows((id) => (id === 'J16' ? 'FAIL' : 'PASS')));
  check(reasons().join('|') === 'J16 FAIL', 'verdict: a stack run with J16 FAIL is GATE NOT PASSED ("J16 FAIL")');
  fs.writeFileSync(tsv, rows(() => 'PASS').split('\n').filter((l) => !l.startsWith('J16\t')).join('\n'));
  check(reasons().join('|') === 'J16 MISSING', 'verdict: a stack run with no J16 row is a gate failure ("J16 MISSING"), not a skip');
  fs.writeFileSync(tsv, rows((id) => (id === 'J16' ? 'PENDING' : 'PASS')));
  check(reasons().join('|') === 'J16 PENDING', 'verdict: a PENDING J16 on the stack install fails the gate too');
  fs.writeFileSync(tsv, rows(() => 'PASS') + 'J16\tPASS\tJ16 title\t\t\n');
  check(reasons().join('|') === 'J16 x2', 'verdict: two J16 rows, both PASS, fail the gate ("J16 x2"), never pass as one');
  // Playwright's exit 1 from J16 alone is not excused on the stack install (J16 isn't uncounted), and is natively.
  const spec = (title, line, status, errors = []) => ({ title, file: 'journey.spec.ts', line, ok: status === 'passed', tests: [{ results: [{ status, errors }] }] });
  const err = { message: 'x', location: { file: '/abs/e2e/mindstone-journey/journey.spec.ts', line: 3700, column: 3 } };
  const results = path.join(vdir, 'results.json');
  fs.writeFileSync(results, JSON.stringify({ errors: [], suites: [{ specs: [], suites: [{ specs: [spec('J1 sign in', 200, 'passed'), spec('J16 Users', 3600, 'failed', [err])] }] }] }));
  const glog = path.join(vdir, 'gate-rows.log');
  check(sh(`pw_explained_by 1 "${results}" "${glog}" ${stackUncounted.join(' ')}`).status === 1, "verdict: on the stack install, Playwright's exit 1 from J16 alone is not excused");
  const nativeUncounted = words(`${out('gate_uncounted 0 0 0 0 0')} ${out(`gate_user_uncounted native ${OFF}`)} ${out('gate_users_uncounted native 0')}`);
  check(sh(`pw_explained_by 1 "${results}" "${glog}" ${nativeUncounted.join(' ')}`).status === 0, 'verdict: natively without UAT_EXPECT_USERS, the same exit is excused (J16 uncounted)');
} finally {
  fs.rmSync(vdir, { recursive: true, force: true });
}

console.log(`user journeys self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`);
process.exit(failures ? 1 : 0);
