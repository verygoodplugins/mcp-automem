# AutoMem Plugin

Persistent memory via the AutoMem MCP server, packaged once for Claude Code,
Cursor, and Grok Bot. In Claude Code this plugin is the recommended install:
install and updates are handled by Claude Code itself, configuration is
prompted at enable time, and uninstall is atomic.

## Installation

```bash
# In Claude Code:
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

### Cursor and Grok Bot

The same directory carries `.cursor-plugin/plugin.json`, which Cursor and Grok
Bot read before the Claude manifest. It adds the configuration form
(`AUTOMEM_API_URL`, `AUTOMEM_API_KEY`), an always-on rule
(`rules/automem.mdc`), a Cursor-native `sessionStart` hook (`cursor/hooks.json`
and `cursor/session-start.mjs`) that derives the project slug from the
workspace folder, and hides `delete_memory` through `enabledTools`. Claude
Code ignores those files; Cursor ignores `hooks/hooks.json` because the
manifest declares its own hooks. The guided installer configures its local
copy automatically. If you copy this directory by hand into
`~/.cursor/plugins/local/automem`, configure the connection under Cursor →
Customize → Automem → Configure.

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
