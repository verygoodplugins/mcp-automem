# AutoMem Remote Plugin

Persistent memory in Claude Code, the Grok Build desktop app (formerly Cursor) and
Grok Bot through your remote AutoMem MCP bridge. Use this plugin when you have a bridge URL ending in `/mcp`. The
[`automem`](../automem/README.md) plugin is the local one: it runs a local MCP
server on your computer and connects to the AutoMem REST API.

Everything here except this README is generated from `plugins/automem` and
`src/plugin-packages/` by `npm run build`. Do not edit the other files by hand.

## Installation

Start `claude` in a terminal and enter these in that session, not at the shell
prompt:

```text
/plugin marketplace add verygoodplugins/mcp-automem
/plugin install automem-remote@verygoodplugins-mcp-automem
```

Claude Code asks for two values:

- **Remote MCP URL**: your AutoMem MCP bridge URL, ending in `/mcp`, for example
  `https://your-bridge.railway.app/mcp`. This is not the REST API URL.
- **Remote MCP token**: leave it empty to sign in with OAuth. Fill it only for a
  bridge without OAuth sign-in or a headless install. It is the
  `AUTOMEM_API_TOKEN` set on your AutoMem server, and it is sent in a header.
  Never put it in the URL.

If you filled in the token and want to go back to OAuth, uninstall and reinstall
this plugin.

## Sign in

Open `/mcp` in Claude Code, choose the `memory` server of this plugin, and
authenticate. From a terminal:

```bash
claude mcp login plugin:automem-remote:memory
```

The sign-in page offers two kinds of access:

- **Read and write** recalls and stores memories. It also exposes
  `delete_memory`. This plugin does not pre-approve that tool, so Claude Code
  asks before it runs unless your own permission settings allow it.
- **Read only** recalls memories. The storage tools are not offered, and Claude
  skips the storage steps.

## Enable only one of the two plugins

With both enabled, Claude sees every memory tool twice. If you had the local
plugin, disable it:

```bash
claude plugin disable automem@verygoodplugins-mcp-automem
```

<a id="cursor-and-grok-bot"></a>

## Grok Build desktop app (formerly Cursor) and Grok Bot

Cursor [became the Grok Build desktop app](https://grok.com/news/cursor-is-now-grok-build)
on 30 November 2026. The steps below still say "Cursor", because the catalog, the
folders and the installer option keep that name.

The Cursor catalog lists this plugin beside [`automem`](../automem/README.md),
and Grok Bot picked it up from Cursor. Install this one for a remote MCP bridge.
Its form asks for **Remote MCP URL (required)** and **API token (leave blank for
OAuth)**. Leave the token empty when your bridge supports OAuth sign-in (the
default); fill it only for header-only bridges. The server is HTTP only: there
is no local `npx` fallback.

Import the marketplace in Cursor's Import Marketplace dialog with the full
repository URL `https://github.com/verygoodplugins/mcp-automem`. Entering
`verygoodplugins/mcp-automem` gave `[invalid_argument] Error`. Installing
**AutoMem (remote)** once in Cursor with the bridge `/mcp` URL and a blank
token, then OAuth sign-in, works. The plugin synced automatically to Grok Bot
as an HTTP connector. The OAuth session does not carry over: Grok Bot needs
its own sign-in on its connect card. After that, `check_database_health` and
`recall_memory` worked. Grok Bot does not apply `enabledTools`:
`delete_memory` is exposed there, as in Cursor desktop. Header auth on Grok
Bot remains unverified: only OAuth has been tested there.

Cursor also loads the plugins you enabled in Claude Code. Enable only one
AutoMem plugin in each host. From this plugin enabled in Claude Code, Cursor
3.36.19 took the rule, the skill, the commands and the session-start hook in
our test, and started no memory server. That copy has no saved form in Cursor, so its Remote
MCP URL is blank. To get a server, set up Cursor itself, see
[Connect Cursor to an MCP bridge](../../INSTALLATION.md#connect-cursor-to-an-mcp-bridge).

If the server shows `Invalid URL`, enter the full `https://` address in **Remote
MCP URL (required)**. With an empty URL this plugin starts no server: it has no
local fallback. For the local MCP server, install **AutoMem** instead.

The bridge fields come from the form. Exporting `AUTOMEM_MCP_URL` or
`AUTOMEM_MCP_TOKEN` does nothing on macOS, where we tested it, or on Linux, which
treats names the same way. Do not export those names in lower case.

The copy that the guided installer makes has no form:
`install --clients cursor --mcp-url <url>` connects it.

## Tool names

Claude Code shows this plugin's tools as
`mcp__plugin_automem-remote_memory__recall_memory` and so on. Permission rules
written for the `automem` plugin don't cover them.

## More information

- [Choose your connection](https://automem.ai/docs/getting-started/choose-your-connection/)
- [Support](https://github.com/verygoodplugins/mcp-automem/issues)
- [Privacy policy](https://automem.ai/privacy/)
