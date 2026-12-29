<p align="center">
  <img src="client/public/assets/logo.svg" height="160" alt="MindStone Console">
</p>

# MindStone Console

**The web interface for [MindStone-Agent](https://github.com/MindStone-Agent/MindStone-Agent):** chat with your MindStone agents and run the gateway from a browser.

> ⚠️ **Beta.** The Console and the gateway's admin API are under active development. They're meant for a machine you control, not for exposure to the internet.

> 🤖 **AI agents:** to install this, follow [Install guide for AI agents](#install-guide-for-ai-agents). It goes step by step, with a check after each step.

**Install everything with one command.** MindStone-Agent's Docker stack runs the gateway, this Console and MongoDB together, generates every secret, creates the admin account and ends at the Console's setup screen:

```bash
curl -fsSL https://raw.githubusercontent.com/MindStone-Agent/MindStone-Agent/main/install-stack.sh | bash
```

On Windows, use the PowerShell installer instead. See [Install everything (Docker)](https://github.com/MindStone-Agent/MindStone-Agent#install-everything-docker), which has both commands.

## What it does

- **Chat** with MindStone agents over the gateway's OpenAI-compatible API. Each agent appears as a model (`mindstone/<agentId>`), and each Console conversation gets its own MindStone session. Replies stream; **Stop** ends one, and a message sent while the agent is working interrupts it or waits as a queued follow-up. Conversations get titles automatically. In an admin's chats the agent recalls memories automatically and can also search its memory on request, by words, date ("what did we talk about last week?") or kind. In an admin's chats, on a request with several steps, the agent can write a **Plan** that shows above the message box: each step's status and "N of M done", collapsible, with **Clear plan**. Edits and regenerated replies take it back.
- **Setup** at `/mindstone/onboarding`: a guided setup with a model provider, the model, a persona, memory, an optional chat-app connector and a few words about you. The memory step needs an embedding test that passes before you can continue, or **Skip memory for now**: recall then finds memories and documents by their words only, until memory is set up from **Your setup** or the Memory page (**Set up memory**). Its embedding options are Ollama (local, with a model download), OpenAI or an OpenAI-compatible endpoint (both use the key and address set in the gateway's environment; in MindStone-Agent's Docker stack, its `gateway.env`), or a registered Azure OpenAI or enterprise endpoint from Model providers. The first chat then opens with the agent answering; if the chat isn't ready yet, the hello is in the message box for you to send. Until setup is finished, admins see a **Set up MindStone** banner on the chat page that leads here. It is not in the sidebar. Later, **Your setup** on the MindStone settings page has a **Change** link that opens one step at a time.
- **Admin pages**, for admins only. The **MindStone** section of the left sidebar links to each one:
  - **Personas:** list, build and edit personas (a role with its own voice, skills, workflows and knowledge bases), and choose the active one.
  - **Skills:** installed skills have **View**, **Edit**, **Disable** (or **Enable**) and **Uninstall**; drafts have **View**, **Edit** and **Install**; built-in skills have **View** and **Build a skill from this**. Editing an installed skill saves a draft, and the active skill is unchanged until that draft is installed. Draft a skill from a built-in one or from scratch, review it, then install it. The agent can also draft a skill in chat, which waits on Approvals. Installing or enabling a skill needs advanced settings; building, editing, disabling and uninstalling don't. A disabled skill stays installed, and the agent stops using it from its next reply. With skills on demand (on by default once setup has chosen a model), a skill past the prompt budget reads "Installed, past the prompt budget: the agent sees a short entry for it and can still load it when a request matches". Building a skill with the id of one already installed says so in plain words, with the ways forward: another id, **Edit** under Active skills, or **Replace the existing one**.
  - **Knowledge base:** add files the agent can use in its answers, in any of your chats. It takes `.md` and `.txt` files only; PDF and Word files are refused. Files attached to a chat message are different: the sidebar's **Chat attachments** lists them, each is sent with the message it was attached to, and none is added to the knowledge base.
  - **Memory:** shows how memory is set up (the embedding model and automatic recall) and whether the memory store is working, with a link to change the setup. **What I learned** lists what the agent has learned, and each row shows, read only, how the agent has used that memory: **Times used**, **Prevented a mistake** and **Last used**, plus its latest changes and **Show history**. The agent records these itself and never asks you whether a memory helped. Automatic recall ranks memories with them.
  - **Approvals:** approve or reject what the agent proposes: personas, skills, workflows, knowledge bases, memory writes, network access for the sandbox, and replies and changes that a connector holds.
  - **Model providers:** the model services the agent can use. Set an API key for a hosted provider, test one, and add or remove your organization's own endpoints. All of these need advanced settings.
  - **Models:** the **Available models** agents may use (every model your providers offer, or only the ones you choose), listed under each provider's name, with **Add or change providers** linking to Model providers; the **Default model for new agents** (chosen from the available models, with the agents that have no model of their own and so use it; when no default is set, or it isn't available, the card names the model new agents start on); the vision model (it describes images for a model that can't see them); and what happens when a conversation gets long (drop old messages or summarize them). Each agent's own model is listed read only (or "uses the default model"), flagged when it is outside the available models; it keeps working. The page has no per-agent model choice: to change an agent's own model, open it on the **Agents** page and choose **Edit**, then **Change model**.
  - **MCP servers:** add an outside tool server (HTTPS only), look at its tools, and allow them one at a time. Every change here needs advanced settings.
  - **Users** (Admins only, by role): every account is made here; there is no sign-up page. (Single sign-on, if you set it up to create accounts at first sign-in, still does.) Keep one local Admin whose email isn't in your single sign-on directory: an account that has signed in with single sign-on signs in only with single sign-on from then on, so that Admin is the way in if single sign-on is down. Add a person as an Admin or a User, with a temporary password shown once (they choose their own at their first sign-in) or a password you type, which they also change at their first sign-in, so no Admin keeps a way into their account. Edit a name, email, username or role; reset a password (a new temporary one, and they're signed out everywhere; an account that signs in with single sign-on keeps its password with that provider, so the page shows the provider and offers no reset); disable an account (signed out everywhere at once, sign-in says the account is disabled, its agent API keys and shared links stop working, its scheduled chats wait, and whatever it has running stops at once: a reply being written, an agent run, a delegation) and enable it again; and delete one, with its conversations, agents, files, memories and everything else it owns, after typing its email. Disabling is the usual way to remove someone: it keeps what they made, and **Enable** undoes it. Delete erases it for good. An account with a custom role (made under Roles) keeps it; this page sets Admin or User. You can't disable, delete or demote your own account, and the only active Admin can't be disabled, deleted or made a User. Admin membership changes under Roles are refused; make them here. **Account changes** lists every change and who made it; no password is ever recorded.
  - **MindStone settings** (`/mindstone`), in two parts:
    - **Overview:** where setup stands, with links to the other pages, your setup choices with links to change them, what the agent knows about you, the agents' descriptions, the **Web search and pages** switch, the **Plans for longer requests** switch (**Let the agent keep a plan**), **Shell tools for the agent** (Off, In the sandbox, or On the server; changing it needs advanced settings, so the choices are locked while they're off, with a way to turn them on in the card, and On the server asks again under a warning because the commands run unsandboxed as the gateway user), **Users' agents** (whether each person can create their own agents, and how many each can have, read from the gateway; turning them on or off needs advanced settings and the Console's signing key, lists what changes before anything is sent, restarts the gateway once and waits until it is back as a new process, and after turning on shows the migration and the doctor's lines for Users' agents; a lower limit removes no agents, and the card says how many people are over it), and **Updates**: the versions, the newest release and its notes. When a newer release is out, Updates shows how to install it. With MindStone-Agent's host updater (macOS and Linux), an **Update to** button installs it from here (advanced settings). Without it, the card shows the command for the installer you used (`install-stack.sh` on macOS and Linux, `install-stack.ps1` in PowerShell on Windows), with what to add for an install in another folder; when the gateway can't tell which installer made the install (one made before this was recorded, or started another way), it points to MindStone-Agent's update steps instead. For an install built from local checkouts, that command rebuilds the checkouts as they are: update them with git and run your install command again.
    - **Advanced:** the **advanced-settings permission** (type `enable advanced settings` to allow sensitive changes for one hour). Below it, behind "Show configuration, system details, secrets and restart", are the system status, config editing section by section (secrets masked; the `agents` section is listed only with advanced settings on), stored secrets and restarting the gateway.

    Diagnostics (the doctor report and logs) has its own page, linked from the Overview.
- **Theme and Color mode, for each person.** In Settings, General, **Theme** is Aviator (blue and teal), MindStone Classic (the gold and near-black of mindstoneagent.ai) or High contrast, and **Color mode** is Light, Dark or Match system. The sign-in pages have the same two choices in the corner. The choice is saved to your account, so it follows you to another browser once you sign in. A choice made on the sign-in page is saved to your account when you sign in there. If your account has nothing saved yet, the look already in that browser stays until you choose. Until someone chooses a Theme, an operating system set to increase contrast gives High contrast (with Color mode on Match system); otherwise they get the install's default: Aviator, or MindStone Classic when `MINDSTONE_DEFAULT_THEME=classic` is set. A deployment with its own brand colors (`REACT_APP_THEME_*` in `.env`) adds its brand as a Theme, shown as "`APP_TITLE` (your organization)", and it is then the default. An automated test checks Aviator's and MindStone Classic's colors against WCAG AA contrast in both color modes: every text color on every surface, every focus ring, control border and toggle, and Classic's own chart colors (series 1 and 4). LibreChat's base chart colors (all eight series in Aviator, series 2 to 8 in MindStone Classic) aren't checked yet. High contrast has its own, stricter test.
- **Admins and users.** A Console admin is the agent's owner. Memory and recall, the Knowledge base page, tools (the sandbox, MCP servers and the plan) and delegation apply to admins' chats only. The first account, made with `npm run create-user`, is the admin. After that, an Admin adds people on the Users page, as Admins or Users; there is no sign-up page. They chat with the agents (an admin can limit which ones with `routing.nonOwnerAgents` in the gateway config) and never see the owner's memory or documents.
- **Credentials stay on the server.** The browser only ever talks to the Console's own server, which checks your session and admin role and then calls the gateway. The gateway token and the admin credential never reach the browser.

The goal is full admin control from the UI, matching everything the `mindstone` CLI can do. [Console parity](docs/mindstone/CONSOLE_PARITY.md) tracks it: what the CLI and the config file can change, where the Console stands on each item, and which settings stay on the host. It replaces the checklist in [#6](https://github.com/MindStone-Agent/mindstone-console/issues/6).

## Install guide for AI agents

This section is written so an AI coding agent (Claude Code, Codex and similar) can install the Console from start to finish; humans can follow it too. Every step ends with a check, and you should not move on until the check passes. **Never print a secret into your output.** Write secrets straight into files, as the commands below do.

**Choose one path:**
- **A. A new install: the whole stack in Docker (recommended).** Follow [MindStone-Agent's install guide for AI agents](https://github.com/MindStone-Agent/MindStone-Agent#install-guide-for-ai-agents), path A. One installer runs the gateway, this Console and MongoDB in Docker, generates the secrets and creates the admin account. You don't need the steps below.
- **B. The gateway is already installed** (MindStone-Agent's native path, on this machine or another). Add the Console beside it with the steps below, which use this repo's `mindstone/` folder.

### 0. Requirements (path B)

- **A working MindStone-Agent gateway, set up for the Console.** Follow [MindStone-Agent's install guide](https://github.com/MindStone-Agent/MindStone-Agent#install-guide-for-ai-agents), path B (native), through step B5. Its step B5 also gives you the two values the Console needs: the **gateway token** and the **admin credential**.
- Docker with Compose v2 (`docker compose version`).
- `git` and `openssl`.

**Check:** on the gateway host, run:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $(cat <gateway checkout>/.runtime/mindstone/secrets/gateway-token)" http://127.0.0.1:19789/v1/models
```

It prints `200`.

### 1. Get the code

```bash
git clone https://github.com/MindStone-Agent/mindstone-console.git
cd mindstone-console/mindstone
```

**Use only the files in `mindstone/`.** The `docker-compose.yml`, `deploy-compose.yml` and `.env.example` at the repository root are upstream LibreChat's. They publish on every network interface and allow open registration, where the first account to register becomes admin.

### 2. Configure

Create `.env`, readable only by you, and fill in the generated secrets without printing them:

```bash
cp .env.example .env
chmod 600 .env
for k in CREDS_KEY JWT_SECRET JWT_REFRESH_SECRET; do
  sed -i.bak "s|^$k=.*|$k=$(openssl rand -hex 32)|" .env
done
sed -i.bak "s|^CREDS_IV=.*|CREDS_IV=$(openssl rand -hex 16)|" .env
rm -f .env.bak
```

Then fill in the two gateway values from their files on the gateway host, again without printing them. `GW` is the gateway's secrets folder, and `ADMIN` is the admin credential file from MindStone-Agent's step B5.2:

```bash
GW=<gateway checkout>/.runtime/mindstone/secrets
ADMIN="$HOME/.mindstone-admin-credential"
sed -i.bak "s|^MINDSTONE_GATEWAY_TOKEN=.*|MINDSTONE_GATEWAY_TOKEN=$(cat "$GW/gateway-token")|" .env
sed -i.bak "s|^MINDSTONE_ADMIN_TOKEN=.*|MINDSTONE_ADMIN_TOKEN=$(cat "$ADMIN")|" .env
rm -f .env.bak
```

Once the Console is running (step 3), delete `$HOME/.mindstone-admin-credential`. The Console's `.env` is then the only copy, and the gateway keeps only its hash.

Then check these in `.env`:
1. **`MINDSTONE_GATEWAY_URL`:** the gateway as the container sees it, ending in `/v1`.
   - On the same machine, that's `http://host.docker.internal:19789/v1`, which is the default.
   - On Linux, use the address the gateway was bound to (MindStone-Agent step B5.5), for example `http://172.17.0.1:19789/v1`.
2. **Linux only:** add `UID=` and `GID=` lines with your own ids (`id -u` and `id -g`), so the containers can write their data folders.
3. **Leave `ALLOW_REGISTRATION=false` and `ALLOW_ACCOUNT_DELETION=false`.** The Console has no sign-up page and its register API refuses whatever the first says; Admins add people on the Users page. With the second off, nobody deletes their own account (Admins included, and Settings shows no Delete account); an Admin removes accounts on the Users page.
4. **The identity signing key** (for a MindStone-Agent gateway that checks signed identity; see [Signed identity: keys and clocks](#signed-identity-keys-and-clocks)). The Console signs who each request is for with a key only it holds, and the gateway checks it with the public half. Make the pair on this machine. The command writes the private half straight into `.env` from inside Node (it never appears on a command line or in your output), keeps `.env` readable only by you, and prints only the public half:
   ```bash
   node -e '
   const fs = require("fs");
   const { generateKeyPairSync } = require("crypto");
   const { privateKey, publicKey } = generateKeyPairSync("ed25519");
   const line = "MINDSTONE_IDENTITY_SIGNING_KEY=ed25519-priv:" + privateKey.export({ format: "der", type: "pkcs8" }).subarray(16).toString("base64");
   const lines = fs.readFileSync(".env", "utf8").split("\n").filter((l) => !l.startsWith("MINDSTONE_IDENTITY_SIGNING_KEY="));
   if (lines[lines.length - 1] === "") lines.pop();
   fs.writeFileSync(".env", lines.concat(line, "").join("\n"), { mode: 0o600 });
   fs.chmodSync(".env", 0o600);
   console.log("ed25519:" + publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64"));
   '
   ```
   Put the printed `ed25519:…` value on the gateway host in `gateway.consoleIdentity.publicKeys` in its `config.json`, keeping any key already there (at most two); MindStone-Agent's README, B5 step 7, has a command that does this. The gateway checks signatures from its next request. If this Console is already running, restart it first (`docker compose up -d --force-recreate console`), so its requests are signed before the gateway checks them. The Console's `.env` is the only copy of the private half.

5. **Artifact previews (recommended: your own bundler).** An artifact's preview runs only when the user clicks **Run preview**, and its code is then sent to a Sandpack bundler to build. Without these settings that is Sandpack's hosted service on codesandbox.io. To keep previews on your own infrastructure, host the Sandpack bundler and its static preview server, and set `SANDPACK_BUNDLER_URL` and `SANDPACK_STATIC_BUNDLER_URL` (both are in `.env.example`, with what each needs). The card before Run always names the host the code goes to.

**Check:** `grep -cE '^(CREDS_KEY|CREDS_IV|JWT_SECRET|JWT_REFRESH_SECRET|MINDSTONE_GATEWAY_TOKEN|MINDSTONE_ADMIN_TOKEN)=.+' .env` prints `6`, and `grep -c '^MINDSTONE_IDENTITY_SIGNING_KEY=ed25519-priv:' .env` prints `1` once the key is set. They count lines and never show a value.

### 3. Start it

```bash
mkdir -p data-node uploads logs
docker compose up -d --build
```

The first build takes several minutes. The image contains only code: `.env` and the data folders are mounted at runtime and are never copied into it.

**Check:** `docker compose ps` shows `mindstone-console` and `mindstone-console-mongo` running, and `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3080` prints `200`.

### 4. Create the admin account

There is no sign-up page. The first account you create here is the admin. After that, add people on the **Users** page (in the MindStone section of the sidebar); this command still works, and makes them ordinary users.

- **A person at a terminal** runs this and answers the prompts:
  ```bash
  docker compose exec console npm run create-user <email> "<name>" <username>
  ```
- **An agent without a TTY** passes the password on stdin. It must use `-T`, the `--` and `--email-verified=true`, or it waits for input forever:
  ```bash
  printf '%s\n' "$ADMIN_PASSWORD" | docker compose exec -T console npm run create-user -- <email> "<name>" <username> --email-verified=true
  ```
  Get `ADMIN_PASSWORD` from the person, or generate one into a file for them. Don't print it.

**Check:** the command reports the user was created, and signing in at <http://localhost:3080> works.

### 5. Use it

- Open <http://localhost:3080> and sign in.
- Chat with the agent from the model menu. The gateway lists each agent as `mindstone/<agentId>`, plus its default model.
- The admin pages are in the **MindStone** section of the left sidebar, for admins only. [What it does](#what-it-does) lists them. MindStone settings is at <http://localhost:3080/mindstone>.
- **Add people:** MindStone > **Users**. Give each person the temporary password it shows you; they choose their own when they first sign in.
- **Turn on Users' agents:** MindStone settings > **Users' agents**, so each person can create their own agents. Turn on advanced settings first (the Advanced card, or the card's own prompt). The gateway needs the Console's signing key: the stack installer sets it up, and on a gateway you run yourself see [Signed identity: keys and clocks](#signed-identity-keys-and-clocks). The card restarts the gateway once and waits for it.
- **First-time setup:** until setup is finished, an admin sees a **Set up MindStone** banner on the chat page. The same setup is at <http://localhost:3080/mindstone/onboarding>. Its first step asks you to type `enable advanced settings`; capitals and extra spaces don't matter.

**Check:** a chat message gets a real answer, and `/mindstone` shows the status panel without errors.

If chat fails:
- **`501` or `routing_error`:** the gateway's model route isn't set up. Run `mindstone doctor` on the gateway host.
- **`401`:** `MINDSTONE_GATEWAY_TOKEN` doesn't match the gateway.
- **A connection error:** `MINDSTONE_GATEWAY_URL` isn't reachable from the container (see step 2).
- **`[The model did not answer: the model returned no text]`:** the model finished without writing anything. With `(stop reason: length)` before the closing bracket, it is often a reasoning model that ran out of room. The **Test** on the Model providers page reports the same failure, in words that also say when a reasoning model ran out of room.
- **`Stopped before any reply`:** you pressed Stop before the reply's first word.
- **`(Waiting for your approval on the Approvals page.)`** at the end of a reply: MindStone adds this line, not the model, when the agent recorded a proposal. Open Approvals to decide.
- **The agent says it has no tools:** the agent features (memory, the plan, reading web pages and more) are for admins, so a regular user's chat has none. An admin's chat has the default tools; for more, turn on the sandbox or add an MCP server (see [Things to try after setup](#things-to-try-after-setup)).

### Reaching it from another machine

The Console listens on `127.0.0.1:3080` only. For remote access, put it behind a reverse proxy with HTTPS, or use Tailscale. Set `DOMAIN_CLIENT` and `DOMAIN_SERVER` in `.env` to the public URL, so links and logins point there. Don't change the port binding to `0.0.0.0` on an untrusted network.

### Updating

On path A, re-run MindStone-Agent's installer (`install-stack.sh`, or `install-stack.ps1` on Windows): it rebuilds both images and keeps your secrets and data. The commands for a release are in MindStone-Agent's [update steps](https://github.com/MindStone-Agent/MindStone-Agent#a5-update-restart-stop-and-uninstall) (macOS and Linux) and [A6](https://github.com/MindStone-Agent/MindStone-Agent#a6-windows-powershell) (Windows), and the Updates card on the MindStone settings page shows the one for your install when it can. On path B:

```bash
cd mindstone-console && git pull --ff-only
cd mindstone && docker compose up -d --build
```

Update MindStone-Agent at the same time: the Console and the gateway's admin API move together. A Console updated from a release before 0.2.8-beta needs its identity signing key (step 2, item 4) before the gateway checks signatures; on path A, the installer makes it.

### Signed identity: keys and clocks

The Console tells the gateway who each request is for (the user's id and role, the conversation) and signs those values with its identity signing key, `MINDSTONE_IDENTITY_SIGNING_KEY` (MindStone-Agent #394; the contract is MindStone-Agent's `docs/gateway/SIGNED_IDENTITY.md`). The gateway holds only the public half. A chat's model calls carry one signature for the whole reply, made when the reply starts and accepted for 300 seconds; the Console doesn't retry a call to the gateway, so a reply's calls (a summary of a long conversation, then the chat) always start inside that time. The Admin pages, usage, plan and model names sign each request on its own, with a nonce the gateway accepts once, within 30 seconds. The key is read once when the Console starts, and the variable is then left empty in its environment, so nothing the Console runs later (a `.env` reload, a child process) gets the key from there. Usage, plan and model names are limited to 10 requests a second in all for each signed-in user. Past that the Console answers 429. The Usage page then says "Too many requests. Wait a moment, then try again." with a Try again button (a chat's breakdown and the price table show the same words, and the price table keeps what it showed). The plan card keeps the plan it showed and says "Couldn't refresh the plan. Try again in a moment.", and the model menu keeps the names it has and reads them again within 10 seconds.

**Clocks.** On the stack, the Console and the gateway share the host's clock. On two hosts, the Console's clock must be no more than 30 seconds behind and 2 seconds ahead of the gateway's for the Admin pages, usage, plan and model names, and no more than 300 seconds behind and 30 seconds ahead for chat. Run NTP on both. When the gateway refuses a signature as outside its time, the page shows the gateway's message, which says to check both clocks and send it again.

**Rotating the key.**
- **Path A (the stack):** remove the `MINDSTONE_IDENTITY_SIGNING_KEY` line from the install's `console.env` and re-run MindStone-Agent's installer. It makes a new pair and gives the gateway the new public half.
- **Path B:** in `mindstone/`, run step 2's command. It replaces the key line in `.env`; the running Console keeps signing with the old key until it restarts. Add the printed `ed25519:…` value to `gateway.consoleIdentity.publicKeys` beside the old one (the gateway accepts two at a time) and restart the gateway. Then restart the Console with `docker compose up -d --force-recreate console`, and finally remove the old public half from the gateway and restart it.
- A reply in progress while the key changes is refused once; send it again. If the key may have leaked, rotate it the same way.

## Things to try after setup

Sign in as the admin for these: the agent uses documents, tools and delegation only in an admin's chats.

- **Ask about a document.** On the Knowledge base page, add a `.md` or `.txt` file and wait until it says Ready. Start a new chat and ask about something in it. The agent is told which file each passage came from, so it can name the file.
- **Send a screenshot.** On the Models page, choose a vision model if the answering model can't read images. Then attach an image in a chat and ask about it. The vision model list shows only models recorded as reading images, so it can be empty.
- **Use the sandbox and approve a domain.** The sandbox gives the agent a shell in a separate container. It ships in the Docker stack (path A) and is off until an Admin sets **Shell tools for the agent** to **In the sandbox** in MindStone settings, which needs advanced settings. Then ask the agent to run a command, for example "list the files in your working folder". In the sandbox, shell tools are for the Admin's chats only; On the server, a chat-app connector's tool senders get them too. Users of the Console get none. With no approved domains it reaches nothing outside the stack. When the agent asks to reach a domain, the request appears on the Approvals page. See [SANDBOX.md](https://github.com/MindStone-Agent/MindStone-Agent/blob/main/docs/operations/SANDBOX.md).
- **Ask for something with several steps.** For example, "Plan a team offsite: pick dates, draft the invite and list what to book." The agent usually writes a plan first (smaller models skip it more often), and it shows above the message box as the steps get done. **Plans for longer requests** on the MindStone settings page turns it off.
- **Delegate to another agent.** The agent can hand a task to another configured agent. A fresh install has only one agent, so there is no delegate tool until you add a second agent or set `routing.delegation.agents` in the gateway config. See [DELEGATION.md](https://github.com/MindStone-Agent/MindStone-Agent/blob/main/docs/operations/DELEGATION.md).

## Built on LibreChat

MindStone Console is a fork of [LibreChat](https://github.com/danny-avila/LibreChat) (MIT), kept close to upstream so upstream fixes can be merged in. The chat experience comes from LibreChat:
- conversation history;
- editing and resubmitting messages, and branching and forking conversations;
- Markdown and code rendering;
- copying messages as rich text;
- a UI in more than 30 languages;
- light and dark modes.

The Console turns off the LibreChat features that MindStone handles itself, or that would bypass it: other model providers, LibreChat agents, presets, memories and model parameters. LibreChat's own Skills, MCP, Run Code, Web Search and File Search are hidden too; MindStone's Skills and MCP servers pages replace the first two. LibreChat's Prompts menu is still visible; hiding what's left is tracked in [#6](https://github.com/MindStone-Agent/mindstone-console/issues/6). Conversation search needs Meilisearch: MindStone-Agent's Docker stack (path A) runs it, and this repo's `mindstone/` compose file (path B) doesn't, so search is off there. The agent, its memory, tools and model routing all live in MindStone-Agent. [MINDSTONE.md](MINDSTONE.md) lists the MindStone changes and explains how the fork is kept.

## License

Source-available under the [Business Source License 1.1](LICENSE) for MindStone's changes and additions: any organization may use, modify and run MindStone Console, including inside a company for commercial work, but may not sell, resell, repackage or host it as a commercial product or service without a commercial license. LibreChat's own code stays under the MIT License ([LICENSE-LIBRECHAT](LICENSE-LIBRECHAT)), with its copyright notice kept. Versions published before 2026-12-05 were MIT. See [NOTICE](NOTICE).
