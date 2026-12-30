# Installation Guide

Complete setup instructions for AutoMem MCP across all platforms.

## Prerequisites

You need a running **[AutoMem service](https://github.com/verygoodplugins/automem)** instance. Quick options:

- **Local development** (fastest): Run `make dev` - see [AutoMem Installation Guide](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md#local-development)
- **Railway cloud** (recommended): One-click deploy - see [AutoMem Railway Guide](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md#railway-deployment)
- **Self-hosted**: Docker/production - see [AutoMem Deployment Options](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md)

## Quick Start

### Guided install (fastest)

One command walks you through everything — where AutoMem runs, endpoint
verification, writing `.env`, and configuring each agent:

```bash
npx @verygoodplugins/mcp-automem@latest install
```

Prefer a single pasteable line that also checks for Node.js first?

```bash
curl -fsSL https://raw.githubusercontent.com/verygoodplugins/mcp-automem/main/get.sh | sh
# the same script, once published at the short URL: curl -fsSL https://get.automem.ai | sh
```

The installer is a short series of questions and defaults to **keeping your memories
on this computer** in Docker — no account, no password, nothing leaves your machine.
If Docker is missing it offers to install it (Homebrew on macOS, winget on Windows,
Docker's official script on Linux), shows the exact command first, and starts it for
you. In a non-interactive run, add `--install-docker` to give that consent. On Linux,
a fresh Docker install leaves its socket usable only by root until your user joins the
`docker` group, so the installer stops there and prints the exact command
(`sudo usermod -aG docker "$USER"`); sign out and back in, then re-run it.

It then looks for AI tools on your machine and asks one question per tool it finds
("I see you're using Claude Code. Want me to install the Claude Code plugin?"). It ends with the
steps that are left to do in each tool, and offers the welcome conversation, where your assistant interviews you
briefly and starts building your memory graph.

Two other places are available as options: **In the cloud** (for always-on access) and
**A server I already have** (**Existing Endpoint**). For the cloud you pick a provider:

- **InstaPods** — opens the InstaPods setup page in your browser. It deploys
  AutoMem (Grow plan) and emails you your API URL + key; you paste them back into
  the installer. Already have them? Skip the browser and paste directly.
- **Railway** — if the `railway` CLI isn't on your PATH, the installer offers to
  install it for you with `npm i -g @railway/cli` (with your confirmation — you already
  have Node from running this installer). It then signs you in via the CLI (a browser
  hand-off that also creates an account if you're new) and deploys the AutoMem template
  **straight from the terminal** — no browser tab for the deploy itself — reading back
  the service domain + API token automatically. If you decline the CLI install, or the
  terminal deploy can't complete, it falls back to the template's **Deploy Now** page in
  your browser, then captures the credentials (via `railway link`, or by paste).
- **Other** — already deployed AutoMem somewhere? Paste your endpoint + token and
  the installer takes it from there.

For **Local Docker**, the installer offers to start Docker when it is installed
but not running. If an AutoMem API is already running on the selected API port,
it reuses that server and its credentials. For a recognized, clean AutoMem Git
checkout, it checks the tracked branch and offers to update the API when that
branch has changed; the existing database containers and volumes stay in place.
If the checkout or its version cannot be identified, it keeps using the server
and tells you why it cannot update it automatically.

For a new local stack, the installer checks the five published ports (FalkorDB,
its browser, Qdrant HTTP and gRPC, and the AutoMem API). When a port is occupied,
it asks for a free replacement, saves the selections in the server's `.env`, and
uses the chosen API port in agent configuration. In non-interactive runs, set
`FALKORDB_HOST_PORT`, `FALKORDB_BROWSER_HOST_PORT`, `QDRANT_HOST_PORT`,
`QDRANT_GRPC_HOST_PORT`, or `AUTOMEM_API_HOST_PORT` to resolve conflicts; the
installer will report a conflict instead of choosing a port silently. `--yes`
can start Docker but does not automatically update an already-running server.
If a port becomes occupied while Docker is starting, the installer checks again
for an existing AutoMem server or asks for a replacement port and retries. Your
other port choices and server credentials are preserved.

It then verifies the endpoint: `/health`, then a recall, with your API key when
you supply one. If either does not answer like AutoMem, the installer stops
before it writes the project `.env` or any agent files. Next, it offers to configure your agents
(Codex, Claude Code, Cursor, OpenClaw, Hermes). The installer lists Cursor
under its new name, **Grok Build desktop app (formerly Cursor)**. **Grok Build CLI** is
the `grok` terminal command. Older versions list them as **Cursor** and
**Grok Build**. For Claude Code it installs the
**plugin** (bundles the MCP server + hooks); pass
`--claude-code-mode settings` for the **settings-level** install instead. When the `claude` CLI is on your PATH, the installer
runs `claude plugin install` for you, then saves the verified endpoint and API key
in Claude Code with `claude plugin configure` (the key goes in on stdin, never in
process arguments). It then asks Claude Code whether the key was saved and, when
a key or a non-default endpoint has to reach the server, whether the installed
plugin passes both to its memory server. It reports a follow-up instead of
success when a check fails. If `claude` is unavailable, it
prints the two `/plugin` commands to run inside Claude Code. Every change is shown
in a review plan before anything is written, and each modified file keeps a
`<file>.bak` backup.

Non-interactive / scriptable use:

```bash
# Preview the plan without writing anything
npx @verygoodplugins/mcp-automem@latest install --dry-run --target existing \
  --endpoint https://your-automem.example --api-key "$AUTOMEM_API_KEY"

# Apply without prompts (CI / dotfiles)
npx @verygoodplugins/mcp-automem@latest install --yes --target existing \
  --endpoint https://your-automem.example --clients codex,cursor \
  --claude-code-mode settings
```

Flags: `--target <local|cloud|existing>`, `--cloud-provider <instapods|railway|other>`,
`--clients <list>`, `--endpoint`, `--api-key`, `--local-dir`,
`--claude-code-mode <plugin|settings>`, `--cursor-mode <plugin|files>`,
`--hermes-mode <mcp|provider|both>`,
`--mcp-url <url>`, `--transport <stdio|remote>`, `--auth <oauth|header>`,
`--dry-run`, `--yes`, `--install-docker`, `--no-agent-install`, `--no-welcome`. The same values can be passed as
`AUTOMEM_*` environment variables, except `--transport` and `--auth`, which have none.
`AUTOMEM_MCP_URL` gives the address for `--mcp-url`, but only a run with `--transport remote`
or `--auth` uses it without asking. These three flags are for an MCP bridge, see
[Connect with the installer](#connect-with-the-installer). For CI/dotfiles, prefer `--target existing`
with `--endpoint` and `--api-key`; InstaPods is an interactive browser+paste flow.
Railway can run non-interactively only when the `railway` CLI is already installed
and either signed in or authenticated with `RAILWAY_API_TOKEN`, and
`--yes --cloud-provider railway` is supplied. `--dry-run` never opens a browser,
installs or runs the railway CLI, deploys, or charges anything — it only prints
the plan.

> Without a TTY and without `--yes`/`--dry-run`, `install` prints the review
> plan and stops without writing — re-run with `--yes` to apply.

`--yes` asks no setup questions, in a terminal too. Without `--clients`, it sets up Codex,
Claude Code, Cursor and OpenClaw, each only if it is installed: the installer looks for the
tool's folder, such as `~/.codex`, or for `claude` on your PATH. Hermes and the Grok Build CLI are
set up only when you name them. If the server's URL or the hosting provider is missing, the
run stops and names the flag. Only `--target cloud` still asks in a terminal, because you sign in to the hosting provider
and agree to its cost there.

After an interactive install, AutoMem offers an optional welcome conversation.
Choose an installed assistant or **Not now**. The welcome message helps the
assistant learn your work style while showing the actual memory and relationship
operations. Cursor opens with the message prefilled for your review; supported
terminal assistants start an interactive conversation; other hosts get a
copy-and-paste prompt. Codex is configured automatically with the connection
provided during setup, and its welcome waits for the memory tools to start before
the first message. Use `--no-welcome` or `AUTOMEM_NO_WELCOME=1` to skip the
offer. Dry runs, non-interactive runs and `--yes` never launch the conversation.
To start it later, run `npx @verygoodplugins/mcp-automem@latest welcome`; use
`npx @verygoodplugins/mcp-automem@latest welcome --print` to print a prompt you can
paste into any assistant.

### Moving to another host

Nothing in your tools is tied to Docker: they point at an endpoint and key in `.env`
(or the plugin settings). To move later:

1. Back up from the running stack (the server checkout is mounted in the container):
   `cd ~/.automem/server && docker compose exec flask-api python scripts/backup_automem.py --backup-dir /app/backups`
   — the files appear in `~/.automem/server/backups`.
2. Stand up the new host, for example `npx @verygoodplugins/mcp-automem@latest install --target cloud --cloud-provider railway`.
3. Restore into it with AutoMem's `scripts/restore_from_backup.py` (`--dry-run` first;
   `--import` merges without deleting). See the AutoMem service's
   `docs/MONITORING_AND_BACKUPS.md`.
4. Re-point every tool: `npx @verygoodplugins/mcp-automem@latest install --target existing --endpoint <new-url> --api-key <key>`.

**API keys are paired with their endpoint.** A key belongs to the AutoMem
instance it was issued for, so the installers never carry one to a different
host. If you re-run against a new `--endpoint` without passing `--api-key`, any
key inherited from your shell (`AUTOMEM_API_KEY` / `AUTOMEM_API_TOKEN`) or from
the agent's existing config is dropped rather than reused, and a key already
persisted in the project `.env` is removed — the MCP server loads that file at
startup, so leaving it would send the old credential to the new host. Pass
`--api-key` to set the credential for the new endpoint. A key exported with no
endpoint alongside it is not bound to anything and is still used; a re-run at
the *same* endpoint keeps the key it already has.

**Removing AutoMem:** uninstall is per-agent —
`npx @verygoodplugins/mcp-automem@latest uninstall <cursor|claude-code|codex|hermes|grok>`
(add `--clean-all` to also drop the MCP server config). OpenClaw owns its own
plugin lifecycle, so remove the AutoMem plugin from OpenClaw directly with
`openclaw plugins uninstall automem` rather than the `uninstall` command above.

Setup and uninstall back up a config file before they change it. When such a backup of
Codex, the Grok Build CLI, Hermes, Cursor or Copilot may still hold a key or token, the `codex`,
`grok`, `hermes`, `cursor`, `copilot` and `uninstall` commands name it at the end, so that
you can delete it.

**Running a host command again:** `codex`, `grok`, `cursor`, `hermes` and `copilot`
without `--endpoint` keep a connection to an MCP bridge, or a remote server that you wrote
yourself, and refresh only the rules and hooks. They print the command that switches to a
local server. `hermes` then keeps its mode and the saved API URL and key as well. If you pass `--api-key`, its memory provider gets the new key for the saved URL, and without a provider the command stops, because nothing would use the key. `claude-code` never writes a server, so it keeps one in any case, and it does not
pre-approve `delete_memory` for a bridge. `hermes --transport stdio` and
`copilot --transport stdio` also switch, and `hermes --mode provider` removes a bridge
connection that the installer made, because that mode has no MCP server. It says so.

With a local server they keep its API URL and key, also when they replace an entry of the
installer under another name. If two such entries have different values, the command stops
and asks you to set `AUTOMEM_API_URL` and `AUTOMEM_API_KEY`, or to remove one entry.

`codex`, `grok`, `hermes` and `cursor` also keep what you added to the AutoMem entry
yourself, such as tool filters and timeouts. The installer sets only the server, the
sign-in and whether the entry is switched on.

### Manual setup

Prefer to do it by hand? Follow these two steps:

1. **[Set up AutoMem service](#automem-service-setup)** - Deploy the backend (see options above)
2. **[Install MCP client](#mcp-client-setup)** - Connect your AI platforms

---

## AutoMem Service Setup

Before installing the MCP client, you need a running AutoMem service (the backend). Choose your deployment option:

### Option 1: Local Development (Recommended for Getting Started)

**Best for:** Development, testing, single-machine use, privacy-focused setups.

```bash
git clone https://github.com/verygoodplugins/automem.git
cd automem
make dev
```

Service runs at `http://localhost:8001`. It needs an API key, like a hosted one: use the `AUTOMEM_API_TOKEN` from the server's `.env` file, or `test-token` if you haven't set one (the Docker Compose fallback).

👉 **[Full Local Setup Guide](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md#local-development)**

### Option 2: Railway Cloud (Recommended for Production)

**Best for:** Multi-device access, team collaboration, always-on availability.

[![Deploy on Railway](https://railway.com/button.svg)](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md#railway-deployment)

One-click deploy with $5 free credits. Typical cost: ~$0.50-1/month.

👉 **[Full Railway Deployment Guide](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md#railway-deployment)**

### Option 3: Self-Hosted Production

**Best for:** Enterprise deployments, custom infrastructure, air-gapped environments.

Deploy via Docker Compose, Kubernetes, or any container platform.

👉 **[Deployment Options](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md#deployment-options)**

---

## MCP Client Setup

Now that your AutoMem service is running, install and configure the MCP client to connect your AI platforms.

**Supported Platforms:**

- [Claude Desktop](#claude-desktop) - Desktop AI assistant
- [Grok Build desktop app (formerly Cursor)](#cursor-ide) - AI-powered code editor
- [Claude Code](#claude-code) - Terminal coding assistant with automation hooks
- [GitHub Copilot coding agent](#github-copilot-coding-agent-githubcom) - Cloud-based coding agent on GitHub.com
- [GitHub Copilot CLI and VS Code](#github-copilot-cli-and-vs-code) - Terminal and editor with hooks and memory rules
- [OpenAI Codex](#openai-codex) - CLI, IDE, and cloud agent
- [Hermes Agent](#hermes-agent) - Nous Research terminal agent with MCP and native memory provider support
- [Grok Build CLI](#grok-build) - The `grok` terminal command, with native `~/.grok/config.toml` MCP registration
- [Grok Bot](#grok-bot) - Desktop and mobile Bots. The route we ran is the **AutoMem (remote)** plugin installed in the Grok Build desktop app (formerly Cursor), with OAuth. Mobile was not checked
- [Google Antigravity](#google-antigravity) - Desktop editor with MCP Store and raw config
- [OpenClaw](#openclaw) - Personal AI assistant with multi-platform messaging (WhatsApp, Telegram, Slack, Discord, etc.)

The one-time shell installers use the latest published npm release because a GitHub release can appear before its package reaches npm. Set `AUTOMEM_PACKAGE_SPEC` to an exact npm alias to choose the installer version explicitly.

The installer pins each local server to the release you ran. Rerun setup to upgrade an existing registration, including one that still uses `@latest`. For a marketplace plugin, update the plugin. Remote connections do not launch an npm package.

The examples use `automem-server@npm:@verygoodplugins/mcp-automem@0.21.0`. The npm alias keeps a checkout of the same version from accidentally running a different binary on your PATH. Use `npx @verygoodplugins/mcp-automem@latest config` to print the current release's settings. A version pin covers the server package only. npm still resolves its dependencies on a fresh install.

### Refresh existing memory instructions

Updating the server changes what it tells clients on reconnect. It cannot rewrite instructions already saved on your machine. After the new release is available, rerun the same setup command with the same mode, connection and target paths. Preview with `--dry-run` where available. Review custom edits inside managed sections first.

- **Codex, Grok Build CLI, Hermes and Copilot CLI** replace the marked AutoMem block on rerun. The defaults are each Codex project's `AGENTS.md`, `~/.grok/AGENTS.md`, `$HERMES_HOME/SOUL.md` and Copilot's `copilot-instructions.md`. Keep personal notes outside the markers. Repeat for each project or custom rules path.
- **File installs** refresh dedicated files such as Claude Code's startup hook, Cursor's project rule and the VS Code Copilot instructions. Keep custom rules in separate files.
- **Plugins** need the updated package. Refresh the marketplace or import source and update the installed copy. For a remote connection, the operator also needs to update the bridge. Replace manually pasted prompts such as Claude Desktop preferences yourself.
- **Check a fresh session.** Look for the instruction to link decisions to services, owners and dependencies. Use separate calls when the live store tool lacks `associations` or the server cannot confirm links. Check which memories and links already exist before retrying.

---

## Choose your connection

A host reaches AutoMem in one of three ways. All three use the same memories.

| Mode | What you enter | What the host keeps |
| --- | --- | --- |
| **Local** | REST API URL and API key | The API key |
| **Remote, OAuth** | MCP bridge URL, then you sign in on a web page | Tokens that the bridge issues, never your API token |
| **Remote, header** | MCP bridge URL and your API token | The API token, which it sends in a request header |

"Local" says where the MCP server runs: on your computer, through `npx`. The AutoMem service behind it can still be hosted.

Take the first line that fits:

1. AutoMem runs in Docker on your computer: use Local. The Docker Compose setup has no MCP bridge.
2. You have an MCP bridge with [OAuth turned on](#sign-in-with-oauth), and your host can sign in: use Remote, OAuth.
3. Your host can run `npx`: use Local.
4. Your host can only send a request header, or it runs unattended and must use the bridge: use Remote, header.

### Two URLs, two services

The REST API and the MCP bridge are two services with two addresses. Never put one in a field for the other.

| | REST API | MCP bridge |
| --- | --- | --- |
| Address | `https://<your-api-domain>` | `https://<your-mcp-domain>/mcp` |
| Used by | Local | Remote, OAuth and Remote, header |
| Installer flag | `--endpoint` | `--mcp-url` |
| Variables | `AUTOMEM_API_URL`, `AUTOMEM_API_KEY` | `AUTOMEM_MCP_URL`, `AUTOMEM_MCP_TOKEN` |

The installer checks what answers at each address. It stops, and changes no AI tool, when a flag names the wrong one. `--dry-run` does not check `--endpoint`.

### What a sign-in can do

The sign-in page of the bridge asks for your AutoMem API token and offers two kinds of access:

| Access | Recall | Store, update and link | Delete |
| --- | --- | --- | --- |
| **Read only** | Yes | No | No |
| **Read and write** | Yes | Yes | Yes, with `delete_memory` |

- With **Read only** the assistant cannot store anything. Don't pick it for a tool that should remember what you do there.
- **Read and write** includes `delete_memory`, which can also delete every memory with a given tag if the bridge supports that. The installer's Hermes entry hides this tool. The AutoMem plugin for Cursor leaves it out of its `enabledTools` list, but Cursor's desktop app (3.36.4) showed and enabled it anyway. Grok Bot does not apply `enabledTools` either: `delete_memory` is exposed there. In Cursor, Grok Bot, and the other hosts, keep the permission prompt for it, or switch the tool off there.
- A token in a header can do the same as **Read and write**.

To change the choice, or to end a sign-in on the server, see [Sign in with OAuth](#sign-in-with-oauth).

### What each host supports

| Host | Local | Remote, OAuth | Remote, header | Connect it to a bridge with |
| --- | --- | --- | --- | --- |
| [Claude Code](#claude-code) | Yes | Yes | Yes | `install`, or the `automem-remote` plugin |
| [Grok Build desktop app](#cursor-ide) (formerly Cursor) | Yes | Yes | Yes | `install`, or the `automem-remote` plugin |
| [OpenAI Codex](#openai-codex) | Yes | Yes | Yes | `install` |
| [Grok Build CLI](#grok-build), the `grok` command | Yes | Yes | Yes | `install` |
| [Hermes Agent](#hermes-agent) | Yes | Yes | Yes | `install` or `hermes`, not in provider mode |
| [GitHub Copilot CLI](#github-copilot-cli-and-vs-code) | Yes | Yes | Yes | `copilot` |
| [OpenClaw](#openclaw) | Yes | No | No | |
| [Claude connector](#claude-web-desktop-ios-android) (web, Desktop, mobile) | No | Yes | Yes | The connector form |
| [ChatGPT on the web](#chatgpt-and-grok) | No | Yes | No | The custom MCP server form |
| [Grok Bot](#grok-bot) | Yes | Yes | Not verified | **AutoMem (remote)**, installed in the Grok Build desktop app |

For OpenClaw, "No" means that the AutoMem installer and plugin have no remote setup for it. Other hosts have their own remote steps: [grok.com](#chatgpt-and-grok), [ElevenLabs Agents](#elevenlabs-agents), the [GitHub Copilot coding agent](#optional-connect-via-remote-mcp-httpsse-bridge) and [Google Antigravity](#optional-use-the-remote-mcp-sidecar-instead).

For Grok Bot, **Local** was run in November 2026 as a command-based server on the Bot computer, without the plugin. The local **AutoMem** plugin has not been checked there since AutoMem became two plugins, see [Grok Bot](#grok-bot).

### Connect with the installer

Name the tools and the bridge. OAuth is the default:

```bash
npx @verygoodplugins/mcp-automem@latest install --target existing \
  --clients codex,cursor --mcp-url "https://<your-mcp-domain>/mcp"
```

The installer writes the connection and prints the sign-in step of each tool. You do the sign-in yourself, in the tool. Add `--dry-run` to see the plan first.

Without these flags, a run in a terminal asks for the bridge when AutoMem is not on this computer: "MCP bridge URL (leave blank for a local connection)". For a new Railway server it uses the bridge of that server if OAuth is on there. If the bridge has no OAuth, the tools get a local connection and the installer says so.

To send a token instead of signing in, for example in CI, set `AUTOMEM_MCP_TOKEN` from your secret store and use `--auth header`:

```bash
npx @verygoodplugins/mcp-automem@latest install --yes --target existing \
  --clients grok --auth header --mcp-url "https://<your-mcp-domain>/mcp"
```

- The token is the `AUTOMEM_API_TOKEN` of the AutoMem server behind the bridge. The installer reads it from `AUTOMEM_MCP_TOKEN`, or asks for it in a terminal. There is no flag for it, and a URL with a token in it is refused. Other programs can read a command line, and URLs end up in logs.
- If you also set `AUTOMEM_MCP_URL`, it must name the same bridge. Otherwise the token is not used.
- Before it changes a tool, the installer tests the token with one recall. It cannot test an OAuth connection, because you sign in later.
- A run with `--yes`, or without a terminal, connects to a bridge only when `--mcp-url`, `--transport remote` or `--auth` asks for it. If the bridge cannot be used, the run stops. It does not fall back to a local connection.
- Name the tools with `--clients`. Without it, the run includes OpenClaw if that is installed, and OpenClaw needs the REST API URL as well.
- The `codex`, `grok` and `cursor` commands refuse these flags, so use `install` for them. `hermes` and `copilot` take the same three flags. `copilot` is not in the `--clients` list.
- To go back to a local connection, run `install` again with `--transport stdio`, `--target existing`, `--endpoint` and `AUTOMEM_API_KEY`.

A bridge on AutoMem 0.17 can do less than the local MCP server. It cannot replace a memory in one step, store in batches, delete by tag, add typed properties to links, or change validity dates on update. With `--auth header` the installer says so when that applies. Upgrading the bridge adds these.

**Check it with a recall.** After you connect or sign in, start a new session and ask "What do you remember about me?". The host must call `recall_memory` without an authentication error. An empty answer is fine on a new server. A health check is not enough, because it does not test the token.

---

## Remote MCP via HTTP (Sidecar)

Some clients can't run a local process. Claude on the web and on your phone, ChatGPT, ElevenLabs Agents, anything hosted that only speaks MCP over HTTPS. The remote MCP sidecar is a small service that sits next to your AutoMem API and serves the same six tools at `https://<your-mcp-domain>/mcp`. The AutoMem repo calls it the MCP bridge.

If your client can run `npx`, you don't need a bridge: its local setup is further down, with one less service to run. If you have a bridge already, [Choose your connection](#choose-your-connection) says which hosts can use it.

### Deploy the remote MCP sidecar

The AutoMem Railway template includes the sidecar, and any Docker host works too. Deployment steps and the long-form troubleshooting live in the AutoMem repo: [Remote MCP guide](https://github.com/verygoodplugins/automem/blob/main/docs/MCP_SSE.md).

The sidecar needs one variable:

- `AUTOMEM_API_URL` is the URL of your AutoMem API. On Railway, use the internal one, for example `http://memory-service.railway.internal:8001`.

The sidecar service shouldn't carry `AUTOMEM_API_TOKEN`. The Railway template puts it there for you (a reference to the API service's token), so check the sidecar's variables even if you never set one. The current sidecar never reads it, and an older one turns it into an open door (see [Older sidecars](#older-sidecars)).

The token belongs on the AutoMem API, and that's where it gets checked. From v0.17.0 the API answers `503` until `AUTOMEM_API_TOKEN` is set. A v0.16.3 or older API with no token accepts any value, in a header or on the OAuth sign-in page. Update the API along with the sidecar.

Sidecar endpoints:

- `POST /mcp` is Streamable HTTP. Use this one.
- `GET /mcp/sse` and `POST /mcp/messages?sessionId=<id>` are the old SSE transport, for clients that still need it.
- `GET /health` is the health probe.

### Send the token in a header

Every request carries your AutoMem API token in a header. Either of these works:

```text
Authorization: Bearer <AUTOMEM_API_TOKEN>
X-API-Key: <AUTOMEM_API_TOKEN>
```

**Never put the token in the URL.** The current sidecar ignores `?api_token=`, `?api_key=`, `?apiKey=`, `?token=` and `?access_token=` and answers `401`, on `/mcp` and on `/mcp/sse`. It holds no token of its own, so a request with no header gets a `401` too.

Check yours. This request carries no token:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<your-mcp-domain>/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

`401` is the right answer. `200` means anyone who has the URL can use your memory, so go to [Older sidecars](#older-sidecars) now.

### Sign in with OAuth

ChatGPT and grok.com have nowhere to put a header, so they sign in with OAuth. Claude can use OAuth or a header. Grok Bot has been tested with OAuth only. OAuth needs a sidecar on AutoMem v0.17.0 or later, and it stays off until you give the sidecar a secret.

1. Generate a secret, 32 characters or more:

   ```bash
   openssl rand -base64 48
   ```

2. Set it as `MCP_OAUTH_SECRET` on the sidecar service. Guard it like the API token. Changing it later signs every OAuth client out.
3. Give the sidecar a public domain, then redeploy it. On Railway it reads its generated domain at startup, so a domain added later needs one more redeploy. With a custom domain, or on any other host, also set `MCP_PUBLIC_URL=https://<your-mcp-domain>`.
4. Look for `oauth_enabled` in the sidecar's log. `oauth_disabled` means it has the secret but no public address.

When a client connects, it opens a page your own sidecar serves. Choose **Read and write** or **Read only**, paste your AutoMem API token and select **Connect**. The client gets tokens the sidecar issued and never sees the API token.

- **Read only** leaves the client with `recall_memory` and `check_database_health`. To change the choice, remove the connector and sign in again.
- OAuth covers `/mcp`. The old `/mcp/sse` transport still wants a header.
- Headers keep working with OAuth on, and the `curl` check above still answers `401`.
- Rotating `AUTOMEM_API_TOKEN` ends every connection, OAuth ones within the hour. To end just one, see [OAuth sign-in](https://github.com/verygoodplugins/automem/blob/main/docs/MCP_SSE.md#oauth-sign-in) in the Remote MCP guide.

### Connect a client

#### Claude (web, Desktop, iOS, Android)

1. Put your bridge's domain in this link and open it. Claude shows its **Add custom connector** dialog with the name and URL filled in. Never add a token to the link. When the guided installer connects Claude Code to your bridge with OAuth, it ends with this link, already filled in, unless it finds a connector for that bridge on your account.

   ```text
   https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=AutoMem&connectorUrl=https%3A%2F%2F<your-mcp-domain>%2Fmcp
   ```

   To type it yourself, open [your connectors](https://claude.ai/customize/connectors), select **Add**, then **Add custom connector**, and enter `https://<your-mcp-domain>/mcp`.
2. Choose how to sign in:
   - **With OAuth (recommended):** this needs [OAuth turned on](#sign-in-with-oauth) on your bridge. Pick **OAuth**, or keep it if the dialog already did, then add the connector and connect it. On the page your bridge opens, choose **Read and write** or **Read only**, paste your AutoMem API token and select **Connect**. To store memories from `claude -p`, the Agent SDK or VS Code, pick **Read and write**: [they use this connector](#the-claude-connector-in-claude-code) instead of the Claude Code plugin.
   - **With a header:** pick **API key**, send it as `Authorization: Bearer`, and paste your AutoMem API token. If your dialog has no API key option, choose **No sign-in** and add a header named `authorization` under **Request headers**, with the value `Bearer <AUTOMEM_API_TOKEN>`. Claude sends that value exactly as typed, so the `Bearer ` prefix is yours to include. Don't leave the dialog on OAuth when you're sending a header. OAuth keeps the `Authorization` header for itself.
3. Ask Claude to recall something from AutoMem, for example "What do you remember about me?", and check that it called `recall_memory`. If [the `curl` check above](#send-the-token-in-a-header) answered `401`, a recall that works proves your token is arriving. A health check doesn't, because `check_database_health` never tests the token.

Add the connector once and it follows your account into Claude Desktop, the mobile apps and [Claude Code](#the-claude-connector-in-claude-code). It brings the tools only, so add the [starter instructions](templates/CLAUDE_DESKTOP_INSTRUCTIONS.md) if you want Claude to recall in every chat.

Claude Code can start this from a terminal. Sign in there with your claude.ai account first:

```bash
claude mcp add --web AutoMem "https://<your-mcp-domain>/mcp"
```

It opens claude.ai, where you add the connector and sign in as above. In a Claude Code session that is already open, run `/reload-plugins`, then check that `/mcp` lists the connector. The command needs a paid Claude plan and Claude Code 2.1.330 or later (2.1.332 on Team and Enterprise). On Team and Enterprise, an Owner has to add the connector for the organization first.

Claude won't let you edit a connector's sign-in settings later. To change the token or the URL, remove the connector and add it again. The dialog comes in a few forms and its labels vary. Anthropic's own steps, Team and Enterprise included, are in [Add a connector that isn't in the directory](https://claude.com/docs/connectors/custom/add-unlisted).

![Claude Web Using AutoMem](screenshots/claude-ai-web-memories.jpg)
_Claude.ai connected to AutoMem via remote MCP_

![Claude iOS App](screenshots/claude-ios-app.jpeg)
_Claude mobile app connected to AutoMem via remote MCP_

#### ElevenLabs Agents

Add a custom MCP server to the agent:

- Server URL: `https://<your-mcp-domain>/mcp`
- Header: `Authorization` with the value `Bearer <AUTOMEM_API_TOKEN>`

If the agent can't use Streamable HTTP, `https://<your-mcp-domain>/mcp/sse` takes the same header.

#### Anything else that can send a header

Same two values everywhere: the `/mcp` URL and the `Authorization` header. That covers the [GitHub Copilot coding agent](#optional-connect-via-remote-mcp-httpsse-bridge), [Google Antigravity](#optional-use-the-remote-mcp-sidecar-instead), the xAI API's remote MCP tool (its `authorization` parameter, or `headers` for `X-API-Key`), and `mcp-remote` with `--header`.

#### ChatGPT and Grok

ChatGPT and grok.com have no field for a request header, so both need [OAuth turned on](#sign-in-with-oauth) first. Grok Bot has been tested with OAuth only.

ChatGPT, on the web:

1. Open **Plugins**, select the plus button, then **Add custom MCP server**.
2. Enter the server URL `https://<your-mcp-domain>/mcp`. Nothing goes after `/mcp`.
3. Set the authentication to **OAuth**.
4. Read the risk warning, tick the box to continue, and select **Create as a plugin**.
5. Sign in on the AutoMem page that opens.
6. Install the plugin ChatGPT creates. Then start a new chat, type `@`, pick the plugin and ask "What do you remember about me?". Check that it called `recall_memory`.

ChatGPT's labels move around, and which plans can add a custom MCP server is OpenAI's call. Their steps are in [Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors).

If ChatGPT connects without sending you to a sign-in page, stop. The sidecar is serving requests that carry no token. Go to [Older sidecars](#older-sidecars).

Grok:

- On grok.com, open **Connectors**, select **New Connector**, then **Custom**. Enter `https://<your-mcp-domain>/mcp` and sign in on the page that opens.
- In Grok Bot, the route we ran is the **AutoMem (remote)** plugin installed in the Grok Build desktop app (formerly Cursor), described below. To add the bridge by hand, the Grok docs describe **Add a custom connector** at the bottom of **Connect apps** in the Grok Bot desktop app: enter a **Name**, pick the type **Remote HTTPS**, enter `https://<your-mcp-domain>/mcp` as the **Server URL** and choose **Add plugin**. We have no record of a run through that form. Header auth on Grok Bot remains unverified: the Grok docs list an HTTP headers field in that form, and it has not been tried with AutoMem. Don't paste a token into chat.

The route we ran uses the **AutoMem (remote)** plugin, see [Grok Bot](#grok-bot). It connects to your MCP bridge through its **Remote MCP URL (required)** field. The other plugin, **AutoMem**, is made to run the local MCP server on the Bot computer, which needs no bridge. It has not been checked on Grok Bot since AutoMem became two plugins. Installing **AutoMem (remote)** once in Cursor with the bridge `/mcp` URL and a blank token, then OAuth sign-in, synced it automatically to Grok Bot as an HTTP connector. The OAuth session does not carry over: Grok Bot needs its own sign-in on its connect card. After that, `check_database_health` and `recall_memory` worked. The plugin leaves `delete_memory` out of its `enabledTools` list on purpose. Grok Bot does not apply that list: `delete_memory` is exposed there, as in Cursor's desktop app. The bridge's own sign-in has no such setting: **Read and write** includes `delete_memory`, and **Read only** can't store.

### If your connector URL still has a token in it

Older versions of this guide had you connect with `https://<your-mcp-domain>/mcp?api_token=...`. Stop using that URL, even if it still connects.

1. Remove the connector from the client.
2. Rotate `AUTOMEM_API_TOKEN` on your AutoMem service. Moving the token to a header doesn't retire the old URL. An [older sidecar](#older-sidecars) still accepts it, and copies of it can sit in request logs. Don't put this off if the URL was ever shared, pasted into a chat or caught in a screenshot.
3. Add the connector again with the plain URL, `https://<your-mcp-domain>/mcp`, and [send the new token in a header](#send-the-token-in-a-header).
4. Give every other client that uses the token the new value.

A ChatGPT connector can't be moved to a header. Remove it, rotate the token, then connect again [with OAuth](#chatgpt-and-grok).

### Older sidecars

Header-only auth and OAuth shipped in [AutoMem v0.17.0](https://github.com/verygoodplugins/automem/releases/tag/v0.17.0) on 2026-12-24. `ghcr.io/verygoodplugins/mcp-automem:stable`, the image the Railway template deploys, points at it now. A sidecar deployed earlier keeps the old code until it's updated. On Railway, the service's settings show an update when the tag moves.

A v0.16.3 or older sidecar differs in three ways:

- It has no OAuth, so ChatGPT and Grok can't sign in.
- It still accepts a token in the URL. Don't use that. The header works on every version.
- With `AUTOMEM_API_TOKEN` set on the sidecar service, a request with no token at all is served with that token. **Anyone who finds the URL can read and write your memories.** The Railway template sets that variable on the sidecar, so one deployed from it before v0.17.0 is in this state until you update it or remove the variable.

To close it, update the sidecar. If you can't yet, remove `AUTOMEM_API_TOKEN` from the sidecar service (not from the AutoMem API) and redeploy. Calls that carry a token keep working.

Before you remove the variable, look at the sidecar's health check path. It has to be `/health`. On v0.16.3, `/ready` answers `503` once the variable is gone, so Railway marks the new deploy failed and the fix never goes live.

Run the `curl` check above after any change. You want `401`.

### Troubleshooting (Remote MCP)

- `401` on every call means the token isn't arriving in a header. A token in the URL doesn't count.
- `403 Invalid Host` right after generating a Railway domain goes away when you redeploy the sidecar once. It reads its public domain at startup.
- `fetch failed` or connection refused usually means the AutoMem API service is missing `PORT=8001`, or `AUTOMEM_API_URL` isn't using Railway's internal DNS (`http://memory-service.railway.internal:8001`). The API's public URL works as a fallback.
- ChatGPT or Grok never opens a sign-in page? Look for `oauth_enabled` in the sidecar's log. Without it, OAuth is off or the sidecar is older than v0.17.0. See [Sign in with OAuth](#sign-in-with-oauth).
- Still stuck? Read the sidecar's logs (`railway logs --service <your-sidecar-service>`), then the troubleshooting section of the [Remote MCP guide](https://github.com/verygoodplugins/automem/blob/main/docs/MCP_SSE.md#troubleshooting).

### Guided installer

`npx @verygoodplugins/mcp-automem@latest setup` is an alias of `install`. Both open the guided installer above. `claude-code`, `cursor`, `codex`, and the other host commands stay available as scriptable writers. Print snippets again with `npx @verygoodplugins/mcp-automem@latest config`.

---

## Claude Desktop

### 1. Install MCP Server

#### Desktop Extension (Recommended)

Download the [latest AutoMem Claude Desktop extension (`.mcpb`)](https://github.com/verygoodplugins/mcp-automem/releases/latest/download/mcp-automem.mcpb). In Claude Desktop, open **Settings → Extensions → Advanced settings → Install Extension**, select the downloaded file, and follow the prompts. Set **AutoMem API URL** to your running AutoMem backend and enter its **API Key**: the `AUTOMEM_API_TOKEN` set on that server, local or hosted. Docker Compose falls back to `test-token`. Leave it blank only if an AutoMem v0.16.3 or older server has no token. Claude Desktop supplies the Node.js runtime.

The extension connects to an existing AutoMem backend, either local or hosted. It does not install or update that backend.

If migrating from manual JSON configuration, back up `claude_desktop_config.json` first. Remove only the old AutoMem entry under `mcpServers` for the same endpoint to avoid duplicate tools, preserving other servers and settings. Restart Claude Desktop after changing the config.

#### Manual JSON Configuration

Use this alternative for multiple endpoints or a custom server command. Add AutoMem to your Claude Desktop configuration:

**macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`  
**Windows**: `%APPDATA%\Claude\claude_desktop_config.json`  
**Linux**: `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "https://your-automem-instance.railway.app",
        "AUTOMEM_API_KEY": "your-automem-api-token"
      }
    }
  }
}
```

**For local development:**

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "http://127.0.0.1:8001",
        "AUTOMEM_API_KEY": "your-automem-api-token"
      }
    }
  }
}
```

### 2. Restart Claude Desktop

Restart Claude Desktop to load the MCP server.

### 3. Verify Installation

In Claude Desktop, ask:

```
Check the health of the AutoMem service
```

You should see connection status for FalkorDB and Qdrant.

### Updating the Desktop Extension

A GitHub `.mcpb` download contains a fixed version of the MCP server. **Install newer bundles manually**; restarting Claude Desktop or updating a global npm package does not replace an installed extension. Anthropic's directory-installed extensions update automatically by default, but that does not apply to this GitHub download. See [Anthropic's extension guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop).

1. Open **Settings → Extensions → AutoMem** and check the installed extension's version against the [latest GitHub Release](https://github.com/verygoodplugins/mcp-automem/releases/latest).
2. Download that release's `mcp-automem.mcpb`, then install it through **Settings → Extensions → Advanced settings → Install Extension**.
3. Review the API URL/key in the extension's settings, restart Claude Desktop, and check the installed version again.
4. Ask Claude to check AutoMem health, then recall a memory to verify authentication. `/health` is unauthenticated, so health alone does not validate the API key.

This updates the MCP bridge. Existing memories stay in the configured backend; backend upgrades follow that service's release process.

### 4. Add Personal Preferences (Optional but Recommended)

Teach Claude Desktop when to recall, store, update, and associate memories by adding the AutoMem starter template to Claude's **Personal Preferences**.

As of April 2026, Claude Desktop's UI labels this area **Personal Preferences**:

1. Open Claude Desktop.
2. Open **Settings**.
3. Go to **Profile → Personal Preferences**.
4. Paste the starter template from [`templates/CLAUDE_DESKTOP_INSTRUCTIONS.md`](templates/CLAUDE_DESKTOP_INSTRUCTIONS.md).
5. Click **Save**, then restart Claude Desktop.

The template uses short tool names such as `recall_memory`, so it works whatever your MCP server key is in `claude_desktop_config.json`.

On macOS, from this repository, you can copy just the paste-ready part of the template with:

```bash
awk 'seen { print } /^---$/ { seen = 1 }' templates/CLAUDE_DESKTOP_INSTRUCTIONS.md | pbcopy
```

![Claude Desktop with Personal Preferences](screenshots/claude-desktop-custom-instructions-3.jpg)
_Add the AutoMem starter template to Personal Preferences_

**What the template does:**

1. **Semantic-first recall:** Claude pulls preferences first, then runs one targeted semantic recall using the real nouns in your message. It avoids project tag gates on turn 1 unless the scope is explicit.
2. **Lower-noise storage:** Claude stores only durable preferences, stabilized decisions, named patterns, and significant fixes. It skips session summaries and speculative "might matter later" notes.
3. **Graph hygiene:** When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.

For the full paste-ready text, use [`templates/CLAUDE_DESKTOP_INSTRUCTIONS.md`](templates/CLAUDE_DESKTOP_INSTRUCTIONS.md). For Claude Code's `~/.claude/CLAUDE.md` path, use [`templates/CLAUDE_MD_MEMORY_RULES.md`](templates/CLAUDE_MD_MEMORY_RULES.md) instead.

![Claude Desktop Using Memory](screenshots/claude-desktop-with-instructions.jpg)
_Claude Desktop using AutoMem from Personal Preferences_

---

<a id="cursor-ide"></a>

## Grok Build desktop app (formerly Cursor)

> **Cursor is now the Grok Build desktop app.** The [rename was announced](https://grok.com/news/cursor-is-now-grok-build) on 30 November 2026. This chapter is for that app, under either name.
>
> This guide still says "Cursor" in the steps below, because the old name is still in use. The installer's option is `--clients cursor`, the app keeps its files in `~/.cursor`, and version 3.36.19, which we tested on a Mac, still calls itself Cursor.
>
> **Grok Build CLI** in the installer (`--clients grok`) is the `grok` terminal command. It has its own setup, see [Grok Build CLI](#grok-build).

### 1. Guided Install (Recommended)

From your project directory, run the installer and select **Grok Build desktop app (formerly Cursor)**:

```bash
npx @verygoodplugins/mcp-automem@latest install
```

Choose your existing AutoMem service, or follow the local/cloud setup prompts. The installer then asks how to wire Cursor.

**Plugin (default, `--cursor-mode plugin`).** The installer copies the bundled AutoMem plugin into `~/.cursor/plugins/local/automem`: the MCP server, a Cursor-native `sessionStart` recall hook, and the always-on rule. It configures the local copy with the endpoint and API key already collected by the installer, so there is no separate Cursor configuration step. If `automem` is also enabled in Claude Code, Cursor starts the memory server of that copy. It uses this saved connection when no API URL is exported or set in the project's `.env`, which needs version 0.20.0 or newer of the plugin in Claude Code and of the local MCP server. An older plugin in Claude Code does not use it. Depending on its version, memory calls in Cursor are refused or go to `http://127.0.0.1:8001`: update it there, or switch it off. An older local MCP server does not refuse. It uses `http://127.0.0.1:8001` and sends an exported API key there, so update that server first. The [plugin README](plugins/automem/README.md#cursor-and-grok-bot) has the details. The connection is saved in `cursor/connection.json` inside the local plugin (owner-only permissions on Unix). The MCP server reads that file directly; the key is not put in the plugin manifest, command arguments, or its process environment. Re-run the guided installer to change the connection. Uninstall removes the local plugin and its connection file. The installer refuses to replace a symlink or a folder that is not the AutoMem plugin. The marketplace plugins, **AutoMem** and **AutoMem (remote)**, keep their own configuration forms. The plugin's `enabledTools` list leaves out `delete_memory`, but Cursor 3.36.4 enables all six tools. Switch `delete_memory` off in Cursor if you do not want the model to use it.

**If you also have the AutoMem plugin from a Cursor marketplace**, Customize lists AutoMem twice. The installer's copy has the **Local** tag and no **Configure** button, because the installer has filled in its connection. Both copies give their server the same id, and Cursor 3.36.4 starts the marketplace one, with the connection from its own form. Keep one of the two. If you keep the marketplace one, first enter the API URL and key in its form: a blank form uses the connection saved in the Local copy, which goes away with it. The installer sees only that Cursor has downloaded such a copy at some time, so it prints a note and cannot remove it for you. **AutoMem (remote)** from the marketplace is a different plugin with its own server. Beside the installer's copy it replaces nothing. With its Remote MCP URL filled in, Cursor 3.36.19's MCP host connected both servers in our test, where both plugins were loaded from `~/.cursor/plugins/local`. Keep one of them.

If the installer finds a file-mode install as well (an AutoMem entry in `~/.cursor/mcp.json` or the marked `.cursor/rules/automem.mdc` in this project), AutoMem would load twice. An interactive run offers to remove the file install. A `--yes` run never removes it; it prints a warning with `npx @verygoodplugins/mcp-automem@latest uninstall cursor`, which removes both the file install and the plugin, so re-run the install afterwards. An AutoMem server in this project's own `.cursor/mcp.json` also loads twice; no installer writes that file and uninstall does not remove it, so the installer tells you to remove that entry by hand.

If the new or the existing connection is an MCP bridge, Cursor must end with one server. A `--yes` run then removes the other install when the installer wrote it, and says so. Of the files in your project it removes only what is exactly as this version of the installer writes it. A rule or session-start hook that you changed, or that comes from another version, stays, and the run names it. When you agree to the removal in an interactive run, the plan lists these files too, and a copy of each removed rule or script stays beside it (`.removed.<time>`). If someone else wrote or changed the entry in `~/.cursor/mcp.json`, or you decline its removal, the run leaves Cursor as it is and tells you what to do. Cursor also loads `automem` if it is installed and on in Claude Code. It looks in `~/.claude` only, whatever `CLAUDE_CONFIG_DIR` says. That copy does not use the bridge, so the installer reports a manual step: switch the plugin off in Claude Code, or give Cursor a local connection. Beside a local `--cursor-mode files` install that copy is a second AutoMem server, so the same step is reported there, also by the `cursor` command and by `migrate --to cursor`; the plugin mode works beside it if that copy is version 0.20.0 or newer, and is reported otherwise.

**Project files (`--cursor-mode files`).** If the AutoMem plugin is already installed, an interactive run offers to remove it so AutoMem loads once; a `--yes` run leaves it and warns. The installer passes the selected endpoint and API key into Cursor setup, the same as `mcp-automem cursor`, which:

- Merges an AutoMem server into `~/.cursor/mcp.json`, preserving unrelated servers and settings.
- Creates the always-on project rule `.cursor/rules/automem.mdc`.
- Merges a `sessionStart` registration into `.cursor/hooks.json` and installs `.cursor/hooks/automem-session-start.mjs`.
- Backs up changed configuration and restricts permissions on the file containing credentials.

The session-start hook supplies recall guidance through Cursor's `additional_context` response. The model calls AutoMem, decides what is durable, and stores, verifies, and associates memories during work. The rule provides a fallback when hooks are unavailable; initial recalls run once per conversation. There is no Stop hook or automatic memory storage. This setup targets the local Cursor IDE; Cursor cloud agents do not currently run `sessionStart` hooks.

Create a new Agent conversation so the session-start hook can run. In Cursor's MCP settings, confirm that the AutoMem server is enabled and exposes six tools. Ask it to check database health, then recall context relevant to your project. Current Cursor versions can discover the tools through an MCP dispatcher; the rule also includes direct tool-name examples for older versions. If the service is unavailable, restore its connection and retry; memory access should not block normal project work.

#### Connect Cursor to an MCP bridge

Cursor lists two AutoMem plugins: **AutoMem** runs the local MCP server, and **AutoMem (remote)** connects to an MCP bridge. Two ways to set up the bridge:

- **With the installer:** run `install` with `--clients cursor` and `--mcp-url`, see [Connect with the installer](#connect-with-the-installer). The installed copy holds the bridge URL, so there is no form to fill in. With `--auth header` the token is in that copy too, in its `.cursor-plugin/plugin.json` (owner-only on macOS and Linux). The `cursor` command does not take `--mcp-url`.
- **With the remote plugin's form:** open **Customize** in Cursor and import the marketplace in the Import Marketplace dialog. Set **Repository** to the full URL `https://github.com/verygoodplugins/mcp-automem` and **Scope** to **User**. Entering `verygoodplugins/mcp-automem` gave `[invalid_argument] Error`. Install **AutoMem (remote)** from the marketplace. Enter `https://<your-mcp-domain>/mcp` in **Remote MCP URL (required)**, not in **AutoMem API URL**. Leave **API token (leave blank for OAuth)** empty when your bridge supports OAuth sign-in (the default); fill it only for header-only bridges. If the catalog still lists only one AutoMem plugin, or that plugin's form still has a **Remote MCP URL** field beside the API URL, Cursor is showing the catalog it indexed earlier: refresh that marketplace, or remove it and add it again. Removing a plugin can also delete what you saved in its form, so have the URL and token ready.

Use one of the two ways, not both. The installer's copy and **AutoMem (remote)** are two plugins with two servers. With both set up for the bridge, Cursor 3.36.19's MCP host connected to it from both in our test. The marketplace **AutoMem** plugin is another case: it has the same server id as the installer's plugin copy, so Cursor starts the marketplace one and the installer's bridge connection stays unused. An install with `--cursor-mode files` is not replaced: both servers load, so keep one. Enable only one of **AutoMem** and **AutoMem (remote)**.

For OAuth, open **Customize**, then AutoMem (remote) (the installer's copy is listed as **Automem** with the **Local** tag), and sign in to `memory`. Then [check it with a recall](#connect-with-the-installer). With `--cursor-mode files` the entry goes into `~/.cursor/mcp.json` instead, and you sign in from Cursor's settings, under **Tools & MCPs**. `uninstall cursor` removes the bridge connection that the installer wrote.

Cursor also loads plugins that are enabled in Claude Code. From an `automem-remote` enabled there, Cursor 3.36.19 took the rule, the skill, the commands and the session-start hook in our test, and started no memory server. That copy has no saved form in Cursor, so its Remote MCP URL is blank. An exported `automem_mcp_url` in lower case can fill it and start a server, and on Windows we expect that of any case, so do not export that name. The rule tells the agent to say once per session that the memory tools are missing. To get a server, set up Cursor in one of the two ways above. The installer's way is the one we tested beside it. With the installer's copy beside it, Cursor loaded the rule and the hook from both plugins.

### 2. Existing Service and One-Click Setup

To configure Cursor directly against an existing service:

```bash
npx @verygoodplugins/mcp-automem@latest cursor --endpoint https://your-automem.example
```

Pass the server's `AUTOMEM_API_TOKEN` with `--api-key`, or let the installer resolve credentials. Endpoint changes do not reuse credentials belonging to a different endpoint. An existing verified AutoMem server registration is reused; conflicting names, ambiguous registrations, malformed configuration, and project overrides are reported before setup writes files.

```bash
# Specify the project name used in memory guidance
npx @verygoodplugins/mcp-automem@latest cursor --name my-project

# Preview global MCP, project rule, and hook changes without writing files
npx @verygoodplugins/mcp-automem@latest cursor --dry-run

# Custom rule directory (normally <project>/.cursor/rules)
npx @verygoodplugins/mcp-automem@latest cursor --dir .cursor/rules

# Noninteractive setup
npx @verygoodplugins/mcp-automem@latest cursor --yes
```

The one-click button adds only the global MCP server, using `npx` with a separate argument list and a local endpoint. It does not install rules or hooks:

[![Install MCP Server](https://cursor.com/deeplink/mcp-install-light.svg)](cursor://anysphere.cursor-deeplink/mcp/install?name=memory&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB2ZXJ5Z29vZHBsdWdpbnMvbWNwLWF1dG9tZW0iXSwiZW52Ijp7IkFVVE9NRU1fQVBJX1VSTCI6Imh0dHA6Ly8xMjcuMC4wLjE6ODAwMSIsIkFVVE9NRU1fQVBJX0tFWSI6IiIsIkFVVE9NRU1fQVBJX1RPS0VOIjoiIn19)

The button targets `http://127.0.0.1:8001` with blank `AUTOMEM_API_KEY` and legacy `AUTOMEM_API_TOKEN` values. Set `AUTOMEM_API_KEY` to your server's token in Cursor's MCP settings or `~/.cursor/mcp.json` (Docker Compose falls back to `test-token`), and change the endpoint for a hosted service. Then run the `cursor` command to install project rules and the session-start hook. For host behavior, see the Grok docs for the Agents Window: [MCP](https://docs.grok.com/build/agents-window/mcp) and [hooks](https://docs.grok.com/build/agents-window/hooks).

### 3. How Cursor Loads Instructions

Cursor can stack multiple instruction layers at once:

- **User Rules**: Global rules from `Cursor Settings > General > Rules for AI`
- **Project Rules**: Repo-scoped rules in `.cursor/rules/*.mdc`
- **Custom Modes**: Mode-specific instructions for plan/debug/review/refactor flows

Recommended AutoMem split:

- **User Rules**: Thin global style/autonomy/preferences recall
- **Project Rules**: Operational memory workflow for the current repo
- **Custom Modes**: Task-shape guidance only; do not restate memory policy

### 4. Global User Rules (Optional)

For cross-project preference recall and a stable collaboration baseline, copy the thin template in `templates/cursor/user-rules.md` into `Cursor Settings > General > Rules for AI`:

<details>
<summary>Click to expand: Thin Global User Rules for Cursor</summary>

- Keep responses direct, concise, and high-signal.
- If the next step is clear, reversible, and low-risk, proceed without asking.
- When collaboration style, tone, autonomy, or coding preferences materially affect the work, run a semantic recall for preferences, for example: `personal coding preferences <project-name> collaboration style`.
- Use recalled memory as context, not ground truth.
- If recalled memory conflicts with the current repo state or the latest user instruction, current evidence wins.
- Keep this layer thin. Project rules should own project-specific memory workflow.

</details>

Keep this global layer short. Project rules should continue to own recall/store/update/associate behavior and tagging. For full operational memory behavior, use project-level installation.

---

## Claude Code

The recommended install is the **AutoMem plugin** — Claude Code handles install, configuration prompts, updates and uninstall. Auto-update is off until you [turn it on](#update-the-plugin). A settings-level CLI installer remains for environments without plugin support.

### Option A: Plugin (Recommended)

Start `claude` in a terminal and enter these in that session:

```text
/plugin marketplace add verygoodplugins/mcp-automem
/plugin install automem@verygoodplugins-mcp-automem
```

At the normal shell prompt they fail with `no such file or directory: /plugin`. To stay in the shell, use the [guided installer](#guided-install-fastest), which installs the plugin and saves your URL and API key. Or run the same two steps by hand:

```bash
claude plugin marketplace add verygoodplugins/mcp-automem
claude plugin install automem@verygoodplugins-mcp-automem
```

The `claude plugin` commands don't ask for your URL and key. Enter them with `/plugin configure automem@verygoodplugins-mcp-automem` in a `claude` session.

**Using Claude Code in the Claude desktop app?** Install the plugin from a terminal in one of these ways, then start a new session in the app. Its local sessions read the same settings, so the plugin loads there too. All of these ways need the `claude` command. If your terminal can't find it, [install Claude Code](https://code.claude.com/docs/en/setup) first. For chats in Claude Desktop, see [Claude Desktop](#claude-desktop) instead.

When you enable the plugin, Claude Code prompts for:

- **AutoMem API URL** — e.g. `http://127.0.0.1:8001` or your Railway URL. Leave empty to use `AUTOMEM_API_URL` from your environment; falls back to `http://127.0.0.1:8001`.
- **AutoMem API key** — the `AUTOMEM_API_TOKEN` set on your server, local or hosted. Docker Compose falls back to `test-token`. Leave empty only if an AutoMem v0.16.3 or older server has no token. Claude Code keeps the key in its own credential store (the system keychain where there is one, otherwise ~/.claude/.credentials.json).

The guided installer does this step for you when `claude` is on your PATH: it saves the endpoint and key in Claude Code, then checks through Claude Code that the key was saved and, when a key or a non-default endpoint has to reach the server, that the installed plugin passes both to its memory server. If a check fails, the installer prints a follow-up instead of reporting success.

`AUTOMEM_API_URL` and `AUTOMEM_API_KEY` override the saved values, whether exported in your shell or set in the project's `.env` (the memory server runs in the project folder and loads that file). When `AUTOMEM_API_URL` names a different server than the saved endpoint, the saved key is not sent to it. To change the saved values later, run `/plugin configure automem@verygoodplugins-mcp-automem` inside Claude Code, or re-run the installer. Re-running the installer without a key does not clear a saved key; `claude plugin uninstall automem@verygoodplugins-mcp-automem` removes it.

The plugin bundles the MCP server, silent integration hooks (SessionStart recall plus store tracking), and the memory-management skill plus `/memory-recall`, `/memory-store`, and `/memory-health` commands. It does not register a Stop hook by default, so normal sessions end without AutoMem feedback in the chat stream.

> Tool naming: Claude Code namespaces plugin MCP tools, so they appear as `mcp__plugin_automem_memory__store_memory` (etc.) rather than `mcp__memory__*`.

**Plugin tool allow rules.** When Claude Code is on the machine (`claude` on your PATH, or an existing `~/.claude`), the guided installer adds these five allow rules to `permissions.allow` in `~/.claude/settings.json`:

```text
"mcp__plugin_automem_memory__store_memory",
"mcp__plugin_automem_memory__recall_memory",
"mcp__plugin_automem_memory__associate_memories",
"mcp__plugin_automem_memory__update_memory",
"mcp__plugin_automem_memory__check_database_health"
```

`delete_memory` is left out on purpose, so it still prompts. Don't use a `mcp__plugin_automem_memory__*` wildcard: it would pre-approve `delete_memory` too. If you install the plugin with `/plugin` instead, approve each tool on first use or add these five rules yourself.

**Migrating from the CLI installer:** remove the settings-level install first, so hooks don't fire twice and the memory tools don't appear under two servers. The guided installer does not install the plugin while an AutoMem server is still in your user settings (`claude mcp remove memory --scope user` removes one you added by hand):

```bash
npx @verygoodplugins/mcp-automem@latest uninstall claude-code --clean-all
```

`uninstall claude-code` also removes the plugin's five allow rules above, so run it before the guided installer, or re-run the installer afterwards.

#### Update the plugin

Claude Code leaves auto-update off for marketplaces like ours, so the plugin stays on the version you installed. To turn it on, run `/plugin` in Claude Code, open the **Marketplaces** tab, select `verygoodplugins-mcp-automem` and turn on auto-update. **Update marketplace** in the same menu updates the plugin once.

To update once from a terminal:

```bash
claude plugin marketplace update verygoodplugins-mcp-automem
claude plugin update automem@verygoodplugins-mcp-automem
```

For the [remote plugin](#remote-plugin-automem-remote), put `automem-remote` in the second command. A session that is already open keeps the old version until you run `/reload-plugins`.

#### Remote plugin: `automem-remote`

`automem` runs the local MCP server. To use an [MCP bridge](#choose-your-connection), install `automem-remote` instead. It has the same hooks, skill and commands, and no local server.

1. Install it in a `claude` session, not at the shell prompt:

   ```text
   /plugin marketplace add verygoodplugins/mcp-automem
   /plugin install automem-remote@verygoodplugins-mcp-automem
   ```

2. Fill in the form:
   - **Remote MCP URL**: `https://<your-mcp-domain>/mcp`. This is the bridge, not the REST API URL.
   - **Remote MCP token**: leave it empty to sign in with OAuth. Fill it only for a bridge without OAuth or for a headless run. It is the `AUTOMEM_API_TOKEN` set on your AutoMem server, and the plugin sends it in a header.
3. Turn the local plugin off if you have it. With both enabled, every memory tool appears twice:

   ```bash
   claude plugin disable automem@verygoodplugins-mcp-automem
   ```

4. Sign in, unless you filled in the token. Open `/mcp` in Claude Code, choose the `memory` server of this plugin and authenticate. Or run this in a terminal:

   ```bash
   claude mcp login plugin:automem-remote:memory
   ```

   The page asks for your AutoMem API token and for **Read only** or **Read and write**. See [What a sign-in can do](#what-a-sign-in-can-do).
5. Start a new session, ask "What do you remember about me?" and check that Claude called `recall_memory` without an authentication error.

The installer does steps 1 to 3 when `claude` is on your PATH, and then prints the sign-in command:

```bash
npx @verygoodplugins/mcp-automem@latest install --target existing \
  --clients claude-code --mcp-url "https://<your-mcp-domain>/mcp"
```

It also adds the allow rules for this plugin. They are not the ones of `automem`. If you installed with `/plugin`, approve each tool on first use or add them yourself:

```text
"mcp__plugin_automem-remote_memory__store_memory",
"mcp__plugin_automem-remote_memory__recall_memory",
"mcp__plugin_automem-remote_memory__associate_memories",
"mcp__plugin_automem-remote_memory__update_memory",
"mcp__plugin_automem-remote_memory__check_database_health"
```

`delete_memory` is left out here too, so Claude Code asks before it runs.

- If your claude.ai account has a connector for the same bridge, see [The Claude connector in Claude Code](#the-claude-connector-in-claude-code).
- Claude Code cannot clear a saved token. To go from a token to OAuth, uninstall this plugin and install it again. The installer does that for you.

To remove it, with the token saved for it:

```bash
claude plugin uninstall automem-remote@verygoodplugins-mcp-automem
```

`npx @verygoodplugins/mcp-automem@latest uninstall claude-code` removes it too, together with the settings-level hooks and the allow rules of both plugins. It leaves the local plugin itself as it is. If that one is off, turn it on again with `claude plugin enable automem@verygoodplugins-mcp-automem`.

#### The Claude connector in Claude Code

A [Claude connector](#claude-web-desktop-ios-android) loads in Claude Code too, when you're signed in there with the same claude.ai account. It doesn't load when Claude Code runs on an API key or a provider such as Amazon Bedrock.

The connector brings the memory tools and nothing else. The hooks, skill and commands come from a plugin, and which one you pick decides whether the tools double up:

- **`automem-remote` with the same bridge URL:** a terminal session uses the plugin's server and hides the connector. `claude -p`, the Agent SDK and VS Code use the connector instead, so one signed in as **Read only** can't store memories there. Claude's docs don't cover the desktop app's Code tab, so you may see both there.
- **The local `automem` plugin:** to Claude Code this is a different server, so every memory tool appears twice. Switch to `automem-remote` to keep one connection, or turn the connector off.

To turn the connector off in a terminal session, use `/mcp`, which covers the current project only. In the desktop app, click **Customize** or **Plugins** in the sidebar and open **Connectors**. Disconnecting it there affects Claude on the web and your phone too, because the connector belongs to your account.

### Option B: CLI installer (settings-level)

For locked-down environments without plugin support, or if you prefer hooks and permissions written directly into `~/.claude/`:

#### 1. Configure MCP Server

Add AutoMem to `~/.claude.json`:

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "http://127.0.0.1:8001",
        "AUTOMEM_API_KEY": "your-automem-api-token"
      }
    }
  }
}
```

For an MCP bridge, don't add this entry. Run the installer with `--claude-code-mode settings` and `--mcp-url`, see [Connect with the installer](#connect-with-the-installer). It adds the server `memory` for your user, and the hooks and permissions of step 2. Sign in with `claude mcp login memory`.

#### 2. Install hooks and permissions

```bash
npx @verygoodplugins/mcp-automem@latest claude-code
```

This installs the hook scripts and merges the six `mcp__memory__*` tool permissions into `~/.claude/settings.json` so Claude can use memory tools without asking. The default profile registers only SessionStart recall and PostToolUse store tracking; the Stop storage nudge script is installed but not registered, so session end stays silent. That permission list is everything the installer grants — it no longer ships any `Bash(*)`, file-tool, or `deny`/`ask` entries. While your `~/.claude.json` has a remote MCP server named `memory`, for you or for one of your projects, the rule for `mcp__memory__delete_memory` is not added, so Claude Code asks before that tool deletes a memory. The same holds while that file cannot be read, and the command says so. A rule for it that is already there stays, with one exception: while Claude Code uses the MCP bridge that the installer connected, the command removes that rule and says so.

To opt back into the visible Stop storage nudge:

```bash
npx @verygoodplugins/mcp-automem@latest claude-code --profile nudged
```

Re-running setup is also the supported migration path for legacy installs: the default silent merge removes the managed AutoMem Stop nudge from settings unless you pass `--profile nudged`, and removes retired hooks in every historical spelling — the old `session-memory.sh` Stop entry, the mechanical `capture-*.sh` PostToolUse hooks, and the queue Stop machinery (`queue-cleanup.sh` plus the `mcp-automem queue` drainer in its npx and bare-CLI forms; nothing writes to the queue anymore, so draining it per-session was dead weight). It also deletes the retired script files those hooks used from `~/.claude/hooks` and `~/.claude/scripts`, collapses duplicate hook registrations, and strips the four hook-era permission grants the old template shipped for that machinery (`Bash(python3:*)`, `Bash(python:*)`, `Bash(py:*)`, `Bash(jq:*)`). Generic grants like `Bash(git:*)` or `Edit` that earlier templates added are treated as user-owned and never touched — remove them yourself if you don't want them. Hooks the installer didn't author are never touched, and a backup (`settings.json.bak`, numbered if needed) is written before any change. The `mcp-automem queue` CLI remains available for manually draining a queue file.

> Windows compatibility note: the Claude Code hook payload remains Bash-based. On Windows, use a POSIX shell environment such as Git Bash, MSYS2, or WSL with `bash` available (the hooks are pure bash+sed — Python and jq are no longer required). This is not full native Windows hook support yet.

Or manually add the permissions to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "mcp__memory__store_memory",
      "mcp__memory__recall_memory",
      "mcp__memory__associate_memories",
      "mcp__memory__update_memory",
      "mcp__memory__delete_memory",
      "mcp__memory__check_database_health"
    ]
  }
}
```

### Add Memory Rules (both options)

Append memory instructions to `~/.claude/CLAUDE.md`:

```bash
cat templates/CLAUDE_MD_MEMORY_RULES.md >> ~/.claude/CLAUDE.md
```

This teaches Claude when to recall (session start, before decisions) and what to store (decisions, patterns, insights).

### Verify Installation

Ask Claude Code:

```
Check the health of the AutoMem service
```

Then ask "What do you remember about me?". Only a recall tests your key or sign-in.

See **[Claude Code Integration Guide](templates/CLAUDE_CODE_INTEGRATION.md)** for more details.

### Tool search and deferred loading

Claude Code defers MCP tool schemas behind its `ToolSearch` tool by default. The AutoMem server marks `store_memory`, `recall_memory`, and `associate_memories` as always-loaded (via `anthropic/alwaysLoad` in each tool's `_meta`), so the tools the memory rules invoke on every session are available without a search step on Claude Code v2.1.121+. The maintenance tools (`update_memory`, `delete_memory`, `check_database_health`) stay deferred and are discovered on demand.

On older Claude Code versions, you can load the whole server upfront instead by setting `"alwaysLoad": true` on the server entry in `~/.claude.json`:

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "alwaysLoad": true
    }
  }
}
```

---

## GitHub Copilot coding agent (GitHub.com)

GitHub Copilot coding agent on GitHub.com supports MCP servers configured per repository.

### Plans and availability

- **Copilot Pro / Pro+**: Copilot coding agent is enabled by default.
- **Copilot Business / Enterprise**: Copilot coding agent and third-party MCP servers are disabled by default and must be enabled by an admin (policies: **Copilot coding agent** and **MCP servers on GitHub.com**).

References:

- [Copilot coding agent access management](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/access-management)
- [Add Copilot coding agent to an organization](https://docs.github.com/en/copilot/how-tos/administer-copilot/manage-for-organization/add-copilot-cloud-agent)
- [Extend Copilot coding agent with MCP](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/extend-cloud-agent-with-mcp)

### 1. Create a Copilot environment secret (recommended)

For API keys, use the repository's Agents secrets (instead of pasting secrets into JSON). GitHub Copilot MCP configuration supports passing secrets to a local MCP server via environment variables.

Create an Agents secret named `COPILOT_MCP_AUTOMEM_API_KEY` with your AutoMem API key.

### 2. Add the MCP configuration to your repository

In your GitHub repository: **Settings → Copilot → Coding agent → MCP configuration**, paste:

```json
{
  "mcpServers": {
    "memory": {
      "type": "local",
      "tools": ["*"],
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "https://xxxx.up.railway.app",
        "AUTOMEM_API_KEY": "$COPILOT_MCP_AUTOMEM_API_KEY"
      }
    }
  }
}
```

**Notes:**

- `AUTOMEM_API_URL` must be reachable from GitHub's hosted environment (so `localhost` typically won't work).
- GitHub Copilot coding agent supports MCP **tools** (not resources/prompts), and supports MCP server types `"local"`, `"http"`, and `"sse"`.

### Optional: organization/enterprise-level setup (custom agents)

GitHub also supports organization/enterprise-level custom agents stored in a `.github-private` repository (with agent profiles in an `agents/` directory). Organization/enterprise owners can configure MCP servers in those agents via YAML front matter (`mcp-servers`), while repository-level agents (in the `.github/agents/` directory — note: `.github` is intentionally lowercase) can only use MCP servers configured in the repository settings above.

### Optional: connect via remote MCP (HTTP/SSE “bridge”)

If you deploy the optional remote MCP sidecar (see “Remote MCP via HTTP” in the README), you can connect Copilot to it via `"http"` (Streamable HTTP) or `"sse"`.

Example (Streamable HTTP):

```json
{
  "mcpServers": {
    "memory": {
      "type": "http",
      "url": "https://<your-mcp-domain>/mcp",
      "tools": ["*"],
      "headers": {
        "Authorization": "$COPILOT_MCP_AUTOMEM_AUTH_HEADER"
      }
    }
  }
}
```

Create a `COPILOT_MCP_AUTOMEM_AUTH_HEADER` Agents secret with the full header value (for example: `Bearer <AUTOMEM_API_TOKEN>`).

## GitHub Copilot CLI and VS Code

GitHub Copilot CLI and VS Code Copilot both use the Copilot config directory (`$COPILOT_HOME` when set, otherwise `~/.copilot/`) and the same hooks system. The `copilot` setup command installs hooks, support scripts, and memory rules that work in both surfaces.

For details on how hooks work across both surfaces, see the [hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference).

### 1. Configure MCP Server

The MCP server config lives in different places for CLI vs VS Code:

**Copilot CLI** -- add to `$COPILOT_HOME/mcp-config.json` or `~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "automem": {
      "type": "local",
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "http://127.0.0.1:8001",
        "AUTOMEM_API_KEY": "your-automem-api-token"
      },
      "tools": ["*"]
    }
  }
}
```

> **Note:** Copilot CLI does not support `${env:...}` variable interpolation in
> `mcp-config.json` -- that syntax is VS Code-only. Environment variables set in
> your shell (e.g. `AUTOMEM_API_KEY`) are inherited by the MCP server process
> automatically, so you can omit them from the `env` block. Only include values
> that are not already in your shell environment.

**VS Code** -- add to `.vscode/mcp.json` (workspace) or VS Code user settings:

```json
{
  "servers": {
    "automem": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "http://127.0.0.1:8001",
        "AUTOMEM_API_KEY": "your-automem-api-token"
      }
    }
  }
}
```

**MCP bridge** -- the `copilot` command registers it in the Copilot CLI `mcp-config.json`:

```bash
npx @verygoodplugins/mcp-automem@latest copilot --mcp-url "https://<your-mcp-domain>/mcp"
```

Then sign in from Copilot CLI with `/mcp auth automem` and [check it with a recall](#connect-with-the-installer). With `--auth header` the command reads the token from `AUTOMEM_MCP_TOKEN` and saves it in `mcp-config.json` as plain text, because Copilot CLI expands no variables there. The file is owner-only on macOS and Linux. Keep the token out of files that you commit. We have not verified that VS Code reads this file.

### 2. Install Hooks and Memory Rules

```bash
npx @verygoodplugins/mcp-automem@latest copilot --yes
```

This installs:
- **The `automem` server** in the Copilot CLI `mcp-config.json`, unless a remote one is there already. The run stops when AutoMem is registered under a name of your own, so that no memory tool appears twice
- **Hook JSON files** into `$COPILOT_HOME/hooks/` or `~/.copilot/hooks/` (session-start recall, a `postToolUse` store tracker, and -- with `--profile full` -- an opt-in `agentStop` storage nudge)
- **Support scripts** (bash + PowerShell) into `$COPILOT_HOME/scripts/` or `~/.copilot/scripts/`
- **Memory rules** into both `copilot-instructions.md` (CLI) and `instructions/automem.instructions.md` (VS Code) inside the target Copilot directory

Re-running the command also deletes the orphaned files from the retired session-summary + build/test/deploy capture + queue machinery left behind by older installs (parity with the Claude Code side).

| Option | Default | Description |
|--------|---------|-------------|
| `--format cli\|vscode\|both` | `both` | Which memory rules and hook event names to install. `cli` = camelCase hooks + CLI rules only. `vscode` = PascalCase hooks + VS Code rules only. `both` = both hook event spellings + both rule sets. |
| `--profile lean\|full` | `lean` | `lean` (default, silent) = session-start recall + `postToolUse` store tracker. `full` = adds the opt-in `agentStop` storage nudge that re-wakes the agent for one closing turn (once per session) when nothing durable was stored. |
| `--dir <path>` | `$COPILOT_HOME` or `~/.copilot` | Target installation directory |
| `--endpoint <url>` | `$AUTOMEM_API_URL`, the saved one, or `http://127.0.0.1:8001` | REST API for the local MCP server. The key is read from `AUTOMEM_API_KEY`, never from a flag |
| `--mcp-url <url>` | | Connect to this MCP bridge instead of the local MCP server |
| `--transport stdio\|remote` | `stdio`, or the bridge connection that is there | `stdio` switches from a bridge back to the local MCP server |
| `--auth oauth\|header` | `oauth` | Sign in to the bridge, or send the token from `AUTOMEM_MCP_TOKEN` |
| `--dry-run` | | Preview changes without writing files |
| `--yes` | | Skip confirmation prompts |
| `--quiet` | | Suppress output |
| `--help`, `-h` | | Print the usage block and exit without installing |

> **Nudge note:** Copilot's `agentStop` output contract is `{decision, reason}` -- a `block` decision re-prompts the agent using `reason`. Unlike Claude Code's `Stop` hook it cannot inject hidden, non-prompting context, so the storage nudge is opt-in (`--profile full`) only; the default `lean` install keeps session end silent. The nudge fires at most once per session and only after a substantive session (>= 5 `user.message` turns in the transcript).

> **Windows note:** All hook templates invoke PowerShell with `-NoProfile` to prevent profile output from corrupting hook JSON payloads. This matches how bash hooks work (non-interactive `bash script.sh` skips `~/.bashrc`). If your hook scripts need something from your profile (custom PATH entries, modules), move that setup into the hook script itself or into environment variables.

> **After the install:** Copilot asks you to approve the AutoMem tools on first use in each project, and saves that in `permissions-config.json` in the Copilot config directory. If VS Code shows every memory tool twice, remove the AutoMem entry from `.vscode/mcp.json` or from your VS Code settings.

### 3. Verify Installation

In a Copilot CLI or VS Code Copilot session, ask:

```
Check the health of the AutoMem service
```

### 4. Uninstall

```bash
npx @verygoodplugins/mcp-automem@latest uninstall copilot --yes
```

This also removes the AutoMem server that the installer wrote to the target Copilot `mcp-config.json`. A local server is removed also if you renamed it. A bridge connection that you renamed stays, and so does an AutoMem server that you changed or wrote yourself. The command names what stays. Remove such an entry by hand: it can still hold a working token or key. Add `--clean-all` to also remove an AutoMem server that you named `memory`, and any other server named `automem`.

---

## OpenAI Codex

OpenAI Codex is an AI coding assistant with CLI, IDE, and cloud agent support. AutoMem enables Codex to remember project context, coding patterns, and past decisions.

### 1. Install Codex CLI

If you haven't already, install Codex:

```bash
# Using npm
npm install -g @openai/codex

# Or using Homebrew (macOS)
brew install codex
```

### 2. Authenticate

```bash
codex
# Sign in with your ChatGPT account when prompted
# Requires ChatGPT Plus, Pro, Team, Edu, or Enterprise
```

### 3. Configure MCP Server

The guided installer configures Codex with the connection you provide:

```bash
npx @verygoodplugins/mcp-automem@latest install --clients codex
```

For an existing connection, you can also run `npx @verygoodplugins/mcp-automem@latest codex`.
It uses `AUTOMEM_API_URL` and `AUTOMEM_API_KEY` from your environment when set,
or defaults to `http://127.0.0.1:8001`. Pass `--endpoint` to select a different
service, or `--dir` to select a Codex home.

The installer writes a `memory` MCP entry to `~/.codex/config.toml`, stores the
endpoint and API key in `~/.codex/automem/connection.json`, and adds memory rules
to the current project's `AGENTS.md`. If `CODEX_HOME` is set, it uses that directory
instead of `~/.codex`. On POSIX systems, the connection file is restricted to the
current user (`0600`); Windows uses the directory's inherited access controls.
The API key is not included in the Codex MCP entry or the welcome message.
Codex starts the MCP server from its private AutoMem directory and clears inherited
AutoMem credential variables so the project `.env` is not loaded by that server.
Other Codex settings and MCP servers are preserved. If a non-AutoMem server already
uses the name `memory`, setup reports the conflict and leaves that entry in place.

Uninstall with `npx @verygoodplugins/mcp-automem@latest uninstall codex`. It removes the
AutoMem MCP entry, private connection file, and this project's marked rules block.
Configuration backups are retained; a backup of an older entry containing a key is
restricted to the current user on POSIX. For a custom Codex home, set `CODEX_HOME`
to that directory when uninstalling. If you set it up with `codex --dir <folder>`,
`uninstall codex --dir <folder>` cleans that folder as well as the usual Codex home.
Without a Codex setup in it, the folder is only the project whose `AGENTS.md` is cleaned.
An AutoMem server that you renamed is removed too. One that you also changed is left,
together with the connection file it uses, and the command names it in a warning.

For a manual configuration, add the following to `~/.codex/config.toml`. A key
entered directly in this file is stored as plaintext; restrict the file to your
account. The installer uses the separate connection file described above.

```toml
[mcp_servers.memory]
command = "npx"
args = ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"]

[mcp_servers.memory.env]
AUTOMEM_API_URL = "https://your-automem-instance.railway.app"
AUTOMEM_API_KEY = "your-automem-api-token"
```

**For local development:**

```toml
[mcp_servers.memory]
command = "npx"
args = ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"]

[mcp_servers.memory.env]
AUTOMEM_API_URL = "http://127.0.0.1:8001"
AUTOMEM_API_KEY = "your-automem-api-token"
```

**Using local build (for development):**

```toml
[mcp_servers.memory]
command = "/opt/homebrew/bin/node"  # or "/usr/bin/node" on Linux
args = ["/path/to/mcp-automem/dist/index.js"]

[mcp_servers.memory.env]
AUTOMEM_API_URL = "https://your-automem-instance.railway.app"
AUTOMEM_API_KEY = "your-automem-api-token"
```

**MCP bridge.** Run `install` with `--clients codex` and `--mcp-url`, see [Connect with the installer](#connect-with-the-installer). The `codex` command does not take `--mcp-url`. By hand, use this entry in `~/.codex/config.toml` instead of the ones above:

```toml
[mcp_servers.memory]
url = "https://<your-mcp-domain>/mcp"
```

Then sign in and start a new session:

```bash
codex mcp login memory
```

With `--auth header` the installer saves the token in the owner-only file `~/.codex/automem/mcp-headers.json`. If your Codex cannot read it from there, and always on Windows, the installer does not save it. It lists a manual step instead, and exits with code 1: export `AUTOMEM_MCP_TOKEN` before you start Codex.

### 4. Start a Codex session

Start a new Codex session to load the connection. The guided installer can launch
the optional welcome conversation immediately after setup.

### 5. Verify Installation

Ask Codex:

```text
Check the health of the AutoMem service
```

You should see connection status for FalkorDB and Qdrant.

Then ask "What do you remember about me?". Only a recall tests your key or sign-in.

### How to Use with Codex

**In the CLI:**

```bash
cd ~/Projects/my-app

# Ask Codex to use memory
codex "What were the key decisions made in this project last week?"
```

**In the IDE:**

- Open Codex panel in your editor
- Ask questions that leverage memory
- Codex will automatically use AutoMem tools when relevant

**In Cloud Agent:**

- Launch tasks from [chatgpt.com/codex](https://chatgpt.com/codex/)
- Connect the cloud environment to the same reachable AutoMem service to use the
  memories available to your local CLI and IDE.

### Memory Best Practices for Codex

**Store project-scoped memories with bare tags:**

```javascript
mcp__memory__store_memory({
  content: "Implemented OAuth flow using NextAuth.js in my-app",
  type: "Pattern",
  tags: ["my-app", "auth", "nextauth"],
  importance: 0.8,
  confidence: 0.8,
});
```

**Store architectural decisions:**

```javascript
mcp__memory__store_memory({
  content:
    "Decided to use server components for data fetching in Next.js 14. Reason: Better performance and SEO.",
  type: "Decision",
  tags: ["decision", "my-app", "nextjs"],
  importance: 0.9,
  confidence: 0.9,
});
```

**Recall preferences first, then semantic task context:**

```javascript
mcp__memory__recall_memory({
  tags: ["preference"],
  limit: 20,
  sort: "updated_desc",
  format: "detailed",
});

mcp__memory__recall_memory({
  query: "setup instructions deployment process Railway Next.js",
  tags: ["my-app"],   // drop if the slug is ambiguous
  time_query: "last 90 days",
  limit: 30,
  format: "detailed",
});
```

### Integration with GitHub

Since Codex integrates with GitHub repositories:

- Memories persist across branches
- Track decisions made during PRs
- Remember why code was written a certain way
- Recall past discussions about implementations

**Example workflow:**

1. Codex analyzes PR and stores key decisions
2. Future coding sessions recall those decisions
3. Consistent implementation across team members

### Cross-Platform Memory Sync

Memories stored in Codex are available in:

- Cursor IDE (via AutoMem MCP)
- Claude Code (via AutoMem MCP)
- Claude Desktop (via AutoMem MCP)

Use consistent project names and tags across platforms.
Use consistent **bare** project slugs and category tags across platforms; avoid platform tags and date tags.

---

## Hermes Agent

Hermes can use AutoMem either as normal MCP tools, as Hermes' native memory provider, or as both. The default is MCP-only because it exposes one explicit tool path and avoids collisions with Hermes' built-in memory tools.

Hermes memory providers are **exclusive plugins**. That means they are activated through `memory.provider`, not through `plugins.enabled`. If `hermes plugins list` shows AutoMem as `not enabled` or `exclusive plugin`, that is expected for provider mode. Use `hermes memory status` as the source of truth.

AutoMem integrations use one shared AutoMem recall blueprint across hosts: preference recall first, one semantic task-context recall with a 90-day window, and debug/topic-shift recall only when triggered. Instruction-driven hosts use the **rules profile** (`20 / 30 / 20` for preference/context/debug limits). Runtime provider hosts use the **provider profile** (`5 / 10 / 10`) so injected context stays compact while preserving the same recall semantics.

### 1. Choose an install mode

```bash
# MCP tools only: exposes mcp__automem__recall_memory, mcp__automem__store_memory, etc.
npx @verygoodplugins/mcp-automem@latest hermes --mode mcp

# Native memory provider: activates AutoMem through memory.provider.
npx @verygoodplugins/mcp-automem@latest hermes --mode provider

# Advanced: native ambient recall plus MCP write/recall tools.
npx @verygoodplugins/mcp-automem@latest hermes --mode both
```

`--mode both` keeps explicit tools on the MCP path only and writes `AUTOMEM_HERMES_PROVIDER_TOOLS=false` so Hermes does not expose duplicate `automem_*` provider tools.

Every mode uses the server name `automem`. If a local server of another kind has that name, the command replaces it (provider mode removes it) and prints where the backup with the old entry is.

**MCP bridge.** `--mode mcp` can connect to an MCP bridge instead of the local MCP server:

```bash
npx @verygoodplugins/mcp-automem@latest hermes --mode mcp --mcp-url "https://<your-mcp-domain>/mcp"
hermes mcp login automem
```

With `--auth header` the token comes from `AUTOMEM_MCP_TOKEN` and is saved in `$HERMES_HOME/.env`. The memory provider always uses the REST API, so `--mode provider` refuses a bridge, and `--mode both` needs `AUTOMEM_API_URL` and `AUTOMEM_API_KEY` as well. If you use the guided installer, add `--hermes-mode mcp`: in a terminal it otherwise suggests the provider. After `hermes mcp test automem`, [check it with a recall](#connect-with-the-installer).

#### Where the rules live

Every mode installs the AutoMem memory rules into **`$HERMES_HOME/SOUL.md`** (default `~/.hermes/SOUL.md`), inside a `<!-- BEGIN AUTOMEM HERMES RULES -->` … `<!-- END AUTOMEM HERMES RULES -->` block. Hermes loads `SOUL.md` from `HERMES_HOME` into every session, whatever directory the session runs in. Your own persona text outside the block is preserved; re-running the installer replaces only the block, so it is safe to repeat or to switch modes.

Hermes reads `AGENTS.md` only from the session's working-directory chain (git root down to the cwd), never from `HERMES_HOME`. Earlier releases wrote the rules to `$HERMES_HOME/AGENTS.md`, where Hermes never loaded them. Setup now strips that legacy block (and deletes the file if nothing else was in it, keeping a `.bak` backup), and leaves the file alone if its markers are malformed.

If `SOUL.md` does not exist yet, setup creates it with just the AutoMem block. Hermes seeds its default persona only into a missing `SOUL.md`, so add your own persona above the block if you want one. Pass `--rules <path>` to write the block somewhere else; note Hermes only loads that file if it is one of its context files for the session.

### 2. Verify

```bash
# MCP mode
hermes mcp test automem

# Provider or both mode
hermes memory status
hermes automem doctor
```

Then restart Hermes and ask it to check AutoMem health. In MCP mode, Hermes should expose `mcp__automem__check_database_health` and should not expose `delete_memory` by default.

In provider mode, `hermes memory status` should show `Provider: automem` and `Status: available`. `hermes automem doctor` checks the configured AutoMem `/health` endpoint and runs a small recall-prefetch probe. Recall context is injected into the model payload before a turn; Hermes does not print that context in the terminal UI by default.

Provider explicit recall is capped at 10 results in Hermes provider mode to keep accidental broad recalls from flooding a model turn. Ambient provider prefetch uses the provider profile: up to 5 preference memories, 10 task-context memories, and 10 debug memories, with the same 90-day task-context window used by the rules profile.

### 3. See what recall injects

Provider recall is injected into the model payload before each turn and is **not printed** in the terminal. To see the exact block AutoMem sends, run `debug-recall` with any prompt:

```bash
hermes automem debug-recall "what do you remember about my setup?"
```

Hermes debug logs intentionally report only section counts and recall status, not memory content. `debug-recall` is the supported way to inspect the actual `<memory-context>` block. First-turn task-context recall uses the cwd project tag only when the prompt is not an explicit/general memory ask, or when that prompt names the cwd project. For general questions like `do we like Example Contact?`, Hermes drops the cwd tag and relies on semantic recall instead of hard-gating to the current repo.

![Hermes injected memory-context block](screenshots/hermes-injected-context.png)
_The real `<memory-context>` block — preferences first, then task context — that ambient recall injects ahead of the turn. Add `--raw` for the unfenced text. (Shown against a synthetic demo dataset.)_

Once recall is wired up, a one-shot turn answers straight from it. Here the staging port exists only in the recalled memory, so a correct answer is proof that recall fired:

![Hermes answering from recalled memory](screenshots/hermes-live-session.gif)
_`hermes -z` pulls the seeded fact out of recall and answers `Port 7341`._

> Maintainers: both visuals are regenerated against an isolated, freshly seeded demo stack with `npm run docs:hermes` (see `scripts/build-hermes-demos.mjs`). They never capture a personal corpus.

### 4. Uninstall

```bash
npx @verygoodplugins/mcp-automem@latest uninstall hermes

# Preview without changing files
npx @verygoodplugins/mcp-automem@latest uninstall hermes --dry-run

# Strip the AutoMem rules block from a custom rules file
# (mirrors `hermes --rules <path>` at install time; defaults to $HERMES_HOME/SOUL.md)
npx @verygoodplugins/mcp-automem@latest uninstall hermes --rules /path/to/rules.md
```

The Hermes uninstaller removes AutoMem's current config and known pre-release install targets, including `mcp_servers.automem`, AutoMem-owned `mcp_servers.memory`, `memory.provider: automem`, `$HERMES_HOME/plugins/automem`, AutoMem Hermes rules, and AutoMem keys in `$HERMES_HOME/.env`. By default it strips the rules block from `$HERMES_HOME/SOUL.md` and from the legacy `$HERMES_HOME/AGENTS.md`, keeping everything else; a file left holding nothing but the block is deleted (with a `.bak` backup) so Hermes can seed its default persona again. Pass `--rules <path>` if you installed the rules block into a non-default file so the uninstaller strips only that file.

Hermes setup also removes a stale AutoMem Codex rules block from `$HERMES_HOME/AGENTS.md`. That pre-release block mentioned Codex/Claude-style `mcp__memory__*` tool names and can steer provider-only Hermes sessions toward the wrong namespace.

### Troubleshooting

If Anthropic returns `tools: Tool names must be unique`, Hermes is seeing two explicit AutoMem tool surfaces. The usual pre-release cause is a stale `mcp_servers.memory` AutoMem entry combined with `mcp_servers.automem` or provider tools. Run:

```bash
npx @verygoodplugins/mcp-automem@latest uninstall hermes
npx @verygoodplugins/mcp-automem@latest hermes --mode mcp
```

For advanced `both` mode, confirm `$HERMES_HOME/.env` contains `AUTOMEM_HERMES_PROVIDER_TOOLS=false`.

If provider mode appears active but recall still seems absent, run:

```bash
AUTOMEM_HERMES_DEBUG=true hermes
```

Then check the Hermes logs for AutoMem prefetch diagnostics. The debug path reports counts and endpoint status only; it does not dump memory content or secrets.

---

## Grok Bot

> **Remote OAuth on Grok Bot was verified on 2026-12-30**, through the [Grok Build desktop app](#cursor-ide) (formerly Cursor). Importing the marketplace in that app's Import Marketplace dialog works with the full repository URL `https://github.com/verygoodplugins/mcp-automem`; entering `verygoodplugins/mcp-automem` gave `[invalid_argument] Error`. Installing **AutoMem (remote)** once in Cursor with the bridge `/mcp` URL and a blank token, then OAuth sign-in, works; the plugin synced automatically to Grok Bot as an HTTP connector. The OAuth session does not carry over: Grok Bot needs its own sign-in on its connect card. After that, `check_database_health` and `recall_memory` worked. Grok Bot does not apply `enabledTools`: `delete_memory` is exposed there, as in Cursor desktop. Header auth on Grok Bot remains unverified: only OAuth has been tested there.

Grok Bot is separate from the `grok` command. The Grok docs say that its desktop and mobile apps share account-level connections and one cloud Bot computer, and that a command-based MCP server runs on that computer, not on your phone or your Mac. Mobile was not checked. `localhost` on the Bot computer is not your machine: use an HTTPS AutoMem URL reachable from the cloud, such as your Railway deployment.

Grok Bot uses plugins in Cursor's format. **AutoMem** ships `plugins/automem/.cursor-plugin/plugin.json`: the **AutoMem** display name and logo, a `variables` form for **AutoMem API URL** and **AutoMem API key**, an always-on memory rule (`rules/automem.mdc`), and a Cursor-native `sessionStart` hook. Its MCP server is the local `npx` process. **AutoMem (remote)** ships `plugins/automem-remote/.cursor-plugin/plugin.json`: an HTTP `url` only, a form for **Remote MCP URL (required)** and **API token (leave blank for OAuth)**, and the same rule and hook. Both manifests name the server `memory`. Cursor's MCP host lists it as `plugin-automem-memory` or `plugin-automem-remote-memory`. In the 2026-12-30 check the entry on Grok Bot was recorded as server `user-Memory`. Each plugin's `enabledTools` list leaves out `delete_memory`, because a Bot that reads mail and web pages is prompt-injectable and delete-by-tag has no dry run; corrections go through `update_memory` instead. Grok Bot does not apply that list: `delete_memory` is exposed there, as in Cursor's desktop app. Claude Code keeps using `.claude-plugin/plugin.json` and its `userConfig` fields. Enable only one of the two plugins.

### Install and configure

This route was run on 2026-12-30. It needs an MCP bridge with [OAuth turned on](#sign-in-with-oauth). "Cursor" in these steps is the [Grok Build desktop app](#cursor-ide).

1. In Cursor, import this repository's marketplace and install **AutoMem (remote)**. The steps are under [Connect Cursor to an MCP bridge](#connect-cursor-to-an-mcp-bridge), in **With the remote plugin's form**. Do not also run the installer for Cursor: its copy is a second plugin with a second server. Enter the bridge `/mcp` address in **Remote MCP URL (required)** and leave **API token (leave blank for OAuth)** empty. A filled token was not part of that run. Sign in to `memory` in Cursor.
2. Open Grok Bot. We expect that it must be signed in to the same account as Cursor. The run did not record that. The connection showed up there by itself, as an HTTP connector. Grok Bot still needs its own OAuth sign-in on its connect card: the sign-in from Cursor does not carry over.
3. In a new conversation, ask the Bot to check AutoMem database health and recall a memory. An installed badge alone does not prove that the connection works.

The two form fields were renamed after that run. They were **Remote MCP URL** and **Remote MCP token** then.

Two things were not checked. One is adding either plugin from inside Grok Bot, on desktop or on mobile. The other is the **AutoMem** plugin on Grok Bot since AutoMem became two plugins. The Grok docs put apps and plugins under **Connect apps**.

**The local plugin.** **AutoMem** is made to run the local MCP server on the Bot computer. Its manifest declares a form for **AutoMem API URL** and **AutoMem API key**. The key is the `AUTOMEM_API_TOKEN` set on your server; leave it empty only if an AutoMem v0.16.3 or older server has no token. The URL is your AutoMem REST API base URL (for example `https://your-app.railway.app`), not the remote MCP `/mcp` URL. The form is made for version 0.20.0 or newer of the local MCP server (`@verygoodplugins/mcp-automem`), which that plugin starts from npm. The [plugin README](plugins/automem/README.md#cursor-and-grok-bot) explains each field, and what an older version does.

**Local without the plugin.** The local route that was run, in November 2026 with version 0.17.0, was a command-based server started through a wrapper script, not the plugin. The Grok docs say that a Bot can add an MCP server by command. This prompt asks for one. It is not a record of that run:

> Add AutoMem as a command-based MCP server on your Bot computer using `npx -y automem-server@npm:@verygoodplugins/mcp-automem@0.21.0`. Ask me for the service URL and API key using the secure configuration/secret form, pass them to the process as `AUTOMEM_API_URL` and `AUTOMEM_API_KEY`, and check database health. Do not ask me to paste the key into chat.

A custom MCP server brings the memory tools only. In Cursor the plugins also supply a memory rule, a skill and a session-start hook. Whether those reach Grok Bot has not been checked. The Bot computer needs Node.js for the command-based server. For a bridge without the plugin, the Grok docs describe a custom connector. See [ChatGPT and Grok](#chatgpt-and-grok). Header auth remains unverified. The REST API URL is not a remote MCP endpoint, and the `/mcp` URL is not a REST API base URL, so don't put the bridge's URL in the plugin's **AutoMem API URL** field.

### Older imported plugins and updates

An entry saying **Deprecated Claude Code plugin** contains older plugin metadata. The deprecation was removed before 0.17.0, but Grok Bot may retain an imported catalog snapshot. Its configuration form comes from `variables`, so Claude's `userConfig` declaration alone does not create the Grok Bot form.

The updated manifest must first be published and picked up by the marketplace or import source. Reinstalling the same stale snapshot will not update the description, logo, or form. A general mobile control for refreshing an arbitrary GitHub plugin source is not documented; use a catalog refresh or update if your app offers one, or reconnect from the updated catalog once it is available. Remove the plugin before you replace it with a custom MCP connection, so that the same server is not registered twice. The Grok docs list apps and plugins under **Connect apps**. The path this guide gave before, **Your plugins → AutoMem → … → Uninstall**, was not rechecked on 2026-12-30. We have not removed a plugin that came from Cursor, so we cannot say whether to remove it in Cursor or in Grok Bot. Uninstalling a plugin removes its connection, not the memories stored in your AutoMem service.

Host reference, links checked 2026-12-30: [Grok Bot](https://docs.grok.com/grok-bot/overview), its [MCP support](https://docs.grok.com/grok-bot/mcp), [Use the computer and apps](https://docs.grok.com/grok-bot/computer-and-apps) and [Grok Bot for mobile](https://docs.grok.com/grok-bot/mobile), the [plugin manifest reference](https://docs.grok.com/build/agents-window/reference/plugins), and [hooks](https://docs.grok.com/build/agents-window/hooks). Recheck these when the host changes; the mobile configuration screen still requires verification in a signed-in account.

<a id="grok-build"></a>

## Grok Build CLI

This chapter is about the `grok` command in a terminal, which the Grok docs call the Grok Build TUI. For the desktop app, which was called Cursor before, see [Grok Build desktop app](#cursor-ide).

The repository also has a plugin package for the `grok` command. It brings the skill and the slash commands and no memory server, see the [plugin README](plugins/automem/README.md#codex-and-grok-build).

The `grok` command loads MCP from `~/.grok/config.toml`, then Claude/Cursor compat sources. **Native config is required for AutoMem.** If AutoMem is only present via Claude/Cursor imports, Grok can start `npx -y automem-server@npm:@verygoodplugins/mcp-automem@0.21.0` without `AUTOMEM_*` env. The server then defaults to `http://127.0.0.1:8001` and every session fails with `Mcp error: -32603: fetch failed`. Edits in the `/mcps` UI are session-scoped unless written to `config.toml`.

### Install

```bash
# Guided installer, for a service you already run
npx @verygoodplugins/mcp-automem@latest install --target existing --clients grok \
  --endpoint https://your-automem.example --api-key "$AUTOMEM_API_KEY"

# Or standalone
npx @verygoodplugins/mcp-automem@latest grok \
  --endpoint https://your-automem.example --api-key "$AUTOMEM_API_KEY"
```

`--target existing` tells the guided installer to use the service at `--endpoint`. Without it, a run in a terminal first asks where AutoMem should keep your memories. Without `--clients`, it offers each agent it finds, Grok included when `~/.grok` exists.

This writes:

- `~/.grok/config.toml` → `[mcp_servers.memory]` with `npx -y automem-server@npm:@verygoodplugins/mcp-automem@0.21.0` and `AUTOMEM_API_URL` / `AUTOMEM_API_KEY` / `AUTOMEM_PROCESS_TAG=grok:memory`
- `~/.grok/AGENTS.md` → marked AutoMem rules block (Grok injects this every session)

Override the Grok home with `$GROK_HOME` or `--dir`.

Only the `[mcp_servers.memory]` table is touched — the rest of `config.toml` keeps its
comments, multi-line strings, and formatting. Every write backs the file up first, and
`--dry-run` reports whether the entry would be added, updated, or left unchanged without
writing anything. To wire it up by hand instead, copy
[`templates/grok/config.toml`](templates/grok/config.toml).

> If `disabled_mcp_servers` in `config.toml` contains `"memory"`, Grok ignores the server
> entry entirely. The installer warns when it sees this; remove the name from that list.

**MCP bridge.** Use the guided installer with `--clients grok` and `--mcp-url`, see [Connect with the installer](#connect-with-the-installer). The standalone `mcp-automem grok` command does not take `--mcp-url`. The installer writes the bridge URL to `[mcp_servers.memory]` in place of the `npx` command. To sign in, start Grok, run `/mcps`, select `memory` and press `i`. With `--auth header` there is no sign-in: the token is in `~/.grok/automem/mcp-token` (owner-only on macOS and Linux). Then [check it with a recall](#connect-with-the-installer).

### Verify

```bash
grok mcp list
# Local MCP server → memory: npx -y automem-server@npm:@verygoodplugins/mcp-automem@0.21.0
# MCP bridge       → memory: https://<your-mcp-domain>/mcp

# Start a *new* Grok session (existing sessions keep the old MCP child), then recall
```

These lines are from `grok` 1.0.77. A line that ends in `(disabled)` is a server that is switched off: remove `memory` from `disabled_mcp_servers`, see the note above. For a bridge with OAuth, sign in first, see **MCP bridge** above.

Tools appear as `memory__recall_memory`, `memory__store_memory`, etc. Discover with `search_tool`, then call with `use_tool`.

### Uninstall

```bash
npx @verygoodplugins/mcp-automem@latest uninstall grok
npx @verygoodplugins/mcp-automem@latest uninstall grok --dry-run
```

Removes AutoMem-owned `mcp_servers.memory` and strips the `<!-- BEGIN AUTOMEM GROK RULES -->` block from `~/.grok/AGENTS.md` (or `--rules <path>`). Non-AutoMem `memory` servers are left alone.

### Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `fetch failed` / `ECONNREFUSED 127.0.0.1:8001` | No native MCP env; compat import dropped `AUTOMEM_*` | Run `mcp-automem grok` so `config.toml` wins over Claude/Cursor |
| Works after `/mcps` SSE tweak, fails next session | UI change was session-only | Persist with `grok mcp add` / `mcp-automem grok`, not the modal alone |
| `grok mcp list` empty but tools still appear | Compat-only load | Add native `[mcp_servers.memory]` so env is explicit |

---

## Google Antigravity

Google Antigravity supports MCP servers through its built-in MCP Store and a raw config file. AutoMem fits Antigravity's local stdio MCP flow directly, so the primary path is to add the `memory` server to Antigravity's custom MCP server config.

### 1. Open Antigravity's MCP raw config

Antigravity's own MCP docs currently describe this flow:

1. Open the MCP Store via the `...` dropdown at the top of the editor's agent panel
2. Click **Manage MCP Servers**
3. Click **View raw config**
4. Edit `mcp_config.json`

**Config location:** `~/.gemini/antigravity/mcp_config.json`

### 2. Add the AutoMem MCP server

Paste the following as the full contents of `~/.gemini/antigravity/mcp_config.json`, or merge the `memory` entry into your existing `mcpServers` object.

You can also copy it directly from [templates/antigravity/mcp_config.json](templates/antigravity/mcp_config.json).

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "https://your-automem-instance.railway.app",
        "AUTOMEM_API_KEY": "your-automem-api-token"
      }
    }
  }
}
```

**For local development:**

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"],
      "env": {
        "AUTOMEM_API_URL": "http://127.0.0.1:8001",
        "AUTOMEM_API_KEY": "your-automem-api-token"
      }
    }
  }
}
```

### 3. Reload Antigravity

Restart Antigravity, or reload the MCP configuration from the MCP Store, so the `memory` server is picked up.

### 4. Verify installation

Confirm the `memory` server appears in Antigravity's MCP server list, then ask Antigravity:

```text
Check the health of the AutoMem service
```

You should see connection status for FalkorDB and Qdrant.

### Optional: use the remote MCP sidecar instead

Antigravity's MCP config also supports remote Streamable HTTP servers via `serverUrl`, so you can use the optional AutoMem remote sidecar if you want an HTTPS MCP endpoint instead of a local `npx` process. The sidecar reads your token from a request header, so add `headers` next to `serverUrl`:

```json
{
  "mcpServers": {
    "memory": {
      "serverUrl": "https://<your-mcp-domain>/mcp",
      "headers": {
        "Authorization": "Bearer <AUTOMEM_API_TOKEN>"
      }
    }
  }
}
```

Use the local stdio configuration above as the default path. Reach for remote MCP only if you specifically want the sidecar model described in [Remote MCP via HTTP (Sidecar)](#remote-mcp-via-http-sidecar).

---

## Installation Methods

### Option 1: Using NPX (Recommended)

No installation required:

```bash
# For Claude Desktop (in config)
"command": "npx",
"args": ["-y", "automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"]

# For Claude Code
claude mcp add memory "npx -y automem-server@npm:@verygoodplugins/mcp-automem@0.21.0"
```

### Option 2: Global Installation

Install once, use anywhere:

```bash
# Install globally
npm install -g @verygoodplugins/mcp-automem

# For Claude Code
claude mcp add memory "mcp-automem"
```

### Option 3: Local Development

For contributing or customization:

```bash
git clone https://github.com/verygoodplugins/mcp-automem.git
cd mcp-automem
npm install
npm run build
```

---

## OpenClaw

**[OpenClaw](https://openclaw.ai)** is a personal AI assistant that runs locally and supports 11+ messaging platforms (WhatsApp, Telegram, Slack, Discord, Signal, iMessage, Teams, Matrix, Zalo, etc.).

AutoMem now supports three OpenClaw integration modes, in this recommended order:

1. `plugin` - native OpenClaw plugin with typed AutoMem tools and DM-only auto-recall by default
2. `mcp` - workspace/shared `mcporter` setup with the same typed AutoMem tools
3. `skill` - legacy curl fallback

### Quick Setup

1. **Install OpenClaw** (`2026.x` or later):

   ```bash
   curl -fsSL https://openclaw.ai/install.sh | bash
   ```

2. **Start AutoMem service** (local or Railway):

   ```bash
   # Local:
   git clone https://github.com/verygoodplugins/automem.git
   cd automem && make dev
   ```

3. **Run the recommended setup**:

   ```bash
   curl -fsSL https://automem.ai/install.sh | bash
   ```

   Local-build equivalent while developing this repo:

   ```bash
   ./install.sh
   ```

4. **Open OpenClaw**. The installer will restart the gateway, verify the plugin, and open or print the dashboard URL.

The recommended setup command above installs OpenClaw in `plugin` mode using the packaged flow from `@verygoodplugins/mcp-automem` (under the hood: `npx @verygoodplugins/mcp-automem@latest openclaw --mode plugin`). That stages a lean native plugin package and keeps `memory-core` as OpenClaw's active memory slot instead of replacing it.
The installer reads `~/.openclaw/openclaw.json` as JSON, also with comments and trailing commas. OpenClaw accepts more JSON5 than that, such as names without quotes. The installer never rewrites a file that it cannot read: it stops, and prints what to add by hand.
Newer versions of OpenClaw ask you to approve what the plugin may do. Without a terminal, such as in a script or the guided `install` command, they refuse it: run the `openclaw --mode plugin` command in a terminal, or add `--accept-capabilities` to approve it.
Plugin mode also enables the `/plugins` chat command so users can verify and inspect the install from inside OpenClaw.
It also appends the AutoMem tool names to `tools.alsoAllow`, which keeps them callable even when OpenClaw is using a restrictive base profile such as `tools.profile = "coding"` without forcing a restrictive global allowlist.
On fresh installs, it also probes AutoMem once: if the service is reachable and already contains memory, the installer sets `agents.defaults.skipBootstrap = true` so OpenClaw skips the name/timezone/vibe bootstrap flow. If AutoMem is empty or unavailable, the normal bootstrap remains in place.
When AutoMem already knows the user, the installer also hydrates a compact startup profile from memory so the first browser chat can behave like a returning user agent conversation instead of a generic blank slate.

For a deterministic dogfood pass, see the scripted clean-install demo in [`templates/openclaw/OPENCLAW_SETUP.md`](./templates/openclaw/OPENCLAW_SETUP.md).

### Alternate modes

```bash
# Transparent typed-MCP path
npx @verygoodplugins/mcp-automem@latest openclaw --mode mcp --workspace ~/clawd

# Legacy curl fallback
npx @verygoodplugins/mcp-automem@latest openclaw --mode skill --workspace ~/clawd
```

### Why OpenClaw + AutoMem?

- **Multi-platform memory**: Your agent remembers decisions across WhatsApp, Telegram, Slack, Discord, and other OpenClaw channels
- **Native plugin option**: New installs can use OpenClaw's plugin system instead of only curl-based skills
- **Lower-friction onboarding**: Populated AutoMem installs can start with memory-aware context immediately instead of redoing first-run bootstrap questions
- **Transparent MCP option**: `mcp` mode writes a normal `mcporter.json` and keeps secrets out of it
- **Shared memory-policy parity**: OpenClaw now follows the same validated AutoMem policy as Claude Desktop, Claude Code, and Cursor
- **Targeted recall instead of every-turn recall**: preference recall on the first substantive turn (`limit 20`), semantic task recall on that turn (`limit 30`, `last 90 days`), then bugfix recall only for active debugging
- **Semantic-first recall**: OpenClaw only uses installer `defaultTags` as an unambiguous project gate for first-turn task recall instead of hard-gating every turn
- **Update tags explicitly**: `defaultTags` are added when storing memories. Updates preserve tags when omitted; supplied tags replace the full list, and `tags: []` clears it without adding defaults back.
- **Optional full replacement mode**: `--replace-memory` disables `memory-core`, disables the bundled `session-memory` hook, and turns off dreaming so AutoMem becomes the only memory system
- **Complementary memory layers**: `memory-core` remains useful for local file memory; AutoMem is the semantic graph layer

Use `https://automem.ai/install.sh` for the OpenClaw happy path, or `npx @verygoodplugins/mcp-automem@latest openclaw --mode plugin` when you need the raw CLI. Do not point `openclaw plugins install` at the main `@verygoodplugins/mcp-automem` package directly.

### Full Setup Guide

For mode-by-mode setup, migration notes, and troubleshooting:

**[AutoMem + OpenClaw Integration Guide](./templates/openclaw/OPENCLAW_SETUP.md)**

---

## Configuration

### Environment Variables

Create `.env` file or set in your shell:

```env
# Required: AutoMem service URL
AUTOMEM_API_URL=https://your-automem-instance.railway.app

# Required: the AUTOMEM_API_TOKEN set on your AutoMem server, local or hosted
# (Docker Compose falls back to test-token; omit only for AutoMem 0.16.3 or older with no token)
AUTOMEM_API_KEY=your_api_key_here
```

> **Deprecated alias:** `AUTOMEM_ENDPOINT` is the previous name for this variable. It still works (the server falls back to it only when neither `AUTOMEM_API_URL` nor a saved plugin API URL is set), but new configurations should use `AUTOMEM_API_URL`.

**Note**: Do not use shared/public AutoMem URLs. Deploy your own instance for production use.

### Print Config Snippets

Re-print configuration snippets anytime:

```bash
npx @verygoodplugins/mcp-automem@latest config --format=json
```

---

## MCP Tools

### Memory Management

#### `store_memory`

Store a new memory with optional metadata.

**Parameters:**

- `content` (required): Memory content - be specific, include context, reasoning, and outcome
- `type` (optional): Memory classification (`Decision`, `Pattern`, `Preference`, `Style`, `Habit`, `Insight`, `Context`)
- `tags` (optional): Array of bare tags for categorization (e.g., `["my-project", "bugfix", "auth"]`)
- `importance` (optional): Score 0-1 (0.9+ critical, 0.7-0.9 patterns/bugs, 0.5-0.7 minor notes)
- `confidence` (optional): How certain the memory is stable/correct (0.95 user-stated, ~0.8 observed, ~0.6 tentative)
- `metadata` (optional): Structured metadata (e.g., `{ files_modified: ["auth.ts"], error_type: "timeout" }`)
- `embedding` (optional): Vector for semantic search (auto-generated if omitted)
- `timestamp` (optional): ISO timestamp (defaults to now)
- `t_valid` / `t_invalid` (optional): Temporal validity window for facts with a shelf life

**Example:**

```javascript
store_memory({
  content:
    "Chose PostgreSQL over MongoDB for user service. Need ACID for transactions.",
  type: "Decision",
  tags: ["decision", "my-project", "database"],
  importance: 0.9,
  confidence: 0.9,
});
```

#### `recall_memory`

Retrieve memories using hybrid search with semantic, keyword, tag, time, and graph expansion.

**Basic Parameters:**

- `query` (optional): Natural language search query
- `queries` (optional): Multiple queries for genuinely multi-topic recall; prefer one good `query` for focused tasks
- `limit` (optional): Max results (default: 5, max: 50)
- `tags` (optional): Hard tag filter (e.g., `["preference"]` or `["my-project"]`)
- `tag_mode` (optional): `any` (default) or `all`
- `tag_match` (optional): `exact` or `prefix` (prefix supports namespaces)
- `state_mode` (optional): `current` or `history`; use `history` for audits that need superseded/invalidated memories
- `recency_bias` (optional): `auto`, `on`, or `off`
- `min_score` (optional): Minimum final score threshold
- `adaptive_floor` (optional): Let the service apply an adaptive score floor
- `scope_fallback` (optional): Allow outside-tag fallback when scoped recall has weak evidence; fallback results are marked `outside_tag_scope`

**Time Filters:**

- `time_query` (optional): Natural language time window (`today`, `yesterday`, `last week`, `last 90 days`)
- `start` (optional): ISO timestamp lower bound
- `end` (optional): ISO timestamp upper bound

**Graph Expansion (Advanced):**

- `expand_entities` (optional): Enable multi-hop reasoning via entity expansion. Finds memories about people/places mentioned in seed results. **Use for complex questions like "What is Sarah's sister's job?"**
- `expand_relations` (optional): Follow graph relationships from seed results to find connected memories.
- `expand_respect_tags` (optional): Keep graph/entity expansion inside the original tag scope when true; leave false or drop tags when broader graph context is intended.
- `auto_decompose` (optional): Auto-extract entities and topics from query to generate supplementary searches. Prefer `false` for focused recalls; use only for genuinely multi-topic requests.
- `expansion_limit` (optional): Max total expanded memories (default: 25)
- `relation_limit` (optional): Max relations per seed memory (default: 5)
- `expand_min_importance` (optional): Minimum importance score (0-1) for expanded results. **Use to filter out low-relevance memories during expansion** (default: no filter)
- `expand_min_strength` (optional): Minimum relation strength (0-1) to follow during expansion. **Only follow strong associations** (default: no filter)

**Context Hints (Advanced):**

- `context` (optional): Context label (e.g., `"coding-style"`, `"architecture"`) - boosts matching preferences
- `language` (optional): Programming language hint (e.g., `"python"`, `"typescript"`) - prioritizes language-specific memories
- `active_path` (optional): Current file path for language auto-detection (e.g., `"src/auth.ts"`)
- `context_tags` (optional): Priority tags to boost in results (e.g., `["coding-style", "preferences"]`)
- `context_types` (optional): Priority memory types to boost (e.g., `["Style", "Preference"]`)
- `priority_ids` (optional): Specific memory IDs to ensure are included in results

**Diagnostics:**

Ranked recall preserves service diagnostics in structured output when present: `state_mode`, `tag_scope`, `scope_fallback`, `recency_bias`, `score_filter`, `queries`, `query_time_ms`, `vector_search`, `jit_enriched_count`, `entities`, and per-result `outside_tag_scope`, `deduped_from`, `state_replaces`, and enrichment/provenance flags.

**Examples:**

Preference recall:

```javascript
recall_memory({
  tags: ["preference"],
  limit: 20,
  sort: "updated_desc",
  format: "detailed",
});
```

Semantic task recall:

```javascript
recall_memory({
  query: "database architecture decisions PostgreSQL auth service",
  tags: ["my-project"],   // drop if the slug is ambiguous
  time_query: "last 90 days",
  limit: 30,
  format: "detailed",
});
```

Debug recall:

```javascript
recall_memory({
  query: "TimeoutError authentication request timed out",
  tags: ["bugfix", "solution"],
  limit: 20,
});
```

**Multi-hop reasoning (new!):**

```javascript
// "What is Amanda's sister's career?"
// Step 1: Finds "Amanda's sister is Rachel"
// Step 2: Expands to find "Rachel works as a counselor"
recall_memory({
  query: "What is Amanda's sister's career?",
  expand_entities: true,
});
```

Context-aware recall:

```javascript
recall_memory({
  query: "error handling",
  language: "python",
  context: "coding-style",
  context_types: ["Style", "Preference"],
});
```

#### `associate_memories`

Create relationships between memories to build a knowledge graph.

**Single Mode Parameters:**

- `memory1_id` (required): Source memory ID (from store_memory response or recall results)
- `memory2_id` (required): Target memory ID to link to
- `type` (required): Relationship type (see below)
- `strength` (required): Association strength 0-1 (0.9+ direct causation, 0.7-0.9 strong, 0.5-0.7 moderate)
- Relation-specific optional props: `reason`, `context`, `resolution`, `observations`, `transformation`, `role`, `pattern_type`, `confidence`, `timestamp`

**Batch Mode:**

- `associations` (required): Array of up to 500 association objects with `memory1_id`, `memory2_id`, `type`, `strength`, and the same relation-specific optional props.
- Batch responses include `created_count`, `failed_count`, `succeeded`, `failed`, and `summary`. Partial service responses are surfaced instead of thrown away.

**Relationship Types:**

- `RELATES_TO` - General connection (default)
- `LEADS_TO` - Causal relationship (A caused B)
- `DERIVED_FROM` - Implementation of a decision/pattern
- `EXEMPLIFIES` - Concrete example of a pattern
- `EVOLVED_INTO` - Updated version of a concept
- `INVALIDATED_BY` - Superseded by another memory
- `CONTRADICTS` - Conflicts with another memory
- `REINFORCES` - Strengthens another memory's validity
- `PART_OF` - Component of a larger effort
- `PREFERS_OVER` - Chosen alternative
- `OCCURRED_BEFORE` - Temporal ordering

Internal/system relations such as `SIMILAR_TO`, `PRECEDED_BY`, `EXPLAINS`, `SHARES_THEME`, `PARALLEL_CONTEXT`, and `DISCOVERED` may appear in backend reads, but they are not valid values for `associate_memories`.

**Example:**

```javascript
// Link a bug fix to the original feature it relates to
associate_memories({
  memory1_id: "8f3a2c1e-5b7d-4e9a-a1c3-2d4f6b8e0a91",
  memory2_id: "3c9e7b2a-1f4d-4a8e-9b6c-5d2e8f1a7c34",
  type: "RELATES_TO",
  strength: 0.9,
});

associate_memories({
  associations: [
    {
      memory1_id: "3c9e7b2a-1f4d-4a8e-9b6c-5d2e8f1a7c34",
      memory2_id: "8f3a2c1e-5b7d-4e9a-a1c3-2d4f6b8e0a91",
      type: "INVALIDATED_BY",
      strength: 0.9,
      reason: "Superseded by the 0.15 release plan",
    },
  ],
});
```

#### `update_memory`

Update existing memory fields. Use this to correct or enhance memories rather than storing duplicates.

**Parameters:**

- `memory_id` (required): Memory to update (from store_memory or recall results)
- `content` (optional): New content (replaces existing)
- `tags` (optional): New tags (replaces existing)
- `importance` (optional): New importance score
- `metadata` (optional): New metadata (merged with existing)
- `type` (optional): Memory type classification
- `confidence` (optional): Confidence score

**Example:**

```javascript
update_memory({
  memory_id: "8f3a2c1e-5b7d-4e9a-a1c3-2d4f6b8e0a91",
  importance: 0.95,
  tags: ["project-x", "critical", "auth"],
});
```

#### `delete_memory`

Delete one memory by ID or bulk-delete all memories with any exact tag match. Use sparingly—consider updating instead.

**Parameters:**

- `memory_id` (single mode): Memory to delete
- `tags` (bulk-by-tag mode): Deletes all memories matching ANY tag exactly, case-insensitive. No dry-run; verify first with `recall_memory({ tags, exhaustive: true })`.

**When to use:**

- Memory contains incorrect information that can't be corrected
- Memory is a duplicate
- Cleanup of test/benchmark data under a verified tag

### System Monitoring

#### `check_database_health`

Check AutoMem service and database status (FalkorDB graph + Qdrant vectors). The `status` can be `healthy`, `degraded`, or `error`; structured output preserves sync counts, vector dimensions, and enrichment diagnostics when the service provides them.

**Example:**

```bash
Check the health of the AutoMem service
```

---

## Additional Commands

### Uninstall

Remove AutoMem configuration:

```bash
# Grok Build desktop app (formerly Cursor):
# remove project rules/hooks and the verified global AutoMem MCP registration
npx @verygoodplugins/mcp-automem@latest uninstall cursor

# Uninstall Claude Code setup
npx @verygoodplugins/mcp-automem@latest uninstall claude-code

# Uninstall Hermes setup
npx @verygoodplugins/mcp-automem@latest uninstall hermes

# Uninstall Grok Build CLI setup
npx @verygoodplugins/mcp-automem@latest uninstall grok

# Also clean Claude Desktop config
npx @verygoodplugins/mcp-automem@latest uninstall cursor --clean-all

# Remove a rule installed into a custom directory
npx @verygoodplugins/mcp-automem@latest uninstall cursor --rules custom/rules/automem.mdc

# Preview what would be removed
npx @verygoodplugins/mcp-automem@latest uninstall cursor --dry-run
```

Cursor uninstall also removes the local plugin at `~/.cursor/plugins/local/automem`, but only when it is a real directory whose `.cursor-plugin/plugin.json` is named `automem`; a symlinked or foreign plugin folder is left alone. A malformed `hooks.json` or `mcp.json` stops the file-mode teardown but does not block removing the plugin. It removes `.cursor/rules/automem.mdc` and the session-start hook also when you changed them. A copy of the rule and the script stays beside each one (`.removed.<time>`), one of `hooks.json` as `.bak`, and the command prints their names unless you pass `--quiet`. It preserves unrelated rules, hooks, and MCP servers. Its global MCP registration is shared across projects: removing it also disconnects AutoMem in other Cursor projects until setup is run again. `--clean-all` additionally checks supported legacy locations such as Claude Desktop; unrelated registrations remain untouched.

For Claude Code, Codex, Copilot, the Grok Build CLI, Hermes and Cursor, uninstall removes the MCP bridge connection that the installer recorded. Another entry for the same bridge under a different name stays, also if you renamed the installer's entry yourself. The command names it, and says when it may still hold a working token. While such an entry is there, setting up a local server stops, because every memory tool would appear twice. Only Claude Code in settings mode, where you add the local server yourself, goes on. It lists that entry as a manual step. `claude mcp add` files a server under one project unless you give it another scope. Uninstall names such a server for the same bridge too. A move away from that bridge goes on and lists it as a manual step, with the command that removes it.

`uninstall claude-code` leaves the local Claude Code plugin in place, along with the endpoint and API key saved for it. To remove the plugin and its saved values, run `claude plugin uninstall automem@verygoodplugins-mcp-automem`. It does remove the remote plugin (`automem-remote`) and the bridge server that the installer added, with the token saved for them. If `claude` cannot do that, the command names what is left and exits with an error.

### Help

View all available commands:

```bash
npx @verygoodplugins/mcp-automem@latest help
```

---

## Troubleshooting

### Connection Issues

#### Service unreachable

- Verify `AUTOMEM_API_URL` is correct and accessible
- Check if AutoMem service is running (`/health` endpoint should return 200)
- Ensure no firewall blocking the connection

#### "remote MCP sidecar" or `Invalid JSON response (404)`

`AUTOMEM_API_URL` points at the remote MCP sidecar (the service that serves `/mcp`) instead of
the AutoMem API. The sidecar answers `/health`, so the URL looks reachable, but it has no
`/recall` or `/memory` routes. The installer refuses such a URL before it writes anything. The
stdio server checks once before the first call, without sending the key. It recognises the sidecar
from a URL ending in `/mcp`, from its `/health` payload, or from its OAuth metadata and `/mcp`
route, and then refuses every call that would carry the key. A host it cannot identify still gets
the call, and a `404` or a non-JSON answer then says the URL may be the sidecar. Set
`AUTOMEM_API_URL` to the AutoMem API base URL, with no `/mcp` suffix. The sidecar's `/mcp` URL is only for clients that cannot run a local process, such as
Claude on the web or on your phone.

#### Authentication errors

- `401`: `AUTOMEM_API_KEY` is missing or doesn't match the `AUTOMEM_API_TOKEN` set on the server. Local servers check it too; Docker Compose falls back to `test-token`
- `503` on every route, `/health` included: the server has no `AUTOMEM_API_TOKEN`. AutoMem 0.17.0 and later refuses all requests until you set one

### Memory Issues

#### No memories returned

- Verify memories exist in database
- Check query parameters and filters
- Ensure embeddings are generated if using semantic search

#### Storage failures

- Check FalkorDB and Qdrant connections via health endpoint
- Verify content doesn't exceed size limits
- Ensure proper data formatting

### Rules File Issues

#### "does not contain exactly one … block"

Every host writes its memory rules as a marked block (`<!-- BEGIN AUTOMEM … RULES -->` …
`<!-- END AUTOMEM … RULES -->`) inside a Markdown file you also own. The installer rewrites
only the bytes between those markers, so it requires exactly one correctly ordered pair.

If a rules file ends up with a stray marker — an interrupted run, a hand edit that removed
half the block, or a merge that duplicated it — the installer refuses to touch the file and
names the defect instead. Rewriting anyway would delete whatever sits between the stray
markers, which is usually content you wrote.

**Fix:** open the file named in the error, remove or restore the stray marker so exactly one
`BEGIN`/`END` pair remains (or delete the block entirely and let the installer re-add it),
then re-run. Nothing was written, so nothing needs undoing. Hosts that only *remove* a stale
block (OpenClaw's legacy `AGENTS.md` cleanup, Copilot's `--format vscode` re-run) print a
warning and leave the file alone rather than failing the install.

### Platform-Specific Issues

#### Claude Desktop: MCP server not appearing

- Restart Claude Desktop completely
- Check config file syntax (valid JSON)
- Verify file path is correct for your OS

#### Grok Build desktop app (Cursor): Rules not applying

- Reload Cursor window
- Check `.cursor/rules/` files have correct YAML frontmatter

#### Claude Code: Permissions not working

- Check `~/.claude/settings.json` has the MCP permissions
- Verify MCP server is configured in `~/.claude.json`
- Run setup again: `npx @verygoodplugins/mcp-automem@latest claude-code`

#### Claude Code: Hooks firing twice or storing duplicate/session-summary memories

- Run setup again: `npx @verygoodplugins/mcp-automem@latest claude-code` — the merge self-repairs duplicate hook registrations and removes retired hooks (the `session-memory.sh` Stop entry, the `capture-*.sh` PostToolUse hooks, and the `queue-cleanup.sh` + `mcp-automem queue` drainer Stop entries) along with their orphaned script files
- A backup of `settings.json` is created automatically before any change
- Preview first with `--dry-run` if you want to see what would change

#### Codex: MCP server not loading

- Verify config file exists at `~/.codex/config.toml`
- Check TOML syntax is valid (no missing brackets or quotes)
- Ensure command path is correct (use `which npx` or `which node`)
- Check AutoMem endpoint is accessible: `curl $AUTOMEM_API_URL/health`
- Restart Codex CLI or reload IDE extension
- Ensure you have ChatGPT Plus/Pro/Team/Enterprise subscription

#### Codex: Memory tools not available

- Verify `[mcp_servers.memory]` section exists in config.toml
- Test explicitly: "Check AutoMem database health"
- Check Codex logs for MCP connection errors
- Ensure environment variables are set correctly in `[mcp_servers.memory.env]` section

#### Hermes: Tool names must be unique

- Run `npx @verygoodplugins/mcp-automem@latest uninstall hermes --dry-run` to see stale AutoMem surfaces.
- Remove the stale setup with `npx @verygoodplugins/mcp-automem@latest uninstall hermes`.
- Reinstall one mode, usually `npx @verygoodplugins/mcp-automem@latest hermes --mode mcp`.
- If using `--mode both`, verify `$HERMES_HOME/.env` has `AUTOMEM_HERMES_PROVIDER_TOOLS=false`.
- Check `config.yaml` for stale AutoMem-owned `mcp_servers.memory`; non-AutoMem memory servers are preserved by the uninstaller.

#### Copilot CLI / VS Code: SessionStart hook not injecting context

AutoMem's `sessionStart` hook outputs JSON via stdout (`{"additionalContext":"..."}`). If your PowerShell profile prints anything to the console during load -- `Write-Output`, `Write-Host`, `Import-Module` warnings, `Invoke-Expression` output, etc. -- that text appears before the JSON and corrupts the payload. The CLI silently fails to parse it, so the memory recall context never gets injected.

**Symptoms:**
- AutoMem recall doesn't run automatically at session start
- Hook script works when tested manually but not in practice
- No visible error (the hook "succeeds" but its output is ignored)

**Fix:** Copilot CLI runs `"powershell"` values inside `pwsh` automatically - you should not invoke `powershell` or `pwsh` yourself. The `"powershell"` value should be raw PowerShell code (e.g. `& "$HOME\.copilot\scripts\script.ps1"`).

If you've installed hooks from an older version that invoked the shell directly, update your `~/.copilot/hooks/*.json` files:

```diff
- "powershell": "powershell -NoProfile -ExecutionPolicy Bypass -File \"$HOME/.copilot/scripts/automem-session-start.ps1\""
+ "powershell": "& \"$HOME\\.copilot\\scripts\\automem-session-start.ps1\""
```

Or re-run the installer to get the updated hook configs:

```bash
npx @verygoodplugins/mcp-automem@latest copilot --yes
```
---

## Development

### Building from Source

```bash
npm install
npm run build
```

### Development Mode

```bash
npm run dev  # Watch mode with auto-reload
```

### Testing

```bash
npm test
```

---

## Support

### MCP Client (this repo)

- **Issues**: [GitHub Issues](https://github.com/verygoodplugins/mcp-automem/issues) - MCP client bugs, platform integrations
- **Documentation**: This guide - MCP setup for all platforms

### AutoMem Service (backend)

- **Service Documentation**: [AutoMem Installation Guide](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md) - Service deployment, Railway setup
- **Service Issues**: [AutoMem Issues](https://github.com/verygoodplugins/automem/issues) - Backend bugs, API questions
- **Repository**: [AutoMem Service](https://github.com/verygoodplugins/automem) - Backend source code

---

## Credits

Built by [Jack Arturo](https://x.com/jjack_arturo) 🧡

- Powered by [AutoMem](https://github.com/verygoodplugins/automem)
- Built with [Model Context Protocol](https://modelcontextprotocol.io)
- Part of the [Very Good Plugins](https://verygoodplugins.com) ecosystem
