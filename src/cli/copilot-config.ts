import path from 'node:path';
import { describeInvalidApiUrl } from '../endpoint-classifier.js';
import { checkRemoteConnection, type Connection } from './connection.js';
import { readCursorDocument as readJsonDocument } from './cursor-config.js';
import {
  findDoubledAutoMemServers,
  hasInstallerShape,
  isAutoMemServerEntry,
  isRecord,
  readSavedApi,
  resolveLocalApi,
  sameMcpUrl,
  type SavedApi,
  writeFileWithBackup,
} from './host-toolkit.js';
import { assertApiKnown, findKeptRemote, type KeptRemote } from './kept-remote.js';
import {
  hasOwnedFiles,
  readOwnedEntry,
  removeOwnedFiles,
  unusableRecordAdvice,
  writeRemoteEntry,
} from './ownership.js';
import { automemNpxArgs } from './templates.js';

// The AutoMem server in `<copilotHome>/mcp-config.json`, the file of Copilot CLI. VS Code
// is said to read it too, which is not verified. Copilot CLI does not expand variables in this file, so a key or token
// stands in it as it is, and the file and its backups are owner-only.

type Servers = Record<string, unknown>;
interface WriteOptions {
  dryRun?: boolean;
  quiet?: boolean;
}

/** Fixed: the memory rules and the store tracker name the tools `automem-*`. */
const SERVER_NAME = 'automem';
/** The name in older setup guides. An AutoMem entry under it gives way to the one above. */
const OLD_SERVER_NAME = 'memory';

export const copilotMcpConfigPath = (copilotHome: string): string =>
  path.join(copilotHome, 'mcp-config.json');

function readConfig(copilotHome: string) {
  const document = readJsonDocument(copilotMcpConfigPath(copilotHome), 'mcpServers');
  return { document, servers: (document.mcpServers ?? {}) as Servers };
}

export const readCopilotServers = (copilotHome: string): Servers => readConfig(copilotHome).servers;

function writeServers(
  copilotHome: string,
  document: Record<string, unknown>,
  servers: Servers,
  options: WriteOptions
): void {
  const content = `${JSON.stringify({ ...document, mcpServers: servers }, null, 2)}\n`;
  writeFileWithBackup(copilotMcpConfigPath(copilotHome), content, { ...options, secret: true });
}

/**
 * What the local servers hold that setup replaces, the one under our name first. Setup stops
 * for one that the user wrote, so its values never count.
 */
function readSavedCopilotApis(copilotHome: string): SavedApi[] {
  const { servers } = readConfig(copilotHome);
  const others = Object.keys(servers).filter(
    (name) =>
      name !== SERVER_NAME && (name === OLD_SERVER_NAME || isInstallersLocalEntry(servers[name]))
  );
  return [SERVER_NAME, ...others]
    .map((name) => servers[name])
    .filter((entry) => isAutoMemServerEntry(entry))
    .map(readSavedApi);
}

/** The local connection for this run. A key goes along only with the URL it belongs to. */
export function localCopilotConnection(copilotHome: string, endpoint?: string): Connection {
  const api = resolveLocalApi({
    endpoint,
    configPath: copilotMcpConfigPath(copilotHome),
    saved: readSavedCopilotApis(copilotHome),
  });
  assertApiKnown(readOwnedEntry(copilotHome), api.known);
  const apiUrl = api.endpoint;
  const problem = describeInvalidApiUrl(apiUrl);
  if (problem) throw new Error(problem);
  return { transport: 'stdio', apiUrl, apiKey: api.apiKey };
}

/**
 * The remote entry that a run without a server leaves as it is: the installer's own, or
 * one of the user under a name that AutoMem goes by here.
 */
export function findKeptCopilotRemote(
  copilotHome: string,
  switchCommand: string
): KeptRemote | undefined {
  const { servers } = readConfig(copilotHome);
  return findKeptRemote(servers, {
    host: 'copilot',
    configPath: copilotMcpConfigPath(copilotHome),
    name: Object.hasOwn(servers, SERVER_NAME) ? SERVER_NAME : OLD_SERVER_NAME,
    owned: readOwnedEntry(copilotHome),
    switchCommand,
  });
}

/** Exactly what serverEntry writes for a local server, with whatever tools are switched on. */
const isInstallersLocalEntry = (entry: unknown): boolean =>
  isRecord(entry) &&
  isRecord(entry.env) &&
  hasInstallerShape(entry, {
    ...serverEntry({
      transport: 'stdio',
      apiUrl: 'url',
      apiKey: entry.env.AUTOMEM_API_KEY ? 'key' : '',
    }),
    tools: entry.tools,
  });

/**
 * Register AutoMem, replacing its own entry of any kind. Throws before it writes, in a
 * dry run too, when the file cannot be read, the name belongs to another server, or a
 * second AutoMem server would stay. Returns what the user should know.
 */
export function upsertCopilotServer(
  copilotHome: string,
  connection: Connection,
  options: WriteOptions
): string[] {
  const configPath = copilotMcpConfigPath(copilotHome);
  const remote = connection.transport === 'remote' ? checkRemoteConnection(connection) : undefined;
  const { document, servers } = readConfig(copilotHome);
  const owned = readOwnedEntry(copilotHome);
  // A hand-written entry for the same bridge counts too, under one of our two names.
  const isOurs = (name: string): boolean => {
    const entry = servers[name];
    return (
      isAutoMemServerEntry(entry, { name, owned }) ||
      (remote !== undefined && isRecord(entry) && sameMcpUrl(entry.url, remote.mcpUrl))
    );
  };
  if (Object.hasOwn(servers, SERVER_NAME) && !isOurs(SERVER_NAME)) {
    throw new Error(
      `Refusing to overwrite unrelated server ${SERVER_NAME} in ${configPath}. ` +
        (unusableRecordAdvice(copilotHome, SERVER_NAME) ??
          'If it is your MCP bridge, pass its address with --mcp-url. Otherwise rename it and re-run.')
    );
  }
  const doubled = findDoubledAutoMemServers(servers, {
    configPath,
    name: SERVER_NAME,
    owned,
    mcpUrl: remote?.mcpUrl,
    isOwn: (name, entry) =>
      (name === OLD_SERVER_NAME && isOurs(name)) || isInstallersLocalEntry(entry),
  });

  const kept = Object.fromEntries(
    Object.entries(servers).filter(([name]) => !doubled.includes(name))
  );
  const replaced = servers[Object.hasOwn(servers, SERVER_NAME) ? SERVER_NAME : doubled[0]];
  // Someone who hid a tool, such as delete_memory, must not get it back from a re-run.
  const tools = isRecord(replaced) && Array.isArray(replaced.tools) ? replaced.tools : ['*'];
  const next = { ...kept, [SERVER_NAME]: { ...serverEntry(remote ?? connection), tools } };

  if (remote) {
    writeRemoteEntry(
      copilotHome,
      { server: SERVER_NAME, url: remote.mcpUrl },
      { ...options, writeConfig: (step) => writeServers(copilotHome, document, next, step) }
    );
  } else {
    writeServers(copilotHome, document, next, options);
    removeOwnedFiles(copilotHome, [], { dryRun: options.dryRun });
  }

  const did = options.dryRun ? 'Would remove' : 'Removed';
  const notes = doubled.map(
    (name) =>
      `${did} the AutoMem server "${name}" from ${configPath}: "${SERVER_NAME}" replaces it.`
  );
  const old = kept[OLD_SERVER_NAME];
  if (isRecord(old) && typeof old.url === 'string') {
    notes.push(
      `Left the remote MCP server "${OLD_SERVER_NAME}" in ${configPath} as it is. ` +
        'If it is AutoMem too, remove it, or every memory tool appears twice.'
    );
  }
  return notes;
}

function serverEntry(connection: Connection): Record<string, unknown> {
  if (connection.transport === 'stdio') {
    return {
      type: 'local',
      command: 'npx',
      args: automemNpxArgs(),
      // The blanks keep a key exported in the shell for another server out of this one.
      env: {
        AUTOMEM_API_URL: connection.apiUrl,
        AUTOMEM_API_KEY: connection.apiKey ?? '',
        AUTOMEM_API_TOKEN: '',
      },
    };
  }
  return {
    type: 'http',
    url: connection.mcpUrl,
    ...(connection.auth === 'header' ? { headers: { 'X-API-Key': connection.token } } : {}),
  };
}

/**
 * Remove the `automem` entry when it is AutoMem's, local or as recorded, the installer's own
 * local entry under any name, and the record. With `includeUnrecorded` also anything else
 * named `automem`, and a local AutoMem server under the older name. `left` holds the servers
 * that stay. `keptEntry` says that the entry of a bridge setup was changed since, and stays.
 */
export function removeCopilotServer(
  copilotHome: string,
  options: WriteOptions & { includeUnrecorded?: boolean }
): { removed: boolean; keptEntry: boolean; left: Servers } {
  const { includeUnrecorded, ...write } = options;
  const { document, servers } = readConfig(copilotHome);
  const owned = readOwnedEntry(copilotHome);
  const hadOwnedFiles = hasOwnedFiles(copilotHome);
  const goes = ([name, entry]: [string, unknown]): boolean => {
    const isOurs = isAutoMemServerEntry(entry, { name, owned });
    if (name === SERVER_NAME) return isOurs || Boolean(includeUnrecorded);
    if (isInstallersLocalEntry(entry)) return true;
    return name === OLD_SERVER_NAME && isOurs && Boolean(includeUnrecorded);
  };
  const kept = Object.entries(servers).filter((entry) => !goes(entry));
  const left = Object.fromEntries(kept);
  const removed = kept.length < Object.keys(servers).length;
  if (removed) writeServers(copilotHome, document, left, write);
  removeOwnedFiles(copilotHome, [], { dryRun: write.dryRun, unreadableRecord: true });
  return { removed, keptEntry: hadOwnedFiles && Object.hasOwn(left, SERVER_NAME), left };
}
