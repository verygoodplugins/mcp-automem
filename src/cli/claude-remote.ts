import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  CLAUDE_CODE_MARKETPLACE_NAME,
  CLAUDE_CODE_PLUGIN_REF,
  CLAUDE_QUICK,
  CLAUDE_SLOW,
  claudeFolder,
  claudePluginEnabled,
  ensureClaudeMarketplace,
  isAlreadyPresent,
  listClaudePlugins,
  readClaudePluginOptions,
  readClaudePluginSetting,
  updateClaudeMarketplace,
  type ClaudePluginOptions,
  type InstalledClaudePlugin,
} from './claude-plugin.js';
import {
  checkRemoteConnection,
  normalizeMcpUrl,
  type HostSetupResult,
  type PluginCommandRunner,
  type RemoteConnection,
} from './connection.js';
import {
  findDoubledAutoMemServers,
  holdsKey,
  inlineTokenNote,
  isForMcpBridge,
  isAutoMemServerEntry,
  isRecord,
  sameFile,
  sameMcpUrl,
} from './host-toolkit.js';
import { InstallError, printableCause } from './install-error.js';
import { describeOtherBridgeEntries, shellWord } from './kept-remote.js';
import {
  hasOwnedFiles,
  readOwnedEntry,
  removeOwnedFiles,
  unusableRecordAdvice,
  writeRemoteEntry,
} from './ownership.js';

// Claude Code on the MCP bridge. A bridge token never goes in argv, where process
// inspectors can see it: Claude Code reads it from stdin or from a private file.
// Output of `claude` is parsed and never copied into a message.

export const CLAUDE_CODE_REMOTE_PLUGIN_REF = `automem-remote@${CLAUDE_CODE_MARKETPLACE_NAME}`;

type ClaudeRun = { runCommand: PluginCommandRunner; dryRun: boolean };
/** `homeDir` is the user's home folder: a user-level server may be set up there too. */
type ClaudeHome = ClaudeRun & { homeDir: string };

type Plugins = InstalledClaudePlugin[] | undefined;
const isInstalled = (plugins: Plugins, ref: string) =>
  plugins?.some(({ id }) => id === ref) ?? false;
const isOn = (plugins: Plugins, ref: string) =>
  plugins?.some(({ id, enabled }) => id === ref && enabled) ?? false;

/**
 * For the user, like the install. Without a scope Claude Code picks one that names the
 * plugin already, which can be the settings of the project the installer runs in.
 */
const switchPlugin = (verb: 'enable' | 'disable', ref: string, runCommand: PluginCommandRunner) =>
  runCommand('claude', ['plugin', verb, ref, '--scope', 'user'], CLAUDE_QUICK);

/**
 * Turn `keep` on and `other` off. True once Claude Code's own list says so: its
 * exit codes do not tell, because "already disabled" is also an error.
 */
function keepOnly(
  keep: string,
  other: string,
  plugins: Plugins,
  runCommand: PluginCommandRunner
): boolean {
  const settled = (list: Plugins) => isOn(list, keep) && !isOn(list, other);
  if (settled(plugins)) return true;
  if (!isOn(plugins, keep)) switchPlugin('enable', keep, runCommand);
  if (isOn(plugins, other)) switchPlugin('disable', other, runCommand);
  return settled(listClaudePlugins(runCommand));
}

const twoPluginsStep = (keep: string, other: string) =>
  `Claude Code: could not confirm that only one AutoMem plugin is on. With both, every memory tool appears twice. Run  claude plugin disable ${other}  and  claude plugin enable ${keep}`;

interface PluginRemoval extends HostSetupResult {
  /** This run removed the remote plugin, so the rules that approve its tools are of no use. */
  pluginGone?: boolean;
}

/**
 * Remove the remote plugin, also one that is off. Claude Code has no other way to clear
 * the token saved for it. With a list that cannot be read this only asks for it.
 */
function removeRemotePlugin(
  plugins: Plugins,
  { homeDir, runCommand }: Pick<ClaudeHome, 'homeDir' | 'runCommand'>
): PluginRemoval {
  const ref = CLAUDE_CODE_REMOTE_PLUGIN_REF;
  if (plugins ? !isInstalled(plugins, ref) : !hasRemotePlugin(homeDir)) return { stepsToDo: [] };
  if (plugins) {
    uninstallRemotePlugin(runCommand);
    const now = listClaudePlugins(runCommand);
    if (now && !isInstalled(now, ref)) {
      return {
        stepsToDo: [],
        notes: ['Claude Code: removed the remote AutoMem plugin, and the token saved for it.'],
        pluginGone: true,
      };
    }
    // At least it does not load beside the server that takes over.
    if (!now || isOn(now, ref)) switchPlugin('disable', ref, runCommand);
  }
  return {
    stepsToDo: [
      `Claude Code: could not confirm that the remote AutoMem plugin is gone. If it is installed, it still holds the token saved for it, and every memory tool appears twice when it is on. Run  claude plugin uninstall ${ref}`,
    ],
  };
}

/**
 * Whether Claude Code's own files say that the remote plugin is installed or on. Read when
 * `claude` cannot be run.
 */
export function hasRemotePlugin(homeDir: string): boolean {
  if (claudePluginEnabled(claudeFolder(homeDir), CLAUDE_CODE_REMOTE_PLUGIN_REF)) return true;
  const folder =
    process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || path.join(claudeFolder(homeDir), 'plugins');
  try {
    return fs
      .readFileSync(path.join(folder, 'installed_plugins.json'), 'utf8')
      .includes(CLAUDE_CODE_REMOTE_PLUGIN_REF);
  } catch {
    return false; // No plugin was ever installed.
  }
}

/** What to know about the bridge of the remote plugin before the plugin goes. */
interface PluginBridge {
  /** The address saved for the plugin, unless it cannot be read. */
  url?: string;
  /** The remote servers of the user, which may be for the same bridge. */
  others: Servers;
}

/**
 * The address goes with the plugin, so call this before any change. Undefined when the plugin
 * is not installed, or when no remote server of the user is there to compare with it.
 */
function readPluginBridge(
  homeDir: string,
  runCommand: PluginCommandRunner
): PluginBridge | undefined {
  if (!hasRemotePlugin(homeDir)) return undefined;
  const servers = readUserServers(homeDir);
  const own = ownUserServers(servers, homeDir);
  const others = Object.entries(servers).filter(
    ([name, entry]) => !own.includes(name) && isRecord(entry) && typeof entry.url === 'string'
  );
  if (others.length === 0) return undefined;
  return { url: savedPluginAddress(homeDir, runCommand), others: Object.fromEntries(others) };
}

/** From Claude Code, or without the `claude` command from its settings. Without a query. */
function savedPluginAddress(homeDir: string, runCommand: PluginCommandRunner): string | undefined {
  const ref = CLAUDE_CODE_REMOTE_PLUGIN_REF;
  const saved =
    readClaudePluginOptions(ref, runCommand)?.inputs.mcp_url ??
    readClaudePluginSetting(claudeFolder(homeDir), ref, 'mcp_url');
  if (typeof saved !== 'string') return undefined;
  try {
    const url = new URL(saved.trim());
    return normalizeMcpUrl(`${url.origin}${url.pathname}`);
  } catch {
    return undefined;
  }
}

/** One line for every server of the user that stays, or may stay, connected to that bridge. */
function describeOthersOfPlugin(
  bridge: PluginBridge | undefined,
  homeDir: string,
  dryRun = false
): string[] {
  if (!bridge || Object.keys(bridge.others).length === 0) return [];
  const configPath = claudeUserConfigPath(homeDir);
  if (bridge.url) {
    const owned = { server: '', url: bridge.url };
    return describeOtherBridgeEntries(bridge.others, { configPath, owned, dryRun });
  }
  const names = Object.keys(bridge.others).map((name) => `"${name}"`);
  return [
    'the MCP bridge address saved for the remote AutoMem plugin could not be read, so AutoMem cannot tell whether a server of yours is for the same bridge. ' +
      `Look at ${names.join(' and ')} in ${configPath}. If one of them is AutoMem and you do not need it, remove it yourself.`,
  ];
}

const othersStep = (bridge: PluginBridge | undefined, homeDir: string): string[] =>
  describeOthersOfPlugin(bridge, homeDir).map((line) => `Claude Code: ${line}`);

const uninstallRemotePlugin = (runCommand: PluginCommandRunner) =>
  runCommand(
    'claude',
    ['plugin', 'uninstall', CLAUDE_CODE_REMOTE_PLUGIN_REF, '--scope', 'user'],
    CLAUDE_QUICK
  );

const REMOVED_FIRST =
  'The earlier one is gone: it was removed first, because Claude Code clears its saved token in no other way.';

/** The local plugin is the user's to keep, so the installer only switches it off. */
function savedKeyNotes(plugins: Plugins, runCommand: PluginCommandRunner): string[] {
  const ref = CLAUDE_CODE_PLUGIN_REF;
  if (!isInstalled(plugins, ref)) return [];
  const saved = readClaudePluginOptions(ref, runCommand);
  if (saved && !saved.configured.includes('api_key')) return [];
  return [
    `Claude Code: the local AutoMem plugin is off, but Claude Code still holds the API key saved for it. If you no longer need it, run  claude plugin uninstall ${ref}`,
  ];
}

/**
 * Install the `automem-remote` plugin, save the bridge URL (and the token in header
 * mode), check that Claude Code holds them, and only then turn the local plugin off.
 *
 * Throws while the local plugin is untouched and the remote one is not installed.
 * After that a problem is a step to do, and an enabled local plugin stays the one in use.
 */
export async function installClaudeCodeRemotePlugin(
  params: ClaudeHome & { connection: RemoteConnection }
): Promise<HostSetupResult> {
  const connection = checkRemoteConnection(params.connection);
  const { homeDir, runCommand } = params;
  const { mcpUrl } = connection;
  findDoubledUserServers({ homeDir, name: '', mcpUrl, runCommand });
  const earlier = readPluginBridge(homeDir, runCommand);
  if (params.dryRun) return { stepsToDo: [] };
  const ref = CLAUDE_CODE_REMOTE_PLUGIN_REF;
  const options = () => readClaudePluginOptions(ref, runCommand);
  const holdsToken = (saved: ClaudePluginOptions | undefined) =>
    saved?.configured.includes('mcp_token') ?? false;
  const turnOff = () => switchPlugin('disable', ref, runCommand);

  // Claude Code cannot clear a saved token, only forget it with the plugin. It must go
  // before OAuth, and before the URL below changes: it belongs to the old bridge. What
  // cannot be read may be such a token.
  const installed = listClaudePlugins(runCommand);
  if (!installed) {
    throw new InstallError(
      'Could not read the list of plugins from Claude Code, so nothing was changed.',
      'Update Claude Code and re-run the installer.'
    );
  }
  ensureClaudeMarketplace(runCommand);
  const before = options();
  const removeFirst =
    isInstalled(installed, ref) &&
    (!before ||
      (holdsToken(before) &&
        (connection.auth === 'oauth' || !isSameBridge(before.inputs.mcp_url, mcpUrl))));
  if (removeFirst) {
    // What can fail without the network goes first: the plugin cannot be put back.
    updateClaudeMarketplace(runCommand);
    uninstallRemotePlugin(runCommand);
    const left = listClaudePlugins(runCommand);
    if (!left || isInstalled(left, ref)) {
      throw new InstallError(
        'Claude Code still holds the token saved for the remote AutoMem plugin.',
        `Run  claude plugin uninstall ${ref}  and re-run the installer.`
      );
    }
  }

  const install = () => {
    const result = runCommand(
      'claude',
      ['plugin', 'install', ref, '--scope', 'user', '--config', `mcp_url=${mcpUrl}`],
      CLAUDE_SLOW
    );
    return result.code === 0 || isAlreadyPresent(result);
  };
  if (!install()) {
    // A marketplace added by an earlier release may not list this plugin yet.
    updateClaudeMarketplace(runCommand);
    if (!install()) {
      throw new InstallError(
        "Couldn't install the remote AutoMem plugin via `claude plugin install`.",
        (removeFirst ? `${REMOVED_FIRST} ` : '') + 'Update Claude Code and re-run the installer.'
      );
    }
  }

  const values = {
    mcp_url: mcpUrl,
    ...(connection.auth === 'header' ? { mcp_token: connection.token } : {}),
  };
  const save = runCommand('claude', ['plugin', 'configure', ref, '--values-stdin'], {
    ...CLAUDE_QUICK,
    input: `${JSON.stringify(values)}\n`,
  });
  const after = options();
  const plugins = listClaudePlugins(runCommand);
  const ready =
    save.code === 0 &&
    isSameBridge(after?.inputs.mcp_url, mcpUrl) &&
    holdsToken(after) === (connection.auth === 'header') &&
    plugins?.find(({ id }) => id === ref)?.memory?.url === '${user_config.mcp_url}';
  if (!ready) {
    // Two memory servers must not run together, and a saved token must not go to a
    // bridge it was not saved for. Otherwise the plugin may stay on: it is all there is.
    const tokenIsSafe = after && (!holdsToken(after) || isSameBridge(after.inputs.mcp_url, mcpUrl));
    const otherMemory = isOn(plugins, CLAUDE_CODE_PLUGIN_REF) || hasBridgeUserServer(homeDir);
    if (!tokenIsSafe || otherMemory || !plugins) turnOff();
    const state = [
      ...(removeFirst ? [REMOVED_FIRST] : []),
      ...(otherMemory ? ['The other AutoMem server that was set up before stays in use.'] : []),
    ];
    return {
      stepsToDo: [
        [
          'Claude Code: could not confirm that the remote AutoMem plugin holds the MCP bridge connection.',
          ...state,
          'Update Claude Code and re-run the installer.',
        ].join(' '),
      ],
    };
  }

  if (keepOnly(ref, CLAUDE_CODE_PLUGIN_REF, plugins, runCommand)) {
    const { stepsToDo, keyCopies } = removeClaudeUserServer(params);
    if (!earlier?.url) stepsToDo.push(...othersStep(earlier, homeDir));
    const notes = savedKeyNotes(plugins, runCommand);
    return { stepsToDo, notes: keyCopies ? [...notes, keyCopies] : notes };
  }
  if (isOn(plugins, CLAUDE_CODE_PLUGIN_REF)) {
    // Back to the one that was in use, also when this run did switch it off.
    turnOff();
    switchPlugin('enable', CLAUDE_CODE_PLUGIN_REF, runCommand);
  }
  return { stepsToDo: [twoPluginsStep(ref, CLAUDE_CODE_PLUGIN_REF)] };
}

/** Whether a URL Claude Code holds is that bridge. `mcpUrl` is normalized. */
function isSameBridge(value: unknown, mcpUrl: string): boolean {
  if (typeof value !== 'string') return false;
  try {
    return normalizeMcpUrl(value) === mcpUrl;
  } catch {
    return false;
  }
}

/**
 * After an install of the local plugin: leave one AutoMem server. That is the local
 * plugin if it is ready, and otherwise what was in use before.
 */
export function settleLocalClaudePlugin(params: {
  ready: boolean;
  homeDir: string;
  runCommand: PluginCommandRunner;
}): PluginRemoval & Partial<Pick<ClaudeServerRemoval, 'keptEntry'>> {
  const { ready, homeDir, runCommand } = params;
  const plugins = listClaudePlugins(runCommand);
  if (ready) {
    const bridge = readPluginBridge(homeDir, runCommand);
    const { stepsToDo, notes = [], pluginGone } = removeRemotePlugin(plugins, params);
    const server = removeClaudeUserServer({ homeDir, runCommand, dryRun: false });
    stepsToDo.push(...server.stepsToDo, ...othersStep(bridge, homeDir));
    return {
      stepsToDo,
      notes: server.keyCopies ? [...notes, server.keyCopies] : notes,
      ...(server.keptEntry ? { keptEntry: true } : {}),
      ...(pluginGone ? { pluginGone } : {}),
    };
  }
  const [keep, other] = [CLAUDE_CODE_REMOTE_PLUGIN_REF, CLAUDE_CODE_PLUGIN_REF];
  if (!isOn(plugins, keep)) {
    if (!hasBridgeUserServer(homeDir)) return { stepsToDo: [] };
    switchPlugin('disable', other, runCommand);
    return {
      stepsToDo: [
        'Claude Code: the local AutoMem plugin is not ready, so the MCP bridge connection in the user settings stays in use and the plugin is disabled. Re-run the installer to switch.',
      ],
    };
  }
  return {
    stepsToDo: [
      keepOnly(keep, other, plugins, runCommand)
        ? 'Claude Code: the local AutoMem plugin is not ready, so the remote AutoMem plugin stays in use and the local one is disabled. Re-run the installer to switch.'
        : twoPluginsStep(keep, other),
    ],
  };
}

// Settings mode: no plugin, but a server named `memory` that Claude Code loads in
// every project.

const USER_SERVER = 'memory';
/** Header mode: exactly the headers to send, printed by the entry's helper command. */
const HEADERS_FILE = 'mcp-headers.json';
const removeArgs = (name: string) => ['mcp', 'remove', name, '--scope', 'user'];
/** The same for a user to paste. The user can have given the server any name. */
const removeCommand = (name: string, scope = 'user') =>
  `claude mcp remove ${shellWord(name)} --scope ${scope}`;
/** Where Claude Code keeps user servers. Read here, and written only by `claude`. */
export const claudeUserConfigPath = (homeDir: string): string =>
  path.join(process.env.CLAUDE_CONFIG_DIR ? claudeFolder(homeDir) : homeDir, '.claude.json');

function readUserConfig(homeDir: string): Record<string, unknown> {
  const file = claudeUserConfigPath(homeDir);
  if (!fs.existsSync(file)) return {};
  try {
    const config: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isRecord(config) ? config : {};
  } catch {
    // Without the parser's text, which can repeat a credential from the file.
    throw new InstallError(`Could not read ${file}.`, 'Fix that file and re-run the installer.');
  }
}

type Servers = Record<string, unknown>;
const serversOf = (config: unknown): Servers =>
  isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers : {};
/** The servers that Claude Code loads for the user, in every project. */
export const readUserServers = (homeDir: string): Servers => serversOf(readUserConfig(homeDir));

/**
 * Said by a run that adds the approval of deletion unless that file has a remote server named
 * `memory`. Undefined when the file can be read, or is not there.
 */
export function uncheckedServersNote(homeDir: string): string | undefined {
  try {
    readUserConfig(homeDir);
    return undefined;
  } catch {
    return (
      `Could not read ${claudeUserConfigPath(homeDir)}, so AutoMem cannot tell whether it has a remote MCP server named "${USER_SERVER}". ` +
      'This run did not add the approval of the tool that deletes memories. Fix that file, then re-run.'
    );
  }
}

/**
 * A project for which Claude Code holds a remote server named `memory` in the user's file, if
 * there is one. The rules in the user settings apply to its tools too.
 */
export function remoteMemoryProject(homeDir: string): string | undefined {
  try {
    const { projects } = readUserConfig(homeDir);
    return Object.entries(isRecord(projects) ? projects : {}).find(([, project]) => {
      const entry = serversOf(project)[USER_SERVER];
      return isRecord(entry) && typeof entry.url === 'string';
    })?.[0];
  } catch {
    return undefined; // Said by uncheckedServersNote.
  }
}

/** A server that Claude Code keeps for one project, in the user's file. */
export interface ProjectServer {
  folder: string;
  name: string;
  entry: unknown;
}

/** Every remote server of every project. Throws when the user's file cannot be read. */
function remoteProjectServers(homeDir: string): ProjectServer[] {
  const { projects } = readUserConfig(homeDir);
  return Object.entries(isRecord(projects) ? projects : {}).flatMap(([folder, project]) =>
    Object.entries(serversOf(project))
      .filter(([, entry]) => isRecord(entry) && typeof entry.url === 'string')
      .map(([name, entry]) => ({ folder, name, entry }))
  );
}

/**
 * The servers of any project for the MCP bridge that is connected now. `claude mcp add` files a
 * server there unless it is told otherwise. The address goes with the connection, so call this
 * before a run that removes or changes it. Asks `claude` only when there is something to compare.
 */
export function findProjectBridgeServers(
  homeDir: string,
  runCommand: PluginCommandRunner
): ProjectServer[] {
  let remotes: ProjectServer[];
  try {
    remotes = remoteProjectServers(homeDir);
  } catch {
    return []; // Reported by what reads the user's servers.
  }
  if (remotes.length === 0) return [];
  const urls = [
    readOwnedEntry(claudeFolder(homeDir))?.url,
    hasRemotePlugin(homeDir) ? savedPluginAddress(homeDir, runCommand) : undefined,
  ];
  return remotes.filter(({ entry }) => urls.some((url) => isForMcpBridge(entry, url)));
}

/** For uninstall: one line for each of them, which stays. */
export function describeProjectBridgeServers(
  servers: readonly ProjectServer[],
  { homeDir, dryRun }: { homeDir: string; dryRun: boolean }
): string[] {
  return servers.map(
    ({ folder, name, entry }) =>
      `the MCP server "${name}" ${dryRun ? 'would be' : 'was'} left in ${claudeUserConfigPath(homeDir)} for the project ${folder}. ` +
      'It is for the same MCP bridge, but the installer did not write it. ' +
      inlineTokenNote(entry) +
      `If you do not need it, run in that folder  ${removeCommand(name, 'local')}`
  );
}

/** Whether an entry gets its token from the installer's private file. */
export const usesOwnHeadersFile = (entry: unknown, homeDir: string): boolean =>
  isRecord(entry) &&
  typeof entry.headersHelper === 'string' &&
  entry.headersHelper.includes(shellQuote(headersFile(homeDir)));

const headersFile = (homeDir: string) => path.join(claudeFolder(homeDir), 'automem', HEADERS_FILE);
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The names of the entries that are provably the installer's: the recorded one, and any that
 * reads its private file. Another entry for the same bridge is the user's.
 */
function ownUserServers(servers: Servers, homeDir: string): string[] {
  const owned = readOwnedEntry(claudeFolder(homeDir));
  return Object.entries(servers)
    .filter(
      ([name, entry]) =>
        usesOwnHeadersFile(entry, homeDir) ||
        (name === owned?.server && isRecord(entry) && sameMcpUrl(entry.url, owned.url))
    )
    .map(([name]) => name);
}

/** Whether the user settings connect to the recorded bridge, whoever wrote that entry. */
function hasBridgeUserServer(homeDir: string): boolean {
  const url = readOwnedEntry(claudeFolder(homeDir))?.url;
  return Object.values(readUserServers(homeDir)).some(
    (entry) => usesOwnHeadersFile(entry, homeDir) || isForMcpBridge(entry, url)
  );
}

/**
 * The installer's own user-level servers that would load AutoMem beside `name`, or beside
 * a plugin when `name` is empty. Stops the run for one that the installer did not write,
 * also when it is for the bridge of the remote plugin, which this run removes or changes.
 */
export function findDoubledUserServers(params: {
  homeDir: string;
  name: string;
  mcpUrl?: string;
  runCommand: PluginCommandRunner;
}): string[] {
  const { homeDir, name, mcpUrl, runCommand } = params;
  const find = (url?: string) =>
    findDoubledAutoMemServers(readUserServers(homeDir), {
      configPath: claudeUserConfigPath(homeDir),
      name,
      owned: readOwnedEntry(claudeFolder(homeDir)),
      mcpUrl: url,
      isOwn: (_name, entry) => usesOwnHeadersFile(entry, homeDir),
    });
  const doubled = find(mcpUrl);
  const earlier = readPluginBridge(homeDir, runCommand)?.url;
  if (earlier) find(earlier);
  return doubled;
}

/** Connect Claude Code to the bridge with a user-level server instead of a plugin. */
export function setClaudeUserServer(
  params: ClaudeHome & { connection: RemoteConnection }
): PluginRemoval {
  const { homeDir, runCommand, dryRun } = params;
  const connection = checkRemoteConnection(params.connection);
  const claudeHome = claudeFolder(homeDir);
  const stepsToDo: string[] = [];

  const entry: Record<string, unknown> = { type: 'http', url: connection.mcpUrl };
  const privateFiles: Record<string, string> = {};
  if (connection.auth === 'header' && process.platform === 'win32') {
    // No `cat` to count on. Claude Code fills the placeholder from its environment.
    entry.headers = { 'X-API-Key': '${AUTOMEM_MCP_TOKEN}' };
    stepsToDo.push(
      'Claude Code: set AUTOMEM_MCP_TOKEN in the environment that starts Claude Code. The installer does not store the token on Windows.'
    );
  } else if (connection.auth === 'header') {
    entry.headersHelper = `cat ${shellQuote(headersFile(homeDir))}`;
    privateFiles[HEADERS_FILE] = JSON.stringify({ 'X-API-Key': connection.token });
  }

  const servers = readUserServers(homeDir);
  const current = servers[USER_SERVER];
  const ours =
    isAutoMemServerEntry(current, { name: USER_SERVER, owned: readOwnedEntry(claudeHome) }) ||
    usesOwnHeadersFile(current, homeDir) ||
    (isRecord(current) && sameMcpUrl(current.url, connection.mcpUrl));
  if (current !== undefined && !ours) {
    throw new InstallError(
      `Refusing to overwrite the MCP server "${USER_SERVER}" in ${claudeUserConfigPath(homeDir)}: it is not AutoMem.`,
      unusableRecordAdvice(claudeHome, USER_SERVER) ??
        'Rename or remove that server and re-run the installer.'
    );
  }
  const { mcpUrl } = connection;
  const doubled = findDoubledUserServers({ homeDir, name: USER_SERVER, mcpUrl, runCommand });
  const savesToken = HEADERS_FILE in privateFiles;
  /** Whether that entry would send the token saved by this run to another address. */
  const wouldLeak = (it: unknown) =>
    savesToken && usesOwnHeadersFile(it, homeDir) && !(isRecord(it) && sameMcpUrl(it.url, mcpUrl));
  const ofProject = remoteProjectServers(homeDir).find((server) => wouldLeak(server.entry));
  if (ofProject) {
    const { folder, name } = ofProject;
    throw new InstallError(
      `Refusing to save the token of this MCP bridge: the server "${name}" of the project ${folder} in ${claudeUserConfigPath(homeDir)} reads the same token file, and would send the token to another address.`,
      `In that folder, run  ${removeCommand(name, 'local')}  and re-run the installer.`
    );
  }
  const earlier = readPluginBridge(homeDir, runCommand);
  const inPlace = isDeepStrictEqual(current, entry);
  const write = (step: { dryRun: boolean }) =>
    writeRemoteEntry(
      claudeHome,
      { server: USER_SERVER, url: connection.mcpUrl },
      {
        privateFiles,
        stalePrivateFiles: savesToken ? [] : [HEADERS_FILE],
        dryRun: step.dryRun,
        quiet: true,
        writeConfig: (config) => {
          if (config.dryRun || inPlace) return;
          // The new entry holds no credential, so it may go in argv.
          if (!addUserServer(homeDir, USER_SERVER, JSON.stringify(entry), runCommand)) {
            throw new InstallError(
              "Couldn't add the AutoMem server via `claude mcp add-json`.",
              'Update Claude Code and re-run the installer.'
            );
          }
        },
      }
    );
  write({ dryRun: true });
  if (dryRun) return { stepsToDo };
  // `claude mcp add-json` refuses a name that is taken, so an earlier entry goes first.
  const goFirst = doubled.filter((name) => wouldLeak(servers[name]));
  if (current !== undefined && !inPlace) goFirst.push(USER_SERVER);
  replaceUserServers({
    homeDir,
    runCommand,
    earlier: goFirst.map((name) => [name, servers[name]]),
    write: () => write({ dryRun: false }),
  });
  const notes: string[] = [];
  const copies = keyCopiesNote(homeDir, [current, ...doubled.map((name) => servers[name])]);
  if (copies) notes.push(copies);
  for (const name of doubled) {
    if (
      !goFirst.includes(name) &&
      runCommand('claude', removeArgs(name), CLAUDE_QUICK).code !== 0
    ) {
      stepsToDo.push(notRemovedStep([name]));
    } else {
      notes.push(`Claude Code: removed the earlier AutoMem server "${name}".`);
    }
  }

  // The plugins bring a memory server of their own.
  const plugins = listClaudePlugins(runCommand);
  const removed = removeRemotePlugin(plugins, params);
  stepsToDo.push(...removed.stepsToDo);
  if (earlier && !earlier.url) {
    // The one under this name is the new server.
    delete earlier.others[USER_SERVER];
    stepsToDo.push(...othersStep(earlier, homeDir));
  }
  notes.push(...(removed.notes ?? []));
  // A list that cannot be read counts as "may be on".
  const wasOn = !plugins || isOn(plugins, CLAUDE_CODE_PLUGIN_REF);
  if (plugins && wasOn) switchPlugin('disable', CLAUDE_CODE_PLUGIN_REF, runCommand);
  const now = plugins && wasOn ? listClaudePlugins(runCommand) : plugins;
  if (!now || isOn(now, CLAUDE_CODE_PLUGIN_REF)) {
    stepsToDo.push(
      `Claude Code: the plugin ${CLAUDE_CODE_PLUGIN_REF} also adds a memory server if it is on. Run  claude plugin disable ${CLAUDE_CODE_PLUGIN_REF}`
    );
  } else {
    notes.push(...savedKeyNotes(now, runCommand));
  }
  return { stepsToDo, notes, ...(removed.pluginGone ? { pluginGone: true } : {}) };
}

/** Undefined when the file cannot be read. */
function hasUserServer(homeDir: string, name: string): boolean | undefined {
  try {
    return readUserServers(homeDir)[name] !== undefined;
  } catch {
    return undefined;
  }
}

/**
 * Add a server under a name that is free. True once Claude Code holds it, also when `claude`
 * was stopped at its time limit after the write. `input` is for `-`.
 */
function addUserServer(
  homeDir: string,
  name: string,
  json: string,
  runCommand: PluginCommandRunner,
  input?: string
): boolean {
  const args = ['mcp', 'add-json', name, json, '--scope', 'user'];
  const options = input === undefined ? CLAUDE_QUICK : { ...CLAUDE_QUICK, input };
  return runCommand('claude', args, options).code === 0 || hasUserServer(homeDir, name) === true;
}

/**
 * Take earlier entries away, then `write` the token file and the new entry. An entry must never
 * be there while that file holds the token of another bridge, because it sends what the file
 * holds to its own address. So on a failure an entry comes back only after its token did.
 */
function replaceUserServers(params: {
  homeDir: string;
  runCommand: PluginCommandRunner;
  earlier: ReadonlyArray<readonly [name: string, entry: unknown]>;
  /** Puts the files back itself when it fails. */
  write: () => void;
}): void {
  const { homeDir, runCommand, earlier, write } = params;
  const file = headersFile(homeDir);
  const readToken = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);
  const token = readToken();
  const gone: Array<readonly [name: string, entry: unknown]> = [];
  try {
    for (const [name, entry] of earlier) {
      runCommand('claude', removeArgs(name), CLAUDE_QUICK);
      if (hasUserServer(homeDir, name) !== false) {
        throw new InstallError(
          `Couldn't remove the earlier AutoMem server "${name}" via \`claude mcp remove\`.`,
          `Run  ${removeCommand(name)}  and re-run the installer.`
        );
      }
      gone.push([name, entry]);
    }
    write();
  } catch (error) {
    if (gone.length === 0) throw error;
    let tokenIsBack = false;
    try {
      tokenIsBack = readToken() === token;
      // Of no use without the new entry.
      if (!tokenIsBack && hasUserServer(homeDir, USER_SERVER) === false) fs.rmSync(file);
    } catch {
      // Then what reads the file stays away.
    }
    const lost = gone.filter(([name, entry]) => {
      if (!tokenIsBack && usesOwnHeadersFile(entry, homeDir)) return true;
      // An earlier entry may hold the REST API key: stdin only.
      return !addUserServer(homeDir, name, '-', runCommand, JSON.stringify(entry));
    });
    const [message, hint] =
      error instanceof InstallError
        ? [error.message, error.hint]
        : [`Couldn't set up the AutoMem server. ${printableCause(error) ?? ''}`.trim()];
    const state =
      lost.length > 0
        ? `The earlier AutoMem server ${lost.map(([name]) => `"${name}"`).join(' and ')} could not be put back.`
        : gone.length > 1
          ? 'The earlier ones are back in place.'
          : 'The earlier one is back in place.';
    const copies = keyCopiesNote(
      homeDir,
      lost.map(([, entry]) => entry)
    );
    throw new InstallError(
      `${message} ${state}`,
      [hint ?? 'Re-run the installer.', copies].filter(Boolean).join(' ')
    );
  }
}

/** Claude Code copies its config file by itself, so what an earlier entry held is still there. */
function keyCopiesNote(homeDir: string, gone: readonly unknown[]): string | undefined {
  if (!gone.some((entry) => entry !== undefined && holdsKey(JSON.stringify(entry)))) {
    return undefined;
  }
  return (
    'Claude Code: the earlier AutoMem server held a key or token. Claude Code keeps copies of its config file in ' +
    `${path.join(claudeFolder(homeDir), 'backups')}, and they may still hold it. You can delete them when you no longer need them.`
  );
}

const notRemovedStep = (names: readonly string[]) =>
  `Claude Code: could not remove the AutoMem server ${names.map((name) => `"${name}"`).join(' and ')}. ` +
  `Run  ${names.map((name) => removeCommand(name)).join('  and  ')}`;

export interface ClaudeServerRemoval extends PluginRemoval {
  /** The servers that are gone. */
  removed: string[];
  /** Ours by its record, but changed by hand since, so it stays. */
  keptEntry: boolean;
  /** One line for every entry of the user for the same bridge, which stays too. */
  others: string[];
  /** Said when a removed server held a key or token. */
  keyCopies?: string;
}

/**
 * Remove the server that setClaudeUserServer added, and in any case the token and the
 * record that the installer keeps. Runs nothing when it has neither. If Claude Code does
 * not remove the server, the record stays, so that a later run can.
 */
export function removeClaudeUserServer(params: ClaudeHome): ClaudeServerRemoval {
  const { homeDir, runCommand, dryRun } = params;
  const claudeHome = claudeFolder(homeDir);
  const result: ClaudeServerRemoval = {
    stepsToDo: [],
    removed: [],
    keptEntry: false,
    others: [],
  };
  if (!hasOwnedFiles(claudeHome)) return result;
  const owned = readOwnedEntry(claudeHome);
  let servers: Servers;
  try {
    servers = readUserServers(homeDir);
  } catch {
    // The token goes, and with the record left a later run finds the server.
    if (!dryRun) fs.rmSync(headersFile(homeDir), { force: true });
    result.stepsToDo.push(
      `Claude Code: could not read ${claudeUserConfigPath(homeDir)}. Fix that file, then run  ${removeCommand(owned?.server ?? USER_SERVER)}`
    );
    return result;
  }
  const names = ownUserServers(servers, homeDir);
  const failed = dryRun
    ? []
    : names.filter((name) => runCommand('claude', removeArgs(name), CLAUDE_QUICK).code !== 0);
  result.removed = names.filter((name) => !failed.includes(name));
  if (!dryRun) {
    result.keyCopies = keyCopiesNote(
      homeDir,
      result.removed.map((name) => servers[name])
    );
  }
  const recorded = owned?.server ?? USER_SERVER;
  result.keptEntry = servers[recorded] !== undefined && !names.includes(recorded);
  result.others = describeOtherBridgeEntries(servers, {
    configPath: claudeUserConfigPath(homeDir),
    owned,
    dryRun,
    isOwn: (entry) => usesOwnHeadersFile(entry, homeDir),
  });
  if (failed.length === 0) {
    removeOwnedFiles(claudeHome, [HEADERS_FILE], { dryRun, unreadableRecord: true });
  } else {
    fs.rmSync(headersFile(homeDir), { force: true });
    result.stepsToDo.push(notRemovedStep(failed));
  }
  return result;
}

/**
 * Remove every connection to the bridge that the installer can set up: the user-level
 * server, and the remote plugin with its token. Runs `claude` only where one is there.
 */
export function removeClaudeBridge(params: ClaudeHome): ClaudeServerRemoval {
  const { homeDir, runCommand, dryRun } = params;
  if (!hasRemotePlugin(homeDir)) return removeClaudeUserServer(params);
  const recorded = readOwnedEntry(claudeFolder(homeDir))?.server ?? USER_SERVER;
  let bridge: PluginBridge | undefined;
  let unreadable: string[] = [];
  try {
    bridge = readPluginBridge(homeDir, runCommand);
  } catch {
    unreadable = [
      `could not read ${claudeUserConfigPath(homeDir)}, so AutoMem cannot tell whether a server of yours in it is for the same MCP bridge as the remote plugin.`,
    ];
  }
  const result = removeClaudeUserServer(params);
  // Named already as the entry that the installer recorded.
  if (result.keptEntry) delete bridge?.others[recorded];
  const others = [...result.others, ...describeOthersOfPlugin(bridge, homeDir, dryRun)];
  const plugin: PluginRemoval = dryRun
    ? { stepsToDo: [], notes: ['[DRY RUN] Would remove the remote AutoMem plugin and its token'] }
    : removeRemotePlugin(listClaudePlugins(runCommand), params);
  result.stepsToDo.push(...plugin.stepsToDo);
  return {
    ...result,
    notes: plugin.notes,
    others: [...new Set(others), ...unreadable],
    ...(plugin.pluginGone ? { pluginGone: true } : {}),
  };
}

/**
 * What takes away the bridge connection that is there now, for a user to run when the
 * installer cannot start `claude`. Goes before anything that adds a server. Reads only.
 */
export function claudeBridgeRemovalCommands(homeDir: string): string[] {
  let servers: string[] = [];
  try {
    servers = ownUserServers(readUserServers(homeDir), homeDir);
  } catch {
    // Reported by what writes to that file.
  }
  return [
    // No slash command does this.
    ...servers.map((name) => `In a terminal: ${removeCommand(name)}`),
    ...(hasRemotePlugin(homeDir) ? [`/plugin uninstall ${CLAUDE_CODE_REMOTE_PLUGIN_REF}`] : []),
  ];
}

/**
 * Settings mode sets up the hooks and rules only, unless it connects to the bridge. Undefined
 * when Claude Code has a local AutoMem server already.
 */
export function localServerNote(homeDir: string): string | undefined {
  if (claudePluginEnabled(claudeFolder(homeDir), CLAUDE_CODE_PLUGIN_REF)) return undefined;
  try {
    if (Object.values(readUserServers(homeDir)).some((entry) => isAutoMemServerEntry(entry))) {
      return undefined;
    }
  } catch {
    return undefined; // There may be one.
  }
  return `Claude Code: add the local MCP server to ${claudeUserConfigPath(homeDir).replace(homeDir + path.sep, '~/')}, as its guide shows.`;
}

/**
 * What the project in `cwd` does to the choice this run made for the user: `use` is the
 * plugin that is on now, if any. Claude Code lets a project switch plugins on and off for
 * itself, and keeps servers for one project in the user's file. Reads only.
 */
export function claudeProjectSteps(params: {
  homeDir: string;
  cwd: string;
  use?: string;
  mcpUrl?: string;
  /** What findProjectBridgeServers found before the run, for every project. */
  ofEarlierBridge?: readonly ProjectServer[];
}): string[] {
  const { homeDir, cwd, use, mcpUrl, ofEarlierBridge = [] } = params;
  const stepsToDo: string[] = [];
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = path.resolve(cwd, '.claude', name);
    // In the home folder this is the user's own file.
    if (sameFile(file, path.join(claudeFolder(homeDir), 'settings.json'))) continue;
    let plugins: unknown;
    try {
      plugins = (JSON.parse(fs.readFileSync(file, 'utf8')) as Servers | null)?.enabledPlugins;
    } catch {
      continue; // No such file, or one that Claude Code cannot read either.
    }
    if (!isRecord(plugins)) continue;
    const settings = plugins;
    const changes = [CLAUDE_CODE_PLUGIN_REF, CLAUDE_CODE_REMOTE_PLUGIN_REF]
      .filter((ref) => typeof settings[ref] === 'boolean' && settings[ref] !== (ref === use))
      .map((ref) => `${ref} ${settings[ref] ? 'on' : 'off'}`);
    if (changes.length > 0) {
      stepsToDo.push(
        `Claude Code: ${file} switches ${changes.join(' and ')} for this project, which overrides this setup there. Remove that from the file.`
      );
    }
  }

  let projects: unknown;
  try {
    ({ projects } = readUserConfig(homeDir));
  } catch {
    return stepsToDo; // Reported by what writes to it.
  }
  if (!isRecord(projects)) return stepsToDo;
  const owned = readOwnedEntry(claudeFolder(homeDir));
  const named = new Set<string>();
  // Claude Code files them under the root of the git checkout, or else the folder itself.
  for (const folder of projectFolders(cwd)) {
    for (const [name, entry] of Object.entries(serversOf(projects[folder]))) {
      const isAutoMem =
        isAutoMemServerEntry(entry) ||
        [mcpUrl, owned?.url].some((url) => isForMcpBridge(entry, url));
      if (isAutoMem) named.add(projectServerStep(folder, name));
    }
  }
  for (const { folder, name, entry } of ofEarlierBridge) {
    if (isForMcpBridge(entry, mcpUrl) || !fs.existsSync(folder)) continue;
    named.add(projectServerStep(folder, name));
  }
  return [...stepsToDo, ...named];
}

const projectServerStep = (folder: string, name: string): string =>
  `Claude Code: the project ${folder} has an AutoMem server of its own, "${name}", so every memory tool can appear twice there. In that folder, run  ${removeCommand(name, 'local')}`;

function projectFolders(cwd: string): string[] {
  const folders = new Set([cwd]);
  try {
    folders.add(fs.realpathSync(cwd));
  } catch {
    // Gone: only its name is left.
  }
  for (let folder = [...folders].at(-1)!; ; folder = path.dirname(folder)) {
    if (fs.existsSync(path.join(folder, '.git'))) return [...folders.add(folder)];
    if (folder === path.dirname(folder)) return [...folders];
  }
}

/**
 * Whether the user's claude.ai connectors, which Claude Code also loads, hold this bridge.
 * Claude Code leaves a connector out of the list while the plugin or a server of the user has
 * the same URL. So ask before either is set up. The setting is for this one call, and it
 * takes away a plugin that an earlier run installed.
 */
export function hasClaudeAiConnector(mcpUrl: string, runCommand: PluginCommandRunner): boolean {
  const bridge = normalizeMcpUrl(mcpUrl);
  const withoutPlugin = { enabledPlugins: { [CLAUDE_CODE_REMOTE_PLUGIN_REF]: false } };
  const { code, stdout } = runCommand(
    'claude',
    ['--settings', JSON.stringify(withoutPlugin), 'mcp', 'list'],
    CLAUDE_SLOW
  );
  return (
    code === 0 &&
    stdout
      .split('\n')
      .some(
        (line) =>
          line.startsWith('claude.ai ') &&
          line.split(/\s+/).some((word) => isSameBridge(word, bridge))
      )
  );
}
