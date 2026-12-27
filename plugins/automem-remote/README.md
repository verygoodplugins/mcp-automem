# AutoMem Remote Plugin

Persistent memory in Claude Code through your remote AutoMem MCP bridge. Use this
plugin when you have a bridge URL ending in `/mcp`. The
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

## Cursor

Cursor also loads the plugins you enabled in Claude Code. This one adds nothing
there: no server, rule, skill or hook.

To use your bridge in Cursor, use the
[`automem`](../automem/README.md#cursor-and-grok-bot) plugin and fill in its
**Remote MCP URL**. The marketplace plugin has that field, and so does a copy you
make by hand in `~/.cursor/plugins/local/automem`. The copy that the guided
installer makes has no form: `install --clients cursor --mcp-url <url>` connects it.

## Tool names

Claude Code shows this plugin's tools as
`mcp__plugin_automem-remote_memory__recall_memory` and so on. Permission rules
written for the `automem` plugin don't cover them.

## More information

- [Choose your connection](https://automem.ai/docs/getting-started/choose-your-connection/)
- [Support](https://github.com/verygoodplugins/mcp-automem/issues)
- [Privacy policy](https://automem.ai/privacy/)
