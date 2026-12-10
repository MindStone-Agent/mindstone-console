/**
 * The channel settings the Console never saves (MindStone-Agent #415 review), for every connector: the URLs a
 * connector sends credentials to and the loopback connector's spool directory (`settingKeys`), and any setting whose
 * name ends with one of `suffixes` (where a credential is read from). The only values allowed for those are the token
 * files the Console's own cards store (`consoleTokenFiles`: OnboardingView's connector step and the Teams card).
 * The gateway refuses the same settings for every connector but Microsoft Teams, from the same list (MindStone-Agent
 * connectors/endpoints.ts CONNECTOR_HOST_ONLY_KEYS); Teams has its own, narrower check there (connectors/teams.ts),
 * and this proxy applies the list to Teams too. The proxy spec compares this list with a committed copy of the
 * gateway's (__tests__/fixtures/gateway-host-only-keys.json): a change here fails until the copy is updated, but a
 * change on the gateway side is caught only by the gateway's own copy of this list, so update both repos together.
 * The gateway refuses a value only when a write changes it; this proxy refuses any value, so the Settings page's
 * section editor sends only what the admin changed (client configPatch.ts).
 */
const HOST_ONLY_KEYS = {
  settingKeys: ['apiBaseUrl', 'baseUrl', 'openIdMetadataUrl', 'spoolDir', 'tokenUrl'],
  suffixes: ['Env', 'File'],
  consoleTokenFiles: {
    discord: { tokenFile: 'secrets/discord-bot.token' },
    slack: { appTokenFile: 'secrets/slack-app.token', tokenFile: 'secrets/slack-bot.token' },
    teams: { tokenFile: 'secrets/teams-app.secret' },
    telegram: { tokenFile: 'secrets/telegram-bot.token' },
  },
};

module.exports = { HOST_ONLY_KEYS };
