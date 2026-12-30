# AutoMem MCP: Give Your AI Perfect Memory

<p align="center">
  <img src="assets/icon.svg" alt="AutoMem" width="80" height="80" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@verygoodplugins/mcp-automem"><img src="https://img.shields.io/npm/v/@verygoodplugins/mcp-automem" alt="Version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/@verygoodplugins/mcp-automem" alt="License" /></a>
  <a href="https://automem.ai/discord"><img src="https://img.shields.io/badge/Discord-Join%20Community-5865F2?logo=discord&logoColor=white" alt="Discord" /></a>
  <a href="https://x.com/automem_ai"><img src="https://img.shields.io/badge/X-@automem__ai-000000?logo=x&logoColor=white" alt="X (Twitter)" /></a>
</p>

**One command. Infinite memory. Perfect recall across all your AI tools.**

```bash
npx @verygoodplugins/mcp-automem@latest install
```

Your AI assistant now remembers everything. Forever. Across every conversation.

<div align="center">

https://github.com/user-attachments/assets/fd79112b-5158-4320-a054-8c18ab1ea314

</div>

<p align="center"><sub><b>The guided installer</b> — <code>npx @verygoodplugins/mcp-automem@latest install</code> walks you through a private local Docker setup by default — or hosted and existing-endpoint setups if you prefer.</sub></p>

Works with **Claude Desktop**, **Grok Build** (the desktop app, formerly Cursor, and the `grok` CLI), **Grok Bot**, **Claude Code**, **GitHub Copilot (coding agent)**, **ChatGPT**, **ElevenLabs**, **OpenAI Codex**, **OpenClaw**, **Hermes**, **Google Antigravity** - any MCP-compatible AI platform.

## The Problem We Solve

Every AI conversation starts from zero. Claude forgets your coding style. Cursor can't learn your patterns. Your assistant doesn't remember yesterday's decisions.

**Until now.**

AutoMem MCP connects your AI to persistent memory powered by **[AutoMem](https://github.com/verygoodplugins/automem)** - a graph-vector memory service.

## What You Get

### 🧠 Persistent Memory Across Sessions

- AI remembers decisions, patterns, and context **forever**
- Works across **all MCP platforms** - Claude Desktop, Claude Code, Grok Build (desktop app, formerly Cursor, and CLI), Grok Bot, OpenAI Codex, OpenClaw, Hermes, Google Antigravity
- **Cross-device sync** - same memory on Mac, Windows, Linux

### 🏆 Graph-Vector Architecture

- **11 public authorable relationship types** between memories (recall results may also include read-only system/internal relations that are not valid `associate_memories` inputs)
- **Research-validated** approach (HippoRAG 2: 7% better associative memory)
- **Sub-second retrieval** even with millions of memories

### 🚀 Works Everywhere You Code

| Platform           | Support | Setup Time |
| ------------------ | ------- | ---------- |
| **Claude Desktop** | ✅ Full | 30 seconds |
| **Grok Build desktop app (formerly Cursor)** | ✅ Full | 30 seconds |
| **Claude Code**    | ✅ Full | 30 seconds |
| **GitHub Copilot** | ✅ Full | 2 minutes  |
| **OpenAI Codex**   | ✅ Full | 30 seconds |
| **OpenClaw**       | ✅ Full | 30 seconds |
| **Hermes Agent**   | ✅ Full | 30 seconds |
| **Grok Build CLI (`grok`)** | ✅ Full | 30 seconds |
| **Grok Bot**       | ✅ Remote MCP (OAuth) | Through the Grok Build desktop app, with an MCP bridge |
| **Google Antigravity** | ✅ Full | 30 seconds |
| **Any MCP client** | ✅ Full | 30 seconds |

## See It In Action

### Claude Desktop with Personal Preferences

![Claude Desktop Using Memory](screenshots/claude-desktop-with-instructions.jpg)
_Claude automatically recalls memories using the Personal Preferences template_

### Grok Build Desktop App (formerly Cursor) with Memory Rules

![The Grok Build desktop app, formerly Cursor, with memory](screenshots/cursor-2.jpg)
_The Grok Build desktop app, shown here under its old name Cursor, uses AutoMem project rules to recall context and save durable memories during work_

### Claude Code with Session Memory

![Claude Code Memory Capture](screenshots/claude-code-1.jpg)
_Session-start recall plus LLM-judged storage: Claude decides what's durable and stores it via the memory tools_

More platform walkthroughs (Codex, Hermes, Antigravity, remote MCP) live in the **[Installation Guide](INSTALLATION.md)**.

## Quick Start

### 1. Set Up AutoMem Service

You need a running AutoMem service (the memory backend). Choose one:

**Option A: Local Development** (fastest, free)

```bash
git clone https://github.com/verygoodplugins/automem.git
cd automem
make dev
```

Service runs at `http://localhost:8001` - perfect for single-machine use. Your API key is the `AUTOMEM_API_TOKEN` in the server's `.env` file, or `test-token` if you haven't set one.

**Option B: Railway Cloud** (recommended for production)

[![Deploy on Railway](https://railway.com/button.svg)](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md#railway-deployment)

One-click deploy with $5 free credits. Typical cost: ~$0.50-1/month after trial.

👉 **[AutoMem Service Installation Guide](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md)** - Complete setup instructions for local, Railway, Docker, and production deployments.

---

### 2. Install MCP Client

#### Claude Desktop - One-Click Install

Download the extension, then open **Settings → Extensions → Advanced settings → Install Extension** in Claude Desktop and select the file:

**[⬇️ Download AutoMem for Claude Desktop (.mcpb)](https://github.com/verygoodplugins/mcp-automem/releases/latest/download/mcp-automem.mcpb)**

After installing:
1. Claude Desktop will prompt you for your **AutoMem API URL** (`http://127.0.0.1:8001` for local)
2. Enter your **API Key**: the `AUTOMEM_API_TOKEN` set on your server, local or hosted (Docker Compose falls back to `test-token`; leave blank only if an AutoMem v0.16.3 or older server has no token)
3. Click Enable

The bundle includes a fixed version of the MCP server. **To update, download and install the latest `.mcpb` again**; restarting Claude or updating the npm package does not upgrade an installed bundle. See [updating Claude Desktop](INSTALLATION.md#updating-the-desktop-extension) for version checks and migration from JSON configuration. The AutoMem backend runs separately.

Then add the paste-ready Personal Preferences starter from [`templates/CLAUDE_DESKTOP_INSTRUCTIONS.md`](templates/CLAUDE_DESKTOP_INSTRUCTIONS.md). That's it: Claude now has persistent memory and knows when to use it.

#### Other Platforms

Connect your AI tools to the AutoMem service you just started.

```bash
# Guided install - pick where AutoMem runs, verify it, write .env, and
# configure your agents (Codex, Claude Code, Cursor, OpenClaw, Hermes)
npx @verygoodplugins/mcp-automem@latest install
```

Every change is shown in a review plan before anything is written, and each
modified file keeps a `.bak` backup. Add `--dry-run` to preview, `--yes` to
apply non-interactively. See the [Installation Guide](INSTALLATION.md#guided-install-fastest)
for all flags.

`setup` is an alias of `install`. To print config snippets again later, use `npx @verygoodplugins/mcp-automem@latest config`.

After an interactive install, you can start a short welcome conversation that
learns how you work and shows you the memory operations as they happen. Choose
**Not now** to skip it, or run `npx @verygoodplugins/mcp-automem@latest welcome` later.

### 3. Platform-Specific Setup

**For Claude Code (plugin — recommended):**

Start `claude` in a terminal and enter these in that session, not at the shell prompt:

```text
/plugin marketplace add verygoodplugins/mcp-automem
/plugin install automem@verygoodplugins-mcp-automem
```

Using the shell or the Claude desktop app? See [where to run these](INSTALLATION.md#option-a-plugin-recommended).

Claude Code prompts for your AutoMem URL and API key at enable time. The plugin bundles the MCP server and silent recall/store-tracking hooks. New versions don't install themselves until you [turn on auto-update](INSTALLATION.md#update-the-plugin). Prefer hooks and permissions written directly into `~/.claude/` instead? Run `npx @verygoodplugins/mcp-automem@latest claude-code`.

Have an MCP bridge (a URL ending in `/mcp`)? Install `automem-remote@verygoodplugins-mcp-automem` instead and [sign in with OAuth](INSTALLATION.md#remote-plugin-automem-remote). Enable only one of the two plugins.

On Windows, the hook payload assumes a POSIX shell environment such as Git Bash, MSYS2, or WSL — only `bash` is required (the hooks are pure bash+sed).

**For the Grok Build desktop app (formerly Cursor):**

Cursor [became the Grok Build desktop app](https://grok.com/news/cursor-is-now-grok-build) on 30 November 2026. **Grok Build CLI** is the `grok` terminal command. Run the guided installer from your project and select **Grok Build desktop app (formerly Cursor)**:

```bash
npx @verygoodplugins/mcp-automem@latest install
```

By default this installs the AutoMem Cursor plugin into `~/.cursor/plugins/local/automem` (MCP server, session-start recall hook, and always-on rule) and configures it with the connection you chose. `--cursor-mode files` instead writes `~/.cursor/mcp.json` plus project memory rules and a session-start hook. Already have an endpoint? Use `npx @verygoodplugins/mcp-automem@latest cursor --endpoint https://your-automem.example`.

Instead of the installer, the desktop app can install AutoMem as a plugin from this repository's marketplace: **AutoMem** for the local MCP server, or **AutoMem (remote)** for an MCP bridge. Use one way only, or the memory tools can appear twice. **AutoMem (remote)** installed there showed up in Grok Bot as well, and needed its own OAuth sign-in there. See [Grok Build desktop app](INSTALLATION.md#cursor-ide) and [Grok Bot](INSTALLATION.md#grok-bot).

The one-click button configures only the MCP server for a local AutoMem instance. It ships with a blank key, so set `AUTOMEM_API_KEY` to your server's token in Cursor (and change the endpoint for a hosted service), then run the CLI above to add project rules and the hook:

[![Install MCP Server](https://cursor.com/deeplink/mcp-install-light.svg)](cursor://anysphere.cursor-deeplink/mcp/install?name=memory&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB2ZXJ5Z29vZHBsdWdpbnMvbWNwLWF1dG9tZW0iXSwiZW52Ijp7IkFVVE9NRU1fQVBJX1VSTCI6Imh0dHA6Ly8xMjcuMC4wLjE6ODAwMSIsIkFVVE9NRU1fQVBJX0tFWSI6IiIsIkFVVE9NRU1fQVBJX1RPS0VOIjoiIn19)

**Other platforms:** Claude Desktop (one-click `.mcpb` above, plus the [Personal Preferences template](templates/CLAUDE_DESKTOP_INSTRUCTIONS.md)), [OpenAI Codex](INSTALLATION.md#openai-codex), [Hermes Agent](INSTALLATION.md#hermes-agent), [Grok Build CLI](INSTALLATION.md#grok-build), [Grok Bot](INSTALLATION.md#grok-bot), [OpenClaw](INSTALLATION.md#openclaw), [Google Antigravity](INSTALLATION.md#google-antigravity), and [GitHub Copilot](INSTALLATION.md#github-copilot-coding-agent-githubcom):

👉 **[Full Installation Guide](INSTALLATION.md)** for every platform's setup and verification steps

---

## Remote MCP via HTTP

An optional sidecar service (deployable to Railway or any Docker host) puts AutoMem behind an HTTPS MCP endpoint for clients that can't run a local process: Claude on the web, Desktop and mobile, ElevenLabs Agents, and anything else that can send an `Authorization` header. It speaks **Streamable HTTP**, with SSE for older clients. ChatGPT and Grok sign in with OAuth instead, which the sidecar has from AutoMem v0.17.0.

👉 **[Remote MCP setup](INSTALLATION.md#remote-mcp-via-http-sidecar)** for deployment, header auth, OAuth sign-in, and per-client steps.

Claude Code, the Grok Build desktop app (formerly Cursor), the Grok Build CLI, OpenAI Codex, Hermes Agent and GitHub Copilot CLI can use the bridge too, instead of the local MCP server. **[Choose your connection](INSTALLATION.md#choose-your-connection)** compares the options and has the commands.

## Architecture

```
┌─────────────────────────────────────────────┐
│         Your AI Platforms                   │
│  Claude Desktop │ Claude Code │ Grok Build  │
└──────────────┬──────────────────────────────┘
               │ MCP Protocol
               ▼
┌──────────────────────────────────────────────┐
│   @verygoodplugins/mcp-automem (this repo)  │
│   • Translates MCP calls → AutoMem API      │
│   • Platform integrations & rules           │
│   • Handles authentication                   │
└──────────────┬───────────────────────────────┘
               │ HTTP API
               ▼
┌──────────────────────────────────────────────┐
│        AutoMem Service (separate repo)       │
│        github.com/verygoodplugins/automem    │
│   ┌────────────┐      ┌────────────┐        │
│   │  FalkorDB  │      │   Qdrant   │        │
│   │  (Graph)   │      │ (Vectors)  │        │
│   └────────────┘      └────────────┘        │
└──────────────────────────────────────────────┘
```

**This repo (mcp-automem):**

- MCP client that connects AI platforms to AutoMem
- Platform-specific integrations (Cursor rules, Claude Code hooks, etc.)
- Setup wizards and configuration tools

**[AutoMem service](https://github.com/verygoodplugins/automem):**

- Backend memory service with graph + vector storage
- Deployment guides (local, Railway, Docker, production)
- API server with FalkorDB + Qdrant

## Features

### Core Memory Operations

- **`store_memory`** — Save memories with content, tags, importance, metadata. Two modes:
  - **Single (default)**: top-level `content` plus optional fields, including `embedding`, `t_valid`, `t_invalid`, and `associations`.
  - **Batch**: `memories: [...]` (≤500 items) for bulk ingestion. Per-item `id`/`embedding`/`t_valid`/`t_invalid` are not supported in batch mode.
  - **Store with links** — On a server that supports inline associations, pass 1–10 explicit links to known memory UUIDs in a single store. For example, `store_memory({content: "Fixed parser overflow", associations: [{target_id: "8f3a2c1e-5b7d-4e9a-a1c3-2d4f6b8e0a91", type: "LEADS_TO", direction: "in"}]})` links the old bug to the new fix. Default direction is `out` (new → existing) and default strength is 0.5. Use `supersedes_memory_id` separately for corrections.
    - Only replay an identical request if you supplied a UUID `idempotency_key` originally and know the server supports inline idempotency. Reuse that key. Older servers can ignore both fields and save the memory alone. If the response is lost or links are unconfirmed, check by ID or exhaustive tag recall when possible. A ranked miss does not prove the store failed. Use `associate_memories` for any missing links.
- **`recall_memory`** — Three modes selected by which params you pass:
  - **ID fetch**: `memory_id` → fetches one memory by ID; updates `last_accessed`.
  - **Tag enumeration**: `tags` + `exhaustive: true` → paginated exact-match listing for cleanup/audit workflows where ranked recall undercounts. Pair with `limit` (≤200) and `offset`; returns `has_more`, plus `next_offset` for the next page while more remain.
  - **Ranked retrieval (default)**: hybrid search across vector, keyword, tags, recency/state controls, score filters, and graph expansion. Supports `state_mode`, `recency_bias`, `scope_fallback`, `expand_respect_tags`, `min_score`, `adaptive_floor`, and diagnostics such as `tag_scope`, `score_filter`, `query_time_ms`, `vector_search`, and per-result `outside_tag_scope`/`state_replaces`.
- **`associate_memories`** — Create relationships (11 public authorable types; recall results may also include read-only system relations). Supports single-pair mode and batch mode via `associations: [...]` (≤500) with relation-specific props like `reason`, `context`, `resolution`, `observations`, `transformation`, and `role`.
- **`update_memory`** — Modify existing memories
- **`delete_memory`** — Two modes:
  - **Single (default)**: `memory_id` → removes one memory and its embedding.
  - **Bulk-by-tag**: `tags: [...]` → bulk-delete all memories matching ANY tag (exact, case-insensitive). No dry-run; verify with `recall_memory({ tags, exhaustive: true })` first.
- **`check_database_health`** — Monitor service health, degraded state, sync counts, vector dimensions, and enrichment diagnostics when the service provides them

### Advanced Recall (v0.8.0+)

**Multi-hop Reasoning** - Answer complex questions like "What is Amanda's sister's career?"

```javascript
mcp__memory__recall_memory({
  query: "What is Amanda's sister's career?",
  expand_entities: true, // Finds "Amanda's sister is Rachel" → memories about Rachel
});
```

**Context-Aware Coding** - Recall prioritizes language and style preferences

```javascript
mcp__memory__recall_memory({
  query: "error handling patterns",
  language: "typescript",
  context_types: ["Style", "Pattern"],
});
```

### Platform Integrations

#### Grok Build Desktop App (formerly Cursor)

- ✅ **Guided setup** configures the global MCP server with your endpoint and API key
- ✅ **Project memory rules** in `.cursor/rules/automem.mdc`
- ✅ **Session-start hook** prompts recall, with rules as a fallback
- ✅ **Model-judged storage** during work; hooks never write memories
- ✅ **Auto-detects project context** (package.json, git remote)

#### Claude Code

- ✅ **Native plugin** - MCP server, silent hooks, and skill in one `/plugin install`, with enable-time config prompts
- ✅ **LLM-judged storage** - session-start guidance nudges Claude to store durable memories with relevant links and verify them during normal work
- ✅ **Memory rules** in CLAUDE.md guide Claude's memory usage

#### GitHub Copilot

- ✅ **Standalone hook JSON files** installed into `$COPILOT_HOME/hooks/` or `~/.copilot/hooks/`
- ✅ **Memory rules** template for `copilot-instructions.md`
- ✅ **Format flag** - `--format cli` (camelCase) or `--format vscode` (PascalCase)
- ✅ **Setup**: `npx @verygoodplugins/mcp-automem@latest copilot --yes`

#### Claude Desktop

- ✅ Direct MCP integration
- ✅ Paste-ready Personal Preferences starter template
- ✅ Full memory API access

## Why AutoMem MCP?

### vs. Building Your Own

- ✅ **2 years of R&D** already done
- ✅ **Research-validated** architecture (HippoRAG 2, MELODI, A-MEM)
- ✅ **Working integrations** across all MCP platforms
- ✅ **Active development** and community

### vs. Other Memory Solutions

- ✅ **True graph relationships** (not just vector similarity)
- ✅ **Universal MCP compatibility** (works with any MCP client)
- ✅ **7 memory types** (Decision/Pattern/Preference/Style/Habit/Insight/Context)
- ✅ **Self-hostable** ($5/month vs $150+ for alternatives)

### vs. Native AI Memory

- ✅ **Persistent across sessions** (not just context window)
- ✅ **Cross-platform** (same memory in Claude, Cursor, Code)
- ✅ **Structured relationships** (not just RAG)
- ✅ **Infinite scale** (no context window limits)

## Documentation

### MCP Client & Integrations (this repo)

- 📦 **[Installation Guide](INSTALLATION.md)** - MCP client setup for all platforms
- 🌐 **[Remote MCP via HTTP](INSTALLATION.md#remote-mcp-via-http-sidecar)** - Connect Claude Web/Desktop/Mobile, ElevenLabs
- 🎯 **[Grok Build Desktop App Setup](INSTALLATION.md#cursor-ide)** (formerly Cursor) - IDE integration with rules and a session-start hook
- 🤖 **[Claude Code Setup](templates/CLAUDE_CODE_INTEGRATION.md)** - Plugin install, hooks, and memory rules
- ⚠️ **[Deprecations](DEPRECATION.md)** - History of the plugin deprecation and its reversal
- 🚀 **[OpenAI Codex Setup](INSTALLATION.md#openai-codex)** - Codex CLI/IDE/Cloud integration
- 🪐 **[Google Antigravity Setup](INSTALLATION.md#google-antigravity)** - Raw MCP config via Antigravity's MCP Store
- 📖 **[MCP Tools Reference](INSTALLATION.md#mcp-tools)** - All memory operations
- 📝 **[Changelog](CHANGELOG.md)** - Release history

### AutoMem Service (separate repo)

- 🏗️ **[AutoMem Service](https://github.com/verygoodplugins/automem)** - Backend repository
- 🚀 **[Service Installation](https://github.com/verygoodplugins/automem/blob/main/INSTALLATION.md)** - Local, Railway, Docker deployment
- ⚙️ **[API Documentation](https://github.com/verygoodplugins/automem#api-reference)** - REST API reference
- 🧪 **[Evaluation Lab](https://github.com/verygoodplugins/automem-evals)** - Exploratory recall-quality benchmarks and ruleset A/B testing

## The Science Behind AutoMem

The AutoMem service implements cutting-edge 2025 research:

- **[HippoRAG 2](https://arxiv.org/abs/2502.14802)** (OSU, June 2025): Graph-vector approach achieves 7% better associative memory
- **A-MEM** (July 2025): Dynamic memory organization with Zettelkasten principles
- **MELODI** (DeepMind, 2025): 8x memory compression without quality loss
- **ReadAgent** (DeepMind, 2024): 20x context extension through gist memories

This MCP package provides the bridge between your AI and that research-validated memory system. The backend has also been benchmarked on the neutral [Agent Memory Benchmark](https://automem.ai/benchmarks), including BEAM large-context scaling tiers — reproducible end to end, so you can run it yourself.

## Community & Support

- 💬 **[Discord](https://automem.ai/discord)** - Join the community, get help, share feedback
- 🐦 **[X Community](https://x.com/i/communities/2013114118912225326)** - Discussion and updates
- 📣 **[@automem_ai](https://x.com/automem_ai)** - Official announcements
- 📦 **[NPM Package](https://www.npmjs.com/package/@verygoodplugins/mcp-automem)** - This MCP client
- 🔬 **[AutoMem Service](https://github.com/verygoodplugins/automem)** - Backend repo with deployment guides
- 🐛 **[GitHub Issues](https://github.com/verygoodplugins/mcp-automem/issues)** - Bug reports and feature requests

## Contributing

We welcome contributions! Please:

1. Fork the repository
2. Create a feature branch
3. Make your changes with tests
4. Submit a pull request with a Conventional Commit title such as `fix:`, `feat:`, `docs:`, or `chore:`
5. Do not prefix the PR title with labels like `[codex]` or `[wip]` because the squash-merge commit is taken from the PR title

Run `npm test` for the local unit and mock-host suites. For real service checks, start an
isolated AutoMem test instance, then run:

```bash
AUTOMEM_TEST_API_URL=http://127.0.0.1:18011 \
AUTOMEM_TEST_API_KEY=test-token \
AUTOMEM_REQUIRE_SERVICE=1 npm run test:integration
```

The integration suite creates and deletes synthetic memories, so use a disposable test
database. It probes health before collecting tests, reads vector dimensions from health
(or `AUTOMEM_TEST_VECTOR_SIZE`), and waits for indexing instead of using fixed sleeps.
Without `AUTOMEM_REQUIRE_SERVICE=1`, an unavailable service skips the optional local
suite. Required mode, also enabled by `CI=true`, fails on an unavailable service, zero
tests, or any skipped tests. The `AutoMem service integration` CI job runs required mode
against isolated FalkorDB/Qdrant services and a pinned AutoMem service checkout.

Some host tests need the real Claude Code, Codex, Copilot CLI, Grok Build, Cursor, Hermes or
OpenClaw and skip without it. The `Real Clients` workflow installs these clients in GitHub Actions
and allows no skips.

## License

MIT - Because great memory should be free.

---

**Ready to give your AI perfect memory?**

```bash
npx @verygoodplugins/mcp-automem@latest install
```

_Built with obsession. Validated by neuroscience. Powered by graph theory. Works with every MCP-enabled AI._

_Designed by Jack Arturo at [Very Good Plugins](https://verygoodplugins.com)_ 🧡

**Transform your AI from a tool into a teammate. Start now.**
