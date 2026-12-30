/**
 * The set of agent clients the guided installer can configure, plus the drift-control
 * lists that describe where a client is deliberately *not* supported.
 *
 * This lives apart from install.ts so uninstall.ts, src/index.ts, and the parity tests
 * can name clients without importing the installer (and, transitively, every host
 * module and the cloud-provisioning stack).
 */

import type { RemoteCapability } from './connection.js';

export const AGENT_CLIENTS = [
  'codex',
  'claude-code',
  'cursor',
  'openclaw',
  'hermes',
  'grok',
] as const;

export type AgentClient = (typeof AGENT_CLIENTS)[number];

/**
 * The names users know the clients by. Cursor became the Grok Build desktop app on
 * 2026-11-30. "Grok Build" alone would fit that app as well as the `grok` command.
 */
export const CLIENT_LABELS: Record<AgentClient, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  cursor: 'Grok Build desktop app (formerly Cursor)',
  openclaw: 'OpenClaw',
  hermes: 'Hermes',
  grok: 'Grok Build CLI',
};

const guide = (page: string) => `https://automem.ai/docs/platforms/${page}/`;

/** The page that takes a user of this host through the setup. */
export const CLIENT_GUIDES: Record<AgentClient | 'copilot', string> = {
  codex: guide('codex'),
  'claude-code': guide('claude-code'),
  cursor: guide('cursor'),
  openclaw: guide('openclaw'),
  hermes: guide('hermes'),
  grok: guide('grok'),
  copilot: guide('github-copilot'),
};

/** What a run that asks nothing sets up without --clients, as far as it is installed. */
export const DEFAULT_AGENT_CLIENTS = [
  'codex',
  'claude-code',
  'cursor',
  'openclaw',
] as const satisfies readonly AgentClient[];

/**
 * Installable but not yet uninstallable. Every entry here is a gap, not a design
 * choice — tests/docs/host-parity.test.ts fails if a client is missing from the
 * uninstall surface without being listed.
 */
export const UNINSTALL_UNSUPPORTED_CLIENTS = ['openclaw'] as const satisfies readonly AgentClient[];

/**
 * Hosts with their own `mcp-automem <name>` setup and uninstall commands that the
 * guided installer does not offer in its agent list. Copilot is configured per-surface
 * (CLI vs VS Code) rather than as a single checkbox, so it is not an AgentClient.
 */
export const STANDALONE_PLATFORMS = ['copilot'] as const;

export type UninstallPlatform =
  | Exclude<AgentClient, (typeof UNINSTALL_UNSUPPORTED_CLIENTS)[number]>
  | (typeof STANDALONE_PLATFORMS)[number];

export const UNINSTALL_PLATFORMS = [
  ...AGENT_CLIENTS.filter(
    (client): client is Exclude<AgentClient, (typeof UNINSTALL_UNSUPPORTED_CLIENTS)[number]> =>
      !(UNINSTALL_UNSUPPORTED_CLIENTS as readonly string[]).includes(client)
  ),
  ...STANDALONE_PLATFORMS,
] as const satisfies readonly UninstallPlatform[];

/**
 * Every per-host setup subcommand the CLI routes. Derived so a new client cannot be
 * routed without also being recognized (an unlisted command falls through to stdio
 * server mode and skips dotenv-banner silencing).
 */
export const HOST_SETUP_COMMANDS = [...AGENT_CLIENTS, ...STANDALONE_PLATFORMS] as const;

const FULL_REMOTE: RemoteCapability = { oauth: true, header: true };

/**
 * Which remote connections the installer can set up for each host: sign-in with
 * OAuth at the MCP bridge, or a token in a header. Null means local only. OpenClaw
 * needs a newer release for remote servers, and its plugin calls the REST API.
 */
export const CLIENT_REMOTE_CAPABILITY: Record<
  AgentClient | (typeof STANDALONE_PLATFORMS)[number],
  RemoteCapability | null
> = {
  codex: FULL_REMOTE,
  'claude-code': FULL_REMOTE,
  cursor: FULL_REMOTE,
  openclaw: null,
  hermes: FULL_REMOTE,
  grok: FULL_REMOTE,
  copilot: FULL_REMOTE,
};
