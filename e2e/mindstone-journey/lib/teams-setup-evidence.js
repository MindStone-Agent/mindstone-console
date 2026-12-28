/**
 * J26's judging (MindStone-Agent #405 part 1: Microsoft Teams set up in the Console), shared with
 * lib/teams-setup.selftest.mjs so the self-test runs the same code.
 *
 * - teamsDecision: J26 runs on the native install only. The gateway accepts a stand-in for Microsoft only on a loopback
 *   address with MINDSTONE_TEAMS_ALLOW_STUB=1 in its environment, and the stub runs on the harness host's loopback,
 *   which the stack's gateway container can't reach (the README says what a stack run would take). So natively: run
 *   (when the stub started); on the stack, or with no stub: FAIL with UAT_EXPECT_TEAMS_SETUP=1, else PENDING.
 * - savedTeamsReasons: what GET /api/mindstone/admin/config reads back after the Admin saved the card: the app and
 *   tenant ids as typed, the secret referred to as secrets/teams-app.secret, the owner allowed, on, and the secret's
 *   value nowhere in the answer.
 * - repliesReasons: the stub Bot Connector's record of the replies it accepted: one in the allowed sender's
 *   conversation, none in the other sender's.
 * - statusReasons: the connector's row in GET /api/mindstone/admin/status after the inbound messages: running, and at
 *   least the inbound, denied and rejected counts the step caused.
 * - panelReasons: the same counts as the Teams card on Settings shows them.
 */

const SECRET_REF = 'secrets/teams-app.secret';

function teamsDecision({ installMode, flagOn, stubUrl }) {
  const flag = 'UAT_EXPECT_TEAMS_SETUP';
  let why = '';
  if ((installMode || 'native') !== 'native') {
    why = `J26 runs on the native install only (the gateway takes a stand-in for Microsoft only on loopback, and the stub runs on this host's loopback, which the stack's gateway container can't reach), and this run is ${installMode}`;
  } else if (!stubUrl) {
    why = 'the stub Bot Connector (MindStone-Agent scripts/stub-teams-server.mjs) did not start';
  }
  if (!why) return { verdict: 'run', why: 'J26 runs natively against the stub Bot Connector' };
  if (flagOn) return { verdict: 'fail', why: `${why}, but ${flag}=1 requires J26` };
  return { verdict: 'pending', why: `${why}; not gated (${flag} is off)` };
}

function savedTeamsReasons({ json, appId, tenantId, owner, secret }) {
  const reasons = [];
  const teams = json && typeof json === 'object' ? json.config?.channels?.teams : undefined;
  if (!teams || typeof teams !== 'object') return ['GET admin/config has no channels.teams'];
  if (teams.appId !== appId)
    reasons.push(`appId reads back ${JSON.stringify(teams.appId)}, not the one typed`);
  if (teams.tenantId !== tenantId)
    reasons.push(`tenantId reads back ${JSON.stringify(teams.tenantId)}, not the one typed`);
  if (teams.tokenFile !== SECRET_REF)
    reasons.push(
      `the client secret is referred to as ${JSON.stringify(teams.tokenFile)}, not ${SECRET_REF}`,
    );
  if (teams.tokenEnv !== undefined)
    reasons.push('tokenEnv is still set, so a host variable would win over the stored secret');
  if (teams.enabled !== true)
    reasons.push(`enabled reads back ${JSON.stringify(teams.enabled)}, not true`);
  if (!Array.isArray(teams.allowedSenders) || !teams.allowedSenders.includes(owner))
    reasons.push('the owner is not in allowedSenders');
  if (!Array.isArray(teams.ownerSenders) || !teams.ownerSenders.includes(owner))
    reasons.push('the owner is not in ownerSenders');
  if (secret && JSON.stringify(json).includes(secret))
    reasons.push('the client secret appears in GET admin/config');
  return reasons;
}

function repliesReasons({ sent, allowedConversation, deniedConversation }) {
  if (!Array.isArray(sent)) return ['the stub answered no list of sent replies'];
  const reasons = [];
  const to = (conversation) =>
    sent.filter((entry) => entry && entry.conversationId === conversation);
  if (to(allowedConversation).length === 0)
    reasons.push(`no reply reached the allowed sender's conversation (${allowedConversation})`);
  if (to(deniedConversation).length > 0)
    reasons.push(
      `the sender who isn't allowed got ${to(deniedConversation).length} repl${to(deniedConversation).length === 1 ? 'y' : 'ies'}`,
    );
  return reasons;
}

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function statusReasons({ row, inbound, denied, rejected }) {
  if (!row || typeof row !== 'object')
    return ['GET admin/status has no teams row in system.connectors'];
  const runtime = row.runtime ?? {};
  const reasons = [];
  if (row.enabled !== true) reasons.push('the teams row says it is not enabled');
  if (runtime.state !== 'running')
    reasons.push(
      `the connector is ${JSON.stringify(runtime.state)}, not running${runtime.lastError ? ` (last error: ${String(runtime.lastError).slice(0, 200)})` : ''}`,
    );
  if (num(runtime.inboundCount) < inbound)
    reasons.push(`inboundCount is ${num(runtime.inboundCount)}, expected at least ${inbound}`);
  if (num(runtime.deniedCount) < denied)
    reasons.push(`deniedCount is ${num(runtime.deniedCount)}, expected at least ${denied}`);
  if (num(runtime.rejectedCount) < rejected)
    reasons.push(`rejectedCount is ${num(runtime.rejectedCount)}, expected at least ${rejected}`);
  return reasons;
}

function panelReasons({ shown, row }) {
  const runtime = row?.runtime ?? {};
  const reasons = [];
  for (const [label, field] of [
    ['inbound', 'inboundCount'],
    ['denied', 'deniedCount'],
    ['rejected', 'rejectedCount'],
  ]) {
    const text = String(shown?.[label] ?? '').trim();
    const first = /^\d+/.exec(text);
    if (!first) reasons.push(`the card shows no ${label} count (${JSON.stringify(text)})`);
    else if (Number(first[0]) !== num(runtime[field]))
      reasons.push(`the card shows ${label} ${first[0]}, the gateway ${num(runtime[field])}`);
  }
  return reasons;
}

/**
 * The gateway host's Teams settings in a native install's data dir (#150 review L4; MindStone-Agent #415 review): J26
 * writes the stub's URLs there, since the admin API refuses them, and puts the section and the stored secret back
 * exactly at the end. teamsHostSnapshotAt keeps the raw `channels.teams` section and the secret's bytes (undefined
 * for either that isn't there); setTeamsHostSettingsAt merges settings in (null removes a key);
 * restoreTeamsHostAt writes the snapshot back, removing what wasn't there. The rest of config.json is left as it is.
 */
const fs = require('node:fs');
const pathModule = require('node:path');

function readHostConfig(dataDir) {
  return JSON.parse(fs.readFileSync(pathModule.join(dataDir, 'config.json'), 'utf8'));
}

function writeHostConfig(dataDir, config) {
  const file = pathModule.join(dataDir, 'config.json');
  const mode = fs.statSync(file).mode & 0o777;
  const temp = `${file}.j26-${process.pid}`;
  fs.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode });
  fs.renameSync(temp, file);
}

function teamsHostSnapshotAt(dataDir) {
  const secretPath = pathModule.join(dataDir, SECRET_REF);
  return {
    section: readHostConfig(dataDir).channels?.teams,
    secret: fs.existsSync(secretPath) ? fs.readFileSync(secretPath, 'utf8') : undefined,
  };
}

function setTeamsHostSettingsAt(dataDir, settings) {
  const config = readHostConfig(dataDir);
  const channels = { ...(config.channels ?? {}) };
  const existed = channels.teams !== undefined;
  const teams = { ...(channels.teams ?? {}) };
  for (const [key, value] of Object.entries(settings)) {
    if (value === null) delete teams[key];
    else teams[key] = value;
  }
  // Clearing keys on an install with no Teams section must not create one: a section with no `enabled` is on.
  if (!existed && Object.keys(teams).length === 0) return;
  channels.teams = teams;
  writeHostConfig(dataDir, { ...config, channels });
}

function restoreTeamsHostAt(dataDir, snapshot) {
  const config = readHostConfig(dataDir);
  const channels = { ...(config.channels ?? {}) };
  if (snapshot.section === undefined) delete channels.teams;
  else channels.teams = snapshot.section;
  writeHostConfig(dataDir, { ...config, channels });
  const secretPath = pathModule.join(dataDir, SECRET_REF);
  if (snapshot.secret === undefined) fs.rmSync(secretPath, { force: true });
  else fs.writeFileSync(secretPath, snapshot.secret, { mode: 0o600 });
}

module.exports = {
  SECRET_REF,
  teamsHostSnapshotAt,
  setTeamsHostSettingsAt,
  restoreTeamsHostAt,
  teamsDecision,
  savedTeamsReasons,
  repliesReasons,
  statusReasons,
  panelReasons,
};
