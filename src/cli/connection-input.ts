import { isIP } from 'node:net';
import { describeInvalidApiKey } from '../endpoint-classifier.js';
import { CLIENT_REMOTE_CAPABILITY, type AgentClient } from './clients.js';
import { normalizeMcpUrl, type ConnectionReason, type RemoteAuth } from './connection.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';

// What the user gives the installer to choose a connection, and the fixed text
// the installer answers with. No text here ever repeats a token or a URL that
// was refused.

export interface ConnectionFlags {
  transport?: 'stdio' | 'remote';
  auth?: RemoteAuth;
  /** Normalized. */
  mcpUrl?: string;
}

function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  const match = allowed.find((candidate) => candidate === value);
  if (!match) throw new Error(`Invalid value for ${flag}. Expected one of ${allowed.join(', ')}.`);
  return match;
}

// Host commands ignore an argument they do not know. That must not happen to a request
// for a remote connection or to a token.
const EQUALS_FLAG = /^(--(?:transport|auth|mcp-url|token|mcp-token))=(.*)$/s;

/**
 * The arguments with `--flag=value` split in two, for the connection flags only.
 * Refuses a token flag, without its value.
 */
export function expandConnectionArgs(argv: readonly string[]): string[] {
  const args = argv.flatMap((arg) => EQUALS_FLAG.exec(arg)?.slice(1) ?? [arg]);
  const tokenFlag = args.find((arg) => arg === '--token' || arg === '--mcp-token');
  if (tokenFlag) {
    throw new Error(
      `${tokenFlag} is not supported: other programs can read the command line. Set AUTOMEM_MCP_TOKEN instead.`
    );
  }
  return args;
}

/**
 * For a host command that writes a local connection only. Without this the flags would be
 * ignored, and the user would get a local server after asking for a bridge. The text
 * names the flag and never its value.
 */
export function refuseConnectionFlags(argv: readonly string[], host: AgentClient): void {
  const asked = argv
    .map((arg) => EQUALS_FLAG.exec(arg)?.[1] ?? arg)
    .find((arg) => /^--(?:transport|auth|mcp-url|token|mcp-token)$/.test(arg));
  if (!asked) return;
  throw new Error(
    CLIENT_REMOTE_CAPABILITY[host]
      ? `The ${host} command does not take ${asked}. A token for a bridge goes in AUTOMEM_MCP_TOKEN, never on the command line. ` +
          `To connect through an MCP bridge, run: ${AUTOMEM_NPX_COMMAND} install --clients ${host} --mcp-url YOUR_BRIDGE_URL`
      : `The ${host} command does not take ${asked}. The installer cannot connect it to an MCP bridge. ` +
          `To connect it to the AutoMem API, set AUTOMEM_API_KEY and run: ${AUTOMEM_NPX_COMMAND} ${host} --endpoint YOUR_API_URL`
  );
}

/** Check the three flags. Errors name the flag and never repeat a URL. */
export function parseConnectionFlags(raw: {
  transport?: string;
  auth?: string;
  mcpUrl?: string;
}): ConnectionFlags {
  const flags: ConnectionFlags = {};
  if (raw.transport !== undefined) {
    flags.transport = oneOf('--transport', raw.transport, ['stdio', 'remote'] as const);
  }
  if (raw.auth !== undefined) {
    flags.auth = oneOf('--auth', raw.auth, ['oauth', 'header'] as const);
  }
  if (raw.mcpUrl !== undefined) {
    try {
      flags.mcpUrl = normalizeMcpUrl(raw.mcpUrl);
    } catch (error) {
      throw new Error(`--mcp-url: ${(error as Error).message}`, { cause: error });
    }
  }
  if (flags.transport === 'stdio') {
    const extra = flags.auth ? '--auth' : flags.mcpUrl ? '--mcp-url' : undefined;
    if (extra) {
      throw new Error(
        `${extra} is for a remote connection and cannot be used with --transport stdio.`
      );
    }
  }
  return flags;
}

/** The flags, plus the bridge address of the environment. */
export interface ConnectionOptions extends ConnectionFlags {
  /** False when `mcpUrl` came from AUTOMEM_MCP_URL. Absent without an address. */
  mcpUrlFromFlag?: boolean;
}

/**
 * Whether the user asked for a remote connection. AUTOMEM_MCP_URL alone does not:
 * it only names the bridge that a flag or an answer then uses.
 */
export function asksForRemote(options: ConnectionOptions): boolean {
  return (
    options.transport === 'remote' ||
    options.auth !== undefined ||
    Boolean(options.mcpUrl && options.mcpUrlFromFlag)
  );
}

/** The checked flags, completed with AUTOMEM_MCP_URL. */
export function readConnectionOptions(
  raw: Parameters<typeof parseConnectionFlags>[0],
  env: NodeJS.ProcessEnv
): ConnectionOptions {
  const flags = parseConnectionFlags(raw);
  if (flags.mcpUrl) return { ...flags, mcpUrlFromFlag: true };
  const inherited = env.AUTOMEM_MCP_URL?.trim();
  if (!inherited || flags.transport === 'stdio') return flags;
  try {
    return { ...flags, mcpUrl: normalizeMcpUrl(inherited), mcpUrlFromFlag: false };
  } catch (error) {
    // Nobody asked for it in this run, so a bad value must not stop a local install.
    if (!asksForRemote(flags)) return flags;
    throw new Error(`AUTOMEM_MCP_URL: ${(error as Error).message}`, { cause: error });
  }
}

/** Whether AUTOMEM_MCP_URL names a bridge other than the one in use. An unusable value does. */
function namesAnotherBridge(env: NodeJS.ProcessEnv, mcpUrl: string | undefined): boolean {
  const named = env.AUTOMEM_MCP_URL?.trim();
  if (!named) return false;
  try {
    return normalizeMcpUrl(named) !== normalizeMcpUrl(mcpUrl ?? '');
  } catch {
    return true;
  }
}

/**
 * The token for a bridge in header mode. It comes from AUTOMEM_MCP_TOKEN or a
 * hidden prompt, never from a flag. The REST key belongs to another service, so
 * it is used here only when the user says so. `prompts` is absent in a
 * non-interactive run.
 *
 * AUTOMEM_MCP_URL and AUTOMEM_MCP_TOKEN belong together, as the API URL and key do. When
 * the variable names another bridge than `mcpUrl`, its token counts as not given.
 */
export async function resolveBridgeToken(params: {
  env: NodeJS.ProcessEnv;
  /** The bridge in use, which the token is sent to. Undefined while its address is not known. */
  mcpUrl: string | undefined;
  restKey?: string;
  prompts?: { confirmReuseRestKey(): Promise<boolean>; askToken(): Promise<string> };
}): Promise<string> {
  const { env, restKey, prompts } = params;
  const exported = env.AUTOMEM_MCP_TOKEN?.trim();
  const misplaced = Boolean(exported) && namesAnotherBridge(env, params.mcpUrl);
  let token = misplaced ? undefined : exported;
  if (!token && prompts) {
    token = restKey && (await prompts.confirmReuseRestKey()) ? restKey : await prompts.askToken();
    token = token.trim();
  }
  if (!token) {
    if (misplaced) {
      throw new Error(
        'The token in AUTOMEM_MCP_TOKEN belongs to another bridge address: AUTOMEM_MCP_URL does not name the MCP bridge of this run, so the token was not sent. Set both variables for the same bridge and run the installer again.'
      );
    }
    throw new Error(
      'Header mode needs the token of the MCP bridge. Set AUTOMEM_MCP_TOKEN and run the installer again. The REST API key is never sent to a bridge on its own.'
    );
  }
  const problem = describeInvalidApiKey(token, 'AUTOMEM_MCP_TOKEN');
  if (problem) throw new Error(problem);
  return token;
}

/** Why the run stops: a flag asked for a connection that this bridge cannot give. */
export function connectionErrorText(reason: ConnectionReason, host?: string): string {
  return reason === 'oauth-off'
    ? 'The MCP bridge does not offer OAuth sign-in. Either switch it on at the bridge: set MCP_OAUTH_SECRET there and give it a public URL. Or connect with a token: pass --auth header and set AUTOMEM_MCP_TOKEN.'
    : connectionReasonText(reason, host);
}

/** Why a host did not get the remote connection, and what to do about it. */
export function connectionReasonText(reason: ConnectionReason, host = 'This tool'): string {
  switch (reason) {
    case 'mcp-url-required':
      return 'A remote connection needs the address of the MCP bridge. Pass it with --mcp-url, or set AUTOMEM_MCP_URL.';
    case 'host-unsupported':
      return `${host} cannot be connected this way by the installer, so it uses a local connection.`;
    case 'oauth-off':
      return `The MCP bridge does not offer OAuth sign-in, so ${host} uses a local connection. To turn sign-in on, set MCP_OAUTH_SECRET on the bridge and give it a public URL. --auth header connects with a token instead.`;
    case 'bridge-open':
      return 'This MCP bridge serves memories to anyone, without a credential, so the installer does not connect to it. Upgrade the AutoMem server, then run the installer again.';
    case 'rest-url-given':
      return 'The MCP bridge URL is the address of the AutoMem API (the REST API). Pass that one with --endpoint, and the address of the bridge with --mcp-url.';
    case 'not-a-bridge':
      return 'No AutoMem MCP bridge answers at the MCP bridge URL. Check the address.';
    case 'bridge-unreachable':
      return 'The MCP bridge could not be reached. Check the address and that the service is running.';
    case 'remote-available':
      return 'This AutoMem server also has an MCP bridge. To connect through it, run the installer again with --mcp-url.';
  }
}

/** How the user signs a host in to the bridge. */
export function signInStep(
  host: AgentClient | 'copilot',
  modes: { claudeCodeMode?: string; cursorMode?: string } = {}
): string {
  switch (host) {
    case 'claude-code':
      return modes.claudeCodeMode === 'settings'
        ? 'claude mcp login memory'
        : 'claude mcp login plugin:automem-remote:memory';
    case 'codex':
      return 'codex mcp login memory';
    case 'cursor':
      // Cursor shows a local plugin by its folder name.
      return modes.cursorMode === 'files'
        ? 'open Settings → Tools & MCPs → memory'
        : 'open Customize → Automem → memory';
    case 'grok':
      // A session that is already open has the server of before.
      return 'start a new session, run /mcps, select memory, press i';
    case 'hermes':
      return 'hermes mcp login automem';
    case 'copilot':
      return '/mcp auth automem';
    case 'openclaw':
      return 'no sign-in is needed: it uses the AutoMem API';
  }
}

/** Names that only resolve on one computer or in one network. */
const PRIVATE_NAME = /^[^.]+$|\.(localhost|local|lan|internal|home\.arpa)$/;

/**
 * Opens the "add custom connector" form of claude.ai with the name and address filled in.
 * None for a bridge that claude.ai cannot reach. A bare IP address counts as one: with
 * https it is nearly always a private network.
 */
export function claudeConnectorLink(mcpUrl: string): string | undefined {
  const { protocol, hostname } = new URL(mcpUrl);
  const host = hostname.replace(/^\[|\]$|\.$/g, '');
  if (protocol !== 'https:' || isIP(host) || PRIVATE_NAME.test(host)) return undefined;
  const query = new URLSearchParams({
    modal: 'add-custom-connector',
    connectorName: 'AutoMem',
    connectorUrl: mcpUrl,
  });
  return `https://claude.ai/customize/connectors?${query}`;
}

/** For a bridge whose tools were seen to do less than those of the local MCP server. */
export const BRIDGE_GAP_NOTE =
  "This MCP bridge is older than this installer and lacks some memory features. Upgrading the AutoMem server's bridge adds them.";
