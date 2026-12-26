import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeMcpUrl } from './connection.js';
import { isRecord } from './host-toolkit.js';
import { InstallError } from './install-error.js';

// What the installer keeps beside a host's config, in `<hostHome>/automem/`.
//
// A remote MCP entry is a bare URL: nothing in it says that this installer wrote
// it, and a hostname proves nothing. So the installer records the name and URL of
// the entry it wrote, and replaces or removes a remote entry only on a match.
//
// `hostHome` is the folder that holds the host's config, such as `~/.codex`.

const OWNER = 'mcp-automem';
const VERSION = 1;

/** The record at `<hostHome>/automem/mcp-entry.json`. Remote entries only; never a token. */
export interface OwnedEntry {
  owner: typeof OWNER;
  /** Higher in a record of a later installer. */
  version: number;
  /** Name of the entry in the host's list of MCP servers. */
  server: string;
  url: string;
  /** Name of the line that the installer wrote to the host's own `.env`. Hermes only. */
  env?: string;
}

/** What a writer records about its entry. */
type EntryToRecord = Pick<OwnedEntry, 'server' | 'url' | 'env'>;

const privateFolder = (hostHome: string) => path.join(hostHome, 'automem');
const recordPath = (hostHome: string) => path.join(privateFolder(hostHome), 'mcp-entry.json');

/** Like fs.existsSync, but sees a symlink itself, even one to nothing. */
function lstat(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function isRealFolder(folder: string): boolean {
  // For a symlink, lstat reports the link and not the folder behind it.
  return lstat(folder)?.isDirectory() ?? false;
}

type RecordState = 'missing' | 'foreign' | 'damaged' | 'newer' | OwnedEntry;

function readRecord(hostHome: string): RecordState {
  const file = recordPath(hostHome);
  if (!isRealFolder(privateFolder(hostHome)) || !lstat(file)?.isFile()) return 'missing';
  let record: unknown;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return 'damaged';
  }
  if (!isRecord(record) || record.owner !== OWNER) return 'foreign';
  const { version, server, url, env } = record;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < VERSION) {
    return 'damaged';
  }
  // A later installer may record more. The name and URL are enough to know its entry, so
  // that an older one can still replace and remove it.
  if (typeof server === 'string' && typeof url === 'string') {
    return { owner: OWNER, version, server, url, ...(typeof env === 'string' ? { env } : {}) };
  }
  return version > VERSION ? 'newer' : 'damaged';
}

export function readOwnedEntry(hostHome: string): OwnedEntry | undefined {
  const record = readRecord(hostHome);
  return typeof record === 'string' ? undefined : record;
}

/** Every file that the installer keeps in `automem/` for a remote entry. */
const TOKEN_FILES = ['mcp-headers.json', 'mcp-token'];
const REMOTE_FILES = ['mcp-entry.json', ...TOKEN_FILES];

/** Whether the installer connected this host to a bridge and has not removed all of it. */
export function hasOwnedFiles(hostHome: string): boolean {
  if (!isRealFolder(privateFolder(hostHome))) return false;
  const state = readRecord(hostHome);
  if (state !== 'missing' && state !== 'foreign') return true;
  return TOKEN_FILES.some((name) => lstat(path.join(privateFolder(hostHome), name))?.isFile());
}

/**
 * What the user has to do about a record that is there but says nothing, or undefined
 * when there is none. Without it the installer takes its own remote entry for a
 * stranger's, and neither replaces nor removes it.
 */
export function unusableRecordAdvice(hostHome: string, server: string): string | undefined {
  const state = readRecord(hostHome);
  if (state !== 'damaged' && state !== 'newer') return undefined;
  const folder = privateFolder(hostHome);
  const present = REMOTE_FILES.filter((name) => lstat(path.join(folder, name)));
  return (
    `${recordPath(hostHome)} ${state === 'newer' ? 'is from a later version of the AutoMem installer, which this one cannot read' : 'is damaged or cannot be read'}, ` +
    `so AutoMem cannot tell whether it set up the MCP server "${server}" in this tool's configuration. ` +
    `If that server is AutoMem, remove its entry. Then delete ${present.join(' and ')} in ${folder} and run this command again.`
  );
}

/**
 * Record a remote entry. Takes a URL only in the form normalizeMcpUrl returns, so
 * none with a token in it is ever stored. Refuses to replace a file that is not
 * such a record, or cannot be read as one, in a dry run too.
 */
export function writeOwnedEntry(
  hostHome: string,
  entry: EntryToRecord,
  options: { dryRun?: boolean } = {}
): void {
  if (normalizeMcpUrl(entry.url) !== entry.url) {
    throw new InstallError('The MCP bridge URL to record is not in its normalized form.');
  }
  const file = recordPath(hostHome);
  const advice = unusableRecordAdvice(hostHome, entry.server);
  if (advice) throw new InstallError(`Refusing to replace the record of the MCP server. ${advice}`);
  if (lstat(file)?.isFile() && !readOwnedEntry(hostHome)) {
    throw new InstallError(
      `Refusing to replace ${file}: AutoMem did not write it. Move it and re-run.`
    );
  }
  const record: OwnedEntry = {
    owner: OWNER,
    version: VERSION,
    server: entry.server,
    url: entry.url,
    ...(entry.env ? { env: entry.env } : {}),
  };
  writePrivateFile(file, `${JSON.stringify(record, null, 2)}\n`, options);
}

/** Paths of private files, given as file names inside `automem/`. */
function privatePaths(hostHome: string, names: readonly string[]): string[] {
  for (const name of names) {
    if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) {
      throw new InstallError('A private file to remove must be a file name inside automem/.');
    }
  }
  return names.map((name) => path.join(privateFolder(hostHome), name));
}

/** Delete those that are real files, then `automem/` if that leaves it empty. */
function removePrivateFiles(hostHome: string, files: readonly string[]): void {
  const folder = privateFolder(hostHome);
  if (!isRealFolder(folder)) return;
  for (const file of files) {
    if (lstat(file)?.isFile()) fs.unlinkSync(file);
  }
  try {
    fs.rmdirSync(folder);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
  }
}

/**
 * Remove the record and the named private files, then `automem/` if that leaves it
 * empty. `privateFiles` are file names inside `automem/`. Anything else in there
 * stays, and so do symlinks and a record that is not ours. A damaged record, or one of a
 * later installer that this one cannot read, goes only with `unreadableRecord`.
 */
export function removeOwnedFiles(
  hostHome: string,
  privateFiles: readonly string[],
  options: { dryRun?: boolean; unreadableRecord?: boolean } = {}
): void {
  const doomed = privatePaths(hostHome, privateFiles);
  if (options.dryRun) return;
  const state = readRecord(hostHome);
  const unreadable = state === 'damaged' || state === 'newer';
  if (typeof state !== 'string' || (unreadable && options.unreadableRecord)) {
    doomed.push(recordPath(hostHome));
  }
  removePrivateFiles(hostHome, doomed);
}

export interface RemoteEntryWrite {
  /** File name inside `automem/` to content, for a mode that keeps a credential there. */
  privateFiles?: Record<string, string>;
  /** Files of the modes this one replaces, deleted once the config is written. */
  stalePrivateFiles?: readonly string[];
  /**
   * Writes the entry into the host's config. Called with `dryRun` first, when it
   * must throw for an entry that is not ours to replace. Read the record before
   * this function runs: by the second call it already names the new URL.
   */
  writeConfig(step: { dryRun: boolean; quiet?: boolean }): void;
  dryRun?: boolean;
  quiet?: boolean;
}

/**
 * Write a remote entry in the one safe order: check everything, then the private
 * files, the record and the config. If a write fails, the files and the record go
 * back to what they were, so the entry already in the config keeps working.
 */
export function writeRemoteEntry(
  hostHome: string,
  entry: EntryToRecord,
  options: RemoteEntryWrite
): void {
  const { privateFiles = {}, dryRun, quiet } = options;
  const files = privatePaths(hostHome, Object.keys(privateFiles));
  const contents = Object.values(privateFiles);
  const stale = privatePaths(hostHome, options.stalePrivateFiles ?? []);

  writeOwnedEntry(hostHome, entry, { dryRun: true });
  files.forEach((file, index) => writePrivateFile(file, contents[index], { dryRun: true }));
  options.writeConfig({ dryRun: true, quiet: dryRun ? quiet : true });
  if (dryRun) return;

  const before = [...files, recordPath(hostHome)].map((file) => ({
    file,
    content: lstat(file)?.isFile() ? fs.readFileSync(file, 'utf8') : undefined,
  }));
  try {
    files.forEach((file, index) => writePrivateFile(file, contents[index]));
    writeOwnedEntry(hostHome, entry);
    options.writeConfig({ dryRun: false, quiet });
  } catch (error) {
    for (const { file, content } of before) {
      if (content !== undefined) writePrivateFile(file, content);
    }
    removePrivateFiles(
      hostHome,
      before.filter(({ content }) => content === undefined).map(({ file }) => file)
    );
    throw error;
  }
  removePrivateFiles(hostHome, stale);
}

/**
 * Write a file that may hold a credential: owner-only, replaced in one step, and
 * with no backup that would keep the old one. Makes the folder around it
 * owner-only too, so use it for files in `automem/` and not for a file that sits
 * directly in the host's own folder. Refuses symlinks, in a dry run too.
 */
export function writePrivateFile(
  file: string,
  content: string,
  options: { dryRun?: boolean } = {}
): void {
  const folder = path.dirname(file);
  if (lstat(folder) && !isRealFolder(folder)) {
    throw new InstallError(`Refusing to use ${folder}: it is a symlink or is not a directory.`);
  }
  const current = lstat(file);
  if (current?.isSymbolicLink()) throw new InstallError(`Refusing to replace the symlink ${file}.`);
  if (current && !current.isFile()) {
    throw new InstallError(`Refusing to replace ${file}: it is not a file.`);
  }
  if (options.dryRun) return;

  const posix = process.platform !== 'win32';
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (posix) fs.chmodSync(folder, 0o700);

  const temporary = path.join(folder, `.${path.basename(file)}-${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, content, 'utf8');
      if (posix) fs.fchmodSync(fd, 0o600);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
