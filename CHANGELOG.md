# Changelog

Everything that ships to `main` is recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Dates are UTC.

The MindStone Console has its own version line, in the root `package.json`'s `version`. The LibreChat release it is based on is in `librechatVersion`, and both show in Settings > About. Every pull request to `main` adds its entry under **Unreleased**. A release moves those entries into a versioned section, tags `main` and publishes a GitHub release. Each release names the MindStone-Agent version it was tested with.

## [Unreleased]

### Added
- **The plan beside the chat** (MindStone-Agent #342 item 3): a Plan card above the message box shows the agent's plan for the open conversation (each step's status and "N of M done"), read again when a reply finishes; it collapses and **Clear plan** removes it. Each user reaches only their own conversations' plans (`/api/mindstone-plan/conversations/:id`). Settings has **Plans for longer requests**, a switch for the plan tool that needs no advanced settings. Needs MindStone-Agent with the todo tool.
- **How a learned memory has been used** (MindStone-Agent #188): each row of "What I learned" on the Memory page shows, read only, **Times used**, **Prevented a mistake**, **Last used**, and **Marked important**, **Marked long-lasting** and **Fades by half every N days** when set, with **Times used** and **Prevented a mistake** shown as 0 until the memory is first used; then its latest changes (when, who: the agent, automatically or your settings; what changed; why, such as "the agent opened this memory"), and **Show history**, which reads them again from the gateway. Nothing asks the owner anything. The Console's proxy allows `GET memory/weights` with one `?id=` in a shape the gateway gives out (a memory file, learned memory, journal or transcript chunk id, with `/` or `\` between path segments: a native Windows install, a gateway run directly on Windows, gives ids with backslashes); a `..` or dot-prefixed segment, an absolute or drive path, a control character or any other shape is a 400 before the gateway. A memory folder outside the data folder (ids holding `../`) is not supported by the history view. **Show history** is a toggle (Hide history goes back to the row's latest few). A change entry of an unexpected shape is left out, an unknown source is shown as "Recorded", an unknown reason is left out, and a row whose weights can't be shown still shows the memory. With an older gateway (no such fields) the rows look as before. The gateway lists the install's learned memories to every admin and each admin's own. With a gateway that records it, the row also says **Last recalled: <how long ago>, rank N, similarity S** (similarity to two decimals) from the memory's latest auto-recall; with one that doesn't, that line is absent. Needs MindStone-Agent with experiential weighting.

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

[Unreleased]: https://github.com/MindStone-Agent/mindstone-console/compare/v0.2.0-beta...HEAD
[0.2.0-beta]: https://github.com/MindStone-Agent/mindstone-console/compare/v0.1.0-beta...v0.2.0-beta
[0.1.0-beta]: https://github.com/MindStone-Agent/mindstone-console/releases/tag/v0.1.0-beta
