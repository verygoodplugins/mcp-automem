import type { AgentClient } from '../../src/cli/clients.js';
import type { ConnectionMode } from '../../src/cli/connection.js';

export interface HostSmokeSpec {
  /**
   * The MCP *registration surface*, not the installer client. One client can expose
   * several (Copilot registers separately for its CLI and for VS Code), and the surface
   * is what determines the tool-name mangling below.
   */
  host:
    | 'hermes'
    | 'codex'
    | 'claude-code'
    | 'cursor'
    | 'cursor-plugin'
    | 'copilot-cli'
    | 'vscode-copilot'
    | 'grok'
    | 'grok-bot'
    | 'openclaw'
    | 'chatgpt-web'
    | 'claude-ai';
  /**
   * 'package': the host installs our generated package from its catalog, and `configPath`
   * is the manifest it reads. 'catalog-only': set up in the host's own pages. The
   * installer has no part in either.
   */
  kind: 'installer' | 'package' | 'catalog-only';
  /**
   * The installer client this surface belongs to, 'copilot' for the standalone
   * platform, or null for a host the installer has no part in. tests/docs/host-parity.test.ts uses
   * this to prove every client has smoke coverage.
   */
  client: AgentClient | 'copilot' | null;
  /**
   * How this surface can reach AutoMem: what the installer or the package can write,
   * not what has been seen to work in the host.
   */
  modes: ConnectionMode[];
  configPath: string;
  /** Additional credential-bearing file owned by this integration, when present. */
  credentialPath?: string;
  installCommand: string[];
  expectedToolNames: string[];
  validationCommand?: string[];
  realHostSmoke: 'required-when-installed' | 'config-and-mcp-contract';
}

const RAW_AUTOMEM_TOOLS = [
  'store_memory',
  'recall_memory',
  'associate_memories',
  'update_memory',
  'delete_memory',
  'check_database_health',
];
const HERMES_AUTOMEM_TOOLS = RAW_AUTOMEM_TOOLS.filter((name) => name !== 'delete_memory');
/**
 * The Cursor/Grok Bot plugin manifest asks to leave out `delete_memory` via `enabledTools`:
 * a Bot that reads mail and web pages is prompt-injectable, and delete-by-tag has no dry-run.
 * It is a request: Cursor's desktop app and Grok Bot list the tool all the same.
 */
const PLUGIN_ENABLED_TOOLS = RAW_AUTOMEM_TOOLS.filter((name) => name !== 'delete_memory');
/**
 * OpenClaw registers its tools in-process from src/openclaw-plugin.ts rather than over
 * stdio MCP, and shortens one of them: `check_database_health` is exposed as
 * `automem_check_health`. That rename is exactly the kind of per-host quirk these specs
 * exist to pin down.
 */
const OPENCLAW_AUTOMEM_TOOLS = RAW_AUTOMEM_TOOLS.map((name) =>
  name === 'check_database_health' ? 'automem_check_health' : `automem_${name}`
);

const ALL_MODES: ConnectionMode[] = ['local', 'remote-oauth', 'remote-header'];

export const HOST_SMOKE_SPECS: HostSmokeSpec[] = [
  {
    host: 'hermes',
    kind: 'installer',
    client: 'hermes',
    modes: ALL_MODES,
    configPath: '$HERMES_HOME/config.yaml',
    installCommand: ['mcp-automem', 'hermes', '--mode', 'mcp'],
    expectedToolNames: HERMES_AUTOMEM_TOOLS.map((name) => `mcp__automem__${name}`).sort(),
    validationCommand: ['hermes', 'mcp', 'test', 'automem'],
    realHostSmoke: 'required-when-installed',
  },
  {
    host: 'codex',
    kind: 'installer',
    client: 'codex',
    modes: ALL_MODES,
    configPath: '~/.codex/config.toml',
    credentialPath: '~/.codex/automem/connection.json',
    installCommand: ['mcp-automem', 'codex'],
    // Qualified identities also cover Codex versions that send these as tools
    // nested under a provider-visible mcp__memory namespace.
    expectedToolNames: RAW_AUTOMEM_TOOLS.map((name) => `mcp__memory__${name}`).sort(),
    realHostSmoke: 'required-when-installed',
  },
  {
    host: 'cursor',
    kind: 'installer',
    client: 'cursor',
    modes: ALL_MODES,
    configPath: '~/.cursor/mcp.json',
    installCommand: ['mcp-automem', 'cursor'],
    // Current Cursor discovery reports server-local names; the IDE can defer them through its MCP dispatcher.
    expectedToolNames: [...RAW_AUTOMEM_TOOLS].sort(),
    validationCommand: ['cursor-agent', 'mcp', 'list-tools', 'memory'],
    realHostSmoke: 'required-when-installed',
  },
  {
    host: 'cursor-plugin',
    kind: 'installer',
    client: 'cursor',
    modes: ALL_MODES,
    configPath: '~/.cursor/plugins/local/automem/.cursor-plugin/plugin.json',
    credentialPath: '~/.cursor/plugins/local/automem/cursor/connection.json',
    installCommand: ['mcp-automem', 'install', '--clients', 'cursor', '--cursor-mode', 'plugin'],
    // Same manifest as Grok Bot: server-local names, delete_memory left out of enabledTools.
    expectedToolNames: [...PLUGIN_ENABLED_TOOLS].sort(),
    realHostSmoke: 'required-when-installed',
  },
  {
    host: 'claude-code',
    kind: 'installer',
    client: 'claude-code',
    modes: ALL_MODES,
    configPath: '~/.claude.json',
    installCommand: ['mcp-automem', 'claude-code'],
    expectedToolNames: RAW_AUTOMEM_TOOLS.map((name) => `mcp__memory__${name}`).sort(),
    validationCommand: ['claude', 'mcp', 'list'],
    realHostSmoke: 'config-and-mcp-contract',
  },
  {
    host: 'copilot-cli',
    kind: 'installer',
    client: 'copilot',
    modes: ALL_MODES,
    configPath: '$COPILOT_HOME/mcp-config.json',
    installCommand: ['mcp-automem', 'copilot', '--format', 'cli'],
    expectedToolNames: RAW_AUTOMEM_TOOLS.map((name) => `automem-${name}`).sort(),
    realHostSmoke: 'config-and-mcp-contract',
  },
  {
    host: 'vscode-copilot',
    kind: 'installer',
    client: 'copilot',
    modes: ALL_MODES,
    // VS Code is said to read Copilot CLI's file as well; that is not yet verified.
    configPath: '$COPILOT_HOME/mcp-config.json',
    installCommand: ['mcp-automem', 'copilot', '--format', 'vscode'],
    expectedToolNames: RAW_AUTOMEM_TOOLS.map((name) => `mcp_automem_${name}`).sort(),
    realHostSmoke: 'config-and-mcp-contract',
  },
  {
    host: 'grok',
    kind: 'installer',
    client: 'grok',
    modes: ALL_MODES,
    configPath: '~/.grok/config.toml',
    installCommand: ['mcp-automem', 'grok'],
    expectedToolNames: RAW_AUTOMEM_TOOLS.map((name) => `memory__${name}`).sort(),
    realHostSmoke: 'config-and-mcp-contract',
  },
  {
    host: 'grok-bot',
    kind: 'package',
    client: null,
    // What the Cursor/Grok Bot catalog offers: local `automem`, remote `automem-remote`.
    // Remote OAuth was verified on 2026-12-30; header auth on Grok Bot is not.
    modes: ALL_MODES,
    configPath: 'plugins/automem/.cursor-plugin/plugin.json',
    // This surface is installed through a catalog UI, not the `grok` command. The one
    // route run so far (2026-12-30) installs the remote plugin in Cursor, while `configPath`
    // above is the local plugin's manifest. Adding a plugin inside Grok Bot is not checked.
    installCommand: ['Cursor', 'Customize', 'AutoMem (remote)'],
    // Server-local names; Grok Bot owns the provider-facing connector aliases.
    expectedToolNames: [...PLUGIN_ENABLED_TOOLS].sort(),
    realHostSmoke: 'config-and-mcp-contract',
  },
  {
    host: 'openclaw',
    kind: 'installer',
    client: 'openclaw',
    modes: ['local'],
    configPath: '~/.openclaw/openclaw.json',
    installCommand: ['mcp-automem', 'openclaw'],
    expectedToolNames: [...OPENCLAW_AUTOMEM_TOOLS].sort(),
    realHostSmoke: 'required-when-installed',
  },
  {
    host: 'chatgpt-web',
    kind: 'catalog-only',
    client: null,
    // ChatGPT has no field for a request header.
    modes: ['remote-oauth'],
    configPath: 'ChatGPT settings',
    installCommand: ['ChatGPT', 'custom MCP server'],
    // Server-local names; what ChatGPT shows its model is not pinned here.
    expectedToolNames: [...RAW_AUTOMEM_TOOLS].sort(),
    realHostSmoke: 'config-and-mcp-contract',
  },
  {
    host: 'claude-ai',
    kind: 'catalog-only',
    client: null,
    modes: ['remote-oauth', 'remote-header'],
    configPath: 'claude.ai connector settings',
    installCommand: ['claude.ai', 'custom connector'],
    // Server-local names; what Claude shows its model is not pinned here.
    expectedToolNames: [...RAW_AUTOMEM_TOOLS].sort(),
    realHostSmoke: 'config-and-mcp-contract',
  },
];
