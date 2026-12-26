import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertEndpointFlag,
  findDoubledAutoMemServers,
  hasInstallerShape,
  isAutoMemServerEntry,
  isForMcpBridge,
  isRecord,
  log,
  readSavedApi,
  resolveLocalApi,
  sameFile,
  sameMcpUrl,
  withUserSettings,
  writeFileWithBackup,
} from './host-toolkit.js';
import { checkRemoteConnection, type Connection } from './connection.js';
import { assertApiKnown, findKeptRemote, type KeptRemote, sameHostCommand } from './kept-remote.js';
import {
  hasOwnedFiles,
  type OwnedEntry,
  readOwnedEntry,
  removeOwnedFiles,
  unusableRecordAdvice,
} from './ownership.js';
import { automemNpxArgs } from './templates.js';
import { InstallError } from './install-error.js';

type Document = Record<string, unknown>;
export type CursorWriteOptions = { dryRun?: boolean; quiet?: boolean };
export const CURSOR_SESSION_COMMAND = 'node ".cursor/hooks/automem-session-start.mjs"';

/** Never echo parse errors: newer Node versions include credential-bearing input. */
export function readCursorDocument(filePath: string, field: 'mcpServers' | 'hooks'): Document {
  if (!fs.existsSync(filePath)) return {};
  let doc: unknown;
  try {
    doc = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new InstallError(`Cannot read valid JSON from ${filePath}. Fix the file and re-run.`);
  }
  if (!isRecord(doc) || (doc[field] !== undefined && !isRecord(doc[field]))) {
    throw new InstallError(
      `Expected a JSON object with an optional ${field} object in ${filePath}.`
    );
  }
  return doc;
}

export const readCursorServers = (filePath: string): Document =>
  (readCursorDocument(filePath, 'mcpServers').mcpServers ?? {}) as Document;

export function cursorMcpConfigPath(): string {
  return path.join(os.homedir(), '.cursor', 'mcp.json');
}

/** The local server's entry. `replaced` are the entries that it takes the place of. */
function localCursorEntry(
  options: {
    endpoint?: string;
    apiKey?: string;
    connection?: Connection;
    keepRemote?: boolean;
  },
  configPath: string,
  owned: OwnedEntry | undefined,
  replaced: unknown[]
): Document {
  assertEndpointFlag(options.endpoint);
  const { connection } = options;
  const given = connection?.transport === 'stdio' ? connection : undefined;
  const { endpoint, apiKey, known } = resolveLocalApi({
    endpoint: given ? given.apiUrl : options.endpoint,
    apiKey: given ? given.apiKey : options.apiKey,
    configPath,
    saved: replaced.map(readSavedApi),
  });
  if (options.keepRemote) assertApiKnown(owned, known);
  const url = new URL(endpoint);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new InstallError('AutoMem endpoint must be an HTTP(S) URL without embedded credentials.');
  }
  return localServerShape(endpoint, apiKey ?? '');
}

function localServerShape(endpoint: string, apiKey: string): Document {
  // Explicit blanks shadow credentials inherited from the launching Cursor process.
  return {
    command: 'npx',
    args: automemNpxArgs(),
    env: { AUTOMEM_API_URL: endpoint, AUTOMEM_API_KEY: apiKey, AUTOMEM_API_TOKEN: '' },
  };
}

/** findDoubledAutoMemServers for Cursor. Without a name, for a server outside this file. */
export function findDoubledCursorServers(
  servers: Document,
  options: {
    configPath: string;
    name?: string;
    owned?: { server: string; url: string };
    mcpUrl?: string;
  }
): string[] {
  return findDoubledAutoMemServers(servers, {
    ...options,
    name: options.name ?? '',
    isOwn: (_name, entry) =>
      ['key', ''].some((key) => hasInstallerShape(entry, localServerShape('url', key))),
  });
}

export function planCursorMcpSetup(
  projectDir: string,
  options: {
    endpoint?: string;
    apiKey?: string;
    connection?: Connection;
    keepRemote?: boolean;
    /** Only for the command that it prints. */
    targetDir?: string;
    projectName?: string;
  }
): {
  configPath: string;
  document: Document;
  serverName: string;
  /** Set for a remote connection: the bridge URL to record. */
  remoteUrl?: string;
  /** The installer's own AutoMem servers under other names, which this removes. */
  removed: string[];
  /** The remote entry that stays, so that the document is not written. */
  kept?: KeptRemote;
} {
  const remote =
    options.connection?.transport === 'remote'
      ? checkRemoteConnection(options.connection)
      : undefined;
  const configPath = cursorMcpConfigPath();
  const document = readCursorDocument(configPath, 'mcpServers');
  const servers = (document.mcpServers ?? {}) as Document;
  const owned = readOwnedEntry(path.dirname(configPath));
  // A hand-written entry for the same bridge counts too: a second one would load every
  // tool twice.
  const isAutoMem = ([name, entry]: [string, unknown]) =>
    isAutoMemServerEntry(entry, { name, owned }) ||
    (remote !== undefined && isRecord(entry) && sameMcpUrl(entry.url, remote.mcpUrl));
  const matches = Object.entries(servers).filter(isAutoMem);
  // A local setup updates the one registration it finds, under whatever name.
  const serverName = !remote && matches.length === 1 ? matches[0][0] : 'memory';
  const kept =
    options.keepRemote && !remote
      ? findKeptRemote(servers, {
          host: 'cursor',
          configPath,
          name: serverName,
          owned,
          switchCommand: sameHostCommand('cursor', {
            dir: options.targetDir,
            name: options.projectName,
          }),
        })
      : undefined;
  // The rule and hook name one server, so the project may not redefine or double it.
  const checkProject = (name: string, bridges: Array<string | undefined>, advice: string): void => {
    const projectPath = path.join(projectDir, '.cursor', 'mcp.json');
    // In the home folder this is the user's own file, which was read above.
    if (sameFile(projectPath, configPath)) return;
    const projectServers = readCursorServers(projectPath);
    const conflicts = (it: [string, unknown]) =>
      isAutoMem(it) || bridges.some((url) => isForMcpBridge(it[1], url));
    if (Object.hasOwn(projectServers, name) || Object.entries(projectServers).some(conflicts)) {
      throw new InstallError(
        `Project MCP configuration in ${projectPath} overrides or duplicates AutoMem. ${advice} (or rename the conflicting server), then re-run.`
      );
    }
  };
  if (kept) {
    const { url } = servers[kept.name] as { url: string };
    checkProject(kept.name, [owned?.url, url], 'Remove its AutoMem registration');
    return { configPath, document, serverName: kept.name, removed: [], kept };
  }
  if (Object.hasOwn(servers, serverName) && !matches.some(([name]) => name === serverName)) {
    throw new InstallError(
      `Refusing to overwrite unrelated server ${serverName} in ${configPath}. ` +
        (unusableRecordAdvice(path.dirname(configPath), serverName) ?? 'Rename it and re-run.')
    );
  }
  const removed = findDoubledCursorServers(servers, {
    configPath,
    name: serverName,
    owned,
    mcpUrl: remote?.mcpUrl,
  });
  checkProject(
    serverName,
    [owned?.url, remote?.mcpUrl],
    `Move its AutoMem registration to ${configPath}`
  );
  const replaced = [serverName, ...removed].flatMap((name) => servers[name] ?? []);
  const installerEntry = remote
    ? {
        url: remote.mcpUrl,
        ...(remote.auth === 'header' ? { headers: { 'X-API-Key': remote.token } } : {}),
      }
    : localCursorEntry(options, configPath, owned, replaced);
  return {
    configPath,
    serverName,
    remoteUrl: remote?.mcpUrl,
    removed,
    document: {
      ...document,
      mcpServers: {
        ...Object.fromEntries(Object.entries(servers).filter(([name]) => !removed.includes(name))),
        [serverName]: withUserSettings(installerEntry, replaced[0]),
      },
    },
  };
}

export function writeCursorMcpDocument(
  filePath: string,
  doc: Document,
  opts: CursorWriteOptions
): void {
  writeFileWithBackup(filePath, `${JSON.stringify(doc, null, 2)}\n`, { ...opts, secret: true });
  // The shared writer's unchanged fast path does not tighten old file permissions.
  if (!opts.dryRun && process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Best-effort, as in writeFileWithBackup: a chmod that the filesystem
      // refuses (a network mount, a file owned by someone else) must not abort
      // the caller, which would leave the global MCP document written but the
      // project rule, hook script, and hooks.json unwritten.
    }
  }
}

/**
 * Remove our entries and our record. Returns whether an entry that we once wrote stays,
 * because it was changed or replaced since.
 */
export function removeCursorMemoryServers(opts: CursorWriteOptions): { keptEntry: boolean } {
  const configPath = cursorMcpConfigPath();
  const hostHome = path.dirname(configPath);
  const owned = readOwnedEntry(hostHome);
  // Reads as an empty document when the file is missing.
  const doc = readCursorDocument(configPath, 'mcpServers');
  const servers = (doc.mcpServers ?? {}) as Document;
  const remaining = Object.fromEntries(
    Object.entries(servers).filter(([name, entry]) => !isAutoMemServerEntry(entry, { name, owned }))
  );
  if (Object.keys(remaining).length < Object.keys(servers).length) {
    // Said before the write, not after: ~/.cursor/mcp.json is shared, so this is
    // the step that stops AutoMem in the user's *other* Cursor projects too.
    log(
      'Removing the AutoMem MCP registration from ~/.cursor/mcp.json, which Cursor shares across every project.',
      opts.quiet
    );
    writeCursorMcpDocument(configPath, { ...doc, mcpServers: remaining }, opts);
  }
  // Also when the entry is already gone, so that no record stays behind.
  const keptEntry = hasOwnedFiles(hostHome) && Object.hasOwn(remaining, owned?.server ?? 'memory');
  removeOwnedFiles(hostHome, [], { dryRun: opts.dryRun, unreadableRecord: true });
  return { keptEntry };
}

/**
 * Structural validation shared by the install planner and the removal path: the
 * file must be a JSON object whose optional `hooks.sessionStart` is an array.
 *
 * Deliberately does not inspect `version` — only writing needs to understand the
 * schema. See planCursorHooks and assertCursorHooksRemovable.
 */
export function readCursorHooksDocument(filePath: string): Document {
  const doc = readCursorDocument(filePath, 'hooks');
  const hooks = (doc.hooks ?? {}) as Document;
  if (hooks.sessionStart !== undefined && !Array.isArray(hooks.sessionStart)) {
    throw new InstallError(`Expected a sessionStart array in ${filePath}.`);
  }
  return doc;
}

/**
 * Uninstall preflight: refuse a hooks.json we cannot parse, because tearing down
 * half a Cursor install is worse than refusing outright.
 *
 * Unlike the install planner this tolerates an unrecognised `version`. Removing
 * our entry matches on `command` alone and never has to understand the rest of
 * the document, so gating removal on the version would strand every existing
 * user the day Cursor bumps its hooks schema, with no way to uninstall.
 */
export function assertCursorHooksRemovable(filePath: string): void {
  readCursorHooksDocument(filePath);
}

export function planCursorHooks(filePath: string): Document {
  const doc = readCursorHooksDocument(filePath);
  // Writing into a schema this version does not know could corrupt it, so the
  // installer refuses an unknown version. Removal deliberately does not.
  if (doc.version !== undefined && doc.version !== 1) {
    throw new InstallError(`Unsupported Cursor hooks version in ${filePath}. Expected version 1.`);
  }
  const hooks = (doc.hooks ?? {}) as Document;
  const entries = (hooks.sessionStart ?? []) as unknown[];
  const preserved = entries.filter(
    (entry) => !isRecord(entry) || entry.command !== CURSOR_SESSION_COMMAND
  );
  return {
    ...doc,
    version: 1,
    hooks: { ...hooks, sessionStart: [...preserved, { command: CURSOR_SESSION_COMMAND }] },
  };
}

export function removeCursorHook(filePath: string, opts: CursorWriteOptions): void {
  if (!fs.existsSync(filePath)) return;
  const doc = readCursorHooksDocument(filePath);
  const hooks = (doc.hooks ?? {}) as Document;
  if (!Array.isArray(hooks.sessionStart)) return;
  const remaining = hooks.sessionStart.filter(
    (entry) => !isRecord(entry) || entry.command !== CURSOR_SESSION_COMMAND
  );
  if (remaining.length === hooks.sessionStart.length) return;
  if (remaining.length) hooks.sessionStart = remaining;
  else delete hooks.sessionStart;
  writeFileWithBackup(filePath, `${JSON.stringify(doc, null, 2)}\n`, opts);
}
