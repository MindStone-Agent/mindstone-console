// Offline self-test of J26's judging (MindStone-Agent #405 part 1: Microsoft Teams set up in the Console) and of its
// flag's gate wiring; no Console, no gateway. It requires that
// - teamsDecision runs J26 natively with the stub Bot Connector up, and otherwise FAILs with UAT_EXPECT_TEAMS_SETUP=1
//   and is PENDING without it (the stack install; no stub);
// - savedTeamsReasons passes the config a correct save reads back, and fails one with another app or tenant id, the
//   secret not referred to as secrets/teams-app.secret, a host tokenEnv left in place, Teams off, the owner missing,
//   or the client secret anywhere in the answer;
// - repliesReasons passes a reply in the allowed sender's conversation only, and fails no reply there, or any reply to
//   the sender who isn't allowed;
// - statusReasons and panelReasons pass the counts the step caused and fail lower ones, a connector that isn't running,
//   and a card that shows other numbers than the gateway;
// - lib/gate.sh: UAT_EXPECT_TEAMS_SETUP=1 adds J26 to the gate and nothing else; without it J26 is uncounted; J26 is a
//   known row and never in the DEMO SUBSET; the other flags' functions are unchanged.
// Run by run-journey.sh with X5.
//
//   node teams-setup.selftest.mjs
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {
  teamsDecision,
  savedTeamsReasons,
  repliesReasons,
  statusReasons,
  panelReasons,
  teamsHostSnapshotAt,
  setTeamsHostSettingsAt,
  restoreTeamsHostAt,
} = require('./teams-setup-evidence.js');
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

// --- teamsDecision ---
const STUB = 'http://127.0.0.1:40123';
check(
  teamsDecision({ installMode: 'native', flagOn: true, stubUrl: STUB }).verdict === 'run',
  'decision: native with the stub runs',
);
check(
  teamsDecision({ installMode: undefined, flagOn: false, stubUrl: STUB }).verdict === 'run',
  'decision: no install mode is native',
);
check(
  teamsDecision({ installMode: 'stack', flagOn: true, stubUrl: STUB }).verdict === 'fail',
  'decision: the stack with the flag FAILs',
);
check(
  teamsDecision({ installMode: 'stack', flagOn: false, stubUrl: STUB }).verdict === 'pending',
  'decision: the stack without the flag is PENDING',
);
check(
  teamsDecision({ installMode: 'native', flagOn: true, stubUrl: '' }).verdict === 'fail',
  'decision: no stub with the flag FAILs',
);
check(
  teamsDecision({ installMode: 'native', flagOn: false, stubUrl: '' }).verdict === 'pending',
  'decision: no stub without the flag is PENDING',
);

// --- savedTeamsReasons ---
const APP = '11111111-2222-3333-4444-555555555555';
const TENANT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const OWNER = '0f0f0f0f-1111-2222-3333-444444444444';
const SECRET = 'uat-teams-secret-0123456789abcdef';
const good = {
  enabled: true,
  appId: APP,
  tenantId: TENANT,
  tokenFile: 'secrets/teams-app.secret',
  ownerSenders: [OWNER],
  allowedSenders: [OWNER],
};
const saved = (teams) => ({
  json: { config: { channels: { teams } } },
  appId: APP,
  tenantId: TENANT,
  owner: OWNER,
  secret: SECRET,
});
check(savedTeamsReasons(saved(good)).length === 0, 'saved: a correct read-back passes');
check(
  savedTeamsReasons(saved({ ...good, appId: '22222222-2222-3333-4444-555555555555' })).length === 1,
  'saved: another app id fails',
);
check(
  savedTeamsReasons(saved({ ...good, tenantId: 'x' })).length === 1,
  'saved: another tenant id fails',
);
check(
  savedTeamsReasons(saved({ ...good, tokenFile: 'secrets/other' })).length === 1,
  'saved: another secret file fails',
);
check(
  savedTeamsReasons(saved({ ...good, tokenEnv: 'TEAMS_SECRET' })).length === 1,
  'saved: a host tokenEnv left in place fails',
);
check(savedTeamsReasons(saved({ ...good, enabled: false })).length === 1, 'saved: Teams off fails');
check(
  savedTeamsReasons(saved({ ...good, allowedSenders: [] })).length === 1,
  'saved: the owner not allowed fails',
);
check(
  savedTeamsReasons(saved({ ...good, ownerSenders: [] })).length === 1,
  'saved: the owner not an owner fails',
);
check(
  savedTeamsReasons(saved({ ...good, note: `x ${SECRET} y` })).some((r) =>
    r.includes('client secret appears'),
  ),
  'saved: the secret anywhere in the answer fails',
);
check(
  savedTeamsReasons({ ...saved(good), json: { config: {} } }).length === 1,
  'saved: no teams section fails',
);

// --- repliesReasons ---
const A = 'a:conv-allowed';
const D = 'a:conv-denied';
check(
  repliesReasons({ sent: [{ conversationId: A }], allowedConversation: A, deniedConversation: D })
    .length === 0,
  'replies: a reply to the allowed sender only passes',
);
check(
  repliesReasons({ sent: [], allowedConversation: A, deniedConversation: D }).length === 1,
  'replies: no reply fails',
);
check(
  repliesReasons({
    sent: [{ conversationId: A }, { conversationId: D }],
    allowedConversation: A,
    deniedConversation: D,
  }).length === 1,
  'replies: a reply to the denied sender fails',
);
check(
  repliesReasons({ sent: undefined, allowedConversation: A, deniedConversation: D }).length === 1,
  'replies: no list fails',
);

// --- statusReasons / panelReasons ---
const row = (runtime, enabled = true) => ({ connectorId: 'teams', enabled, runtime });
const want = { inbound: 2, denied: 1, rejected: 1 };
const counted = { state: 'running', inboundCount: 2, deniedCount: 1, rejectedCount: 1 };
check(
  statusReasons({ row: row(counted), ...want }).length === 0,
  'status: the counts the step caused pass',
);
check(
  statusReasons({ row: row({ ...counted, inboundCount: 5 }), ...want }).length === 0,
  'status: more (earlier traffic) passes',
);
check(
  statusReasons({ row: row({ ...counted, deniedCount: 0 }), ...want }).length === 1,
  'status: no denial counted fails',
);
check(
  statusReasons({ row: row({ ...counted, rejectedCount: 0 }), ...want }).length === 1,
  'status: no rejection counted fails',
);
check(
  statusReasons({
    row: row({ ...counted, state: 'error', lastError: 'Teams token request failed' }),
    ...want,
  }).length === 1,
  'status: not running fails',
);
check(
  statusReasons({ row: row(counted, false), ...want }).length === 1,
  'status: not enabled fails',
);
check(statusReasons({ row: undefined, ...want }).length === 1, 'status: no row fails');
check(
  panelReasons({
    shown: { inbound: '2', denied: '1', rejected: '1 (latest: missing bearer token)' },
    row: row(counted),
  }).length === 0,
  "panel: the gateway's counts pass",
);
check(
  panelReasons({ shown: { inbound: '0', denied: '1', rejected: '1' }, row: row(counted) })
    .length === 1,
  'panel: another count fails',
);
check(
  panelReasons({ shown: { inbound: '', denied: '1', rejected: '1' }, row: row(counted) }).length ===
    1,
  'panel: a missing count fails',
);

// --- lib/gate.sh ---
const sh = (script) =>
  spawnSync(
    'bash',
    ['-c', `set -Eeuo pipefail; source "${path.join(HERE, 'gate.sh')}"; ${script}`],
    { encoding: 'utf8' },
  );
const out = (script) => sh(script).stdout.trim();
check(sh('true').status === 0, 'gate.sh: sources cleanly');
check(
  out('gate_teams_setup_required 1') === 'J26' &&
    out('gate_teams_setup_required 0') === '' &&
    out('gate_teams_setup_required') === '',
  'gate.sh: UAT_EXPECT_TEAMS_SETUP=1 adds J26, and nothing else; off by default',
);
check(
  out('gate_teams_setup_uncounted 0') === 'J26' && out('gate_teams_setup_uncounted 1') === '',
  'gate.sh: without the flag J26 is uncounted',
);
check(
  ` ${out('printf %s "${GATE_OPTIONAL_STEPS}"')} `.includes(' J26 '),
  'gate.sh: J26 is a known row',
);
check(
  ` ${out('printf %s "${GATE_DEMO_UNCOUNTED}"')} `.includes(' J26 ') &&
    !` ${out('gate_demo_steps')} `.includes(' J26 '),
  'gate.sh: J26 is never in the DEMO SUBSET',
);
check(
  !` ${out('gate_required_steps 1 1 1 1 1')} `.includes(' J26 ') &&
    !out(`gate_user_required stack 1 1 1 1 1 1 1`).includes('J26'),
  "gate.sh: the other flags' functions never add J26",
);

// --- The host's Teams settings (#150 review L4): J26 writes the stub's URLs on the host and puts back exactly what
// was there, or removes what wasn't. ---
{
  const fs = require('node:fs');
  const os = require('node:os');
  const fresh = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'j26-host-'));
    fs.mkdirSync(path.join(dir, 'secrets'));
    return dir;
  };
  const config = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  const secretOf = (dir) => {
    const file = path.join(dir, 'secrets', 'teams-app.secret');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
  };
  // A section and a secret that were there before: put back byte for byte, and the rest of the config untouched.
  let dir = fresh();
  const before = {
    enabled: false,
    appId: 'a',
    tokenFile: 'secrets/teams-app.secret',
    allowedServiceUrls: ['https://smba.trafficmanager.net/'],
  };
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      routing: { mode: 'x' },
      channels: { telegram: { enabled: false }, teams: before },
    }),
    { mode: 0o600 },
  );
  fs.writeFileSync(path.join(dir, 'secrets', 'teams-app.secret'), 'OLD-SECRET\n');
  let snapshot = teamsHostSnapshotAt(dir);
  setTeamsHostSettingsAt(dir, {
    tokenUrl: `${STUB}/t`,
    openIdMetadataUrl: `${STUB}/m`,
    allowedServiceUrls: null,
  });
  check(
    config(dir).channels.teams.tokenUrl === `${STUB}/t` &&
      config(dir).channels.teams.allowedServiceUrls === undefined &&
      config(dir).channels.teams.appId === 'a',
    'host settings: merged in, null removes a key',
  );
  fs.writeFileSync(path.join(dir, 'secrets', 'teams-app.secret'), 'J26-SECRET\n');
  restoreTeamsHostAt(dir, snapshot);
  check(
    JSON.stringify(config(dir).channels.teams) === JSON.stringify(before),
    'host settings: a section that was there is put back exactly',
  );
  check(
    secretOf(dir) === 'OLD-SECRET\n',
    'host settings: the stored secret that was there is put back',
  );
  check(
    config(dir).routing.mode === 'x' && config(dir).channels.telegram.enabled === false,
    'host settings: the rest of the config is untouched',
  );
  check(
    (fs.statSync(path.join(dir, 'config.json')).mode & 0o777) === 0o600,
    'host settings: the config keeps its mode',
  );
  fs.rmSync(dir, { recursive: true, force: true });
  // Nothing there before: the section and the secret J26 made are removed (no loopback setting outlives the run).
  dir = fresh();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ channels: {} }));
  snapshot = teamsHostSnapshotAt(dir);
  check(
    snapshot.section === undefined && snapshot.secret === undefined,
    'host settings: an empty snapshot',
  );
  setTeamsHostSettingsAt(dir, {
    tokenUrl: null,
    openIdMetadataUrl: null,
    allowedServiceUrls: null,
  });
  check(
    config(dir).channels.teams === undefined,
    'host settings: clearing keys on an install with no Teams section creates none (it would read as on)',
  );
  setTeamsHostSettingsAt(dir, { tokenUrl: `${STUB}/t` });
  fs.writeFileSync(path.join(dir, 'secrets', 'teams-app.secret'), 'J26-SECRET\n');
  restoreTeamsHostAt(dir, snapshot);
  check(
    config(dir).channels.teams === undefined && secretOf(dir) === undefined,
    'host settings: what J26 added is removed',
  );
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(
  `${failures === 0 ? 'PASS' : 'FAIL'}: J26 self-test, ${checks - failures}/${checks} checks`,
);
process.exit(failures === 0 ? 0 : 1);
