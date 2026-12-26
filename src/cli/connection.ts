import { describeInvalidApiKey, toBaseUrl } from '../endpoint-classifier.js';

// How a host reaches AutoMem, and the one rule that picks it. A host either
// starts the local MCP server over stdio, which holds the REST API URL and key,
// or connects to the MCP bridge, a separate service with its own URL.

export type RemoteAuth = 'oauth' | 'header';

export type Connection =
  | { transport: 'stdio'; apiUrl: string; apiKey?: string }
  | { transport: 'remote'; auth: 'oauth'; mcpUrl: string }
  | { transport: 'remote'; auth: 'header'; mcpUrl: string; token: string };

export type RemoteConnection = Extract<Connection, { transport: 'remote' }>;

export type ConnectionMode = 'local' | 'remote-oauth' | 'remote-header';

/** Which remote modes the installer can set up for a host. */
export interface RemoteCapability {
  oauth: boolean;
  header: boolean;
}

/** Returned by the host writers. */
export interface HostSetupResult {
  /** What the user must still do before memory works. */
  stepsToDo: string[];
  /** What the user should know, with nothing left to do for the setup. */
  notes?: string[];
}

export type PluginCommandResult = { code: number; stdout: string; stderr: string };
/**
 * Runs a host's own CLI, by default in an empty folder and with only the variables that
 * such a command needs. `env` is added to those.
 */
export type PluginCommandRunner = (
  command: string,
  args: string[],
  options?: { input?: string; timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv }
) => PluginCommandResult;

export function connectionMode(connection: Connection): ConnectionMode {
  if (connection.transport === 'stdio') return 'local';
  return connection.auth === 'oauth' ? 'remote-oauth' : 'remote-header';
}

const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/** Whether a normalized bridge address is on this computer. */
export const isLoopbackBridge = (mcpUrl: string): boolean =>
  LOOPBACK_HOSTS.includes(new URL(mcpUrl).hostname);

/**
 * The one form of an MCP bridge URL that is stored and compared: `<base>/mcp`.
 * Accepts the base alone and the older `/mcp/sse` address. The error never
 * repeats the input, which may hold a token.
 */
export function normalizeMcpUrl(input: string): string {
  let url: URL | undefined;
  try {
    url = new URL(input.trim());
  } catch {
    // Reported below. The parser's own error carries the input.
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new Error('The MCP bridge URL is not a valid https:// URL.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('The MCP bridge URL must not contain credentials, a query or a fragment.');
  }
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.includes(url.hostname)) {
    throw new Error('The MCP bridge URL must use https://, except on localhost.');
  }
  return `${toBaseUrl(toBaseUrl(url.href).replace(/\/mcp(\/sse)?$/i, ''))}/mcp`;
}

/**
 * A remote connection as a host writer may store it: the URL in the form of
 * normalizeMcpUrl and a token that fits in one header. Throws fixed text otherwise.
 */
export function checkRemoteConnection(connection: RemoteConnection): RemoteConnection {
  const mcpUrl = normalizeMcpUrl(connection.mcpUrl);
  if (connection.auth === 'oauth') return { ...connection, mcpUrl };
  const token = connection.token.trim();
  const problem = token
    ? describeInvalidApiKey(token, 'AUTOMEM_MCP_TOKEN')
    : 'AUTOMEM_MCP_TOKEN is empty.';
  if (problem) throw new Error(problem);
  return { ...connection, mcpUrl, token };
}

/** What answers at a bridge URL. `open` serves memory to anyone without a credential. */
export type BridgeStatus =
  'oauth' | 'header-only' | 'open' | 'rest-api' | 'not-a-bridge' | 'unreachable';

/** Where the bridge URL came from. Only a flag is a demand that can fail the run. */
export type BridgeSource = 'flag' | 'railway' | 'asked';

export interface ConnectionDecisionInput {
  target: 'local' | 'cloud' | 'existing';
  /** False for --yes, no TTY and CI. */
  interactive: boolean;
  /** Null when the installer has no remote setup for the host. */
  capability: RemoteCapability | null;
  flags: { transport?: 'stdio' | 'remote'; auth?: RemoteAuth; mcpUrl?: boolean };
  bridge?: { status: BridgeStatus; source: BridgeSource };
}

export type ConnectionReason =
  | 'mcp-url-required'
  | 'host-unsupported'
  | 'oauth-off'
  | 'bridge-open'
  | 'rest-url-given'
  | 'not-a-bridge'
  | 'bridge-unreachable'
  | 'remote-available';

export type ConnectionDecision =
  | { ok: true; mode: ConnectionMode; note?: ConnectionReason }
  | { ok: false; error: ConnectionReason };

const UNUSABLE_BRIDGE: Partial<Record<BridgeStatus, ConnectionReason>> = {
  open: 'bridge-open',
  'rest-api': 'rest-url-given',
  'not-a-bridge': 'not-a-bridge',
  unreachable: 'bridge-unreachable',
};

/**
 * Pick a host's connection. OAuth where the bridge and the host both support it,
 * otherwise local. Header mode only on request: the host holds the token either
 * way, and the local server offers more. An unattended run goes remote only when
 * a flag says so. A bridge that a flag names and that cannot be used as asked is an
 * error, never a silent local setup.
 */
export function decideConnectionMode(input: ConnectionDecisionInput): ConnectionDecision {
  const { flags, bridge, capability } = input;
  const local = (note?: ConnectionReason): ConnectionDecision => ({
    ok: true,
    mode: 'local',
    ...(note ? { note } : {}),
  });

  if (flags.transport === 'stdio') return local();
  const remoteAsked =
    flags.transport === 'remote' || flags.auth !== undefined || flags.mcpUrl === true;
  if (!remoteAsked) {
    if (input.target === 'local') return local();
    if (!input.interactive) {
      return local(
        bridge?.status === 'oauth' && capability?.oauth ? 'remote-available' : undefined
      );
    }
  }
  if (!bridge) return remoteAsked ? { ok: false, error: 'mcp-url-required' } : local();

  const problem = UNUSABLE_BRIDGE[bridge.status];
  if (problem) return bridge.source === 'flag' ? { ok: false, error: problem } : local(problem);

  const auth = flags.auth ?? 'oauth';
  if (!capability?.[auth]) return local('host-unsupported');
  if (auth === 'header') return { ok: true, mode: 'remote-header' };
  if (bridge.status === 'oauth') return { ok: true, mode: 'remote-oauth' };
  return bridge.source === 'flag' ? { ok: false, error: 'oauth-off' } : local('oauth-off');
}
