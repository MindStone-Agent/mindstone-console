const path = require('path');
const mongoose = require('mongoose');
const { User } = require('@librechat/data-schemas').createModels(mongoose);
const { ViolationTypes } = require('librechat-data-provider');
const { isEnabled } = require('@librechat/api');
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { askQuestion, silentExit } = require('./helpers');
const banViolation = require('~/cache/banViolation');
const {
  revokeTeamsLink,
  teamsGatewayConfigured,
} = require('~/server/services/MindStone/teamsLinks');
const { pushTeamsAdmins } = require('~/server/services/MindStone/teamsAdmins');
const connect = require('./connect');

(async () => {
  await connect();

  console.purple('---------------------');
  console.purple('Ban a user account!');
  console.purple('---------------------');

  let email = '';
  let duration = '';

  // The email and duration are the arguments that aren't flags (--no-gateway, MindStone-Agent #786).
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  if (args.length >= 2) {
    // Check if there are enough command-line arguments.
    email = args[0];
    duration = parseInt(args[1]); // Parse the duration as an integer.
  } else {
    console.orange('Usage: npm run ban-user <email> <duration> [--no-gateway]');
    console.orange('Note: if you do not pass in the arguments, you will be prompted for them.');
    console.orange(
      'Note: without BAN_VIOLATIONS=true no ban is recorded and an Admin stays an Admin in the Console. Its Teams link is still removed and the Teams Admin list sent, so it can no longer decide approvals in Teams.',
    );
    console.purple('--------------------------');
  }

  if (!email) {
    email = await askQuestion('Email:');
  }

  if (!duration) {
    const durationInMinutes = await askQuestion('Duration (in minutes):');
    duration = parseInt(durationInMinutes) * 60000;
  }

  if (isNaN(duration) || duration <= 0) {
    console.red('Error: Invalid duration!');
    silentExit(1);
  }

  if (!email.includes('@')) {
    console.red('Error: Invalid email address!');
    silentExit(1);
  }

  const user = await User.findOne({ email }).lean();
  if (!user) {
    console.red('Error: No user with that email was found!');
    silentExit(1);
  } else {
    console.purple(`Found user: ${user.email}`);
  }

  const req = {};
  const res = {
    clearCookie: () => {},
    status: function () {
      return this;
    },
    json: function () {
      return this;
    },
  };

  const errorMessage = {
    type: ViolationTypes.CONCURRENT,
    // One threshold's worth of violations at the configured BAN_INTERVAL (banViolation's own value), so the ban
    // is decided whatever the interval is.
    violation_count: banViolation.banInterval,
    // The ban store's keys are strings: the account's id as a string, as every ban check reads it.
    user_id: user._id.toString(),
    prev_count: 0,
    duration: duration,
  };

  const ban = await banViolation(req, res, errorMessage);
  const banWritten = ban === 'written';
  const bansOn = isEnabled(process.env.BAN_VIOLATIONS);
  // banViolation records nothing without BAN_VIOLATIONS (api/cache/banViolation.js). The Teams link and the
  // Admin list below still go, which is right: the person meant to be banned loses Teams approvals either way.
  if (!bansOn) {
    console.yellow(
      'BAN_VIOLATIONS is not true, so no ban was recorded and the account keeps its Console access. The script still goes on to remove its Teams link.',
    );
  }
  if (ban === 'failed') {
    console.red(
      "The ban couldn't be recorded: the ban store couldn't be written, so the account isn't banned and keeps its Console access. The script still goes on to remove its Teams link. Run this again once the ban store can be written.",
    );
  } else if (bansOn && !banWritten) {
    // Bans are on, but banViolation decided no ban (it answered neither 'written' nor 'failed').
    console.red(
      "The ban wasn't recorded: no ban was decided for this account, so it isn't banned and keeps its Console access. The script still goes on to remove its Teams link.",
    );
  }
  // Said only when a ban was written.
  const lead = banWritten ? 'The account is banned, but' : 'No ban was recorded, and';

  // MindStone-Agent #786: a banned account's Teams link goes too, as the account itself, so a banned Admin
  // can't decide approvals in Teams. A written ban stands either way; the script ends non-zero when the link's
  // removal isn't confirmed. Without the gateway's settings here it ends non-zero too, unless
  // --no-gateway says this Console has no gateway (and so no Teams links).
  const uid = user._id.toString();
  if (!teamsGatewayConfigured()) {
    if (!process.argv.includes('--no-gateway')) {
      console.red(
        `${lead} MINDSTONE_GATEWAY_URL, MINDSTONE_GATEWAY_TOKEN or MINDSTONE_ADMIN_TOKEN isn't set here, so its Teams link can't be removed. Run this where the Console's gateway settings are set, or remove the link as an Admin (DELETE /admin/teams/links/${uid} on the gateway). Pass --no-gateway when this Console has no gateway.`,
      );
      silentExit(1);
      return;
    }
  } else {
    const revoked = await revokeTeamsLink({ targetId: uid, targetRole: user.role });
    // The Teams Admin list leaves out a banned account: pushed once, whatever the revoke answered.
    if ((await pushTeamsAdmins({ requireLeader: false })) === 'failed') {
      console.yellow(
        "The Teams Admin list couldn't be sent to the gateway now. The running Console sends it again within a minute.",
      );
    }
    if (!revoked) {
      console.red(
        `${lead} its Teams link couldn't be removed on the gateway. Run this again, or remove it as an Admin: DELETE /admin/teams/links/${uid}.`,
      );
      silentExit(1);
      return;
    }
  }

  // One line that says what was done, whatever happened before it.
  const linkDone = teamsGatewayConfigured()
    ? 'the gateway confirmed its Teams link is removed.'
    : 'no Teams link was removed (--no-gateway).';
  // The duration is in milliseconds on the command line and in minutes at the prompt.
  const mins = Number((duration / 60000).toFixed(2));
  const length = duration < 60000 ? `${duration} ms` : `${mins} minute${mins === 1 ? '' : 's'}`;
  if (banWritten) {
    console.green(`The account is banned for ${length}, and ${linkDone}`);
  } else if (!bansOn) {
    console.yellow(
      `No ban was recorded: bans are off (BAN_VIOLATIONS), so the account keeps its Console access; ${linkDone}`,
    );
  } else {
    console.red(`No ban was recorded, so the account keeps its Console access; ${linkDone}`);
  }

  // With bans on, a ban that wasn't written (for any reason) ends the script non-zero, after the Teams link went.
  silentExit(bansOn && !banWritten ? 1 : 0);
})();

process.on('uncaughtException', (err) => {
  if (!err.message.includes('fetch failed')) {
    console.error('There was an uncaught error:');
    console.error(err);
  }

  if (err.message.includes('fetch failed')) {
    return;
  } else {
    process.exit(1);
  }
});
