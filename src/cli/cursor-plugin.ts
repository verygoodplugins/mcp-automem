import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cursorConnectionPath } from '../env.js';
import { isAutoMemServerEntry, isRecord, log, sameFile } from './host-toolkit.js';
import { checkRemoteConnection, normalizeMcpUrl, type RemoteConnection } from './connection.js';
import { findDoubledCursorServers, readCursorDocument } from './cursor-config.js';
import { findChangedCursorFiles } from './cursor-project-files.js';
import { type OwnedEntry, readOwnedEntry } from './ownership.js';
import { InstallError } from './install-error.js';
import { PACKAGE_METADATA } from '../plugin-packages/metadata.js';

/** The `name` in plugins/automem/.cursor-plugin/plugin.json, and the local folder name. */
export const CURSOR_PLUGIN_NAME = 'automem';

/** The `name` of the bridge plugin that Cursor's catalog lists beside it. */
export const CURSOR_REMOTE_PLUGIN_NAME = PACKAGE_METADATA.remoteName;

/** Marker the file-mode project rule carries (templates/cursor/automem.mdc.template). */
const CURSOR_RULE_MARKER = 'automem-mdc-version';

/** Staging and retired copies live beside `local/`, never inside the loader's scan folder. */
const SWAP_PREFIX = /^\.automem-(staging|old)-/;

/**
 * The plugin directory shipped in the npm package. Resolves the same way from
 * src/cli (tsx) and dist/cli (published build), like the Cursor templates do.
 */
export function bundledCursorPluginRoot(): string {
  return fileURLToPath(new URL('../../plugins/automem/', import.meta.url));
}

/** Cursor loads local plugins from `~/.cursor/plugins/local/<name>` (real directories only). */
export function cursorLocalPluginDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, '.cursor', 'plugins', 'local', CURSOR_PLUGIN_NAME);
}

function lstatOrUndefined(target: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(target);
  } catch {
    return undefined;
  }
}

function readManifest(dir: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(dir, '.cursor-plugin', 'plugin.json'), 'utf8')
    ) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The plugin name recorded in `<dir>/.cursor-plugin/plugin.json`, or undefined when the
 * directory is a symlink, the manifest is missing, or it does not parse. Callers use this
 * to decide whether a directory is ours to replace or remove, so it never follows links.
 */
export function readCursorPluginName(dir: string): string | undefined {
  const stat = lstatOrUndefined(dir);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return undefined;
  const name = readManifest(dir)?.name;
  return typeof name === 'string' ? name : undefined;
}

/**
 * How the installed copy reaches AutoMem. A copy with its variables form can be either, and
 * counts as local: a blank form is.
 */
export function readCursorPluginConnection(homeDir: string): 'local' | 'bridge' | undefined {
  const dir = cursorLocalPluginDir(homeDir);
  if (readCursorPluginName(dir) !== CURSOR_PLUGIN_NAME) return undefined;
  const servers = readManifest(dir)?.mcpServers;
  const memory = isRecord(servers) ? servers.memory : undefined;
  return isRecord(memory) && typeof memory.url === 'string' && memory.command === undefined
    ? 'bridge'
    : 'local';
}

/**
 * The AutoMem plugins that Cursor has downloaded from a marketplace at some time, by name.
 * Only a hint: the folder stays when the plugin is removed, and Cursor keeps what is on in
 * its own account. The two differ in what they do beside the local plugin when they are on:
 * - `automem` names its server `plugin-automem-memory`, as the local plugin does. Cursor
 *   (seen in 3.36.4) runs the first it loads, which is never the local plugin.
 * - `automem-remote` names its server `plugin-automem-remote-memory`. Neither takes the
 *   place of the other, so Cursor (seen in 3.36.19) runs both.
 */
export function cursorMarketplaceDownloads(homeDir: string): string[] {
  const list = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir).map((name) => path.join(dir, name));
    } catch {
      return [];
    }
  };
  const marketplaces = list(path.join(homeDir, '.cursor', 'plugins', 'cache'));
  return [CURSOR_PLUGIN_NAME, CURSOR_REMOTE_PLUGIN_NAME].filter((plugin) =>
    marketplaces
      .flatMap((marketplace) => list(path.join(marketplace, plugin)))
      .some((copy) => readCursorPluginName(copy) === plugin)
  );
}

export interface CursorPluginInstallOptions {
  homeDir?: string;
  /** Override the bundled plugin directory (tests). */
  sourceDir?: string;
  dryRun?: boolean;
  quiet?: boolean;
  /**
   * Configure the installed copy. A REST key goes into a private file beside the
   * manifest. A bridge token goes into the manifest, which is then owner-only,
   * because a plugin has no other place for the headers of a remote server.
   */
  connection?: LocalPluginConnection | RemoteConnection;
}

interface LocalPluginConnection {
  endpoint: string;
  apiKey?: string;
}

export interface CursorPluginInstallResult {
  pluginDir: string;
  version?: string;
  /** True when an earlier copy was swapped out. */
  replaced: boolean;
  dryRun: boolean;
}

/** Holds the REST URL and key of a local install. Removed with the plugin. */
export function cursorPluginConnectionPath(homeDir: string = os.homedir()): string {
  return cursorConnectionPath(homeDir);
}

/** Exclusive creation refuses a file or symlink that is already there. */
function createOwnerOnly(file: string, content: string): void {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, content, 'utf8');
    if (process.platform !== 'win32') fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
}

function configureStagedPlugin(
  staging: string,
  connection: LocalPluginConnection | RemoteConnection
): void {
  const manifestPath = path.join(staging, '.cursor-plugin', 'plugin.json');
  const manifest = readManifest(staging);
  if (!manifest || !isRecord(manifest.mcpServers) || !isRecord(manifest.mcpServers.memory)) {
    throw new InstallError('The bundled Cursor plugin has no AutoMem MCP server.');
  }
  if ('transport' in connection) {
    // Nothing of the bundled entry stays but its tool list: with no command, no
    // environment and no form, neither a REST key nor a saved value can come in.
    const { enabledTools } = manifest.mcpServers.memory;
    const memory = {
      url: connection.mcpUrl,
      ...(connection.auth === 'header' ? { headers: { 'X-API-Key': connection.token } } : {}),
      enabledTools,
    };
    delete manifest.variables;
    manifest.mcpServers = { ...manifest.mcpServers, memory };
    // Created anew: the copy has the bundle's permissions, which let anyone read it.
    fs.unlinkSync(manifestPath);
    createOwnerOnly(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }
  if (!connection.endpoint) {
    throw new InstallError('The Cursor plugin connection is missing.');
  }
  const server = { ...manifest.mcpServers.memory };
  // The local copy loads a private file instead of asking Cursor's variables form.
  // Keep the bundled marketplace manifest and its configuration schema unchanged.
  // A fresh non-secret revision makes Cursor reconnect after a re-install. Blank
  // legacy env names so unrelated inherited keys do not reach the process.
  server.env = {
    AUTOMEM_CONNECTION_FILE: '${CURSOR_PLUGIN_ROOT}/cursor/connection.json',
    AUTOMEM_CURSOR_REVISION: randomUUID(),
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
  };
  delete server.envFile;
  // The bundled entry also carries the bridge transport, which Cursor fills from a saved
  // form. This is an explicit Local install, so nothing may turn it remote.
  delete server.url;
  delete server.headers;
  delete manifest.variables;
  manifest.mcpServers = { ...manifest.mcpServers, memory: server };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  createOwnerOnly(
    path.join(staging, 'cursor', 'connection.json'),
    `${JSON.stringify({ endpoint: connection.endpoint, apiKey: connection.apiKey ?? '' })}\n`
  );
}

/** Delete the folders of an interrupted install. Each can hold a key or a token. */
function sweepSwapLeftovers(
  pluginsRoot: string,
  options: { dryRun?: boolean; quiet?: boolean } = {}
): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(pluginsRoot);
  } catch {
    return;
  }
  for (const entry of entries.filter((name) => SWAP_PREFIX.test(name))) {
    const leftover = path.join(pluginsRoot, entry);
    if (options.dryRun) {
      log(`[DRY RUN] Would remove directory: ${leftover}`, options.quiet);
      continue;
    }
    fs.rmSync(leftover, { recursive: true, force: true });
    log(`🗑️  Removed what an interrupted install left: ${leftover}`, options.quiet);
  }
}

/**
 * Copy the bundled plugin into `~/.cursor/plugins/local/automem`.
 *
 * The copy is built in a staging folder under `~/.cursor/plugins/` (same filesystem,
 * outside `local/` so Cursor never loads a half-written or second copy), then swapped
 * in: the old copy is renamed aside, the staging copy renamed into place, and only
 * then is the old copy deleted. A symlinked destination is refused, because it points
 * at something we did not create (typically a developer checkout).
 */
export function installCursorPlugin(
  options: CursorPluginInstallOptions = {}
): CursorPluginInstallResult {
  const connection =
    options.connection && 'transport' in options.connection
      ? checkRemoteConnection(options.connection)
      : options.connection;
  const sourceDir = options.sourceDir ?? bundledCursorPluginRoot();
  const pluginDir = cursorLocalPluginDir(options.homeDir);
  const localRoot = path.dirname(pluginDir);
  const pluginsRoot = path.dirname(localRoot);

  const manifest = readManifest(sourceDir);
  if (manifest?.name !== CURSOR_PLUGIN_NAME) {
    throw new InstallError(`The bundled AutoMem plugin is missing or invalid at ${sourceDir}.`);
  }
  const version = typeof manifest.version === 'string' ? manifest.version : undefined;

  const existing = lstatOrUndefined(pluginDir);
  if (existing?.isSymbolicLink()) {
    throw new InstallError(
      `${pluginDir} is a symlink. Cursor only loads real directories, and the installer will not replace a link it did not create. Remove it and re-run.`
    );
  }
  if (existing && !existing.isDirectory()) {
    throw new InstallError(`${pluginDir} exists and is not a directory. Remove it and re-run.`);
  }
  // Only ever replace our own copy: a foreign plugin or user folder at this path
  // would otherwise be renamed aside and deleted with no backup.
  if (existing && readCursorPluginName(pluginDir) !== CURSOR_PLUGIN_NAME) {
    throw new InstallError(
      `${pluginDir} exists but is not the AutoMem plugin (no .cursor-plugin/plugin.json named "${CURSOR_PLUGIN_NAME}"). Move it aside and re-run.`
    );
  }

  if (options.dryRun) {
    log(`[DRY RUN] Would copy the AutoMem Cursor plugin to ${pluginDir}`, options.quiet);
    return { pluginDir, version, replaced: Boolean(existing), dryRun: true };
  }

  fs.mkdirSync(localRoot, { recursive: true });
  sweepSwapLeftovers(pluginsRoot, options);
  const stamp = `${process.pid}-${Date.now()}`;
  const staging = path.join(pluginsRoot, `.automem-staging-${stamp}`);
  const retired = path.join(pluginsRoot, `.automem-old-${stamp}`);
  try {
    fs.cpSync(sourceDir, staging, { recursive: true, dereference: true });
    if (connection) configureStagedPlugin(staging, connection);
    if (existing) fs.renameSync(pluginDir, retired);
    try {
      fs.renameSync(staging, pluginDir);
    } catch (error) {
      // Put the previous copy back so a failed swap never leaves Cursor without one.
      if (existing) fs.renameSync(retired, pluginDir);
      throw error;
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(retired, { recursive: true, force: true });
  }

  log(
    `${existing ? 'Updated' : 'Installed'} the AutoMem Cursor plugin${version ? ` ${version}` : ''} at ${pluginDir}`,
    options.quiet
  );
  return { pluginDir, version, replaced: Boolean(existing), dryRun: false };
}

/**
 * Remove `~/.cursor/plugins/local/automem`, but only when it is a real directory whose
 * manifest names `automem`. A symlink (a developer checkout) or a foreign plugin is left
 * alone. Returns true when the plugin was (or, in dry-run mode, would be) removed. What an
 * interrupted install left beside it goes in every case.
 */
export function removeCursorLocalPlugin(
  options: { homeDir?: string; dryRun?: boolean; quiet?: boolean } = {}
): boolean {
  const pluginDir = cursorLocalPluginDir(options.homeDir);
  sweepSwapLeftovers(path.dirname(path.dirname(pluginDir)), options);
  const stat = lstatOrUndefined(pluginDir);
  if (!stat) return false;
  if (stat.isSymbolicLink()) {
    log(
      `Leaving ${pluginDir} in place: it is a symlink the installer did not create.`,
      options.quiet
    );
    return false;
  }
  if (readCursorPluginName(pluginDir) !== CURSOR_PLUGIN_NAME) {
    log(`Leaving ${pluginDir} in place: it is not the AutoMem plugin.`, options.quiet);
    return false;
  }
  if (options.dryRun) {
    log(`[DRY RUN] Would remove directory: ${pluginDir}`, options.quiet);
    return true;
  }
  fs.rmSync(pluginDir, { recursive: true, force: true });
  log(`🗑️  Removed directory: ${pluginDir}`, options.quiet);
  return true;
}

export interface CursorFileInstall {
  /** Files that register AutoMem through the file-mode installer. */
  paths: string[];
  /**
   * Project `.cursor/mcp.json` files with an AutoMem server. No installer writes these
   * (file mode refuses them) and `uninstall cursor` does not remove them, so they are
   * reported for removal by hand.
   */
  projectRegistrations: string[];
  /** Files that could not be parsed, so their state is unknown. */
  unreadable: string[];
  /** Whether the installer provably wrote every AutoMem server in `paths`. */
  own: boolean;
  /** Whether one of the servers is the MCP bridge that the installer recorded. */
  bridge: boolean;
  /** Project files that the removal takes too, but that this version did not write so. */
  changed: string[];
}

function hasAutoMemServer(mcpPath: string, owned: OwnedEntry | undefined): boolean {
  return Object.entries(cursorServers(mcpPath)).some(([name, entry]) =>
    isAutoMemServerEntry(entry, { name, owned })
  );
}

function cursorServers(mcpPath: string): Record<string, unknown> {
  return (readCursorDocument(mcpPath, 'mcpServers').mcpServers ?? {}) as Record<string, unknown>;
}

/** An entry for this bridge, whoever wrote it. */
function hasBridgeServer(mcpPath: string, mcpUrl: string | undefined): boolean {
  return Object.values(cursorServers(mcpPath)).some((entry) => {
    if (!mcpUrl || !isRecord(entry) || typeof entry.url !== 'string') return false;
    try {
      return normalizeMcpUrl(entry.url) === mcpUrl;
    } catch {
      return false;
    }
  });
}

function isOwnFileInstall(
  configPath: string,
  owned: OwnedEntry | undefined,
  mcpUrl: string | undefined
): boolean {
  try {
    findDoubledCursorServers(cursorServers(configPath), { configPath, owned, mcpUrl });
    return true;
  } catch {
    return false; // It names an entry that is the user's.
  }
}

/**
 * Detect a file-mode Cursor install (`mcp-automem cursor` / `--cursor-mode files`):
 * an AutoMem server in `~/.cursor/mcp.json`, or the marked project rule at
 * `<projectDir>/.cursor/rules/automem.mdc`. Running it next to the plugin would
 * register AutoMem twice. A project `.cursor/mcp.json` AutoMem server is reported
 * separately in `projectRegistrations`. Never throws: an unparseable mcp.json is reported as
 * unreadable, since plugin mode never needs to write it. With `mcpUrl`, an entry that
 * someone added by hand for that MCP bridge is reported too, as one to remove by hand.
 */
export function detectCursorFileInstall(params: {
  homeDir: string;
  projectDir: string;
  /** The bridge the plugin is about to use, normalized. */
  mcpUrl?: string;
}): CursorFileInstall {
  const paths: string[] = [];
  const projectRegistrations: string[] = [];
  const unreadable: string[] = [];
  let own = true;
  let bridge = false;

  const mcpPath = path.join(params.homeDir, '.cursor', 'mcp.json');
  let owned: OwnedEntry | undefined;
  try {
    owned = readOwnedEntry(path.dirname(mcpPath));
    bridge = hasBridgeServer(mcpPath, owned?.url);
    if (hasAutoMemServer(mcpPath, owned)) {
      paths.push(mcpPath);
      own = isOwnFileInstall(mcpPath, owned, params.mcpUrl);
    } else if (bridge || hasBridgeServer(mcpPath, params.mcpUrl)) {
      projectRegistrations.push(mcpPath);
    }
  } catch {
    unreadable.push(mcpPath);
  }

  const projectMcpPath = path.join(params.projectDir, '.cursor', 'mcp.json');
  // When the project is the home directory this is the global file, already checked.
  if (!sameFile(projectMcpPath, mcpPath)) {
    try {
      if (
        hasAutoMemServer(projectMcpPath, owned) ||
        hasBridgeServer(projectMcpPath, params.mcpUrl)
      ) {
        projectRegistrations.push(projectMcpPath);
      }
    } catch {
      unreadable.push(projectMcpPath);
    }
  }

  const rulePath = path.join(params.projectDir, '.cursor', 'rules', 'automem.mdc');
  try {
    if (fs.readFileSync(rulePath, 'utf8').includes(CURSOR_RULE_MARKER)) paths.push(rulePath);
  } catch {
    // Missing rule: nothing to report.
  }

  const changed = findChangedCursorFiles(params.projectDir);
  return { paths, projectRegistrations, unreadable, own, bridge, changed };
}
