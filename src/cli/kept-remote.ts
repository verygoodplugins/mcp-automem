import os from 'node:os';
import path from 'node:path';
import type { AgentClient } from './clients.js';
import {
  holdsKey,
  inlineTokenNote,
  isAutoMemServerEntry,
  isForMcpBridge,
  isRecord,
  sameMcpUrl,
} from './host-toolkit.js';
import { type OwnedEntry, unusableRecordAdvice } from './ownership.js';
import { AUTOMEM_NPX_COMMAND } from './templates.js';

// A host command that is run again without a server, to refresh the rules for example,
// says nothing about the connection. So it must not replace a remote one: with that, the
// API URL and key of an earlier local setup are gone, and the host would end on the
// default address without a key.

export interface KeptRemote {
  /** The name of the entry in the host's configuration. */
  name: string;
  /** Whether it is the bridge connection that the installer set up. */
  recorded: boolean;
  /** One line for the user. */
  text: string;
}

/** One word for a POSIX shell. */
export const shellWord = (value: string): string =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The host command that was run, without a server yet, and with the options that send it to
 * the same files again.
 */
export function sameHostCommand(
  host: AgentClient | 'copilot',
  options: { dir?: string; rules?: string; name?: string; mode?: string }
): string {
  const words = [
    ['--dir', options.dir && path.resolve(options.dir)],
    ['--rules', options.rules && path.resolve(options.rules)],
    ['--name', options.name],
    ['--mode', options.mode],
  ].flatMap(([flag, value]) => (flag && value ? [flag, shellWord(value)] : []));
  return [host, ...words].join(' ');
}

/** The `--dir` for a host's folder: none for the one that the command finds by itself. */
export function hostFolderFlag(home: string, defaultName: string, given?: string) {
  const isDefault = path.resolve(home) === path.join(os.homedir(), defaultName);
  return given === undefined && isDefault ? undefined : home;
}

const guidedSwitch = (host: string) =>
  `install --clients ${host} --transport stdio --target existing`;

/** How to go from a kept bridge to a local server. The command is last, to be pasted. */
export const localServerAdvice = (command: string, first = ''): string =>
  `To use a local server instead, ${first}set AUTOMEM_API_KEY to the API key of your AutoMem server and run: ` +
  `${AUTOMEM_NPX_COMMAND} ${command} --endpoint YOUR_API_URL`;

/** Kept too: the plugin of a host that has the bridge connection inside. */
export function keptRemotePlugin(host: AgentClient, ref: string, tool: string): KeptRemote {
  return {
    name: ref,
    recorded: true,
    text: `Kept the MCP bridge connection of the plugin ${ref} in ${tool}. ${localServerAdvice(guidedSwitch(host))}`,
  };
}

/**
 * The remote entry that such a run leaves as it is, if the host has one: the bridge that
 * the installer connected, also when the user renamed that entry since, or a remote
 * server of the user's own under our name.
 */
export function findKeptRemote(
  servers: Record<string, unknown>,
  options: {
    host: AgentClient | 'copilot';
    configPath: string;
    name: string;
    owned?: OwnedEntry;
    /** The command that sets up a local server. Without it: the guided installer. */
    switchCommand?: string;
    /** Another proof that an entry is the installer's own. */
    isOwn?: (entry: unknown) => boolean;
    /** The run adds no server itself, so there is no name to make free for one. */
    addsNoServer?: boolean;
  }
): KeptRemote | undefined {
  const { host, configPath, owned } = options;
  const remotes = Object.entries(servers).filter(
    ([, entry]) => isRecord(entry) && typeof entry.url === 'string'
  );
  const own = remotes.filter(
    ([, entry]) =>
      options.isOwn?.(entry) || (owned && isRecord(entry) && sameMcpUrl(entry.url, owned.url))
  );
  const ours = own.find(([name]) => name === options.name) ?? own[0];
  if (ours) {
    const [name, entry] = ours;
    // Only what is proven to be the installer's is replaced. For the rest a setup stops.
    const replaceable = name === owned?.server || options.isOwn?.(entry);
    return {
      name,
      recorded: true,
      text:
        `Kept the MCP bridge connection "${name}" in ${configPath}. ` +
        localServerAdvice(
          options.switchCommand ?? guidedSwitch(host),
          replaceable ? '' : 'remove that entry, '
        ),
    };
  }
  const { name } = options;
  if (!remotes.some(([it]) => it === name)) return undefined;
  const whose =
    name === owned?.server
      ? 'The installer wrote an entry with that name, but it was changed since.'
      : 'The installer did not write it.';
  const second =
    'It may be a second AutoMem server. With two, every memory tool appears twice, so keep only one.';
  const unusable = unusableRecordAdvice(path.dirname(configPath), name);
  const advice = options.addsNoServer
    ? `${second} ${unusable ?? whose}`
    : (unusable ?? `${whose} If it is not AutoMem, rename it and re-run to add AutoMem.`);
  return {
    name,
    recorded: false,
    text: `Left the remote MCP server "${name}" in ${configPath} as it is. ${advice}`,
  };
}

interface OtherBridgeEntryOptions {
  configPath: string;
  owned: Pick<OwnedEntry, 'server' | 'url'> | undefined;
  dryRun?: boolean;
  isOwn?: (entry: unknown) => boolean;
}

/**
 * For a run that removes the bridge connection of the installer: one line for every
 * other entry for that bridge. The record proves only the entry under its own name, so
 * these stay. `isOwn` is another proof that an entry is the installer's, and goes.
 */
export function describeOtherBridgeEntries(
  servers: Record<string, unknown>,
  options: OtherBridgeEntryOptions
): string[] {
  const { owned } = options;
  if (!owned) return [];
  const lines: string[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    if (name === owned.server || !isForMcpBridge(entry, owned.url)) continue;
    if (options.isOwn?.(entry)) continue;
    lines.push(
      `the MCP server "${name}" ${options.dryRun ? 'would be' : 'was'} left in ${options.configPath}. ` +
        'It is for the same MCP bridge, but the installer did not write an entry with that name. ' +
        inlineTokenNote(entry) +
        'If you do not need it, remove the entry yourself.'
    );
  }
  return lines;
}

/** The same, printed. Not silenced by --quiet: AutoMem is still connected, maybe with a token. */
export function warnAboutOtherBridgeEntries(
  servers: Record<string, unknown>,
  options: OtherBridgeEntryOptions
): boolean {
  const lines = describeOtherBridgeEntries(servers, options);
  for (const line of lines) console.warn(`Warning: ${line}`);
  return lines.length > 0;
}

/**
 * For uninstall, after it has removed what is provably the installer's: names each local
 * AutoMem server that stays under another name. It may be the installer's entry with a
 * change by the user, and hold the API key. Not silenced by --quiet.
 */
export function warnAboutOtherLocalEntries(
  servers: Record<string, unknown>,
  options: { configPath: string; name: string; dryRun?: boolean; isOwn(entry: unknown): boolean }
): boolean {
  const left = Object.entries(servers).filter(
    ([name, entry]) => name !== options.name && isAutoMemServerEntry(entry) && !options.isOwn(entry)
  );
  for (const [name, entry] of left) {
    const file =
      isRecord(entry) && isRecord(entry.env) ? entry.env.AUTOMEM_CONNECTION_FILE : undefined;
    console.warn(
      `Warning: the AutoMem server "${name}" ${options.dryRun ? 'would be' : 'was'} left in ${options.configPath}. ` +
        'It is not exactly what the installer writes, so it may be yours. ' +
        (typeof file === 'string' && file
          ? `It uses ${file}, so that file stays too, and it may hold a working API key. `
          : holdsKey(JSON.stringify(entry))
            ? 'It may still hold a working API key. '
            : '') +
        `If you do not need it, remove the entry yourself${file ? ' and run this command again' : ''}.`
    );
  }
  return left.length > 0;
}

/** For a run that has no address for the AutoMem API but the default. */
export function unknownApiError(what = 'A local connection'): Error {
  return new Error(
    `${what} uses the AutoMem API, and its address is not saved here. ` +
      'Set AUTOMEM_API_URL and AUTOMEM_API_KEY, then re-run.'
  );
}

/**
 * Stop a run that would write the default address, a server on this computer. A bridge
 * setup removes the saved API URL and key, so after one the default is only a guess, also
 * when the user has deleted the bridge entry since.
 */
export function assertApiKnown(owned: OwnedEntry | undefined, known: boolean): void {
  if (owned && !known) throw unknownApiError();
}
