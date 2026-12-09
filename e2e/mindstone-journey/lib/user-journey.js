/**
 * The user journeys' scaffolding (MindStone-Agent #388, epic #387; design section 15): what J0, and J16
 * onward, decide from, shared with lib/user-journey.selftest.mjs so the self-test runs the same code.
 *
 * - stackModeDecision: J17 onward run only on the stack install (UAT_INSTALL=stack; J16, Users, runs everywhere). Natively, a
 *   journey whose flag is on FAILs (it can't run, and must never pass by not running); with its flag
 *   off it is PENDING. The design also asks for the host agent; the stack installer doesn't have it
 *   yet (MindStone-Agent #389 builds it), so this gates on the stack install only, and #389 adds the
 *   host-agent requirement here.
 * - probeReasons: an "(API probe)" step, judged. A probe calls a Console or gateway route as a given
 *   account; it passes only with the expected status (or, for a refusal, 401 or 403; 404 only with
 *   notFoundOk, for an ownership check that hides the resource on purpose; never a 2xx or an error
 *   status) and the expected body fields, and with none of the excluded strings anywhere in the body.
 *   A refusal alone can't tell "not allowed" from "no such route" (a typo, a rename), so every refusal
 *   probe is paired with a positive control: the same route, as an account that is allowed.
 * - scaffoldExpectations: J0's probes and the refused probe's positive control (the Admin, 200).
 *   UAT_SELFTEST_BREAK_SCAFFOLD=1 breaks one of them on
 *   purpose (the refused probe is expected to answer 200), so a run shows the assertion fires: J0
 *   must FAIL, and run-journey.sh never passes such a run.
 */

/** A route that refuses a request answers one of these: not signed in, or not allowed. */
const REFUSED_STATUSES = [401, 403];
/**
 * A 404 counts as a refusal only with notFoundOk: an ownership check that hides another account's resource on
 * purpose. Without it a 404 is "no such route" (a typo, a rename, never shipped), which must never read as a refusal.
 */
const NOT_FOUND = 404;

/**
 * What a journey that needs the stack install does here:
 * - the stack install: run;
 * - another install with the journey's flag on: FAIL (the flag asks for a journey this install can't run);
 * - another install without it: PENDING.
 */
function stackModeDecision({ journey, installMode, flag, flagOn }) {
  if (installMode === 'stack') return { verdict: 'run', why: `${journey} runs on the stack install` };
  const why = `${journey} needs the stack install (UAT_INSTALL=stack), and this run is ${installMode || 'native'}`;
  if (flag && flagOn) return { verdict: 'fail', why: `${why}, but ${flag}=1 requires it` };
  return { verdict: 'pending', why: flag ? `${why}; not gated (${flag} is off)` : why };
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Why a probe result doesn't meet its expectation; none means it passed.
 * result: { method, path, status, json }.
 * expectation: { refused: true [, notFoundOk: true] } or { status: <number | number[]> }, plus optional
 * body: { field: value } (each must equal, compared as JSON) and excludes: [string] (none may appear in the body).
 */
function probeReasons(result, expectation) {
  const reasons = [];
  const where = `${result?.method ?? 'GET'} ${result?.path ?? '?'}`;
  const status = result?.status;
  if (typeof status !== 'number') return [`${where}: no status (the probe did not answer)`];
  if (!expectation || (expectation.refused !== true && expectation.status === undefined)) {
    return [`${where}: the probe has no expectation (a status or refused), so it can't pass`];
  }
  if (expectation.refused === true) {
    const refusals = expectation.notFoundOk === true ? [...REFUSED_STATUSES, NOT_FOUND] : REFUSED_STATUSES;
    if (!refusals.includes(status)) {
      const hint = status === NOT_FOUND ? ' (404 is no such route unless notFoundOk is set)' : '';
      reasons.push(`${where}: expected a refusal (${refusals.join(', ')}), got ${status}${hint}`);
    }
  } else {
    const allowed = Array.isArray(expectation.status) ? expectation.status : [expectation.status];
    if (!allowed.includes(status)) reasons.push(`${where}: expected ${allowed.join(' or ')}, got ${status}`);
  }
  const json = result.json;
  for (const [field, value] of Object.entries(expectation.body ?? {})) {
    if (!json || typeof json !== 'object') {
      reasons.push(`${where}: expected a JSON body with ${field}, got ${typeof json === 'string' ? 'text' : String(json)}`);
      break;
    }
    if (!sameValue(json[field], value)) {
      reasons.push(`${where}: expected ${field} ${JSON.stringify(value)}, got ${JSON.stringify(json[field])}`);
    }
  }
  const text = typeof json === 'string' ? json : JSON.stringify(json ?? '');
  for (const needle of expectation.excludes ?? []) {
    if (needle && text.includes(needle)) reasons.push(`${where}: the body holds ${JSON.stringify(needle)}, which it must not`);
  }
  return reasons;
}

/**
 * J0's probes, as User 2: their own account (GET /api/user: 200, role USER, their email), and the
 * MindStone admin proxy (GET /api/mindstone/admin/config), which must refuse a non-admin (401 or 403).
 * `control` is the refused probe's positive control: the same route as the Admin must answer 200, so
 * User 2's refusal is "not allowed", not "no such route". With `broken` (UAT_SELFTEST_BREAK_SCAFFOLD=1)
 * the refused probe is expected to answer 200 instead.
 */
function scaffoldExpectations({ email, broken = false }) {
  return {
    allowed: { path: '/api/user', expectation: { status: 200, body: { role: 'USER', email } } },
    control: { path: '/api/mindstone/admin/config', expectation: { status: 200 } },
    refused: {
      path: '/api/mindstone/admin/config',
      expectation: broken ? { status: 200 } : { refused: true },
    },
  };
}

/**
 * J16 (console #164): whether the gateway's own record shows a reply was stopped, from the conversation's gateway
 * transcript entries. When the Console goes away mid-reply, the gateway writes what was shown as an assistant entry
 * marked metadata.stopped (MindStone-Agent, the chat route's keepStoppedReply). A reply that finished, or was cut
 * short another way (an output cap), has no such entry. `reachedEnd` tests an entry's text for the reply's end.
 * Returns why the record doesn't show a stop; empty when it does.
 */
function stoppedReplyReasons(entries, reachedEnd) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return ['the gateway transcript has no entries for this conversation (UAT_TRANSCRIPT_DIR)'];
  const assistants = list.filter((e) => e?.role === 'assistant');
  const reasons = [];
  if (!assistants.some((e) => e.metadata?.stopped === true)) {
    reasons.push(`no assistant entry is marked stopped (${assistants.length} assistant entries)`);
  }
  if (assistants.some((e) => reachedEnd(String(e.text ?? '')))) {
    reasons.push("an assistant entry reached the reply's end");
  }
  return reasons;
}

/**
 * J16's precondition (console #166): on a run with a real model, the default route must be the model the run chose
 * in setup (J2), so the User's chats, and the #164 stop, run against a real stream. An earlier journey that left the
 * route on the enterprise stub (J11) or the mock makes the stub's instant canned reply stand in for the model, and the
 * mid-reply stop is never exercised. `route` is config.routing. A mock run has nothing to check. Returns why the route
 * is wrong; empty when it is right.
 */
function j16RouteReasons({ provider, chosen, route }) {
  if (provider === 'mock') return [];
  if (!chosen) return ['no model was chosen in setup (J2), so the run has no real model to check the route against'];
  const mode = route?.mode;
  const model = route?.defaultModel;
  const reasons = [];
  if (typeof model === 'string' && model.startsWith('enterprise-')) {
    reasons.push(`the default route is the enterprise endpoint ${model} (an earlier journey left it), not the run's model ${chosen}`);
  } else if (mode === 'mock' || (typeof model === 'string' && model.split('/').includes('mock'))) {
    reasons.push(`the default route is the mock (${mode ?? 'no mode'} ${model ?? 'no model'}), not the run's model ${chosen}`);
  } else if (model !== chosen) {
    reasons.push(`the default route is ${JSON.stringify(model ?? null)}, not the run's model ${chosen}`);
  }
  if (mode !== 'pi-session') reasons.push(`routing.mode is ${JSON.stringify(mode ?? null)}, not pi-session`);
  return reasons;
}

/** Keys whose values are credentials, at any depth of a JSON body. */
const TOKEN_KEYS = /^(token|refreshToken|accessToken|idToken|access_token|refresh_token|id_token)$/i;
/** A JWT anywhere in the text (the Console's tokens are JWTs). */
const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;

/**
 * J16 (console #166): an auth response body as the evidence may keep it. Every token value is "(token)": the values of
 * TOKEN_KEYS at any depth of a JSON body, and any JWT anywhere, JSON or not. Whitespace is folded to one line, and the
 * result is cut to `max` characters only after redacting, so a cut can't leave part of a token behind.
 */
function redactAuthBody(text, max = 300) {
  let out = String(text ?? '').replace(/\s+/g, ' ').trim();
  try {
    const scrub = (value) =>
      Array.isArray(value)
        ? value.map(scrub)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([key, v]) => [key, TOKEN_KEYS.test(key) ? '(token)' : scrub(v)]))
          : value;
    out = JSON.stringify(scrub(JSON.parse(out)));
  } catch {
    // not JSON: the JWT pattern below still applies
  }
  out = out.replace(JWT, '(token)');
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

module.exports = {
  redactAuthBody,
  REFUSED_STATUSES,
  NOT_FOUND,
  stackModeDecision,
  probeReasons,
  scaffoldExpectations,
  stoppedReplyReasons,
  j16RouteReasons,
};
