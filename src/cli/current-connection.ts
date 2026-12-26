import path from 'node:path';
import { CLAUDE_CODE_PLUGIN_REF, claudeFolder, claudePluginEnabled } from './claude-plugin.js';
import { CLAUDE_CODE_REMOTE_PLUGIN_REF, readUserServers } from './claude-remote.js';
import type { AgentClient } from './clients.js';
import { readCodexServers } from './codex-config.js';
import { readCursorDocument } from './cursor-config.js';
import { readCursorPluginConnection } from './cursor-plugin.js';
import { readGrokServers, resolveGrokPaths } from './grok-config.js';
import { readHermesServers, resolveHermesPaths } from './hermes-config.js';
import { isAutoMemServerEntry, isForMcpBridge } from './host-toolkit.js';
import { readOwnedEntry } from './ownership.js';

// How a tool reaches AutoMem before this run, so that the plan can say what it replaces.
// Everything here only reads, and a file that cannot be read counts as no connection: the
// writer of that tool reports it.

export interface CurrentConnection {
  /** A local MCP server with the AutoMem API. */
  local: boolean;
  /** The MCP bridge that the installer connected. */
  bridge: boolean;
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function readCurrentConnection(
  client: AgentClient,
  environment: { homeDir: string; clientRoots: Record<AgentClient, string> }
): CurrentConnection {
  const { homeDir, clientRoots } = environment;
  const root = clientRoots[client];
  const fromServers = (hostHome: string, read: () => Record<string, unknown>) => {
    const owned = attempt(() => readOwnedEntry(hostHome));
    const entries = Object.values(attempt(read) ?? {});
    return {
      local: entries.some((entry) => isAutoMemServerEntry(entry)),
      bridge: entries.some((entry) => isForMcpBridge(entry, owned?.url)),
    };
  };
  switch (client) {
    case 'codex':
      return fromServers(root, () => readCodexServers(path.join(root, 'config.toml')));
    case 'grok': {
      const { configPath } = resolveGrokPaths({ dir: root });
      return fromServers(path.dirname(configPath), () => readGrokServers(configPath));
    }
    case 'hermes': {
      const { configPath } = resolveHermesPaths({ dir: root });
      return fromServers(path.dirname(configPath), () => readHermesServers(configPath));
    }
    case 'cursor': {
      const file = path.join(homeDir, '.cursor', 'mcp.json');
      const files = fromServers(
        path.dirname(file),
        () => (readCursorDocument(file, 'mcpServers').mcpServers ?? {}) as Record<string, unknown>
      );
      const plugin = attempt(() => readCursorPluginConnection(homeDir));
      return {
        local: files.local || plugin === 'local',
        bridge: files.bridge || plugin === 'bridge',
      };
    }
    case 'claude-code': {
      const folder = claudeFolder(homeDir);
      const user = fromServers(folder, () => readUserServers(homeDir));
      return {
        local: user.local || claudePluginEnabled(folder, CLAUDE_CODE_PLUGIN_REF),
        bridge: user.bridge || claudePluginEnabled(folder, CLAUDE_CODE_REMOTE_PLUGIN_REF),
      };
    }
    case 'openclaw':
      // Local in every mode.
      return { local: false, bridge: false };
  }
}
