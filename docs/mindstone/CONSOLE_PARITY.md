# Console parity: what the Console can and can't change

The design rule is that a person doesn't need the terminal for any configuration, and the Console is the way. The exceptions are host-only settings, and the Console shows the reason for each one. This page lists every setting or action the `mindstone` command line can change, and where the Console stands on each. It was taken at MindStone-Agent 0.3.20-beta and Console 0.2.15-beta, and it is updated when a row changes.

## Path key

- `cli/` is `packages/mindstone-cli/src/` and `wiz` is `packages/mindstone-core/src/wizard/config.ts`, both at `v0.3.20-beta`.
- `gw` is `packages/mindstone-gateway/src/index.ts` and `adm` is `packages/mindstone-gateway/src/admin-api.ts`, at `v0.3.20-beta`.
- `C:` is the Console's `client/src/components/MindStone/` and `px` is the Console's `api/server/routes/mindstone.js`, at `386ee800`.
- The proxy's allowlist is `px:77-214`. The gateway's editable sections are at `adm:422`, the free settings (`SAFE_SETTINGS`) start at `adm:519`, and the host-only list (`HOST_ONLY_CONFIG_PATH`) is at `gw:9063`.
- Cards are written `#N` for this repository and `MindStone-Agent/MindStone-Agent#N` for the gateway repository.

Status values: **Covered**, **Card #N** (with whether its Done-when covers the item), **Nothing**, and **Host-only by design**. "Raw JSON only" means the Settings page's section editor (`C:SettingsView.tsx:486-542`), which this page counts as not covered.

## Config sections (`mindstone config --section ...`)

| # | Item | CLI command or flag | What it changes | Console today | Status | Notes |
|---|---|---|---|---|---|---|
| 1 | Users' agents on/off | `config --section multiUser --users-agents on\|off [--yes] [--dry-run]` (`cli/index.ts:1628`, `:1646`) | `multiUser.enabled`, runs the migration, needs a restart | none. The proxy has no `users-agents` rule. The gateway route exists: `GET/PUT /admin/users-agents` (`gw:5927`, `users-agents-api.ts:41`) | **Card #387**, Done-when covers it | Generic writes refuse it on purpose (`gw:9066`), so the dedicated route is the only path. |
| 2 | Agents per person | `config --section multiUser --max-agents-per-user N` (`cli/index.ts:1647`) | `multiUser.maxAgentsPerUser` (1 to 1000) | none (same route as row 1) | **Card #387**, Done-when covers it | |
| 3 | Workspace root | `config --section workspace` (`wiz:423`) | `workspace.root` | refused | **Host-only by design** | A folder on the gateway host (`gw:9070`). |
| 4 | Gateway host and port | `config --section gateway`, custom host and port (`wiz:512-516`) | `gateway.host`, `gateway.port` (restart) | raw JSON only today (`gw:8602`) | **Host-only by design** | A wrong value cuts the Console off from its own gateway. It is shown read-only under #395. |
| 5 | Gateway auth mode and its variable | `config --section gateway`, auth (`wiz:518-543`) | `gateway.auth.mode/tokenEnv/passwordEnv` | refused | **Host-only by design** | `gw:9064` (`gateway.(auth\|admin\|consoleIdentity)`). Gateway auth and the admin credential are set on the gateway host. |
| 6 | OpenAI-compatible HTTP surfaces | `config --section gateway` (`wiz:545-552`) | `gateway.http.chatCompletions.enabled`, `responses.enabled` | raw JSON only; shown read-only in `C:SystemStatus.tsx:420` | **Card #51**, covers it | Free settings. Turning chat completions off cuts off the Console's own chat, so the control needs a warning. |
| 7 | Answer mode | `config --section routing` (`wiz:1276`) | `routing.mode` (pi-session, placeholder, mock, pi) | setup writes `pi-session` only (`C:OnboardingView.tsx:596`); other modes raw JSON only | **Card #51**, covers it (enum) | Also #43 item L1 (a Change overwrites a CLI-set mode). Mock and raw pi are test modes. |
| 8 | Default model | `config --section routing` via `choosePiModel` (`wiz:903`) | `routing.defaultModel` | Models page, default model (`C:ModelsView.tsx:405-433`); `px:80`; `gw:8602` | **Covered** | |
| 9 | Hosted provider API key (pasted) | routing wizard, `maybeSetupProviderAuth` (`wiz:625`, `cli/provider-auth.ts`) | key in `pi-agent/auth.json` | Providers page, Hosted providers (`C:HostedProviderKeys.tsx:88-142`); `px:81`, `px:90-92`; `gw:7453` | **Covered** | |
| 10 | Provider key as an environment variable name | routing wizard, "API key environment variable" (`wiz:671`) | an `auth.json` or `models.json` entry that reads a variable | stored secrets only | **Host-only by design** | The gateway's environment belongs to the host, and variable key sources are refused unless the host allows them (`provider-key-sources.ts:5`). The proxy refuses other sources too (`px:695-700`). The Console's secret store is the alternative. |
| 11 | Local model server (Ollama, LM Studio, OpenAI-compatible) | routing wizard, `setupLocalModelProvider` (`wiz:787`) | `pi-agent/models.json` provider | setup's provider step and its Change link (`C:OnboardingView.tsx:547`); `px:84`; `gw:8125` | **Covered** | |
| 12 | Ollama Cloud | routing wizard, `setupOllamaCloudProvider` (`wiz:823`) | `models.json` provider | same as row 11 (preset `ollama-cloud`) | **Covered** | |
| 13 | A model by id (not in the list) | routing wizard, "Model id" (`wiz:1048`) | `routing.defaultModel` set to a typed id | setup offers a manual model when the probe fails; no add-by-id for hosted providers | **Card MindStone-Agent/MindStone-Agent#500**, Done-when covers it | |
| 14 | Default agent id | routing advanced (`wiz:1337`), identity section (`wiz:1642`) | `routing.defaultAgentId` | raw JSON only (free setting) | **Card #51**, covers it (a picker for known ids) | The Agents page is the natural home ("Make default"). |
| 15 | Mock label and reply prefix | routing advanced (`wiz:1343-1357`) | `routing.defaultModel`, `routing.mock.responsePrefix` | raw JSON only | **Card #51**; its Done-when doesn't require it (text) | Test mode only. Lowest priority. |
| 16 | Isolated Pi runtime path | routing advanced (`wiz:1360`) | `routing.pi.agentDir` | refused | **Host-only by design** | A folder on the gateway host (`gw:9068`). |
| 17 | Session reload cap | routing advanced, Pi safety (`wiz:1100`) | `routing.pi.resumeCap.maxEntries` | Models page, Advanced (`C:ModelsView.tsx:711-735`) | **Covered** | |
| 18 | Other Pi safety settings | routing advanced, `configurePiSessionSafety` (`wiz:1058-1140`) | `resumeCap.enabled`, `resumeCap.dropErrorTurns`, `compaction.reserveTokensFloor`, `compaction.safeguardFallback` | raw JSON only; shown read-only (`C:SystemStatus.tsx:475`) | **Card #51**, covers it | Advanced settings. |
| 19 | Context management | `config --section context` (`wiz:1376`) | `contextManagement.*` | Models page, conversation length (`C:ModelsView.tsx:617-704`) | **Covered** | |
| 20 | Automatic recall | `config --section memory` (`wiz:1611`) | `memory.autoRecall` | setup's memory step, through Your setup or the Memory page Change (`C:OnboardingView.tsx:1345`, `:714`) | **Covered** | #43 item L2: turning recall off needs a passing embed check. |
| 21 | Vector store | `config --section memory` (`wiz:1615`) | `memory.vectorStore` | fixed to `sqlite-vec` by setup (`C:OnboardingView.tsx:714`); others raw JSON only | **Card MindStone-Agent/MindStone-Agent#813** | Only `sqlite-vec` has a backend at the tag. The card removes the choices that have no backend from the command line, so the Console doesn't need to offer them. |
| 22 | Embedding provider | `config --section memory`, `chooseEmbeddingProvider` (`wiz:1471`) | `memory.embeddingProvider` | setup's memory step with a live check (`C:OnboardingView.tsx:638`, `:714`); `px:145-146`; `gw:8392`, `gw:8438` | **Covered** | |
| 23 | Background decision model | `config --section memory`, `chooseDecisionModel` (`wiz:1544`) | `routing.backgroundDecisionModel` (and an Ollama provider, `wiz:1578`) | Models page, background models (`C:ModelsView.tsx:535-597`) | **Covered** | |
| 24 | Implicit learning opt-in | `config --section memory` (`wiz:1631`) | `memory.implicitLearning.enabled` | the Memory page switch writes only `memory.learning.enabled` (`C:MemoryLearning.tsx:260`) | **Card #141**, Done-when covers it | |
| 25 | Agent identity and user file paths | `config --section identity` (`wiz:1644-1653`) | `agents.<id>.identityPath/userPath` | refused | **Host-only by design** | Files on the gateway host (`gw:9071`). |
| 26 | Channels | `config --section channels` (`wiz:1669`) | nothing (diagnostic only) | the Console is ahead: connector step, Teams card (`C:OnboardingView.tsx:764`, `C:TeamsConnector.tsx`) | **Covered** | |

## Setup (`mindstone onboard`) and identity

| # | Item | CLI command or flag | What it changes | Console today | Status | Notes |
|---|---|---|---|---|---|---|
| 27 | Base profile | `onboard`, `chooseOnboardingProfile` (`wiz:1820`) | `onboarding.profile`, `agents.<id>.profileId` | setup's persona step (`C:OnboardingView.tsx:616-624`) | **Covered** | A custom profile (name and description, `wiz:1854-1866`) is raw JSON only. |
| 28 | Collaboration preferences | `onboard`, `chooseOnboardingPreferences` (`wiz:1909-2060`) | `onboarding.preferences.*` (detail, recommendation style, work style, approval mode, memory style, notes, sensitive context), rendered into the scaffold | not asked by setup; raw JSON only (`onboarding` section) | **Card #391**. #51 covers the enum fields only; MindStone-Agent/MindStone-Agent#102 names them but its Done-when doesn't cover them | Changing the config later doesn't re-render USER.md, so the setup questions matter more than a Settings control. |
| 29 | Project context | `onboard` (`wiz:2023`) | `onboarding.preferences.projectContext` | the gateway takes it (`gw:8298`), but setup sends only `purpose` and `userContext` (`C:OnboardingView.tsx:803-806`) | **Card #391** | |
| 30 | Naming approach and candidate name | `onboard`, `chooseOnboardingIdentity` (`wiz:2086-2150`) | `onboarding.identity.*` | setup always writes `mode: "defer"` (`gw:8328`) | **Card #391**. #51 covers the mode only | |
| 31 | Identity scaffold (IDENTITY.md, USER.md) | `onboard`, `createOnboardingIdentityFiles` (`wiz:2322`) | writes both files | Finish setup (`C:OnboardingView.tsx:810`); `px:144`; `gw:8291` | **Covered** | USER.md is editable on Settings (`C:AboutYou.tsx:89`, `px:166-167`). |
| 32 | Agent's name, and identity text built from setup answers | `identity activate [--agent] [--dry-run] [--force] [--yes]` (`cli/index.ts:1713-1797`); offered in `onboard` (`wiz:2409`) | rewrites IDENTITY.md from the seed, with a backup | the name only: the Agents page Edit sends `name` (`C:agents/types.ts:156`; `px:163`; `gw:5930`), which rewrites IDENTITY.md's title, with the name-change approval | **Covered** for the name. **Card #391** builds the identity text from the setup answers | MindStone-Agent/MindStone-Agent#185 covers the name, which the rename now delivers. |
| 33 | Risk notice and setup depth | `onboard` (`wiz:2481`, `wiz:2520`) | no stored state | n/a | not counted | |

## Other commands

| # | Item | CLI command or flag | What it changes | Console today | Status | Notes |
|---|---|---|---|---|---|---|
| 34 | Subscription sign-in (ChatGPT Plus/Pro) | `auth login openai-codex [--dry-run]` (`cli/index.ts:1799-1839`, `cli/pi-login.ts`) | OAuth credential in `auth.json` | shown only, "managed on the gateway host" (`C:HostedProviderKeys.tsx` header) | **Card MindStone-Agent/MindStone-Agent#499**, Done-when covers it | On Docker an Admin has to run a command inside the container today. The card includes the Console side. |
| 35 | Gateway run / start | `gateway run`, `gateway start` (`cli/index.ts:1088`, `:1099`) | starts a process | n/a | **Host-only by design** | The admin API lives in the gateway (#6, "Keep host-side"). |
| 36 | Gateway stop | `gateway stop [--force]` (`cli/index.ts:1106`) | stops the process | n/a | **Host-only by design** | Only the host can bring it back (#6). |
| 37 | Gateway restart | `gateway restart` (`cli/index.ts:1113`) | restarts | Restart (`C:RestartGateway.tsx:58`); `px:102`; `gw:6679` | **Covered** | Works when a supervisor is declared; otherwise the page shows the host command. |
| 38 | launchd service | `gateway install/uninstall [--dry-run]` (`cli/index.ts:1133`, `:1155`) | `~/Library/LaunchAgents` plist | n/a | **Host-only by design** | #6. |
| 39 | Gateway logs, status | `gateway logs [--lines]`, `gateway status` (`cli/index.ts:1121`, `:1056`) | read-only | Diagnostics (`C:DiagnosticsView.tsx:67`; `px:122`; `gw:6205`); restart status | **Covered** | |
| 40 | Persona list and status | `persona list/status` (`cli/index.ts:1860`, `:1879`) | read-only | Personas page (`px:156`; `gw:6342`) | **Covered** | |
| 41 | Activate / deactivate a persona | `persona activate <id>` / `deactivate` (`cli/index.ts:1904`, `:1927`) | `personas.active` and a `persona_activated` transcript event | Make active and clear (`C:PersonasView.tsx:73`, `:221`); `px:80`; `gw:8602` | **Covered** | The Console path writes the admin audit but no `persona_activated` transcript event, since the gateway has no such event. A small detail with no card. |
| 42 | Skills list, status, load, files | `skill list/status/load/files` (`cli/index.ts:1214`, `:1340`, `:1389`, `:1288`) | read-only | Skills page, including the file manifest with sha256 (`C:SkillsView.tsx:69-79`); `px:128-129`; `gw:6257` | **Covered** | |
| 43 | Draft a skill (built-in, fields, or folder) | `skill build [--from-builtin] [--from-dir] [--id/--label/--description/--goal/--when/--output/--safety] [--force]` (`cli/index.ts:1239`) | a draft | draft form (`C:SkillsView.tsx:322`), folder or zip upload (`C:SkillUpload.tsx:172`); `px:130`; `gw:6720` | **Covered** | |
| 44 | Install / uninstall a skill | `skill install <id> [--force]`, `skill uninstall <id>` (`cli/index.ts:1304`, `:1323`) | installed skills and audit | Install, Uninstall (`C:SkillsView.tsx:376`, `:487`); `px:134-135`; `gw:6829`, `gw:6972` | **Covered** | The Console also has Enable and Disable, which the CLI lacks. |
| 45 | KB list and status | `kb list`, `kb status [id]` (`cli/index.ts:1488`, `:1560`) | read-only | Knowledge base page and persona KBs (`px:177-199`; `gw:6403`) | **Covered** | |
| 46 | Ingest a persona's private KB | `kb ingest --persona <p> <kb>` (`cli/index.ts:1508`) | KB index | Ingest (`C:PrivateKnowledgebases.tsx:158`); `px:194`; `gw:7217` | **Covered** | `--embed-timeout` has no Console equivalent; the gateway uses its own limits. Not counted. |
| 47 | Ingest a shared KB | `kb ingest <kb>` (`cli/index.ts:1508`) | KB index | the Knowledge base page indexes its own uploads; a host-made KB within its folder is re-indexed by the gateway; Try again after a give-up (`C:KbReembedNote.tsx:65`; `px:208`; `gw:7193`) | **Covered**, except a KB that reads outside its folder, which is **Host-only by design** | A shared KB set up on the host to read folders or URLs is indexed on the host (`gw:10275-10277`). |
| 48 | Search a KB | `kb search <kb> "<q>" [--limit]` (`cli/index.ts:1541`) | read-only | none | **Card #392** | |
| 49 | Packs list, inspect, status, verify | `packs list/inspect/status/verify` (`cli/packs-command.ts:134`, `:171`, `:278`, `:252`) | read-only (verify reports drift) | none; no gateway route | **Card #389** | Only a row on the #6 checklist before, which has no Done-when. |
| 50 | Install / remove a pack | `packs install <path.mspack> [--sig] [--yes] [--force]`, `packs remove <id> [--purge] [--force]` (`cli/packs-command.ts:200`, `:243`) | pack files, receipts, a transcript event | none; no gateway route | **Card #396** | Install of a signed pack from a trusted publisher, and remove. |
| 51 | Pack trust and overrides | `packs trust-add <publisher> <key> [--key-id]` (`:341`); install `--unsigned`, `--accept-unreviewed`, `--accept-revoked` (`:229-231`) | trust store; installs outside the trust rules | none | **Host-only by design** | Each one widens what can be installed. #396 records this in the packs docs. |
| 52 | Pack build and keygen | `packs build`, `packs keygen [--out]` (`:298`, `:318`) | archives, private signing keys | n/a | **Host-only by design** | Author tooling that holds private keys (#6; `cli/packs-command.ts:320-322` keeps the private key off stdout). |
| 53 | Approvals | `approvals list/show/approve [--yes] [--force]/reject [--note]` (`cli/index.ts:2074-2248`) | decisions, writes, queued sends | Approvals page (`C:ApprovalsView.tsx:576`, `:633`, `:662`); `px:123-125`; `gw:6223`, `gw:7356` | **Covered** | The Console is ahead: agent rename approvals are Console-only. |
| 54 | Calendar agenda | `calendar upcoming [--days] [--summarize]` (`cli/index.ts:2259`) | read-only (`--summarize` runs a model turn) | none; the connector's pull is CLI-only | **Card #393** | Calendar credential setup is host-only (MindStone-Agent/MindStone-Agent#489). |
| 55 | Memory status | `memory status` (`cli/index.ts:284`) | read-only | Memory page (`C:MemoryView.tsx:158`) | **Covered** | |
| 56 | Re-embed memory | `memory backfill --embed [--force]` (`cli/index.ts:288-339`) | vectors for un-embedded (or all) chunks | none; only `memory/check` and `memory/pull` | **Card #388**, which includes #43's re-embed button and item 6 of MindStone-Agent/MindStone-Agent#155 | `--force` (re-embed everything) is part of #388. |
| 57 | Re-index, clean up, compact | `memory backfill [--maintain] [--dedupe-text]`, `memory rebuild [--embed]`, `memory maintain [--dry-run] [--dedupe-text] [--no-stale] [--no-optimize] [--no-vacuum]` (`cli/index.ts:288`, `:340`, `:368`) | the memory index: re-index, stale and duplicate removal, optimize, vacuum | none | **Card #388** | Maintenance removes rows, so the card gives it a preview. |
| 58 | Status, doctor, channels | `status`, `doctor`, `channels` (`cli/index.ts:799`, `:2397`, `:770`) | read-only | System status (`C:SystemStatus.tsx`), Diagnostics doctor (`C:DiagnosticsView.tsx:56`; `px:114`; `gw:6138`) | **Covered** | The catalog of surfaces not yet configured isn't shown; not counted. |
| 59 | Chat | `chat [--once] [--agent] [--session] [--model]`, `tui` (`cli/index.ts:708`, `cli/tui.ts`) | turns | Console chat | **Covered** | TUI `/agent`, `/model` and `/session` switch only that TUI session and write no config (`cli/tui.ts:370-391`). |
| 60 | TUI diagnostic panels | `/events`, `/runs`, `/handoff`, `/context`, `/transcript` (`cli/tui.ts:1067-1120`) | read-only | chat history and the usage meter; runner events, runs and the handoff file aren't shown | **Card #394** | Lowest priority. |
| 61 | Reset | `reset [--dry-run] [--keep-pi-auth] [--confirm "RESET MINDSTONE"]` (`cli/index.ts:623-706`) | deletes the runtime folder | n/a | **Host-only by design** | Deletes the config, admin permission and auth the gateway runs from (#6: "Keep it CLI-only"); a typed phrase is required (`cli/index.ts:681`). |

## Installer options a running install could change later

| # | Item | Installer option | What it changes | Console today | Status | Notes |
|---|---|---|---|---|---|---|
| 62 | Console and gateway ports | `--console-port`, `--gateway-port` (`install-stack.sh:839-840`; `install-stack.ps1:42-43`) | host port bindings in `.env` | none | **Card #395** | A port is a binding on the host. The card shows the value and the command, with the reason in the docs. |
| 63 | Ollama in the stack, Ollama address | `--with-ollama`, `--without-ollama`, `--ollama-url` (`install-stack.sh:841-843`) | an Ollama container; `OLLAMA_BASE_URL` | the chat provider's address is changeable (row 11); memory embeddings take `OLLAMA_BASE_URL` first, so the Console's address loses (`core memory/embedding.ts:101-109`) | **Card #390** (the address embeddings use) and **Card #395** (the container) | |
| 64 | Host updater on/off | `--with-updater`, `--without-updater` (`install-stack.sh:844-845`) | a launchd or systemd agent on the host | the Updates card shows the installer command when no updater runs (`C:UpdatesCard.tsx` header) | **Card #395** | MindStone-Agent/MindStone-Agent#453 makes the updater the default; MindStone-Agent/MindStone-Agent#357 covers Windows. |
| 65 | Release to run | `--ref`, `--console-ref` (`install-stack.sh:832-833`) | the installed versions | Update to (`C:UpdatesCard.tsx:373`; `px:108`; `gw:6561`) | **Covered** (with the updater) | |
| 66 | First Admin account | `--admin-email`, `--admin-name` (`install-stack.sh:837-838`) | a Console account | Users page create and edit (`C:UsersView.tsx:426`, `:448`; `api/server/routes/mindstoneUsers.js`) | **Covered** | |
| 67 | Uninstall | `--uninstall` (`install-stack.sh:846`) | removes the containers | n/a | **Card #395** | Uninstall removes the containers the Console runs in. |

`install.sh` (native) options (`--dir`, `--repo`, `--branch`, `--no-link`, `--no-update`, `--onboard`) only shape the first install; `--onboard` runs `mindstone onboard` (rows 27 to 33).

## Host-only settings, with the reason

| Setting or action | Reason | Where |
|---|---|---|
| `gateway.auth.*`, `gateway.admin.*`, `gateway.consoleIdentity` | A change could open the gateway or lock everyone out. The Console's own key is the gateway's proof of who signs. | `gw:9064`; the gateway API reference ("Admin API", "consoleIdentity"); `SIGNED_IDENTITY.md:25` |
| Gateway host and port | A wrong value cuts the Console off from its own gateway. Shown read-only under #395. | `adm:422`; row 4 |
| `multiUser.*` through the generic config write | It is switched only through its own route, with its checks and migration (#387 adds that route to the Console). | `gw:9065-9066`; `wiz:78-80`; the API reference ("/admin/users-agents") |
| File and folder settings: `workspace.root`, `agents.*.identityPath/userPath`, `routing.pi.agentDir` and `additional*Paths`, `routing.mock.captureFile`, `memory.files.*` dirs, `*.dir`, `channels.loopback.spoolDir`, and any setting named like a path | A value that names a host file or folder reaches outside the Console's own area. | `gw:9055-9075`, `gw:9114`; the API reference ("Admin API" rules) |
| Provider key as a variable name or command | The host has to allow these key sources in its own environment. | `provider-key-sources.ts:1-28`; `px:695-700` |
| Connector API addresses, `...Env` and `...File` settings | They are set on the gateway host. | `connectors/endpoints.ts:92`; `CONNECTORS.md:13` |
| Gateway start, run, stop, and the launchd service | The admin API lives in the gateway. Once it is stopped, only the host can start it again. | #6, "Keep host-side" list |
| `mindstone reset` | It deletes the config, the admin permission and the auth the gateway runs from. | #6; `cli/index.ts:623-706` |
| `packs build`, `packs keygen` | Author tooling with private signing keys. | #6; `cli/packs-command.ts:320-322` |
| Pack trust, and installing an unsigned, unreviewed or revoked pack | Each one widens what can be installed. | row 51 |
| Ingest of a shared KB that reads outside its folder | Its sources are host folders or URLs set up on the host. | `gw:10275-10277` |

## Order of the open cards

1. #387: the Users' agents switch and cap in Settings (rows 1 and 2).
2. #268: owner pages for a User agent's plan, working note and memory.
3. #275: the rest of those owner pages, after #268.
4. MindStone-Agent/MindStone-Agent#499: subscription sign-in (row 34). It is the only path to a ChatGPT plan model, and on Docker it needs a command inside the container today.
5. #391: setup asks what `mindstone onboard` asks, and builds the identity text from the answers (rows 28 to 30 and 32). Every fresh install runs setup.
6. #390: the Ollama address memory embeddings use (row 63).
7. #388: memory index upkeep, with #43's re-embed button folded in (rows 56 and 57).
8. #141: learning on its own, one control (row 24).
9. #51: the raw-JSON settings. Its Done-when now includes routing mode, the other Pi safety settings, the HTTP surface switches and the default agent (rows 6, 7, 14 and 18).
10. #395: installer-only settings, shown with their commands and reasons, and the gateway host and port shown read-only (rows 4, 62 to 64 and 67).
11. #389: packs, see and check (row 49).
12. #396: packs, install and remove (row 50). It installs code, so it has the most design to do.
13. #392, #393 and #394: the read-only gaps: KB search, the calendar agenda and conversation diagnostics (rows 48, 54 and 60).
