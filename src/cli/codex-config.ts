import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse as parseToml } from 'smol-toml';
import { readAutoMemConnectionFile } from '../env.js';
import {
  isAutoMemServerEntry,
  isRecord,
  readSavedApi,
  resolveLocalApi,
  type SavedApi,
} from './host-toolkit.js';
import { checkRemoteConnection, type RemoteConnection } from './connection.js';
import {
  codexHeadersHelper,
  GROK_MCP_SERVER_NAME,
  hasForeignMemoryServer,
  isOwnTomlServer,
  isTomlServerOff,
  readRemovedTomlServers,
  removeGrokMemoryServer,
  upsertGrokMemoryServer,
  type RemoteTomlServerEntry,
} from './grok-config.js';
import { assertApiKnown } from './kept-remote.js';
import { hasOwnedFiles, readOwnedEntry, removeOwnedFiles, writeRemoteEntry } from './ownership.js';
import { automemNpxArgs } from './templates.js';
import { InstallError } from './install-error.js';

const CONNECTION_OWNER = 'mcp-automem:codex';
/** Header mode: exactly the headers to send, because Codex sends every key in it. */
const HEADERS_FILE = 'mcp-headers.json';

export interface CodexPaths {
  home: string;
  configPath: string;
  connectionPath: string;
  headersPath: string;
}

export function resolveCodexPaths(
  options: {
    dir?: string;
    homeDir?: string;
    env?: NodeJS.ProcessEnv;
  } = {}
): CodexPaths {
  const home = path.resolve(
    options.dir ??
      ((options.env ?? process.env).CODEX_HOME ||
        path.join(options.homeDir ?? os.homedir(), '.codex'))
  );
  return {
    home,
    configPath: path.join(home, 'config.toml'),
    connectionPath: path.join(home, 'automem', 'connection.json'),
    headersPath: path.join(home, 'automem', HEADERS_FILE),
  };
}

export function readCodexServers(configPath: string): Record<string, unknown> {
  if (!fs.existsSync(configPath)) return {};
  try {
    const config = parseToml(fs.readFileSync(configPath, 'utf8'));
    if (config.mcp_servers !== undefined && !isRecord(config.mcp_servers)) {
      throw new Error('mcp_servers must be a table');
    }
    return isRecord(config.mcp_servers) ? config.mcp_servers : {};
  } catch {
    // Do not echo parser text, which may include a credential from the file.
    throw new InstallError(
      `Failed to parse Codex MCP configuration at ${configPath}. Fix the TOML and re-run.`
    );
  }
}

function readCodexCredentials(entry: unknown): SavedApi {
  if (!isAutoMemServerEntry(entry) || !isRecord(entry) || !isRecord(entry.env)) return {};
  const env = entry.env;
  const off = isTomlServerOff(entry);
  if (typeof env.AUTOMEM_CONNECTION_FILE === 'string' && env.AUTOMEM_CONNECTION_FILE) {
    // A deleted private file cannot supply an old key. Allow a fresh installer
    // run to recreate it from newly supplied connection details.
    if (!fs.existsSync(env.AUTOMEM_CONNECTION_FILE)) return {};
    return {
      ...readAutoMemConnectionFile({ AUTOMEM_CONNECTION_FILE: env.AUTOMEM_CONNECTION_FILE }),
      off,
    };
  }
  return { ...readSavedApi(entry), off };
}

function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function assertPrivateDestination(file: string): void {
  const dir = path.dirname(file);
  const directory = lstat(dir);
  if (directory && (directory.isSymbolicLink() || !directory.isDirectory())) {
    throw new InstallError(`Refusing to use ${dir}: it is a symlink or is not a directory.`);
  }
  const current = lstat(file);
  if (current?.isSymbolicLink()) throw new InstallError(`Refusing to replace the symlink ${file}.`);
  if (current && !current.isFile())
    throw new InstallError(`Refusing to replace ${file}: it is not a file.`);
  if (current) {
    try {
      const connection: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (isRecord(connection) && connection.owner === CONNECTION_OWNER) return;
    } catch {
      // Do not overwrite a file whose ownership cannot be established.
    }
    throw new InstallError(
      `Refusing to replace ${file}: it is not an AutoMem-managed Codex connection.`
    );
  }
}

/** Replace a private file atomically; never leave a credential-bearing backup. */
function writePrivateConnection(file: string, content: string): void {
  assertPrivateDestination(file);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) {
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
    return;
  }
  const temporary = path.join(dir, `.connection-${randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
      if (process.platform !== 'win32') fs.fchmodSync(fd, 0o600);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** The entry for the local server. Its URL and key are in the private file. */
function localEntry(paths: CodexPaths) {
  return {
    command: 'npx',
    args: automemNpxArgs(),
    enabled: true,
    // The server loads .env from its working directory. Keep it out of the
    // user's project so that dotenv cannot copy the project API key into the
    // MCP process environment or override the selected connection.
    cwd: path.dirname(paths.connectionPath),
    env: {
      AUTOMEM_CONNECTION_FILE: paths.connectionPath,
      AUTOMEM_API_URL: '',
      AUTOMEM_ENDPOINT: '',
      AUTOMEM_API_KEY: '',
      AUTOMEM_API_TOKEN: '',
      CLAUDE_PLUGIN_OPTION_API_URL: '',
      CLAUDE_PLUGIN_OPTION_api_url: '',
      CLAUDE_PLUGIN_OPTION_API_KEY: '',
      CLAUDE_PLUGIN_OPTION_api_key: '',
      CLAUDE_PLUGIN_OPTION_API_TOKEN: '',
      CLAUDE_PLUGIN_OPTION_api_token: '',
    },
  };
}

export function configureCodexMemory(options: {
  paths: CodexPaths;
  endpoint?: string;
  apiKey?: string;
  /** See CommonOptions. */
  keepRemote?: boolean;
  dryRun?: boolean;
  quiet?: boolean;
}): void {
  const { paths } = options;
  // Validate the destination before reading a prior connection file: never follow
  // a symlink at the installer-owned path, even during a preview.
  assertPrivateDestination(paths.connectionPath);
  const settings = {
    quiet: options.quiet,
    host: 'Codex' as const,
    preserveFormatting: true,
    localShapes: [localEntry(paths)],
    owned: readOwnedEntry(paths.home),
  };
  const { endpoint, apiKey, known } = resolveLocalApi({
    endpoint: options.endpoint,
    apiKey: options.apiKey,
    configPath: paths.configPath,
    saved: [
      readCodexServers(paths.configPath).memory,
      ...readRemovedTomlServers(paths.configPath, settings),
    ].map(readCodexCredentials),
  });
  if (options.keepRemote) assertApiKnown(settings.owned, known);
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new InstallError('The Codex AutoMem endpoint must be an HTTP or HTTPS URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol))
    throw new InstallError('The Codex AutoMem endpoint must be an HTTP or HTTPS URL.');
  const entry = localEntry(paths);
  // Detect collisions, malformed TOML and unspliceable layouts before touching
  // the private connection or project rules.
  upsertGrokMemoryServer(paths.configPath, entry, { ...settings, dryRun: true });
  if (options.dryRun) return;

  const previous = fs.existsSync(paths.connectionPath)
    ? fs.readFileSync(paths.connectionPath, 'utf8')
    : undefined;
  const content = `${JSON.stringify({ owner: CONNECTION_OWNER, endpoint, apiKey: apiKey ?? '' })}\n`;
  writePrivateConnection(paths.connectionPath, content);
  try {
    upsertGrokMemoryServer(paths.configPath, entry, settings);
  } catch (error) {
    // A failed config write must not silently repoint a previously working entry.
    if (previous === undefined) fs.rmSync(paths.connectionPath, { force: true });
    else writePrivateConnection(paths.connectionPath, previous);
    throw error;
  }
  // The entry is local now: nothing of an earlier remote one stays.
  removeOwnedFiles(paths.home, [HEADERS_FILE], { unreadableRecord: true });
}

/**
 * Connect Codex to the MCP bridge. `tokenFrom` says where header mode finds the
 * token: a private file that a helper command prints, or an exported variable.
 */
export function configureCodexRemote(options: {
  paths: CodexPaths;
  connection: RemoteConnection;
  tokenFrom: 'file' | 'environment';
  dryRun?: boolean;
  quiet?: boolean;
}): void {
  const { paths } = options;
  const connection = checkRemoteConnection(options.connection);
  // Reports a malformed file without repeating any of it.
  readCodexServers(paths.configPath);
  const owned = readOwnedEntry(paths.home);
  const entry: RemoteTomlServerEntry = { url: connection.mcpUrl, enabled: true };
  const privateFiles: Record<string, string> = {};
  if (connection.auth === 'header' && options.tokenFrom === 'file') {
    entry.http_headers_helper = codexHeadersHelper(paths.headersPath);
    privateFiles[HEADERS_FILE] = JSON.stringify({ 'X-API-Key': connection.token });
  } else if (connection.auth === 'header') {
    entry.bearer_token_env_var = 'AUTOMEM_MCP_TOKEN';
  }
  writeRemoteEntry(
    paths.home,
    { server: GROK_MCP_SERVER_NAME, url: connection.mcpUrl },
    {
      privateFiles,
      stalePrivateFiles: HEADERS_FILE in privateFiles ? [] : [HEADERS_FILE],
      dryRun: options.dryRun,
      quiet: options.quiet,
      writeConfig: (step) => {
        upsertGrokMemoryServer(paths.configPath, entry, {
          ...step,
          owned,
          host: 'Codex',
          preserveFormatting: true,
          localShapes: [localEntry(paths)],
        });
      },
    }
  );
  // The bridge entry has no use for the REST key of an earlier local one.
  removePrivateConnection(options);
}

/**
 * Remove our entry and every private file of ours. The files go even when the entry under
 * our name is someone else's: nothing uses them then, and they can hold a key or a token.
 * Returns whether that entry stays.
 */
export function removeCodexMemory(options: {
  paths: CodexPaths;
  dryRun?: boolean;
  quiet?: boolean;
}): { keptEntry: boolean } {
  const { paths } = options;
  // Reports a malformed file without repeating any of it.
  readCodexServers(paths.configPath);
  const owned = readOwnedEntry(paths.home);
  const keptEntry = hasForeignMemoryServer(paths.configPath, { owned, host: 'Codex' });
  removeGrokMemoryServer(paths.configPath, {
    dryRun: options.dryRun,
    quiet: options.quiet,
    host: 'Codex',
    preserveFormatting: true,
    onlyIfAutoMem: true,
    owned,
    localShapes: [localEntry(paths)],
  });
  removePrivateConnection(options);
  removeOwnedFiles(paths.home, [HEADERS_FILE], {
    dryRun: options.dryRun,
    unreadableRecord: true,
  });
  return { keptEntry };
}

/** Whether the installer provably wrote this entry, under any name. */
export const isOwnCodexServer = (entry: unknown, paths: CodexPaths): boolean =>
  isOwnTomlServer(entry, paths.configPath, { localShapes: [localEntry(paths)] });

function hasOwnConnectionFile(paths: CodexPaths): boolean {
  if (!lstat(paths.connectionPath)?.isFile()) return false;
  try {
    const connection: unknown = JSON.parse(fs.readFileSync(paths.connectionPath, 'utf8'));
    return isRecord(connection) && connection.owner === CONNECTION_OWNER;
  } catch {
    return false;
  }
}

/** Whether the installer has set up this folder as a Codex home. */
export const isCodexHomeOfOurs = (paths: CodexPaths): boolean =>
  hasOwnedFiles(paths.home) || hasOwnConnectionFile(paths);

/** Delete the private connection file, unless it is not ours or still in use. */
function removePrivateConnection(options: {
  paths: CodexPaths;
  dryRun?: boolean;
  quiet?: boolean;
}): void {
  const { paths } = options;
  if (fs.existsSync(paths.configPath)) {
    if (
      Object.entries(readCodexServers(paths.configPath)).some(
        ([name, server]) =>
          name !== 'memory' &&
          !isOwnCodexServer(server, paths) &&
          isRecord(server) &&
          isRecord(server.env) &&
          server.env.AUTOMEM_CONNECTION_FILE === paths.connectionPath
      )
    )
      return;
  }
  // Delete only our own private file and never follow a symlink. The file is not
  // backed up because that would retain credentials after uninstall.
  if (!hasOwnConnectionFile(paths)) return;
  if (!options.dryRun) {
    fs.unlinkSync(paths.connectionPath);
    try {
      // The directory belongs to the installer only while empty. Never remove
      // unrelated files a user has placed alongside the connection.
      fs.rmdirSync(path.dirname(paths.connectionPath));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') throw error;
    }
  }
  if (!options.quiet) {
    console.log(
      `${options.dryRun ? '[DRY RUN] Would remove' : '🗑️  Removed'} private Codex connection: ${paths.connectionPath}`
    );
  }
}
