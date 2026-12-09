# Changelog

Everything that ships to `main` is recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Dates are UTC.

The MindStone Console has its own version line, in the root `package.json`'s `version`. The LibreChat release it is based on is in `librechatVersion`, and both show in Settings > About. Every pull request to `main` adds its entry under **Unreleased**. A release moves those entries into a versioned section, tags `main` and publishes a GitHub release. Each release names the MindStone-Agent version it was tested with.

## [Unreleased]

### Added
- **MindStone > Users** (#160): an Admin makes and manages every account from the Console. The page and its API need the Admin role, not only the Users capabilities, so a role granted those can't make anyone an Admin or reset an Admin's password. Add a person as an Admin or a User, with a temporary password shown once (with a copy button) or a password you type. Either way the password must be changed at the first sign-in, so no Admin keeps a way into the account: until then the person sees only **Choose your password**, and the server refuses everything else. A typed password is audited as set by an Admin. Edit a name, email, username or role; **Reset password** gives a new temporary one and signs the person out everywhere (an account that signs in with single sign-on is refused: its password stays with that provider, and the page shows the provider); **Disable** signs them out everywhere at once, and sign-in then says "This account is disabled. Ask your Admin to enable it." (their open session ends on its next request; single sign-on, agent API keys, remote-agent tokens and agent-management machine clients refuse too, and its shared links stop working; and their scheduled chats don't run until the account is enabled, without being switched off); **Enable** lets them back. **Delete** needs the account's email typed out and removes everything the account owns, with the same cleanup as a person deleting their own account. An Admin can't disable, delete or demote their own account, and the last active Admin can't be disabled, deleted or made a User. Every change is written to the audit log with who made it, never a password, and listed on the page under **Account changes**. Accounts made with `npm run create-user` are recorded there too. The page lists each account's role (a custom role made under Roles is shown and kept; the page sets Admin or User), status, when it was created and when it last signed in, with search. Changes that could leave no enabled Admin run one at a time, so two Admins disabling each other at once can't. The roles page (Admin > Roles) now refuses Admin membership changes and says to use the Users page, so its rules can't be gone around there. A delete is recorded as started before anything is removed, so a delete the audit log can't record doesn't happen, and then, best-effort, as finished or not. A new account gets the starting balance from the tenant's config when balances are on, as registration does. **Deleting your own account is off on a stack install** (`ALLOW_ACCOUNT_DELETION=false` in `mindstone/.env.example`), for everyone, Admins included: Settings shows no Delete account, and an Admin removes accounts on the Users page. Where it's on, the last active Admin can't delete their own account, and a self-delete takes the same lock and is audited the same way. The email password reset now also clears a temporary password and ends the account's sessions. Signed-in people can change their own password (`POST /api/user/password`, the current password always required). A password an Admin types or a person chooses follows the sign-in rule: at least `MIN_PASSWORD_LENGTH` characters (8 by default), at most 128, and not only spaces. The journey's J16 walks it, and J13 opens the page from the sidebar.

### Changed
- **There is no sign-up page** (#160). Multi-user is an enterprise feature: Admins make accounts. `/register` goes to sign-in, the Sign up link is gone, and the register API refuses in every deployment, invites included, whatever `ALLOW_REGISTRATION` says. The installers already make the first account with `npm run create-user`. Only the e2e test server (`NODE_ENV=CI` with `ALLOW_REGISTRATION`) still takes the register API, for its own setup.
- **Documents is now the Knowledge base, and LibreChat's files are Chat attachments** (#153). An Admin found two "documents" places and couldn't tell how they relate. The MindStone page (sidebar, Settings link, heading) is **Knowledge base**, with a help block at the top: what goes there, how the agent uses it (indexed, in any conversation it answers as you), that a chat attachment is sent with its message and isn't added to the knowledge base, and how personas use it. A **See your chat attachments** button opens the attachments dialog. The persona editor lists the page's shared knowledge base as **Shared knowledge base** (its id, `documents`, beside it). LibreChat's side panel, My Files dialog and Settings > Data entry are **Chat attachments**, each with a note: files attached to chat messages, each sent with the message it was attached to. An Admin's note adds that they aren't added to the knowledge base, and the side panel's note adds that clicking a file attaches it to this chat. It says no more than that on purpose: what the agent gets from a file depends on its type and the model, so no single sentence about reuse is true for every file and role. An Admin gets a link to the knowledge base; a User, whose chats don't use it, is told to attach a file again to use it elsewhere. Following the knowledge base link closes Settings, and on a phone the sidebar drawer too. An Admin's note says a persona that lists shared knowledge bases uses this one only if it lists it, as the Knowledge base page does. Opened from the Knowledge base page, the note has no link back to that same page. Settings > Data's **Manage** button is named **Manage chat attachments**, so speech input that says "Manage" finds it. The journey's J13 opens the Knowledge base page from the sidebar and checks both pages state their scope (new step N5); J7's expected links say Knowledge base.

### Fixed
- **A JSON file the agent hands you is served as JSON** (MindStone-Agent #426). The file download (`/api/mindstone/files/<id>/<name>`) now passes on `application/json`, so a JSON file from a tool, such as a generated scenario, arrives as JSON and not as `application/octet-stream`. It is still saved and never opened in the browser: always an attachment, with nosniff, a sandbox CSP and no caching. Only `application/json` itself is added. Script types and other JSON-like types (`application/manifest+json`, `text/json`) are still sent as `application/octet-stream`. Needs MindStone-Agent with #427, which keeps the file's `.json` name; an older gateway sends it as `.json.bin` as before.
- **A closed sidebar panel's links can't be reached any more** (#153). On a computer, a closed panel is squeezed under the page, invisible and click-through, but its links stayed in the keyboard's Tab order: Tab could land on all ten MindStone links while none of them showed. The closed panel is now inert, as the phone drawer already was. The journey's N5 opens the panel the way a person would: a closed panel, even with its tab already selected, is opened by clicking the tab. Closing the panel while focus is inside it moves focus to the rail's open-sidebar button, not the page body.

### Security
- **Registration no longer logs the password** (#160): its "Email in use" and validation-error log lines carried the whole request, password included. They now log only the email, name and username.

## [0.2.2-beta] - 2026-12-08

Tested with **MindStone-Agent 0.3.2-beta**.

### Added
- **Theme and Color mode for each person** (#154). Settings, General has **Theme** (Aviator; MindStone Classic, the gold and near-black of mindstoneagent.ai; High contrast; and the deployment's brand, shown as "`APP_TITLE` (your organization)", when it sets brand colors) and **Color mode** (Light, Dark or Match system), and the sign-in pages have the same two choices, labeled. The choice is saved to the person's account (`GET`/`PUT /api/mindstone-appearance`), so it follows them to another browser; one made on the sign-in page is saved when they sign in there, and only what the person changes is ever saved, to the account they are signed in to. Until someone chooses a Theme, an operating system set to increase contrast gives High contrast with Color mode on Match system, as before (picking a Color mode then keeps High contrast as their Theme); a Light or Dark picked before the upgrade carries over as the Color mode, with the install default as the Theme, as before; otherwise they get the install default: `MINDSTONE_DEFAULT_THEME` (`aviator`, the default, or `classic`), or the brand where one is set. A brand's colors now apply only while the brand is the chosen Theme. A test checks Aviator and MindStone Classic for WCAG AA contrast in both color modes: every text color on every surface, every ring, control border and toggle on every surface, and Classic's own chart colors (series 1 and 4) as text on every surface, on their own tints and under icons. LibreChat's base chart colors (all eight series in Aviator, series 2 to 8 in Classic) aren't checked yet. The journey's J13 has a new step, N6, that switches Theme and Color mode, reloads, and reads the choice back from the server.
- **Shell tools for the agent on the MindStone settings page.** An Admin picks **Off**, **In the sandbox** (recommended; only offered when the gateway has a sandbox, as the Docker stack does) or **On the server** (unsandboxed, with a second click under a plain warning). It reads and sets MindStone-Agent's `GET`/`PUT /admin/tools/shell` through the admin proxy (both added to its allowlist; `PUT` needs the manage capability). Changing it needs advanced settings, asked inline when they've expired. The card says when an install lost its shell tools on an update, and when the setting was set by hand to a partial list. Needs MindStone-Agent with shell tools (its next release). The journey's new **J15** turns them on in Settings and has the agent run a command whose output only running it gives; it is in the gate only with `UAT_EXPECT_SHELL_TOOLS=1`, never in the DEMO SUBSET.

### Changed
- **Aviator, a deliberate accessibility fix** (#154): the contrast test checks every text color on every surface, and every ring, control border and toggle on every surface. Aviator's values that missed WCAG AA there are changed to the nearest same-hue value that passes; every other Aviator value is unchanged. Light: secondary and tertiary text #586B80 to #526377, muted text #696E79 to #5D626C, warning text #B45309 to #9E4908, destructive text #DC2626 to #BD2121, control borders #8BA8C9 to #6280A0. Dark: destructive text #F87171 to #FA9696, accent and link #00C19F to #1CC8AA, control borders #517DB9 to #6D92C4.
- **README:** Theme and Color mode, `MINDSTONE_DEFAULT_THEME`, and the brand as a Theme (#154). `.env.example` and `mindstone/.env.example` document `MINDSTONE_DEFAULT_THEME`.

## [0.2.1-beta] - 2026-12-06

Tested with **MindStone-Agent 0.3.1-beta**.

### Added
- **The plan beside the chat** (MindStone-Agent #342 item 3): a Plan card above the message box shows the agent's plan for the open conversation (each step's status and "N of M done"), read again when a reply finishes; it collapses and **Clear plan** removes it. Each user reaches only their own conversations' plans (`/api/mindstone-plan/conversations/:id`). Settings has **Plans for longer requests**, a switch for the plan tool that needs no advanced settings. Needs MindStone-Agent with the todo tool.
- **How a learned memory has been used** (MindStone-Agent #188): each row of "What I learned" on the Memory page shows, read only, **Times used**, **Prevented a mistake**, **Last used**, and **Marked important**, **Marked long-lasting** and **Fades by half every N days** when set, with **Times used** and **Prevented a mistake** shown as 0 until the memory is first used; then its latest changes (when, who: the agent, automatically or your settings; what changed; why, such as "the agent opened this memory"), and **Show history**, which reads them again from the gateway. Nothing asks the owner anything. The Console's proxy allows `GET memory/weights` with one `?id=` in a shape the gateway gives out (a memory file, learned memory, journal or transcript chunk id, with `/` or `\` between path segments: a native Windows install, a gateway run directly on Windows, gives ids with backslashes); a `..` or dot-prefixed segment, an absolute or drive path, a control character or any other shape is a 400 before the gateway. A memory folder outside the data folder (ids holding `../`) is not supported by the history view. **Show history** is a toggle (Hide history goes back to the row's latest few). A change entry of an unexpected shape is left out, an unknown source is shown as "Recorded", an unknown reason is left out, and a row whose weights can't be shown still shows the memory. With an older gateway (no such fields) the rows look as before. The gateway lists the install's learned memories to every admin and each admin's own. With a gateway that records it, the row also says **Last recalled: <how long ago>, rank N, similarity S** (similarity to two decimals) from the memory's latest auto-recall; with one that doesn't, that line is absent. Needs MindStone-Agent with experiential weighting.

### Changed
- **README:** the Memory page line describes **What I learned** and how each learned memory has been used (MindStone-Agent #188).
- **README pass**: the plan above the message box and its **Plans for longer requests** switch; the Skills page's on-demand label and its plain-words message for a taken skill id; the Overview's web, plan and Updates cards, with the Updates card showing the installer's own command (and **Update to** with the host updater); updating with `install-stack.ps1` on Windows; a several-step request to try.
- **The Plan card reads the plan after the chat's messages** (#131): it waits until the open conversation's messages have loaded. Read at the same time, it took a browser connection the messages request needed and held back the chat page's largest paint (Lighthouse LCP up about 0.3 s). A plan read the gateway answers 404 (no plan, a conversation that doesn't exist, or someone else's) is now a 200 with an empty plan, so the browser no longer logs a failed request on every chat without one (#134); a non-JSON 404 is logged on the server. A DELETE's 404 still passes through. The journey's plan step expects the empty plan.
- **The Updates card shows the installer's own update command** (MindStone-Agent #357): `install-stack.ps1 -Ref <tag> -ConsoleRef <tag>` on a Windows install, with a note that the host updater isn't available there yet; `install-stack.sh --ref … --console-ref …` on macOS and Linux; and, when the gateway can't tell which installer made the install, a pointer to the README's update steps instead of a command.
- **Skills page, with skills on demand** (MindStone-Agent #342 item 5): an installed skill past the prompt budget now reads "Installed, past the prompt budget: the agent sees a short entry for it and can still load it when a request matches", from the gateway's `loadOnDemand` field; without skills on demand, the old wording stays.
- **The journey's J7 reads the installed-skill count instead of assuming 1**, and checks that the `qa` skill is installed and active on a fresh stack (MindStone-Agent #342 item 4 installs it by default). Pairs with MindStone-Agent #360.

### Fixed
- **Skills: a taken id in plain words** (#133): building from a built-in that's already installed (the default `qa`) no longer shows the gateway's "send force to replace it"; it says to give the copy another id, use Edit on the installed one, or replace it. **Updates card:** a line under the command says to add `--dir` (`-Dir` on Windows) for an install outside the default folder.

## [0.2.0-beta] - 2026-12-06

Tested with **MindStone-Agent 0.3.0-beta** (the stack journey: a fresh install with `install-stack.sh` and the end-to-end checks J1 to J14, with settings parity and the usage report).

### Added
- **Usage and cost** (MindStone-Agent #323): **My usage** for every user (their own calls, models, chats and cost) and **Usage** for admins (everyone's, grouped by user, model, task, week or month, with drill-down and CSV). Counts and costs only, never message text.
- **The price editor** (MindStone-Agent #323): admins set model prices on the Usage page, saved through the price table's own route, with the gateway's validation reasons shown.
- **Export Word and Export PDF** of the usage report (MindStone-Agent #323), passed through as the gateway's own files.
- **Updates** (MindStone-Agent #322): an Updates card and an admin banner when a newer release is out, and **Update** from the Console through the host updater, with a confirmation, live status and withdraw.
- **The web tools card** in Settings (MindStone-Agent #342): turn the agent's web search and web fetch on or off.

### Changed
- **Container images are published to GitHub Container Registry only, under MindStone names:** `ghcr.io/mindstone-agent/mindstone-console` and `mindstone-console-api` for releases. The development builds are `mindstone-console-dev`, `-dev-branch` and `-dev-staging`, each with an `-api` image. Docker Hub is used only when its credentials are set as repository secrets, so a release no longer fails without them. A release tag's images can also be built from the Actions tab, by running "Docker Images Build on Tag" with the tag's name.

### Testing
- The end-to-end journey: a hyphenated code-fence language no longer fails the on-screen check, and the screen-check self-test can fail.

## [0.1.0-beta] - 2026-12-06

The first release of the MindStone Console on its own version line, based on LibreChat v0.8.8-rc3. Tested with **MindStone-Agent 0.2.0-beta** (the stack journey on this pair). The changes below are relative to that LibreChat base.

### Added
- **MindStone pages** in the sidebar:
  - guided setup, and MindStone settings (an overview, then advanced);
  - personas (with a persona editor and private knowledge), skills (build, view, edit, install, disable, uninstall);
  - documents the agent can answer from, memory, and learning from conversations (What I learned, with Undo);
  - approvals, model providers (with hosted-provider API keys and enterprise endpoints), models (default, per agent, vision);
  - MCP servers, the sandbox, and diagnostics.
- **Chat through the MindStone agent:**
  - its agents by name in the model menu and the mention list;
  - conversation titles and summaries through the gateway;
  - files the agent hands the user.
- **A brand theme from the deployment's environment at runtime**, including a logo for the dark theme.
- **The blue-green theme:** navy surfaces in dark mode, blue and green accents in both themes, gold for warnings in dark mode.
- **The stack journey** (`e2e/mindstone-journey`): the end-to-end test of a fresh install, J1 to J13.

### Changed
- **The Console's version** is its own line (this release, 0.1.0-beta). It was LibreChat's v0.8.8-rc3, which is now shown as "Based on LibreChat" in Settings > About. The default footer link names the MindStone Console.
- **Upstream features that can't reach the MindStone agent are hidden:** the agent marketplace and some tools and panels. A regular user who opens a MindStone page by address goes to a new chat.
- **Licensing:** MindStone's changes are under BSL 1.1 (the same terms as MindStone-Agent); LibreChat's code stays MIT. See `LICENSE` and `NOTICE`.

### Fixed
- **Chat:**
  - Stop, Regenerate, titles and early-stop cases each get an answer, not an empty bubble or a refusal.
  - Whole conversations are sent with the client's parent id, so the gateway can tell an edited first message.

[Unreleased]: https://github.com/MindStone-Agent/mindstone-console/compare/v0.2.1-beta...HEAD
[0.2.1-beta]: https://github.com/MindStone-Agent/mindstone-console/compare/v0.2.0-beta...v0.2.1-beta
[0.2.0-beta]: https://github.com/MindStone-Agent/mindstone-console/compare/v0.1.0-beta...v0.2.0-beta
[0.1.0-beta]: https://github.com/MindStone-Agent/mindstone-console/releases/tag/v0.1.0-beta
