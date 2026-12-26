import { checkMcpBridge } from './bridge-check.js';
import { verifyBridgeRecall } from './bridge-verify.js';
import { CLIENT_REMOTE_CAPABILITY } from './clients.js';
import { decideConnectionMode, type RemoteConnection } from './connection.js';
import {
  asksForRemote,
  bridgeGapNote,
  connectionErrorText,
  readConnectionOptions,
  resolveBridgeToken,
  type ConnectionFlags,
} from './connection-input.js';

// The connection flags for a host that has a command of its own, such as
// `mcp-automem copilot`. The rules and checks are those of the guided installer.

/** Stands in for the token in a preview, which does not read it. */
export const PREVIEW_TOKEN = 'not-read-for-a-preview';

const HOST_LABELS = { copilot: 'Copilot', hermes: 'Hermes' } as const;

/**
 * Turn the flags into a checked connection to the MCP bridge. There is none in the
 * answer when no flag asks for a bridge. One that is asked for and cannot be had is an
 * error, never a local connection.
 *
 * Never prompts, and writes nothing. Throws text that is safe to print.
 */
export async function resolveStandaloneConnection(params: {
  host: keyof typeof HOST_LABELS;
  flags: ConnectionFlags;
  env: NodeJS.ProcessEnv;
  /** A preview: the token is neither read nor sent. */
  dryRun?: boolean;
}): Promise<{ connection?: RemoteConnection; notes: string[] }> {
  const { host, env } = params;
  const options = readConnectionOptions(params.flags, env);
  if (!asksForRemote(options)) return { notes: [] };

  const bridge = options.mcpUrl ? await checkMcpBridge(options.mcpUrl) : undefined;
  const decision = decideConnectionMode({
    target: 'existing',
    interactive: false,
    capability: CLIENT_REMOTE_CAPABILITY[host],
    flags: { transport: options.transport, auth: options.auth, mcpUrl: options.mcpUrlFromFlag },
    // The flags ask for this bridge, so one that cannot be used is an error.
    bridge: bridge && { status: bridge.status, source: 'flag' },
  });
  if (!decision.ok) throw new Error(connectionErrorText(decision.error, HOST_LABELS[host]));

  if (!bridge || decision.mode === 'local') {
    // Asked for with a flag, so a local server instead would be a silent change of plan.
    throw new Error(
      `The installer cannot connect ${HOST_LABELS[host]} to an MCP bridge this way. Nothing was changed.`
    );
  }

  const { mcpUrl } = bridge;
  if (decision.mode === 'remote-oauth') {
    return {
      connection: { transport: 'remote', auth: 'oauth', mcpUrl },
      notes: [bridgeGapNote('oauth')],
    };
  }
  const token = params.dryRun ? PREVIEW_TOKEN : await resolveBridgeToken({ env, mcpUrl });
  const connection: RemoteConnection = { transport: 'remote', auth: 'header', mcpUrl, token };
  if (params.dryRun) return { connection, notes: [] };
  const verified = await verifyBridgeRecall({ mcpUrl, token });
  if (!verified.ok) throw new Error(verified.message);
  return { connection, notes: verified.hasGap ? [bridgeGapNote('header')] : [] };
}
