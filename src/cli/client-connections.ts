import { checkMcpBridge } from './bridge-check.js';
import { CLIENT_LABELS, CLIENT_REMOTE_CAPABILITY, type AgentClient } from './clients.js';
import {
  decideConnectionMode,
  normalizeMcpUrl,
  type BridgeSource,
  type BridgeStatus,
  type ConnectionMode,
  type ConnectionReason,
  type RemoteConnection,
} from './connection.js';
import {
  asksForRemote,
  connectionErrorText,
  connectionReasonText,
  type ConnectionOptions,
} from './connection-input.js';
import type { HermesInstallMode } from './hermes.js';
import { InstallError } from './install-error.js';

// Which connection each tool of one installer run gets. decideConnectionMode holds
// the rule; this asks the bridge what it is, once, and turns the answers into
// connections and into notes for the user.

/** Whether a tool in this mode calls the AutoMem API itself, and so needs its URL and key. */
export function clientNeedsRest(
  client: AgentClient,
  mode: ConnectionMode,
  hermesMode: HermesInstallMode
): boolean {
  return mode === 'local' || (client === 'hermes' && hermesMode !== 'mcp');
}

export interface ClientConnectionParams {
  options: ConnectionOptions & {
    target: 'local' | 'cloud' | 'existing';
    clients: readonly AgentClient[];
    hermesMode: HermesInstallMode;
    noAgentInstall?: boolean;
  };
  /** False for --yes, no TTY and CI. */
  interactive: boolean;
  /** `url` is normalized. */
  bridge?: { url: string; source: BridgeSource };
  /** Called at most once, and only when a tool lands in header mode. */
  token: (mcpUrl: string) => Promise<string>;
  checkBridge?: (
    mcpUrl: string,
    limits: { deadlineAt?: number }
  ) => Promise<{ status: BridgeStatus }>;
  wait?: (ms: number) => Promise<void>;
  /** Milliseconds, like Date.now. */
  now?: () => number;
  /** Connects these tools to the bridge of a new deployment in a later run. */
  laterCommand?: string;
}

export interface ClientConnections {
  /** The tools that connect to the bridge. Any other tool gets a local connection. */
  remote: Map<AgentClient, RemoteConnection>;
  notes: string[];
  /** Whether anything in this run needs the URL and key of the AutoMem API. */
  needsRest: boolean;
}

/** A new deployment starts its services one after another. The wait includes the checks. */
const RAILWAY_RETRY_MS = 5000;
const RAILWAY_WAIT_MS = 60_000;
/**
 * What only a service that is up can answer. Before that, Railway's edge answers for
 * it: 404 for a domain with no running deployment, and 502 while one starts.
 */
const FINAL_STATUSES: readonly BridgeStatus[] = ['oauth', 'header-only', 'open', 'rest-api'];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The tools for which the bridge is a choice. The Hermes provider only knows the API. */
export function bridgeCandidates(options: ClientConnectionParams['options']): AgentClient[] {
  if (options.noAgentInstall || options.transport === 'stdio') return [];
  return options.clients.filter(
    (client) =>
      CLIENT_REMOTE_CAPABILITY[client] !== null &&
      !(client === 'hermes' && options.hermesMode === 'provider')
  );
}

/** Whether this run sets up a new server at a hosting provider, as far as is known. */
export function deploysToCloud(options: {
  target?: string;
  endpoint?: string;
  cloudProvider?: string;
}): boolean {
  return options.target === 'cloud' && !options.endpoint && options.cloudProvider !== 'other';
}

/**
 * Stop a request for a remote connection that cannot be met, while nothing has been
 * deployed, started or written. Only what the options alone tell is checked here. Tools
 * or a provider that are not chosen yet are left for the next call.
 */
export function assertRemoteRequest(
  options: Omit<ClientConnectionParams['options'], 'clients'> & {
    clients?: readonly AgentClient[];
    endpoint?: string;
    cloudProvider?: string;
  },
  interactive: boolean
): void {
  if (!asksForRemote(options)) return;
  if (options.noAgentInstall) {
    throw new InstallError(
      '--no-agent-install connects no AI tool, so a remote connection cannot be set up.',
      `${NOTHING_CHANGED}\nLeave out --no-agent-install, or leave out --transport, --auth and --mcp-url.`
    );
  }
  const { clients } = options;
  const candidates = clients && bridgeCandidates({ ...options, clients });
  if (!interactive && candidates?.length === 0) throw noRemoteTool(clients!);

  const deploys = deploysToCloud(options) && options.cloudProvider !== undefined;
  if (
    deploys &&
    options.cloudProvider === 'railway' &&
    options.auth === 'header' &&
    !options.mcpUrlFromFlag
  ) {
    throw new InstallError(
      '--auth header cannot be used while Railway sets up a new server.',
      `${NOTHING_CHANGED}\nThe token of the new MCP bridge does not exist yet. Deploy first, without --auth header. ` +
        'Then set AUTOMEM_MCP_TOKEN to the API token of that server and run the installer again with --target existing, --auth header and --mcp-url.'
    );
  }
  // A tool that calls the API itself does use the new server.
  const usesApi = (client: AgentClient) =>
    !candidates?.includes(client) || clientNeedsRest(client, 'remote-oauth', options.hermesMode);
  if (deploys && options.mcpUrlFromFlag && clients?.length && !clients.some(usesApi)) {
    throw new InstallError(
      '--mcp-url names a server that exists, so no AI tool would use the new one.',
      `${NOTHING_CHANGED}\nTo connect to that bridge, use --target existing. To set up a new server, leave out --mcp-url.`
    );
  }
  if (!interactive && options.target === 'local' && !options.mcpUrl) {
    throw unusableBridge('mcp-url-required', NOTHING_CHANGED);
  }
}

export interface BridgeChoice {
  /** The options, updated so that a re-run command repeats the answer. */
  options: ConnectionOptions;
  bridge?: { url: string; source: BridgeSource };
}

/**
 * Which bridge this run may use. A flag wins, then the address that Railway gave for
 * the new deployment, then AUTOMEM_MCP_URL for a run that asks for remote. Without either, only an interactive run asks: it confirms a known
 * address, or takes one from the user. An unattended run never reads the hint.
 */
export async function chooseBridge(params: {
  options: ClientConnectionParams['options'];
  interactive: boolean;
  /** Read back from a new deployment, normalized. */
  provisioned?: string;
  /** The address that the AutoMem API names, if any. */
  readHint: () => Promise<string | undefined>;
  confirm: (mcpUrl: string) => Promise<boolean>;
  /** Blank for a local connection. */
  askUrl: () => Promise<string>;
}): Promise<BridgeChoice> {
  const { options, provisioned } = params;
  const remoteAsked = asksForRemote(options);
  if (bridgeCandidates(options).length === 0) return { options };
  const flagged = options.mcpUrl && remoteAsked;
  // The variable can still name an older server than the one just deployed.
  if (provisioned && !(flagged && options.mcpUrlFromFlag)) {
    return { options, bridge: { url: provisioned, source: 'railway' } };
  }
  if (flagged) return { options, bridge: { url: options.mcpUrl!, source: 'flag' } };
  if (!params.interactive || (!remoteAsked && options.target === 'local')) return { options };

  const known = options.mcpUrl ?? (await params.readHint());
  const answer = known ? (await params.confirm(known)) && known : (await params.askUrl()).trim();
  if (!answer) {
    const local = { transport: 'stdio', auth: undefined, mcpUrl: undefined } as const;
    return { options: { ...local, mcpUrlFromFlag: undefined } };
  }
  const url = normalizeMcpUrl(answer);
  return { options: { mcpUrl: url, mcpUrlFromFlag: true }, bridge: { url, source: 'asked' } };
}

export async function resolveClientConnections(
  params: ClientConnectionParams
): Promise<ClientConnections> {
  const { options, interactive, bridge } = params;
  const clients = options.noAgentInstall ? [] : options.clients;
  const candidates = bridgeCandidates(options);
  const remoteAsked = asksForRemote(options);
  const remote: ClientConnections['remote'] = new Map();
  const notes = new Set<string>();
  let firstReason: ConnectionReason | undefined;
  /** The bridge of a new deployment did not start. Its address is not the user's to check. */
  let late = false;

  if (options.transport !== 'stdio' && (remoteAsked || (interactive && bridge))) {
    for (const client of clients) {
      if (candidates.includes(client)) continue;
      notes.add(
        client === 'hermes'
          ? 'Hermes uses the AutoMem API: its memory provider does not connect through an MCP bridge.'
          : connectionReasonText('host-unsupported', CLIENT_LABELS[client])
      );
    }
  }

  if (candidates.length > 0 && !remoteAsked && !interactive) {
    // An unattended run goes remote only by a flag, so there is nothing to check.
    if (bridge?.source === 'railway') {
      notes.add(`${connectionReasonText('remote-available')} Its address is ${bridge.url}`);
    }
  } else if (candidates.length > 0) {
    const status = bridge && (await bridgeStatus(bridge, params));
    late = bridge?.source === 'railway' && !FINAL_STATUSES.includes(status!);
    const modes = candidates.map((client) => {
      const decision = decideConnectionMode({
        target: options.target,
        interactive,
        capability: CLIENT_REMOTE_CAPABILITY[client],
        flags: { transport: options.transport, auth: options.auth, mcpUrl: options.mcpUrlFromFlag },
        bridge: bridge && status && { status, source: bridge.source },
      });
      if (!decision.ok) throw unusableBridge(decision.error);
      if (decision.note) {
        notes.add(
          late ? lateNote(bridge!.url, params.laterCommand) : fallbackNote(decision.note, client)
        );
      }
      firstReason ??= decision.note;
      return [client, decision.mode] as const;
    });
    const needsToken = modes.some(([, mode]) => mode === 'remote-header');
    const token = bridge && needsToken ? await params.token(bridge.url) : '';
    for (const [client, mode] of modes) {
      if (!bridge || mode === 'local') continue;
      remote.set(
        client,
        mode === 'remote-header'
          ? { transport: 'remote', auth: 'header', mcpUrl: bridge.url, token }
          : { transport: 'remote', auth: 'oauth', mcpUrl: bridge.url }
      );
    }
  }

  if (remoteAsked && !interactive && remote.size === 0) {
    // Every tool would get a local server, with the API key, and the run would exit with 0.
    if (late) throw lateBridge(bridge!.url);
    if (firstReason && firstReason !== 'host-unsupported') throw unusableBridge(firstReason);
    throw noRemoteTool(clients);
  }

  const needsRest =
    clients.length === 0 ||
    clients.some((client) =>
      clientNeedsRest(client, remote.has(client) ? 'remote-oauth' : 'local', options.hermesMode)
    );
  return { remote, notes: [...notes], needsRest };
}

async function bridgeStatus(
  bridge: { url: string; source: BridgeSource },
  params: ClientConnectionParams
): Promise<BridgeStatus> {
  const check = params.checkBridge ?? checkMcpBridge;
  if (bridge.source !== 'railway') return (await check(bridge.url, {})).status;
  const { wait = pause, now = Date.now } = params;
  const deadlineAt = now() + RAILWAY_WAIT_MS;
  for (;;) {
    const { status } = await check(bridge.url, { deadlineAt });
    if (FINAL_STATUSES.includes(status) || now() + RAILWAY_RETRY_MS >= deadlineAt) return status;
    await wait(RAILWAY_RETRY_MS);
  }
}

const NOTHING_CHANGED = 'Nothing was set up, and no AI tool was changed.';

function noRemoteTool(clients: readonly AgentClient[]): InstallError {
  const names = clients.map((client) => CLIENT_LABELS[client]).join(', ');
  return new InstallError(
    'No selected AI tool can connect to an MCP bridge.',
    `No AI tool was changed.\n${names ? `${names}: the installer connects this only to the AutoMem API. ` : ''}` +
      'For a local connection, leave out --transport, --auth and --mcp-url.'
  );
}

function unusableBridge(reason: ConnectionReason, state = 'No AI tool was changed.'): InstallError {
  return new InstallError(
    reason === 'mcp-url-required'
      ? 'The address of the MCP bridge is missing.'
      : 'That MCP bridge cannot be used.',
    `${state}\n${connectionErrorText(reason)}`
  );
}

const BRIDGE_LATE = 'The MCP bridge of the new server did not start in time.';

/** The caller adds the command that connects to the new server. */
const lateBridge = (mcpUrl: string) =>
  new InstallError(
    BRIDGE_LATE,
    `No AI tool was changed.\n${mcpUrl} does not answer yet. Wait until every service runs in Railway.`
  );

const lateNote = (mcpUrl: string, command?: string) =>
  `${BRIDGE_LATE} This run sets up a local connection instead. To connect through ${mcpUrl} later, wait until every service runs in Railway, then ` +
  (command ? `run: ${command}` : 'run the installer again with --mcp-url.');

function fallbackNote(reason: ConnectionReason, client: AgentClient): string {
  const text = connectionReasonText(reason, CLIENT_LABELS[client]);
  // These two name the tool. The others are about the bridge, so one note is enough.
  return reason === 'host-unsupported' || reason === 'oauth-off'
    ? text
    : `${text} This run sets up a local connection instead.`;
}
