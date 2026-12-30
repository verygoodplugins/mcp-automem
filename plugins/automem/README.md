# AutoMem Plugin

Persistent memory via the AutoMem MCP server, packaged once for Claude Code,
the Grok Build desktop app (formerly Cursor), Grok Bot, Codex, and the Grok Build
CLI. In Claude Code this plugin is the recommended install:
install and updates are handled by Claude Code itself, configuration is
prompted at enable time, and uninstall is atomic.

## Installation

Start `claude` in a terminal and enter these in that session, not at the shell
prompt:

```text
/plugin marketplace add verygoodplugins/mcp-automem
/plugin install automem@verygoodplugins-mcp-automem
```

When you enable the plugin, Claude Code prompts for:

- **AutoMem API URL** — your service endpoint (e.g. `http://127.0.0.1:8001`
  or your Railway URL). Leave empty to use `AUTOMEM_API_URL` from your
  environment; falls back to `http://127.0.0.1:8001`.
- **AutoMem API key** — the `AUTOMEM_API_TOKEN` set on your server, local or
  hosted. Docker Compose falls back to `test-token`. Leave empty only if an
  AutoMem v0.16.3 or older server has no token. Claude Code keeps the key in
  its own credential store (the system keychain where there is one, otherwise
  ~/.claude/.credentials.json). It is never written to `settings.json`.

`AUTOMEM_API_URL` and `AUTOMEM_API_KEY` override the saved values, whether
exported in your shell or set in the project's `.env`. When `AUTOMEM_API_URL`
names a different server than the saved endpoint, the saved key is not sent to
it. To change the saved values later, run
`/plugin configure automem@verygoodplugins-mcp-automem` inside Claude Code, or
re-run the installer. Re-running the installer without a key does not clear a
saved key; `claude plugin uninstall automem@verygoodplugins-mcp-automem`
removes it.

This plugin runs a local MCP server. If you have a remote MCP bridge (a URL
ending in `/mcp`) and want to sign in with OAuth, install
[`automem-remote`](../automem-remote/README.md) instead. Enable only one of the
two.

### Requirements

- AutoMem service running (see [main README](../../README.md))
- Claude Code with plugin support

### Migrating from the CLI installer

If you previously ran `npx @verygoodplugins/mcp-automem claude-code`, remove
that install first so hooks don't fire twice and the memory tools don't appear
under two servers:

```bash
npx @verygoodplugins/mcp-automem uninstall claude-code --clean-all
```

Then install the plugin as above.

## What's Included

1. **Session Start (Recall)** — a SessionStart hook injects the two-phase
   recall prompt at the start of each session
2. **During Work (Store)** — Claude stores decisions, patterns, and fixes via
   the MCP tools as they stabilize; a PostToolUse hook tracks that a store
   happened
3. **Silent Session End** — the plugin does not register a Stop hook by
   default, so AutoMem does not add end-of-session feedback to the chat stream

The hooks are pure bash+sed+grep — no Python or jq required.

<a id="cursor-and-grok-bot"></a>

### Grok Build desktop app (formerly Cursor) and Grok Bot

Cursor [became the Grok Build desktop app](https://grok.com/news/cursor-is-now-grok-build)
on 30 November 2026. This README still says "Cursor": the manifest folder, the
`~/.cursor` folder and the installer option keep that name.

The same directory carries `.cursor-plugin/plugin.json`, which Cursor and Grok
Bot read before the Claude manifest. This plugin runs the local MCP server.
Its configuration form has two fields:

| Connection | Fields |
|------------|--------|
| Local MCP server | **AutoMem API URL** and **AutoMem API key** |

For a remote MCP bridge, install [`automem-remote`](../automem-remote/README.md)
instead. That plugin's server is HTTP only, so the host can offer remote OAuth.
Enable only one of the two.

To get either plugin from the marketplace, open **Customize** in Cursor and
import `https://github.com/verygoodplugins/mcp-automem` in the Import Marketplace
dialog. [Grok Build desktop app](../../INSTALLATION.md#cursor-ide) has the steps.

If the API URL is not filled and none is exported, memory calls are refused with
a note that says what to set. Do not rely on a project's `.env` here: the server
reads `.env` only from the folder it starts in, and the Cursor desktop app starts
it in your home folder.

On 2026-12-30, installing **AutoMem (remote)** once in Cursor with the bridge
`/mcp` URL and a blank token, then OAuth sign-in, synced the plugin to Grok Bot
as an HTTP connector. Grok Bot still needed its own sign-in on its connect
card. After that, `check_database_health` and `recall_memory` worked. Grok Bot
does not apply `enabledTools`: `delete_memory` is exposed there, as in Cursor
desktop. Header auth on Grok Bot remains unverified.

`AUTOMEM_API_URL` and `AUTOMEM_API_KEY` exported in your environment override
those two fields. Export both together:

- A key saved in the form is sent only to the URL saved in the form. If you
  export only a different URL, no key is sent there.
- An exported key alone goes to the saved URL.
- If the exported key is the same as the saved one, it counts as the saved one,
  and is not sent to a different exported URL.
- An empty exported variable counts too, and hides the saved value. Remove it.

Do not export `automem_api_url` or `automem_api_key` in lower case. Cursor takes
those for what you saved in the form, so a saved key can go to the exported
server.

Windows ignores case in variable names, so there we expect a saved API key to
follow an exported API URL. We have not tested Windows.

The refusal without a URL and the rule for a saved key need version 0.20.0 or
newer of the local MCP server (`@verygoodplugins/mcp-automem`). An older version
sends a saved key to `http://127.0.0.1:8001` when the API URL is blank, and to
any exported API URL.

The Cursor manifest also adds an always-on rule (`rules/automem.mdc`) and a
Cursor-native `sessionStart` hook (`cursor/hooks.json` and
`cursor/session-start.mjs`) that derives the project slug from the workspace
folder. Its `enabledTools` list leaves out `delete_memory`, but Cursor 3.36.4
enables all six tools, and Grok Bot does not apply the list either:
`delete_memory` is exposed there. Switch that tool off if you do not want it.
Claude Code ignores those files; Cursor ignores `hooks/hooks.json` because the
manifest declares its own hooks. Cursor also loads the plugins you enabled in
Claude Code. The guided installer configures its local copy automatically. If you
copy this directory by hand into `~/.cursor/plugins/local/automem`, configure the
connection under Cursor → Customize → Automem → Configure.

If you have the **AutoMem** plugin from a Cursor marketplace and the installer's
copy (tagged **Local**), Cursor starts the marketplace one. Keep one of the two.
If you keep the marketplace one, fill in its form before you remove the Local
copy: a blank form uses the connection that is saved in the Local copy. If the
marketplace still lists only one AutoMem plugin, or its form still has a
**Remote MCP URL** field, Cursor is showing the catalog it indexed earlier:
refresh that marketplace, or remove it and add it again.

**AutoMem (remote)** from the marketplace is a different plugin with its own
server. Beside the Local copy it replaces nothing. With its URL filled in,
Cursor 3.36.19's MCP host connected both servers in our test. Keep one of them.

If `automem` is also enabled in Claude Code, Cursor starts the memory server of
that copy, not of the one in `~/.cursor/plugins/local/automem`. The Claude Code
copy has no form in Cursor. If you ran the guided installer for Cursor with a
direct connection to the AutoMem API, that server uses the URL and key the
installer saved, together. It does so only when no URL is exported or set in the
project's `.env`, and a key set there alone is not used. This needs version
0.20.0 or newer of both the plugin in Claude Code and the local MCP server.

If the plugin in Claude Code is older, it does not use the saved connection.
Depending on its version, memory calls in Cursor are refused or go to
`http://127.0.0.1:8001`. Update it, or disable it in Claude Code.

Memory calls in Cursor are refused if you copied the plugin by hand, or if your
Cursor install uses a remote MCP URL. They are also refused if the saved
connection cannot be used; the message then says why, and running the installer
for Cursor again fixes it. Otherwise two things work:

- Export `AUTOMEM_API_URL` and `AUTOMEM_API_KEY` together, where Cursor sees them.
- Disable the plugin in Claude Code. That also removes AutoMem from Claude Code.

An older local MCP server does not refuse. It uses `http://127.0.0.1:8001`, and
sends an exported API key there. Update that server first.

This is about the memory server only. Cursor's loader still returns both copies,
each with its rule, skill and session-start hook.

For Grok Bot, see [Grok Bot](../../INSTALLATION.md#grok-bot).

<a id="codex-and-grok-build"></a>

### Codex and the Grok Build CLI

`.codex-plugin/plugin.json` and `.grok-plugin/plugin.json` give Codex, the
ChatGPT desktop app, and the Grok Build CLI (the `grok` command) the listing, the
skill, and the slash commands, which Codex lists as skills. They add no MCP
server and no hooks. Connect AutoMem separately with the
[installer](../../INSTALLATION.md). For the desktop app, see
[Grok Build desktop app](../../INSTALLATION.md#cursor-ide).

### Slash Commands

| Command | Description |
|---------|-------------|
| `/memory-recall` | Search and recall relevant memories |
| `/memory-store` | Store an insight, decision, or pattern |
| `/memory-health` | Check AutoMem service status |

### MCP Server

The bundled MCP server provides: `store_memory`, `recall_memory`,
`associate_memories`, `update_memory`, `delete_memory`, and
`check_database_health`.

**Tool naming note:** Claude Code namespaces plugin MCP tools, so they appear
as `mcp__plugin_automem_memory__store_memory` (etc.) rather than
`mcp__memory__*`. You'll be asked to approve each tool on first use; to
pre-approve, add the `mcp__plugin_automem_memory__*` names to
`permissions.allow` in `~/.claude/settings.json`.

## Memory Types

Bug fixes: Insight, importance 0.75, confidence 0.85. Articulated patterns: Pattern, importance 0.8. User corrections: Preference, importance 0.9, confidence 0.95.

| Type | Importance | Use For |
|------|------------|---------|
| Decision | 0.9 | Architecture, library, pattern choices |
| Insight | 0.75 | Bug fixes, root causes, learnings |
| Pattern | 0.8 | Reusable approaches, best practices |
| Preference | 0.9 for corrections | User preferences, style choices |
| Context | 0.5-0.7 | Feature summaries, notes |

## Tagging Convention

Use bare tags only:

1. **Project slug** when the memory is clearly project-scoped
2. **Category tags** like `decision`, `bugfix`, `deployment`, `test`
3. **Language tags** only when they add recall value

Use bare tags only. No namespace prefixes (`project/*`, `lang/*`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid.

Example: `["mcp-automem", "bugfix", "typescript"]`

## Settings-Level Alternative

If you prefer hooks and permissions written directly into `~/.claude/`
(e.g. locked-down environments without plugin support):

```bash
npx @verygoodplugins/mcp-automem claude-code
```

See [INSTALLATION.md](../../INSTALLATION.md) for details.

## More Information

- [AutoMem Documentation](../../README.md)
- [MCP Server on npm](https://www.npmjs.com/package/@verygoodplugins/mcp-automem)
- [AutoMem Service](https://github.com/verygoodplugins/automem)
