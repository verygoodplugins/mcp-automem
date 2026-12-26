import fs from 'fs';
import os from 'os';
import path from 'path';
import { parse as parseToml, stringify as stringifyToml, TomlError } from 'smol-toml';
import {
  AUTOMEM_API_KEY_NAMES,
  backupPath,
  copyConfigBackup,
  escapeRegExp,
  findDoubledAutoMemServers,
  hasInstallerShape,
  isAutoMemServerEntry,
  log,
  readApiKeyFrom,
  readEndpointFrom,
  sameMcpUrl,
  withUserSettings,
} from './host-toolkit.js';
import { type OwnedEntry, unusableRecordAdvice } from './ownership.js';
import { automemNpxArgs } from './templates.js';
import { InstallError } from './install-error.js';

export const GROK_MCP_SERVER_NAME = 'memory';

/** Whether Codex or Grok Build does not start this server. Neither reads `disabled`. */
export const isTomlServerOff = (entry: unknown): boolean =>
  isRecord(entry) && entry.enabled === false;

export interface GrokPaths {
  home: string;
  configPath: string;
  agentsPath: string;
}

export interface GrokAutoMemServerEntry {
  command: string;
  args: string[];
  enabled: boolean;
  env: Record<string, string>;
  cwd?: string;
}

/** An entry for the MCP bridge. How a token reaches the header depends on the host. */
export interface RemoteTomlServerEntry {
  url: string;
  enabled: boolean;
  /** Codex: a command that prints the request headers as JSON. */
  http_headers_helper?: string;
  /** Codex: the environment variable that holds the token. */
  bearer_token_env_var?: string;
  /** Grok Build: a file that holds the token and nothing else. */
  bearer_token_file?: string;
}

export interface UpsertOptions {
  dryRun?: boolean;
  quiet?: boolean;
  onlyIfAutoMem?: boolean;
  /** The installer's record of its remote entry, read before anything was written. */
  owned?: OwnedEntry;
  /** The same TOML MCP table format is also used by Codex. */
  host?: 'Grok' | 'Codex';
  /** What the installer writes for a local server. Without it: the forms for Grok. */
  localShapes?: unknown[];
  /** Avoid reformatting a user-owned config when a verified splice is impossible. */
  preserveFormatting?: boolean;
}

export type UpsertMethod = 'toml' | 'dry-run';

export interface UpsertResult {
  method: UpsertMethod;
  changed: boolean;
}

export function resolveGrokPaths(opts: { dir?: string } = {}): GrokPaths {
  const home = opts.dir ?? process.env.GROK_HOME ?? path.join(os.homedir(), '.grok');
  return {
    home,
    configPath: path.join(home, 'config.toml'),
    agentsPath: path.join(home, 'AGENTS.md'),
  };
}

export function buildGrokAutoMemServerEntry(
  endpoint: string,
  apiKey?: string
): GrokAutoMemServerEntry {
  const env: Record<string, string> = {
    AUTOMEM_API_URL: endpoint,
    AUTOMEM_PROCESS_TAG: 'grok:memory',
  };
  if (apiKey) {
    env.AUTOMEM_API_KEY = apiKey;
  } else {
    // Rejection has to be written, not merely omitted. The host launches the server
    // with the entry's env layered over its own (`{...process.env, ...entry.env}`), so
    // omitting the key leaves a shell-exported one — issued for whatever endpoint that
    // shell names — inherited by a child whose URL this entry just pointed somewhere
    // else. An explicit blank shadows it; readAutoMemApiKeyFromEnv treats blank as
    // absent, so the server runs unauthenticated instead of authenticating to the
    // wrong host. Both names, since either one authenticates.
    for (const name of AUTOMEM_API_KEY_NAMES) env[name] = '';
  }
  return {
    command: 'npx',
    args: automemNpxArgs(),
    enabled: true,
    env,
  };
}

/** With a key and without one. */
const GROK_LOCAL_SHAPES = ['key', undefined].map((key) => buildGrokAutoMemServerEntry('url', key));

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  const ka = Object.keys(a as Record<string, unknown>).sort();
  const kb = Object.keys(b as Record<string, unknown>).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i]) return false;
    if (!deepEqual((a as Record<string, unknown>)[ka[i]], (b as Record<string, unknown>)[kb[i]])) {
      return false;
    }
  }
  return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Best-effort 0600. Windows and exotic filesystems have no POSIX mode to set. */
function restrictToOwner(filePath: string): void {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Non-POSIX platform; nothing to tighten.
  }
}

/**
 * Whether an mcp_servers entry carries an API key or a token.
 *
 * Secrecy is a property of the *file*, not of the entry being written, so every path
 * that touches config.toml has to consider both the incoming entry and whatever is
 * already on disk. Two ways to get this wrong, both real: a file that already holds a
 * key and is not being changed still needs tightening, and a backup taken while
 * removing or replacing a key still contains it.
 */
function entryHasApiKey(entry: unknown): boolean {
  if (!isRecord(entry)) return false;
  // Both supported credential names count. Reading only the canonical one reported
  // "no secret" for an entry authenticated with the deprecated AUTOMEM_API_TOKEN
  // alias, so its config and backups were left world-readable with a live token in
  // them.
  if (isRecord(entry.env) && readApiKeyFrom(entry.env) !== undefined) return true;
  // A hand-written remote entry can carry a token in the file itself. Ours never does.
  return (
    [entry.headers, entry.http_headers].some((it) => isRecord(it) && Object.keys(it).length > 0) ||
    typeof entry.bearer_token === 'string'
  );
}

/** Whether the entry under our name is ours. `configPath` is the file it is in. */
const isAutoMemMcpEntry = (entry: unknown, configPath: string, owned?: OwnedEntry): boolean =>
  isAutoMemServerEntry(entry, { name: GROK_MCP_SERVER_NAME, owned }) ||
  usesPrivateFile(entry, configPath);

/**
 * Whether an entry takes its token from the private file that the installer keeps in
 * `automem/` beside the config. That makes it ours whatever its name and URL are.
 */
export function usesPrivateFile(entry: unknown, configPath: string): boolean {
  if (!isRecord(entry)) return false;
  const file = (name: string) => path.join(path.dirname(configPath), 'automem', name);
  return (
    entry.http_headers_helper === codexHeadersHelper(file('mcp-headers.json')) ||
    entry.bearer_token_file === path.resolve(file('mcp-token'))
  );
}

/** The command that Codex runs to read its request headers from a private file. */
export function codexHeadersHelper(headersPath: string): string {
  return `cat '${headersPath.replaceAll("'", "'\\''")}'`;
}

function parseGrokDocument(
  raw: string,
  configPath: string,
  host = 'Grok'
): Record<string, unknown> {
  try {
    const parsed = parseToml(raw || '') as unknown;
    if (parsed === null || parsed === undefined) return {};
    if (!isRecord(parsed)) {
      throw new Error('root value must be a table');
    }
    return parsed;
  } catch (error) {
    // The parser's own text, and so its error as a `cause`, repeats lines of the file,
    // which can hold a key.
    const at = error instanceof TomlError ? ` (line ${error.line})` : '';
    throw new InstallError(
      `Failed to parse ${host} config at ${configPath}${at}. Fix the TOML syntax and re-run.`
    );
  }
}

const ANY_TABLE_HEADER = /^\s*\[/;

/**
 * Byte range of a server's `[mcp_servers.<name>]` table and its sub-tables, as line indices
 * into `lines`. Null when the entry is absent or expressed some other way (inline
 * table, dotted keys) — callers fall back to a whole-document rewrite.
 */
function locateServerTableLines(
  lines: string[],
  name: string
): { start: number; end: number } | null {
  const key = `["']?${escapeRegExp(name)}["']?`;
  const header = new RegExp(`^\\s*\\[mcp_servers\\.${key}\\]\\s*$`);
  const subtableHeader = new RegExp(`^\\s*\\[mcp_servers\\.${key}\\.[^\\]]+\\]\\s*$`);
  const start = lines.findIndex((line) => header.test(line));
  if (start === -1) return null;

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (!ANY_TABLE_HEADER.test(lines[i])) continue;
    // `[mcp_servers.memory.env]` and friends belong to the block we are replacing.
    if (subtableHeader.test(lines[i])) continue;
    end = i;
    break;
  }

  // Trim trailing blank lines back to the owning block so replacement doesn't
  // accumulate or swallow the separator before the next table. Comments there go with
  // the next table, and nothing else would notice their loss: they are not data.
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1])) end -= 1;
  return { start, end };
}

/** Serialize just the AutoMem entry, as its own `[mcp_servers.memory]` table block. */
function renderMemoryTableBlock(entry: Record<string, unknown>): string[] {
  return stringifyToml({ mcp_servers: { [GROK_MCP_SERVER_NAME]: entry } })
    .replace(/\n+$/, '')
    .split('\n');
}

/**
 * Rewrite the config by splicing only one server's table, leaving every other byte
 * of the user's config untouched.
 *
 * Grok configs are hand-maintained and carry things a parse/stringify round-trip
 * destroys: comments, multi-line `"""` subagent instructions (which collapse into
 * escaped one-liners), and array formatting. So the parsed document is used only to
 * decide *what* to write; the file itself is edited as text.
 *
 * Returns null when the splice can't be verified, so the caller can fall back.
 */
function spliceServerTable(
  raw: string,
  expected: Record<string, unknown>,
  name: string,
  next: string[]
): string | null {
  const lines = raw.split('\n');
  const located = locateServerTableLines(lines, name);

  let spliced: string[];
  if (located) {
    const before = lines.slice(0, located.start);
    const after = lines.slice(located.end);
    // Removing a table mid-file leaves the blank line that preceded it next to the
    // one that followed it. TOML ignores the extra blank, so the verify below would
    // accept it and every install/uninstall cycle would add another. Collapse the seam.
    if (
      next.length === 0 &&
      before.length > 0 &&
      after.length > 0 &&
      before[before.length - 1].trim() === '' &&
      after[0].trim() === ''
    ) {
      before.pop();
    }
    spliced = [...before, ...next, ...after];
  } else {
    // No existing table: append, keeping exactly one blank line as separator.
    const head = [...lines];
    while (head.length > 0 && head[head.length - 1].trim() === '') head.pop();
    spliced = head.length > 0 ? [...head, '', ...next] : [...next];
  }

  const candidate = `${spliced.join('\n').replace(/\n+$/, '')}\n`;

  // Verify by round-tripping: the spliced text must parse, and must parse to exactly
  // the document we intended. This is what makes the line-scanning above safe — a
  // table header matched inside a multi-line string would fail this check, not corrupt
  // the user's file.
  try {
    const reparsed = parseToml(candidate) as unknown;
    if (!isRecord(reparsed)) return null;
    if (!deepEqual(reparsed, expected)) return null;
    return candidate;
  } catch {
    return null;
  }
}

/** Whether the installer provably wrote this entry, under any name. */
export const isOwnTomlServer = (
  entry: unknown,
  configPath: string,
  opts: Pick<UpsertOptions, 'localShapes'> = {}
): boolean =>
  usesPrivateFile(entry, configPath) ||
  (opts.localShapes ?? GROK_LOCAL_SHAPES).some((shape) => hasInstallerShape(entry, shape));

function findDoubledTomlServers(
  doc: Record<string, unknown>,
  configPath: string,
  opts: Pick<UpsertOptions, 'owned' | 'localShapes' | 'host'> & { mcpUrl?: string }
): string[] {
  const listed = listDisabledServers(doc, opts.host);
  return findDoubledAutoMemServers(isRecord(doc.mcp_servers) ? doc.mcp_servers : {}, {
    configPath,
    name: GROK_MCP_SERVER_NAME,
    owned: opts.owned,
    mcpUrl: opts.mcpUrl,
    isOff: (name, other) => isTomlServerOff(other) || listed.includes(name),
    isOwn: (_name, other) => isOwnTomlServer(other, configPath, opts),
  });
}

/** The installer's own entries that a local setup removes. Their URL and key live on. */
export function readRemovedTomlServers(
  configPath: string,
  opts: Pick<UpsertOptions, 'owned' | 'localShapes' | 'host'>
): unknown[] {
  if (!fs.existsSync(configPath)) return [];
  const doc = parseGrokDocument(fs.readFileSync(configPath, 'utf8'), configPath, opts.host);
  const servers = isRecord(doc.mcp_servers) ? doc.mcp_servers : {};
  const listed = listDisabledServers(doc, opts.host);
  return findDoubledTomlServers(doc, configPath, opts).map((name) =>
    // In the one form that every reader knows.
    listed.includes(name) ? { ...(servers[name] as object), enabled: false } : servers[name]
  );
}

/**
 * Merge AutoMem into ~/.grok/config.toml under `mcp_servers.memory`, preserving
 * unrelated servers, top-level keys, and what the user added to the entry itself. Returns whether the file changed.
 */
export function upsertGrokMemoryServer(
  configPath: string,
  installerEntry: GrokAutoMemServerEntry | RemoteTomlServerEntry,
  opts: UpsertOptions = {}
): UpsertResult {
  const existed = fs.existsSync(configPath);
  const raw = existed ? fs.readFileSync(configPath, 'utf8') : '';
  // Parse even on dry runs: it is the only way to report add-vs-update-vs-unchanged
  // honestly, and a malformed config should fail the preview, not just the real run.
  const doc = parseGrokDocument(raw, configPath, opts.host);

  const servers = isRecord(doc.mcp_servers)
    ? { ...(doc.mcp_servers as Record<string, unknown>) }
    : {};
  const existing = servers[GROK_MCP_SERVER_NAME] ?? null;

  // `memory` is a plausible name for someone else's MCP server. Uninstall already
  // refuses to touch a non-AutoMem entry (`onlyIfAutoMem`); install must be just as
  // careful, or it silently destroys a working integration. Checked before the
  // dry-run branch so a preview surfaces the collision too.
  // An entry that already names the bridge being installed is no one else's either.
  const sameBridge =
    'url' in installerEntry && isRecord(existing) && sameMcpUrl(existing.url, installerEntry.url);
  if (existing !== null && !sameBridge && !isAutoMemMcpEntry(existing, configPath, opts.owned)) {
    throw new InstallError(
      `Refusing to overwrite mcp_servers.${GROK_MCP_SERVER_NAME} in ${configPath}: ` +
        'it points at a server that is not AutoMem. ' +
        (unusableRecordAdvice(path.dirname(configPath), GROK_MCP_SERVER_NAME) ??
          'Rename or remove that entry, then re-run — AutoMem will not replace it.')
    );
  }

  const mcpUrl = 'url' in installerEntry ? installerEntry.url : undefined;
  const doubled = findDoubledTomlServers(doc, configPath, { ...opts, mcpUrl });
  const entry = withUserSettings(installerEntry, existing ?? servers[doubled[0]]);

  // The file is secret-bearing if either side holds a key: the entry being written, or
  // what is already on disk (which the backup below will also contain).
  const holdsSecret = [existing, entry, ...doubled.map((name) => servers[name])].some(
    entryHasApiKey
  );

  if (deepEqual(existing, entry) && doubled.length === 0) {
    // Nothing to write, but a hand-written config carrying a key can still be 0644 —
    // returning early used to leave it that way.
    if (holdsSecret && !opts.dryRun) restrictToOwner(configPath);
    log(
      `✓ Unchanged: ${path.basename(configPath)} (mcp_servers.${GROK_MCP_SERVER_NAME})`,
      opts.quiet
    );
    return { method: opts.dryRun ? 'dry-run' : 'toml', changed: false };
  }

  servers[GROK_MCP_SERVER_NAME] = entry;
  doc.mcp_servers = servers;

  let spliced = existed
    ? spliceServerTable(raw, doc, GROK_MCP_SERVER_NAME, renderMemoryTableBlock(entry))
    : null;
  for (const name of doubled) {
    delete servers[name];
    if (spliced) spliced = spliceServerTable(spliced, doc, name, []);
  }
  if (existed && !spliced && opts.preserveFormatting) {
    throw new InstallError(
      `Could not update mcp_servers.memory in ${configPath} without changing unrelated formatting. ` +
        'Move the AutoMem entry into its own [mcp_servers.memory] table and re-run.'
    );
  }

  for (const name of doubled) {
    const did = opts.dryRun ? '[DRY RUN] Would remove' : 'Removing';
    log(`${did} the second AutoMem server, mcp_servers.${name}`, opts.quiet);
  }
  if (opts.dryRun) {
    const verb = existing ? 'update' : 'add';
    log(
      `[DRY RUN] Would ${verb} mcp_servers.${GROK_MCP_SERVER_NAME} in: ${configPath}`,
      opts.quiet
    );
    return { method: 'dry-run', changed: false };
  }

  if (existed && !spliced) {
    // Fall back loudly: the rewrite is correct but reformats the whole document,
    // dropping comments and collapsing multi-line strings.
    log(
      `⚠️  Could not edit mcp_servers.${GROK_MCP_SERVER_NAME} in place in ${path.basename(configPath)} — rewriting the whole file.`,
      opts.quiet
    );
    log(
      '   Comments and multi-line string formatting will be lost (a backup is kept).',
      opts.quiet
    );
  }
  const serialized = spliced ?? stringifyToml(doc);
  // A config carrying AUTOMEM_API_KEY is a secret file. Writing it under a typical 022
  // umask would leave it 0644 and readable by other local accounts, so match the 0600
  // treatment host-toolkit gives secret writes. `holdsSecret` covers the outgoing key
  // too: switching endpoints drops the key from the new entry, but `copyFileSync`
  // preserves the source mode, so the backup would keep the old credential world-readable.

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  if (existed) {
    const backup = backupPath(configPath);
    copyConfigBackup(configPath, backup, holdsSecret);
    log(`📦 Backup created: ${backup}`, opts.quiet);
  }
  if (holdsSecret && existed) restrictToOwner(configPath);
  fs.writeFileSync(
    configPath,
    serialized,
    holdsSecret ? { encoding: 'utf8', mode: 0o600 } : 'utf8'
  );
  // writeFileSync's mode only applies when it creates the file, so an existing
  // 0644 config keeps its permissions without this.
  if (holdsSecret) restrictToOwner(configPath);
  log(`✅ ${existed ? 'Updated' : 'Created'}: ${path.basename(configPath)}`, opts.quiet);
  return { method: 'toml', changed: true };
}

/**
 * Whether the config has an entry under our name that is not ours, so that uninstall
 * leaves it: the user replaced it, or changed its address.
 */
export function hasForeignMemoryServer(
  configPath: string,
  opts: Pick<UpsertOptions, 'owned' | 'host'>
): boolean {
  if (!fs.existsSync(configPath)) return false;
  const doc = parseGrokDocument(fs.readFileSync(configPath, 'utf8'), configPath, opts.host);
  const entry = isRecord(doc.mcp_servers) ? doc.mcp_servers[GROK_MCP_SERVER_NAME] : undefined;
  return entry !== undefined && !isAutoMemMcpEntry(entry, configPath, opts.owned);
}

/**
 * Remove `mcp_servers.memory` when it points at AutoMem (or always when onlyIfAutoMem is
 * false), and an entry under any name that is provably the installer's. Returns true if a
 * change was written.
 */
export function removeGrokMemoryServer(configPath: string, opts: UpsertOptions = {}): boolean {
  if (!fs.existsSync(configPath)) return false;
  const raw = fs.readFileSync(configPath, 'utf8');
  const doc = parseGrokDocument(raw, configPath, opts.host);
  if (!isRecord(doc.mcp_servers)) return false;

  const servers = { ...doc.mcp_servers };
  const doomed = Object.entries(servers).filter(([name, entry]) =>
    name === GROK_MCP_SERVER_NAME
      ? !opts.onlyIfAutoMem || isAutoMemMcpEntry(entry, configPath, opts.owned)
      : isOwnTomlServer(entry, configPath, opts)
  );
  if (doomed.length === 0) return false;
  const label = doomed.map(([name]) => `mcp_servers.${name}`).join(' and ');

  if (opts.dryRun) {
    log(`[DRY RUN] Would remove ${label} from: ${configPath}`, opts.quiet);
    return false;
  }

  // Splice out just the AutoMem table so the rest of the config keeps its comments
  // and formatting; fall back to a full rewrite only when that can't be verified.
  let spliced: string | null = raw;
  for (const [name] of doomed) {
    delete servers[name];
    if (Object.keys(servers).length === 0) delete doc.mcp_servers;
    else doc.mcp_servers = servers;
    if (spliced !== null) spliced = spliceServerTable(spliced, doc, name, []);
  }
  if (spliced === null && opts.preserveFormatting) {
    throw new InstallError(
      `Could not remove ${label} from ${configPath} without changing unrelated formatting.`
    );
  }
  if (spliced === null) {
    log(
      `⚠️  Could not remove ${label} in place in ${path.basename(configPath)} — rewriting the whole file.`,
      opts.quiet
    );
    log(
      '   Comments and multi-line string formatting will be lost (a backup is kept).',
      opts.quiet
    );
  }

  const backup = backupPath(configPath);
  const holdsSecret = doomed.some(([, entry]) => entryHasApiKey(entry));
  copyConfigBackup(configPath, backup, holdsSecret);
  // Uninstalling a keyed entry leaves the credential in the backup, and copyFileSync
  // preserves the source's mode — so a 0644 config yields a 0644 copy of the secret.
  if (holdsSecret) restrictToOwner(configPath);
  fs.writeFileSync(configPath, spliced ?? stringifyToml(doc), 'utf8');
  log(`🗑️  Removed ${label} from ${path.basename(configPath)}`, opts.quiet);
  log(`   Backup: ${backup}`, opts.quiet);
  return true;
}

export function readGrokServers(configPath: string): Record<string, unknown> {
  if (!fs.existsSync(configPath)) return {};
  const { mcp_servers: servers } = parseGrokDocument(
    fs.readFileSync(configPath, 'utf8'),
    configPath
  );
  return isRecord(servers) ? servers : {};
}

/**
 * Grok's top-level `disabled_mcp_servers` list wins over a server's own `enabled`
 * flag, so a config can carry a perfectly valid `[mcp_servers.memory]` that Grok
 * never loads. Returns the list so callers can warn instead of reporting success.
 */
export function readDisabledMcpServers(configPath: string): string[] {
  if (!fs.existsSync(configPath)) return [];
  let parsed: Record<string, unknown>;
  try {
    parsed = parseGrokDocument(fs.readFileSync(configPath, 'utf8'), configPath);
  } catch {
    return [];
  }
  return listDisabledServers(parsed);
}

/** Only Grok reads this list. Codex starts a server that is named in it. */
function listDisabledServers(
  doc: Record<string, unknown>,
  host: UpsertOptions['host'] = 'Grok'
): string[] {
  if (host !== 'Grok') return [];
  const disabled = doc.disabled_mcp_servers;
  if (!Array.isArray(disabled)) return [];
  return disabled.filter((name): name is string => typeof name === 'string');
}

export interface GrokCredentials {
  endpoint?: string;
  apiKey?: string;
  /** The entry is switched off. */
  off?: boolean;
}

/**
 * Read AutoMem credentials already installed for Grok so a re-run with no
 * explicit flags preserves them rather than overwriting with defaults.
 */
export function readExistingGrokCredentials(configPath: string): GrokCredentials {
  if (!fs.existsSync(configPath)) return {};
  let parsed: Record<string, unknown>;
  try {
    parsed = parseGrokDocument(fs.readFileSync(configPath, 'utf8'), configPath);
  } catch {
    return {};
  }
  const servers = isRecord(parsed.mcp_servers)
    ? (parsed.mcp_servers as Record<string, unknown>)
    : null;
  const entry =
    servers && isRecord(servers[GROK_MCP_SERVER_NAME])
      ? (servers[GROK_MCP_SERVER_NAME] as Record<string, unknown>)
      : null;
  const env = entry && isRecord(entry.env) ? (entry.env as Record<string, unknown>) : null;
  if (!env) return {};
  return {
    // Both supported names are read, and the result is canonical: the entry this
    // install rewrites always writes AUTOMEM_API_KEY. Reading only the canonical name
    // meant a flagless re-run over an install authenticated with the deprecated
    // AUTOMEM_API_TOKEN alias found no key and replaced the entry without one,
    // silently turning a working install into an unauthenticated one.
    endpoint: readEndpointFrom(env),
    apiKey: readApiKeyFrom(env),
    ...(isTomlServerOff(entry) || listDisabledServers(parsed).includes(GROK_MCP_SERVER_NAME)
      ? { off: true }
      : {}),
  };
}
