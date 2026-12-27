import path from 'node:path';
import {
  applyClaudeCodePluginPermissions,
  applyClaudeCodeSetup,
  dropRemotePluginRules,
  withoutDeleteApproval,
} from './claude-code.js';
import { CLAUDE_CODE_MARKETPLACE_SOURCE, CLAUDE_CODE_PLUGIN_REF } from './claude-plugin.js';
import {
  CLAUDE_CODE_REMOTE_PLUGIN_REF,
  claudeProjectSteps,
  findProjectBridgeServers,
  hasClaudeAiConnector,
  installClaudeCodeRemotePlugin,
  setClaudeUserServer,
} from './claude-remote.js';
import { CLIENT_LABELS, type AgentClient } from './clients.js';
import { applyCodexSetup } from './codex.js';
import type { HostSetupResult, PluginCommandRunner, RemoteConnection } from './connection.js';
import { signInStep } from './connection-input.js';
import { applyCursorSetup } from './cursor.js';
import { installCursorPlugin, removeCursorLocalPlugin } from './cursor-plugin.js';
import { applyGrokSetup } from './grok.js';
import { applyHermesSetup, type HermesInstallMode } from './hermes.js';
import type { FinishStep } from './ui/finish.js';
import { removeCursorFileInstall } from './uninstall.js';

// The guided installer's work for a tool that connects to the MCP bridge.

export interface RemoteInstallContext {
  homeDir: string;
  /** The project folder. */
  cwd: string;
  codexHome: string;
  hermesMode: HermesInstallMode;
  claudeCodeMode: 'plugin' | 'settings';
  cursorMode: 'plugin' | 'files';
  /** For the Hermes provider only, which calls the AutoMem API beside the bridge. */
  endpoint?: string;
  apiKey?: string;
  /** What the user agreed to remove, so that Cursor does not load AutoMem twice. */
  removeCursorFiles?: boolean;
  /** Project files that stay all the same. */
  keepCursorFiles?: string[];
  removeCursorPlugin?: boolean;
  runCommand: PluginCommandRunner;
}

/** Connect one tool to the bridge. Throws when the tool was not set up. */
export async function applyRemoteClient(
  client: AgentClient,
  connection: RemoteConnection,
  context: RemoteInstallContext
): Promise<HostSetupResult> {
  const { homeDir, cwd, runCommand } = context;
  // The installer draws its own checklist, so the tools' own output stays off.
  const quiet = true;
  switch (client) {
    case 'codex':
      return applyCodexSetup({
        connection,
        runCommand,
        targetDir: context.codexHome,
        rulesPath: path.join(cwd, 'AGENTS.md'),
        quiet,
        yes: true,
      });
    case 'claude-code': {
      const run = { connection, homeDir, runCommand, dryRun: false };
      const ofEarlierBridge = findProjectBridgeServers(homeDir, runCommand);
      const project = { homeDir, cwd, mcpUrl: connection.mcpUrl, ofEarlierBridge };
      if (context.claudeCodeMode === 'settings') {
        // What makes the setup refuse comes first, then the rule, and only then the server.
        setClaudeUserServer({ ...run, dryRun: true });
        const { stepsToDo, notes, pluginGone } = withoutDeleteApproval(homeDir, () =>
          setClaudeUserServer(run)
        );
        if (pluginGone) dropRemotePluginRules(homeDir);
        await applyClaudeCodeSetup({ quiet, yes: true, remote: true });
        return { stepsToDo: [...stepsToDo, ...claudeProjectSteps(project)], notes };
      }
      const { stepsToDo, notes } = await installClaudeCodeRemotePlugin(run);
      const steps = claudeProjectSteps({ ...project, use: CLAUDE_CODE_REMOTE_PLUGIN_REF });
      return { stepsToDo: [...stepsToDo, ...approveRemoteClaudeTools(homeDir), ...steps], notes };
    }
    case 'cursor':
      if (context.cursorMode === 'plugin') {
        const removal = { projectDir: cwd, quiet, keep: context.keepCursorFiles };
        // Before any change: a file that the removal cannot read would leave both servers.
        if (context.removeCursorFiles) removeCursorFileInstall({ ...removal, dryRun: true });
        // Plugin first: if the copy fails, the file install keeps working.
        installCursorPlugin({ homeDir, connection, quiet });
        if (context.removeCursorFiles) removeCursorFileInstall(removal);
        return { stepsToDo: [] };
      }
      {
        const result = await applyCursorSetup({ connection, quiet, skipPrompts: true });
        if (context.removeCursorPlugin) removeCursorLocalPlugin({ homeDir, quiet });
        return result;
      }
    case 'hermes':
      return applyHermesSetup({
        connection,
        mode: context.hermesMode,
        endpoint: context.endpoint,
        apiKey: context.apiKey,
        quiet,
        yes: true,
      });
    case 'grok':
      return applyGrokSetup({ connection, quiet, yes: true });
    case 'openclaw':
      throw new Error('The installer has no remote setup for OpenClaw.');
  }
}

/** Without allow rules, the first session asks before every memory call. */
export function approveRemoteClaudeTools(homeDir: string): string[] {
  try {
    applyClaudeCodePluginPermissions({
      targetDir: path.join(homeDir, '.claude'),
      quiet: true,
      remote: true,
    });
    return [];
  } catch {
    return [
      'Claude Code: could not update ~/.claude/settings.json, so AutoMem tools will ask for permission. Fix that file and re-run the installer.',
    ];
  }
}

/** For a machine without the `claude` command: what to type inside Claude Code. */
export function remoteClaudePluginSteps(connection: RemoteConnection): string[] {
  return [
    `/plugin marketplace add ${CLAUDE_CODE_MARKETPLACE_SOURCE}`,
    `/plugin install ${CLAUDE_CODE_REMOTE_PLUGIN_REF}`,
    `Remote MCP URL: ${connection.mcpUrl}`,
    connection.auth === 'header'
      ? 'Token: the value of AUTOMEM_MCP_TOKEN'
      : 'Token: leave it blank, then sign in from /mcp',
    `If the plugin ${CLAUDE_CODE_PLUGIN_REF} is on, turn it off: /plugin disable ${CLAUDE_CODE_PLUGIN_REF}`,
  ];
}

/** How a tool connects, for the plan the user approves. */
export function describeConnection(connection: RemoteConnection | undefined): string {
  if (!connection) return 'local MCP server, with the AutoMem API';
  return `MCP bridge at ${connection.mcpUrl}, ${
    connection.auth === 'oauth' ? 'sign in with OAuth' : 'with your token'
  }`;
}

/** What the user still has to do to sign in to the bridge, for all tools in one step. */
export function signInStepFor(
  clients: readonly AgentClient[],
  remote: ReadonlyMap<AgentClient, RemoteConnection>,
  modes: { claudeCodeMode: string; cursorMode: string },
  tokenNote: string
): FinishStep | undefined {
  const waiting = clients.filter((client) => remote.get(client)?.auth === 'oauth');
  if (waiting.length === 0) return undefined;
  if (waiting.length === 1) {
    const [client] = waiting;
    const text = `Sign in from ${CLIENT_LABELS[client]}: ${signInStep(client, modes)}`;
    return { text, details: [tokenNote] };
  }
  const width = Math.max(...waiting.map((client) => CLIENT_LABELS[client].length));
  const rows = waiting.map(
    (client) => `  ${CLIENT_LABELS[client].padEnd(width)}  ${signInStep(client, modes)}`
  );
  return { text: 'Sign in from each tool:', details: [...rows, tokenNote] };
}

/**
 * What the sign-in page of the bridge asks for, and where the user finds it. The value
 * itself is never shown. `server` is the one that this run used, if the bridge can be its
 * own. `ownBridge` is set when that is known.
 */
export function signInTokenNote(
  server?: { kind: 'railway' } | { kind: 'local'; envFile: string; ownBridge: boolean }
): string {
  let where = 'It is the AUTOMEM_API_TOKEN of the server behind this bridge.';
  if (server?.kind === 'railway') {
    where = 'In Railway, open the automem service, then Variables, and copy AUTOMEM_API_TOKEN.';
  } else if (server) {
    const own = `it is AUTOMEM_API_TOKEN in ${server.envFile}`;
    where = server.ownBridge
      ? `I${own.slice(1)}.`
      : `If this bridge belongs to your local server, ${own}. Otherwise it is the one that you were given for the bridge.`;
  }
  return `The sign-in page asks for your AutoMem API token. ${where}`;
}

/**
 * A warning when the claude.ai account has a connector for the bridge too. A terminal session
 * hides one of the two, because their URL is the same. Claude's docs do not say that for the
 * desktop app, so the note does not promise a duplicate.
 */
export function doubledConnectorNote(
  mcpUrl: string,
  runCommand: PluginCommandRunner
): string | undefined {
  return hasClaudeAiConnector(mcpUrl, runCommand)
    ? 'Your claude.ai account has a connector for this MCP bridge too, and Claude Code can load both. If a memory tool appears twice, turn the connector off: with /mcp in a terminal session, or under Connectors in the sidebar of the desktop app.'
    : undefined;
}
