#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { config } from 'dotenv';
import { CLIENT_LABELS, HOST_SETUP_COMMANDS } from './cli/clients.js';
import { findRemovedSetupFlag, removedSetupFlagMessage, runConfig } from './cli/setup.js';
import { runInstallCommand } from './cli/install.js';
import { runClaudeCodeSetup } from './cli/claude-code.js';
import { runCursorSetup } from './cli/cursor.js';
import { CODEX_USAGE, runCodexSetup } from './cli/codex.js';
import { runOpenClawSetup } from './cli/openclaw.js';
import { COPILOT_USAGE, runCopilotSetup } from './cli/copilot.js';
import { HERMES_USAGE, runHermesSetup } from './cli/hermes.js';
import { runGrokSetup } from './cli/grok.js';
import { InstallError } from './cli/install-error.js';
import { runMigrateCommand } from './cli/migrate.js';
import { runUninstallCommand } from './cli/uninstall.js';
import { runQueueCommand } from './cli/queue.js';
import { runWelcomeCommand } from './cli/welcome.js';
import { AUTOMEM_NPX_COMMAND } from './cli/templates.js';
import { AutoMemClient } from './automem-client.js';
import { parseWatchdogIntervalMs, startParentWatchdog } from './lifecycle.js';
import {
  describeUnexpandedSettings,
  fillUnexpandedSettings,
  isLegacyEndpointShadowedByPlugin,
  isPluginApiKeyWithheld,
  readAutoMemApiKeyFromEnv,
  readAutoMemConnectionFile,
  readCursorFallbackConnection,
  readHomeDir,
  resolveAutoMemApiKey,
  resolveAutoMemApiUrl,
} from './env.js';
import { createAutoMemMcpServer } from './mcp-surface.js';
import type { AutoMemConfig } from './types.js';

function isInteractiveTerminal(): boolean {
  return Boolean(process.stdout.isTTY && process.stderr.isTTY);
}

const command = (process.argv[2] || '').toLowerCase();
const isServerMode = command.length === 0;
const KNOWN_COMMANDS = new Set([
  'help',
  '--help',
  '-h',
  'setup',
  'install',
  'config',
  // Per-host setup commands come from the client registry so routing a new host
  // cannot leave it unrecognized here — the drift that left `copilot` missing.
  ...HOST_SETUP_COMMANDS,
  'migrate',
  'uninstall',
  'queue',
  'recall',
  'welcome',
]);
const commandArgs = process.argv.slice(3);
const isMachineReadableCommand =
  command === 'config' &&
  commandArgs.some((arg) => arg === '--json' || arg === '--format=json' || arg === '--format');
// Every host handler documents --quiet as "suppress output", and a help request
// exists to print a usage block — in both cases the dotenv banner is exactly the
// noise the caller asked us not to emit. Covers `help`/`--help`/`-h` as the
// command and as a flag on a subcommand (e.g. `copilot --help`).
const isHelpRequest =
  command === 'help' ||
  command === '--help' ||
  command === '-h' ||
  commandArgs.some((arg) => arg === '--help' || arg === '-h');
const wantsQuietOutput = commandArgs.some((arg) => arg === '--quiet');
// The guided installer renders a branded splash + curated review; the dotenv
// banner would corrupt that output, so silence it here too.
const shouldSilenceDotenv =
  isServerMode ||
  isMachineReadableCommand ||
  isHelpRequest ||
  wantsQuietOutput ||
  command === 'install' ||
  command === 'setup' ||
  command === 'welcome' ||
  !KNOWN_COMMANDS.has(command);

// Prevent dotenv from writing its banner to stdout when the caller expects clean
// machine-readable output (stdio server mode, or `config --format=json`).
process.env.DOTENV_CONFIG_QUIET = shouldSilenceDotenv
  ? 'true'
  : (process.env.DOTENV_CONFIG_QUIET ?? 'false');
process.env.DOTENV_CONFIG_DEBUG = 'false';

if (isServerMode) {
  const logToStderr = (...args: unknown[]) => console.error(...args);
  console.log = logToStderr;
  console.info = logToStderr;
  console.debug = logToStderr;
  console.warn = logToStderr;
}

// Copied before dotenv adds the project .env, to tell the two apart afterwards.
const hostEnv = { ...process.env };
// The .env can set HOME where the host did not.
const hostHomeDir = readHomeDir();
const projectEnvNotes = fillUnexpandedSettings(
  process.env,
  config({ quiet: shouldSilenceDotenv }).parsed,
  hostEnv
);

// Optional: allow upstream supervisors (AutoHub, etc.) to set a stable process title for safe cleanup.
// This prevents "kill by package name" from taking down other running MCP clients (Codex/Cursor/etc.).
try {
  const tag = String(process.env.AUTOMEM_PROCESS_TAG || process.env.MCP_PROCESS_TAG || '').trim();
  if (tag) {
    process.title = tag.startsWith('mcp-automem') ? tag : `mcp-automem:${tag}`;
    if (process.env.AUTOMEM_LOG_LEVEL === 'debug' || isInteractiveTerminal()) {
      console.error('[mcp-automem] process.title:', process.title);
    }
  }
} catch {
  // Best-effort only
}

function installStdioErrorGuards() {
  const handler = (error: unknown) => {
    const err = error as { code?: string } | undefined;
    if (err?.code === 'EPIPE' || err?.code === 'ECONNRESET') {
      process.exit(0);
    }
  };

  process.stdout.on('error', handler);
  process.stderr.on('error', handler);
}

// Read version from package.json - single source of truth
function getPackageVersion(): string {
  const packageJsonPath = path.resolve(fileURLToPath(new URL('../package.json', import.meta.url)));
  try {
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const PACKAGE_VERSION = getPackageVersion();

if (command === 'help' || command === '--help' || command === '-h') {
  console.log(`
AutoMem MCP Server - AI Memory Storage & Recall

USAGE:
  ${AUTOMEM_NPX_COMMAND} <command> [options]

COMMANDS:
  setup              Alias of install (the guided installer)
  install            Guided installer for local/cloud AutoMem + agent setup
  welcome            Start or print the optional AutoMem welcome conversation
  config             Show configuration snippets
  claude-code        Set up AutoMem for Claude Code
  copilot            Set up AutoMem for GitHub Copilot
  cursor             Set up AutoMem for the Grok Build desktop app (formerly Cursor)
  codex              Set up AutoMem for Codex
  openclaw           Set up AutoMem for OpenClaw
  hermes             Set up AutoMem for Hermes Agent
  grok               Set up AutoMem for the Grok Build CLI
  migrate            Migrate existing projects to AutoMem
  uninstall          Remove AutoMem configuration
  queue              Manage memory queue
  recall             Recall memories via CLI
  help               Show this help message

        CURSOR SETUP:
          ${AUTOMEM_NPX_COMMAND} cursor [options]

          Options:
            --name <name>           Project name (auto-detected if not provided)
            --dir <path>            Target directory for .cursor/rules (default: .cursor/rules)
            --endpoint <url>        AutoMem service URL
            --api-key <key>         AutoMem API key for the selected endpoint
            --dry-run              Show what would be changed without modifying files
            --quiet                Suppress output
            --yes, -y              Skip confirmation prompts

          Configures ~/.cursor/mcp.json, project memory rules, and a sessionStart recall hook.
          The uninstall command removes all three, including the shared ~/.cursor/mcp.json entry,
          plus the local plugin at ~/.cursor/plugins/local/automem when present.
          Hooks provide recall guidance; the model decides when to store memories.
          For guided endpoint and credential setup, run the install command from your project.

CLAUDE CODE SETUP:
  ${AUTOMEM_NPX_COMMAND} claude-code [options]

  Settings-level install. Recommended alternative: the AutoMem plugin
  (/plugin marketplace add verygoodplugins/mcp-automem, then
  /plugin install automem@verygoodplugins-mcp-automem).

  Options:
    --dir <path>           Target directory (default: ~/.claude)
    --profile <name>       silent (default) or nudged. 'nudged' also registers
                           the Stop storage-nudge hook; 'silent' leaves the
                           session end quiet (SessionStart recall + store tracker only)
    --dry-run             Show what would be changed
    --quiet               Suppress output
    --yes, -y             Skip confirmation prompts

${COPILOT_USAGE}

MIGRATION:
  ${AUTOMEM_NPX_COMMAND} migrate --from <source> --to <target>
  
  Options:
    --from <manual|none>   Source configuration
    --to <cursor|claude-code> Target platform
    --dir <path>          Project directory
    --dry-run             Preview migration
    --yes, -y             Skip confirmation

UNINSTALL:
  ${AUTOMEM_NPX_COMMAND} uninstall <cursor|claude-code|copilot|codex|hermes|grok> [options]

  Options:
    --dir <path>          Project / hermes-home / grok-home directory
    --rules <path>        Rule file to remove (Cursor) or strip (default: codex <project>/AGENTS.md, hermes <home>/SOUL.md, grok <home>/AGENTS.md)
    --clean-all          Also clean other hosts' MCP config (e.g. Claude Desktop).
                         For copilot: also remove a local or hand-written AutoMem server
    --dry-run           Show what would be removed
    --yes, -y           Skip confirmation

RECALL:
  ${AUTOMEM_NPX_COMMAND} recall [options]
  
  Options:
    --query <text>        Search query
    --tags <tag1,tag2>    Filter by tags (comma-separated)
    --limit <number>      Maximum results (default: 5)

        EXAMPLES:
          # Set up Cursor MCP server, project rules, and session-start hook
          ${AUTOMEM_NPX_COMMAND} cursor

          # Set up with custom project name
          ${AUTOMEM_NPX_COMMAND} cursor --name my-project

          # Preview Claude Code setup without changing anything
          ${AUTOMEM_NPX_COMMAND} claude-code --dry-run

          # Migrate manual memory usage to Cursor
          ${AUTOMEM_NPX_COMMAND} migrate --from manual --to cursor

          # Uninstall Cursor AutoMem
          ${AUTOMEM_NPX_COMMAND} uninstall cursor

          # Recall memories matching a query
          ${AUTOMEM_NPX_COMMAND} recall --query "authentication decisions" --limit 5

${CODEX_USAGE}

${HERMES_USAGE}

GROK SETUP:
  ${AUTOMEM_NPX_COMMAND} grok [options]

  Writes native ~/.grok/config.toml [mcp_servers.memory] with AUTOMEM_* env
  (required — Claude/Cursor compat imports can drop env and fail with fetch failed).

  Options:
    --dir <path>          Grok home directory (default: $GROK_HOME or ~/.grok)
    --name <name>         Project name (auto-detected if not provided)
    --endpoint <url>      AutoMem endpoint (default: $AUTOMEM_API_URL or http://127.0.0.1:8001)
    --api-key <key>       Your server's AUTOMEM_API_TOKEN (local or hosted)
    --rules <path>        Target rules file (default: <grok-home>/AGENTS.md)
    --dry-run             Show what would be changed
    --quiet               Suppress output

OPENCLAW SETUP:
  ${AUTOMEM_NPX_COMMAND} openclaw [options]

  Recommended happy path:
    curl -fsSL https://automem.ai/install.sh | bash

  Options:
    --mode <plugin|mcp|skill>   Integration mode (default: plugin)
    --scope <workspace|shared>  Install scope for mcp/skill modes (default: workspace)
    --workspace <path>          OpenClaw workspace directory (auto-detected)
    --endpoint <url>            AutoMem endpoint (default: http://127.0.0.1:8001)
    --api-key <key>             Your server's AUTOMEM_API_TOKEN (local or hosted)
    --plugin-source <spec>      npm spec or path for plugin installs
    --name <name>               Project name used to seed default memory tags
    --accept-capabilities       Approve what the plugin may do in OpenClaw, for a run without a terminal
    --replace-memory            Disable OpenClaw's built-in memory layer and use AutoMem as the only memory system
    --dry-run                   Show what would be changed
    --quiet                     Suppress output

GUIDED INSTALL:
  ${AUTOMEM_NPX_COMMAND} install [options]

  Walks you through where AutoMem runs (Hosted Cloud / Local Docker / Existing
  Endpoint), verifies the endpoint, writes .env, and configures your agents.
  For Claude Code it offers the plugin (recommended) or a settings-level install.
  For Cursor it copies the AutoMem plugin into ~/.cursor/plugins/local/automem
  with the selected connection (recommended), or writes
  ~/.cursor/mcp.json plus project rule and hook files.

  Options:
    --target <local|cloud|existing>  Where AutoMem runs
    --clients <list>                 Comma-separated agents: codex,claude-code,cursor,openclaw,hermes,grok
                                     (with --yes, default: the first four, if installed)
    --endpoint <url>                 Existing or hosted AutoMem endpoint
    --api-key <key>                  Your server's AUTOMEM_API_TOKEN (local or hosted)
    --mcp-url <url>                  Connect tools to this MCP bridge (or set AUTOMEM_MCP_URL and
                                     pass --transport or --auth)
    --transport <stdio|remote>       Local MCP server (default) or MCP bridge
    --auth <oauth|header>            MCP bridge sign-in: OAuth (default) or a token, read from
                                     AUTOMEM_MCP_TOKEN and never from a flag
    --local-dir <path>               Local server directory (default: ~/.automem/server)
    --claude-code-mode <plugin|settings>  Claude Code: plugin (default) or settings-level files
    --cursor-mode <plugin|files>     Cursor: local plugin (default) or mcp.json + project files
    --dry-run                        Show the review plan without writing files
    --yes, -y                        Apply without confirmation
    --install-docker                 Install Docker if it is missing (otherwise the installer asks)
    --no-agent-install               Configure endpoint only; skip agent writes
    --no-welcome                     Skip the optional welcome conversation

For more information, visit:
https://github.com/verygoodplugins/mcp-automem
`);
  process.exit(0);
}

/** Run one host's setup command and exit. A failure prints its message, never a stack trace. */
async function runHostSetup(setup: (args: string[]) => Promise<void>, host: string) {
  try {
    await setup(process.argv.slice(3));
  } catch (error) {
    console.error(error instanceof Error ? error.message : `Could not configure ${host}.`);
    process.exit(1);
  }
  process.exit(0);
}

/** The same for `migrate` and `uninstall`, which can also say what to do, or end part way. */
async function runOrExplain(run: (args: string[]) => Promise<void>) {
  try {
    await run(process.argv.slice(3));
  } catch (error) {
    // The message of a parser can repeat a piece of the file, which can be a key.
    const known = error instanceof Error && !(error instanceof SyntaxError);
    console.error(known ? error.message : `Could not ${command} AutoMem.`);
    if (error instanceof InstallError && error.hint) console.error(error.hint);
    process.exit(1);
  }
  process.exit(process.exitCode ?? 0);
}

if (command === 'setup') {
  const removed = findRemovedSetupFlag(commandArgs);
  if (removed) {
    console.error(removedSetupFlagMessage(removed));
    process.exit(1);
  }
  await runInstallCommand(process.argv.slice(3));
  // Same exit contract as `install`: a partial install sets a non-zero exitCode.
  process.exit(process.exitCode ?? 0);
}

if (command === 'install') {
  await runInstallCommand(process.argv.slice(3));
  // Honor a non-zero exit set for a partial install (some agents need a manual step).
  process.exit(process.exitCode ?? 0);
}

if (command === 'welcome') {
  try {
    await runWelcomeCommand(process.argv.slice(3));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Could not start the welcome conversation.'
    );
    process.exit(1);
  }
  process.exit(0);
}

if (command === 'config') {
  await runConfig(process.argv.slice(3));
  process.exit(0);
}

if (command === 'claude-code') {
  await runHostSetup(runClaudeCodeSetup, 'Claude Code');
}

if (command === 'copilot') {
  await runHostSetup(runCopilotSetup, 'Copilot');
}

if (command === 'cursor') {
  await runHostSetup(runCursorSetup, CLIENT_LABELS.cursor);
}

if (command === 'codex') {
  await runHostSetup(runCodexSetup, 'Codex');
}

if (command === 'openclaw') {
  await runOpenClawSetup(process.argv.slice(3));
  process.exit(0);
}

if (command === 'hermes') {
  await runHostSetup(runHermesSetup, 'Hermes');
}

if (command === 'grok') {
  await runHostSetup(runGrokSetup, 'Grok');
}

if (command === 'migrate') {
  await runOrExplain(runMigrateCommand);
}

if (command === 'uninstall') {
  await runOrExplain(runUninstallCommand);
}

if (command === 'queue') {
  await runQueueCommand(process.argv.slice(3));
  process.exit(0);
}

if (command === 'recall') {
  const resolvedUrl = resolveAutoMemApiUrl();
  const AUTOMEM_API_URL = resolvedUrl.url;
  const AUTOMEM_API_KEY = resolveAutoMemApiKey(process.env, resolvedUrl);

  const client = new AutoMemClient({
    endpoint: AUTOMEM_API_URL,
    apiKey: AUTOMEM_API_KEY,
    settingNotes: { ...describeUnexpandedSettings(), ...projectEnvNotes },
  });

  // Parse CLI args
  const args = process.argv.slice(3);
  let query = '';
  let tags: string[] = [];
  let limit = 5;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--query' && args[i + 1]) {
      query = args[++i];
    } else if (args[i] === '--tags' && args[i + 1]) {
      tags = args[++i].split(',');
    } else if (args[i] === '--limit' && args[i + 1]) {
      limit = parseInt(args[++i], 10);
    }
  }

  try {
    const results = await client.recallMemory({ query, tags, limit });
    console.log(JSON.stringify(results, null, 2));
    process.exit(0);
  } catch (error) {
    console.error('❌ Recall failed:', error);
    process.exit(1);
  }
}

if (!isServerMode) {
  console.error(`Unknown command: ${command}`);
  console.error('Run `mcp-automem help` for available commands.');
  process.exit(1);
}

let localConnection: ReturnType<typeof readAutoMemConnectionFile>;
try {
  localConnection = readAutoMemConnectionFile();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Could not read the AutoMem connection file.'
  );
  process.exit(1);
}
const unexpandedNotes = { ...describeUnexpandedSettings(), ...projectEnvNotes };
if (!localConnection) {
  const saved = readCursorFallbackConnection(hostEnv, unexpandedNotes, hostHomeDir);
  localConnection = saved.connection;
  if (localConnection) {
    const passedKey = readAutoMemApiKeyFromEnv(hostEnv);
    const keptBack =
      passedKey && passedKey !== localConnection.apiKey
        ? ' The API key the host passed is not sent, because it may belong to another server.'
        : '';
    console.warn(
      `The host passed no AutoMem API URL. Using the connection saved for Cursor.${keptBack}`
    );
  } else if (saved.unused) {
    unexpandedNotes.endpoint = `${unexpandedNotes.endpoint} ${saved.unused}`;
  }
}
const { url: AUTOMEM_API_URL, source: automemApiUrlSource } = localConnection
  ? { url: localConnection.endpoint, source: 'AUTOMEM_CONNECTION_FILE' as const }
  : resolveAutoMemApiUrl();
// A configured file is authoritative, including a deliberately empty key; never
// fall through to a shell or project credential belonging to another endpoint.
// Without one, a plugin key saved with a URL is sent only to that endpoint.
const AUTOMEM_API_KEY = localConnection ? localConnection.apiKey : resolveAutoMemApiKey();
// Say once why a saved plugin key is not sent, or why a legacy AUTOMEM_ENDPOINT
// is not used (no URL, no key in the text).
if (!localConnection && isPluginApiKeyWithheld()) {
  console.warn(
    "⚠️  AUTOMEM_API_URL names a different server than the AutoMem plugin's saved API URL, so the plugin's saved API key is not sent. Set AUTOMEM_API_KEY, or make the two URLs match."
  );
}
if (!localConnection && isLegacyEndpointShadowedByPlugin()) {
  console.warn(
    '⚠️  AUTOMEM_ENDPOINT is ignored because the AutoMem plugin has a saved API URL. Rename it to AUTOMEM_API_URL, or re-run the installer.'
  );
}

// A connection file does not depend on what the host passed.
const settingNotes = localConnection ? {} : unexpandedNotes;
if (settingNotes.endpoint) {
  console.warn(`⚠️  ${settingNotes.endpoint}`);
} else if (automemApiUrlSource === 'default') {
  if (isInteractiveTerminal()) {
    console.warn(
      `⚠️  AUTOMEM_API_URL not set. Run \`${AUTOMEM_NPX_COMMAND} install\` or export the environment variable before connecting.`
    );
  }
} else if (automemApiUrlSource === 'AUTOMEM_ENDPOINT') {
  console.warn(
    '⚠️  AUTOMEM_ENDPOINT is deprecated; rename it to AUTOMEM_API_URL. The old name still works for now.'
  );
}

const clientConfig: AutoMemConfig = {
  endpoint: AUTOMEM_API_URL,
  apiKey: AUTOMEM_API_KEY,
  settingNotes,
};

const client = new AutoMemClient(clientConfig);

const server = createAutoMemMcpServer({
  client,
  name: 'mcp-automem',
  version: PACKAGE_VERSION,
});

async function main() {
  // Capture the parent pid synchronously, before any await, so the watchdog
  // can later detect a reparent (orphaning). process.ppid is dynamic on
  // modern Node, so reading it here pins the original parent.
  const parentPid = process.ppid;

  installStdioErrorGuards();
  const transport = new StdioServerTransport();

  // Defense-in-depth self-termination. The stdio server has no built-in path
  // to exit when its client disconnects while idle; without these it lingers
  // as an orphaned ~108 MB process. Each trigger is idempotent via shutdown().
  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      void transport.close?.();
    } catch {
      /* best effort — we're exiting anyway */
    }
    process.exit(code);
  };

  // Layer 1 — stdin EOF (clean client disconnect). Node already drains the
  // event loop and exits on EOF; this makes the intent explicit.
  process.stdin.on('end', () => shutdown(0));
  process.stdin.on('close', () => shutdown(0));

  // Layer 2 — transport/protocol closed by the SDK.
  server.onclose = () => shutdown(0);

  // Layer 3 — supervisor signals (graceful termination).
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(sig, () => shutdown(0));
  }

  // Layer 4 — parent-liveness watchdog (load-bearing on POSIX). Catches the
  // orphan case Layers 1-3 miss: an intermediate wrapper holds stdin open so
  // no EOF arrives, yet the client is gone. Relies on orphan reparenting, so
  // it is a no-op on Windows (process.ppid never changes there). Interval is
  // env-tunable via AUTOMEM_PARENT_WATCHDOG_MS; invalid/zero/negative values
  // fall back to the 30 s default (see parseWatchdogIntervalMs).
  const watchdogMs = parseWatchdogIntervalMs(process.env.AUTOMEM_PARENT_WATCHDOG_MS);
  startParentWatchdog(parentPid, watchdogMs, () => shutdown(0));

  await server.connect(transport);
  if (process.env.AUTOMEM_LOG_LEVEL === 'debug') {
    console.error('AutoMem MCP server running');
  }
}

main().catch((error) => {
  console.error('Server error:', error);
  process.exit(1);
});
