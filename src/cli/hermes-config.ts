import fs from 'fs';
import { parse as parseDotenv } from 'dotenv';
import os from 'os';
import path from 'path';
import { parse as parseYaml, parseDocument } from 'yaml';
import {
  AUTOMEM_API_KEY_NAMES,
  backupPath,
  copyConfigBackup,
  findDoubledAutoMemServers,
  hasInstallerShape,
  isAutoMemServerEntry,
  log,
  readApiKeyFrom,
  readEndpointFrom,
  sameEndpoint,
  sameMcpUrl,
} from './host-toolkit.js';
import type { RemoteConnection } from './connection.js';
import { type OwnedEntry, unusableRecordAdvice } from './ownership.js';
import { automemNpxArgs } from './templates.js';
import { InstallError } from './install-error.js';

export interface HermesPaths {
  home: string;
  configPath: string;
  /**
   * Where the AutoMem rules live. Hermes injects `<HERMES_HOME>/SOUL.md` into every
   * session (agent/prompt_builder.py `load_soul_md`).
   */
  soulPath: string;
  /**
   * Legacy rules location, kept only so install/uninstall can clean it up. Hermes reads
   * AGENTS.md from the session's working-directory chain (git root down to cwd), never
   * from HERMES_HOME, so rules written here were never loaded.
   */
  agentsPath: string;
}

interface AutoMemServerLimits {
  tools: {
    include: string[];
    resources: boolean;
    prompts: boolean;
  };
  sampling: {
    enabled: boolean;
  };
}

export interface AutoMemServerEntry extends AutoMemServerLimits {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface RemoteAutoMemServerEntry extends AutoMemServerLimits {
  url: string;
  auth?: 'oauth';
  headers?: Record<string, string>;
}

/**
 * What one run has changed. A file is backed up only before the first change that the run
 * makes to it: a later backup would hold what the run itself has written, maybe a new key.
 */
export interface HermesRun {
  envChanged?: boolean;
  configChanged?: boolean;
  /** The backup of config.yaml, once there is one. */
  configBackup?: string;
}

export interface UpsertOptions {
  run?: HermesRun;
  dryRun?: boolean;
  quiet?: boolean;
  onlyIfAutoMem?: boolean;
  /** The installer's record of its remote entry, read before anything was written. */
  owned?: OwnedEntry;
}

export type UpsertMethod = 'yaml' | 'dry-run';

export interface UpsertResult {
  method: UpsertMethod;
  changed: boolean;
}

/**
 * Parse a Hermes config document. Malformed YAML becomes an error that names the file and
 * the line and nothing else: the parser's own text repeats lines of the file, which can
 * hold a key. `parseDocument` collects most problems in `doc.errors` and finds a few, such
 * as an unknown alias, only when the document is read, so both are checked here.
 */
function parseHermesDocument(raw: string, configPath: string) {
  let line: number | undefined;
  try {
    const doc = parseDocument(raw);
    line = doc.errors[0]?.linePos?.[0].line;
    if (doc.errors.length === 0) {
      doc.toJS();
      return doc;
    }
  } catch {
    // Reported below, without the parser's text.
  }
  const at = line === undefined ? '' : ` (line ${line})`;
  throw new InstallError(
    `Failed to parse Hermes config at ${configPath}${at}. Fix the YAML syntax and re-run.`
  );
}

/** Write config.yaml. Returns the backup that it made first, if this run needed one. */
function saveHermesConfig(
  configPath: string,
  content: string,
  run: HermesRun = {}
): string | undefined {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const backup =
    fs.existsSync(configPath) && !run.configChanged ? backupPath(configPath) : undefined;
  if (backup) {
    copyConfigBackup(configPath, backup, true);
    run.configBackup = backup;
  }
  fs.writeFileSync(configPath, content, 'utf8');
  run.configChanged = true;
  return backup;
}

export function resolveHermesPaths(opts: { dir?: string } = {}): HermesPaths {
  const home = opts.dir ?? process.env.HERMES_HOME ?? path.join(os.homedir(), '.hermes');
  return {
    home,
    configPath: path.join(home, 'config.yaml'),
    soulPath: path.join(home, 'SOUL.md'),
    agentsPath: path.join(home, 'AGENTS.md'),
  };
}

/** The same on every connection. `delete_memory` is left out on purpose. */
function automemServerLimits(): AutoMemServerLimits {
  return {
    tools: {
      include: [
        'recall_memory',
        'store_memory',
        'associate_memories',
        'update_memory',
        'check_database_health',
      ],
      resources: false,
      prompts: false,
    },
    sampling: {
      enabled: false,
    },
  };
}

/** The dotenv name that holds the MCP bridge token. Never the REST key's name. */
export const HERMES_BRIDGE_TOKEN_NAME = 'AUTOMEM_MCP_TOKEN';

/** An entry for the MCP bridge. Hermes fills the header from its `.env`. */
export function buildRemoteAutoMemServerEntry(
  connection: RemoteConnection
): RemoteAutoMemServerEntry {
  return {
    url: connection.mcpUrl,
    ...(connection.auth === 'oauth'
      ? { auth: 'oauth' as const }
      : { headers: { 'X-API-Key': `\${${HERMES_BRIDGE_TOKEN_NAME}}` } }),
    ...automemServerLimits(),
  };
}

export function buildAutoMemServerEntry(endpoint: string, apiKey?: string): AutoMemServerEntry {
  const env: Record<string, string> = {
    AUTOMEM_API_URL: endpoint,
  };
  if (apiKey) {
    env.AUTOMEM_API_KEY = apiKey;
  } else {
    // Explicit blanks, not omission — the host layers this env over its own when it
    // launches the server, so an omitted key leaves a shell-exported one inherited by
    // a child pointed at a different endpoint. See buildGrokAutoMemServerEntry.
    for (const name of AUTOMEM_API_KEY_NAMES) env[name] = '';
  }
  return {
    command: 'npx',
    args: automemNpxArgs(),
    env,
    ...automemServerLimits(),
  };
}

export interface HermesCredentials {
  endpoint?: string;
  apiKey?: string;
}

function readCredentialsFromConfig(configPath: string): HermesCredentials {
  if (!fs.existsSync(configPath)) return {};
  let parsed: Record<string, unknown> | null;
  try {
    parsed = parseYaml(fs.readFileSync(configPath, 'utf8') || '{}') as Record<
      string,
      unknown
    > | null;
  } catch {
    return {};
  }
  const servers = isRecord(parsed?.mcp_servers)
    ? (parsed!.mcp_servers as Record<string, unknown>)
    : null;
  // The AutoMem MCP server is always registered under the `automem` key.
  const entry =
    servers && isRecord(servers.automem) ? (servers.automem as Record<string, unknown>) : null;
  const env = entry && isRecord(entry.env) ? (entry.env as Record<string, unknown>) : null;
  if (!env) return {};
  return {
    // Both deprecated aliases are honored on read — the runtime still accepts
    // AUTOMEM_ENDPOINT and AUTOMEM_API_TOKEN, so a hand-migrated or Railway-templated
    // config must survive a setup re-run instead of being reset to the default
    // endpoint or rewritten without its credential.
    endpoint: readEndpointFrom(env),
    apiKey: readApiKeyFrom(env),
  };
}

/**
 * Read the provider `.env`'s effective credentials.
 *
 * Parsed by dotenv, which is what Hermes itself loads this file with. The invariant
 * across this repo: a reader whose values drive a decision uses dotenv semantics,
 * while the writers stay line-based so comments and formatting survive a partial
 * update. Hand-parsing here unwrapped only double quotes and never stripped comments,
 * so `AUTOMEM_API_URL='https://x'` or a trailing `# comment` compared as a different
 * endpoint and a same-endpoint re-run deleted a valid key. Both deprecated aliases are
 * still honoured on read via the shared both-name readers.
 */
export function readCredentialsFromEnvFile(envPath: string): HermesCredentials {
  if (!fs.existsSync(envPath)) return {};
  const values = parseDotenv(fs.readFileSync(envPath, 'utf8'));
  return { endpoint: readEndpointFrom(values), apiKey: readApiKeyFrom(values) };
}

/**
 * Read AutoMem credentials already installed for Hermes so a re-run with no
 * explicit flags or env vars preserves them rather than overwriting with the
 * built-in default endpoint and a blank key. Reads the MCP server entry
 * (config.yaml `mcp_servers.automem.env`) first, then the provider `.env`;
 * both are written with identical values in `both` mode. Empty strings
 * normalize to `undefined` so they never satisfy a `??` fallback.
 *
 * Endpoint and key are returned **as a pair from one source**. Merging them
 * field-wise used to be possible — config endpoint plus `.env` key — and the two
 * files can describe different installs: switch the MCP config to endpoint A and a
 * provider `.env` still holding endpoint B's token makes `{A, B's key}` look like a
 * credential issued for A. `resolveInheritedApiKey` would then treat it as a valid
 * stored pair and write B's token into A's registration, which is precisely the
 * disclosure the pairing exists to prevent.
 */
export function readExistingHermesCredentials(paths: HermesPaths): HermesCredentials {
  const fromConfig = readCredentialsFromConfig(paths.configPath);
  const fromEnv = readCredentialsFromEnvFile(path.join(paths.home, '.env'));

  if (fromConfig.endpoint) {
    return {
      endpoint: fromConfig.endpoint,
      // The `.env` key is only the same credential when it was written for the same
      // endpoint — which is the normal case, since `both` mode writes both files with
      // identical values.
      apiKey:
        fromConfig.apiKey ??
        (sameEndpoint(fromEnv.endpoint, fromConfig.endpoint) ? fromEnv.apiKey : undefined),
    };
  }
  if (fromEnv.endpoint) return fromEnv;

  // Neither source names an endpoint, so there is no pair to keep whole. A stored key
  // with no stored endpoint is dropped downstream regardless.
  return { endpoint: undefined, apiKey: fromConfig.apiKey ?? fromEnv.apiKey };
}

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

/** The servers in the config. Fails on YAML that cannot be edited. */
export function readHermesServers(configPath: string): Record<string, unknown> {
  if (!fs.existsSync(configPath)) return {};
  const config: unknown = parseHermesDocument(
    fs.readFileSync(configPath, 'utf8'),
    configPath
  ).toJS();
  return isRecord(config) && isRecord(config.mcp_servers) ? config.mcp_servers : {};
}

/** The memory provider that Hermes is set to. */
export function readHermesMemoryProvider(configPath: string): unknown {
  if (!fs.existsSync(configPath)) return undefined;
  const text = fs.readFileSync(configPath, 'utf8');
  return parseHermesDocument(text, configPath).getIn(['memory', 'provider']);
}

/** Whether the config has an `automem` entry that is not ours, so that uninstall leaves it. */
export function hasForeignHermesServer(configPath: string, owned?: OwnedEntry): boolean {
  const entry = readHermesServers(configPath).automem;
  return (
    entry !== undefined &&
    entry !== null &&
    !isAutoMemServerEntry(entry, { name: 'automem', owned })
  );
}

/**
 * Whether Hermes does not start this server. It reads `enabled` only, also in these words.
 * A `0` without quotes is none of them: `hermes mcp list` calls that server disabled, but
 * the agent starts it.
 */
export function isHermesServerOff(entry: unknown): boolean {
  if (!isRecord(entry)) return false;
  const { enabled } = entry;
  return (
    enabled === false || (typeof enabled === 'string' && /^\s*(false|no|off|0)\s*$/i.test(enabled))
  );
}

/** Whether the installer provably wrote this entry for a local server, under any name. */
export const isOwnLocalHermesServer = (name: string, entry: unknown): boolean =>
  // Setup used to write under this name, in forms that changed over time.
  (name === 'memory' && isAutoMemServerEntry(entry)) ||
  ['key', undefined].some((key) => hasInstallerShape(entry, buildAutoMemServerEntry('url', key)));

/**
 * The names of the installer's own AutoMem servers beside `automem`, which have to go.
 * Refuses one that someone else wrote.
 */
export function findDoubledHermesServers(
  configPath: string,
  opts: { owned?: OwnedEntry; url?: string }
): string[] {
  return findDoubledAutoMemServers(readHermesServers(configPath), {
    configPath,
    name: 'automem',
    owned: opts.owned,
    mcpUrl: opts.url,
    isOwn: isOwnLocalHermesServer,
    isOff: (_name, entry) => isHermesServerOff(entry),
  });
}

/** The dotenv library of Hermes replaces this in every value, with or without quotes. */
const EXPANDED_IN_ENV = /\$\{[^}]*\}/;

/**
 * Whether header mode writes the token line to Hermes' `.env`: false when the line is
 * there already. Every server in the config can use that one name, so this refuses a run
 * that would change someone else's line, or send the token to another server.
 */
export function planHermesTokenLine(
  paths: HermesPaths,
  opts: {
    owned?: OwnedEntry;
    /** Undefined in a preview, which does not read it. */
    token?: string;
    /** Names of the servers that this run replaces or removes. */
    replaced: readonly string[];
  }
): boolean {
  const { token } = opts;
  const name = HERMES_BRIDGE_TOKEN_NAME;
  if (token && EXPANDED_IN_ENV.test(token)) {
    throw new InstallError(
      `Refusing to save the token of the MCP bridge for Hermes: it contains \${...}, which Hermes replaces when it reads its .env file. Use another token, or connect with --auth oauth.`
    );
  }
  const envPath = path.join(paths.home, '.env');
  const current = fs.existsSync(envPath)
    ? parseDotenv(fs.readFileSync(envPath, 'utf8'))[name]
    : undefined;
  const ours = opts.owned?.env === name;
  if (current && !ours) {
    // A preview cannot compare the values, so it cannot say that the run will stop.
    if (token === undefined || current === token) return false;
    throw new InstallError(
      `Refusing to change ${name} in ${envPath}: the installer did not write that line, and it holds another value. ` +
        'Another program may need it. Rename or remove the line, or connect with --auth oauth, then re-run.'
    );
  }
  if (current && current === token) return true;
  const user = Object.entries(readHermesServers(paths.configPath)).find(
    ([server, entry]) => !opts.replaced.includes(server) && JSON.stringify(entry)?.includes(name)
  );
  if (user) {
    throw new InstallError(
      `Refusing to set ${name} in ${envPath}: the MCP server "${user[0]}" in ${paths.configPath} uses that name, and would be sent the token of this MCP bridge. ` +
        'Give that server another variable, or connect with --auth oauth, then re-run.'
    );
  }
  return true;
}

/**
 * Refuse an entry under `name` that is neither ours nor, for a remote setup, already
 * set to the same bridge. Also fails on YAML that cannot be edited.
 */
export function assertReplaceableMcpServer(
  configPath: string,
  name: string,
  opts: { owned?: OwnedEntry; url?: string }
): void {
  const entry = readHermesServers(configPath)[name];
  if (entry === undefined || entry === null) return;
  if (opts.url !== undefined && isRecord(entry) && sameMcpUrl(entry.url, opts.url)) return;
  if (isAutoMemServerEntry(entry, { name, owned: opts.owned })) return;
  throw new InstallError(
    `Refusing to overwrite mcp_servers.${name} in ${configPath}: it points at a server that is not AutoMem. ` +
      (unusableRecordAdvice(path.dirname(configPath), name) ??
        'Rename or remove that entry, then re-run.')
  );
}

/**
 * Merge an MCP server entry into ~/.hermes/config.yaml under `mcp_servers.<name>`,
 * preserving comments and any other servers present. Returns true if the file
 * actually changed on disk.
 */
export function upsertViaYaml(
  configPath: string,
  name: string,
  entry: AutoMemServerEntry | RemoteAutoMemServerEntry,
  opts: UpsertOptions
): boolean {
  const existed = fs.existsSync(configPath);
  const raw = existed ? fs.readFileSync(configPath, 'utf8') : '';

  // Read existing entry (if any) to short-circuit no-op writes.
  let existing: unknown;
  try {
    const parsed = parseYaml(raw || '{}') as Record<string, unknown> | null;
    existing =
      parsed?.mcp_servers && typeof parsed.mcp_servers === 'object'
        ? ((parsed.mcp_servers as Record<string, unknown>)[name] ?? null)
        : null;
  } catch {
    existing = null;
  }

  if (deepEqual(existing, entry)) {
    log(`✓ Unchanged: ${path.basename(configPath)} (mcp_servers.${name})`, opts.quiet);
    return false;
  }

  // Seed an empty mcp_servers map when starting from scratch so setIn always
  // has a real Map node to traverse into. parseDocument preserves comments on
  // round-trip when the input is non-empty.
  const doc =
    raw.trim().length > 0
      ? parseHermesDocument(raw, configPath)
      : parseDocument('mcp_servers: {}\n');
  doc.setIn(['mcp_servers', name], doc.createNode(entry));
  // Force block-style serialization (`key:\n  value`) — Hermes' YAML loader
  // and most human readers expect block, not flow (`{key: value}`).
  const serialized = doc.toString({ collectionStyle: 'block' });

  if (opts.dryRun) {
    log(`[DRY RUN] Would write: ${configPath}`, opts.quiet);
    return false;
  }

  const backup = saveHermesConfig(configPath, serialized, opts.run);
  if (backup) log(`📦 Backup created: ${backup}`, opts.quiet);
  log(`✅ ${existed ? 'Updated' : 'Created'}: ${path.basename(configPath)}`, opts.quiet);
  return true;
}

/**
 * Register an MCP server into ~/.hermes/config.yaml. We write the YAML directly
 * rather than shelling out to `hermes mcp add`: the CLI's argparse `--args`
 * (nargs='*') cannot accept a value beginning with `-` (our entry needs
 * `npx -y @verygoodplugins/mcp-automem@latest`), and driving it via execSync would also
 * echo the API key to the terminal. Direct YAML editing is comment-preserving,
 * idempotent, and is exactly what `hermes mcp list` reads back.
 */
export async function upsertMcpServer(
  paths: HermesPaths,
  name: string,
  entry: AutoMemServerEntry | RemoteAutoMemServerEntry,
  opts: UpsertOptions = {}
): Promise<UpsertResult> {
  if (opts.dryRun) {
    log(`[DRY RUN] Would upsert mcp_servers.${name} in: ${paths.configPath}`, opts.quiet);
    return { method: 'dry-run', changed: false };
  }

  const changed = upsertViaYaml(paths.configPath, name, entry, opts);
  return { method: 'yaml', changed };
}

export function upsertHermesMemoryProvider(
  configPath: string,
  provider: string,
  opts: UpsertOptions = {}
): boolean {
  const existed = fs.existsSync(configPath);
  const raw = existed ? fs.readFileSync(configPath, 'utf8') : '';

  let existing: unknown;
  try {
    const parsed = parseYaml(raw || '{}') as Record<string, unknown> | null;
    existing =
      parsed?.memory && typeof parsed.memory === 'object'
        ? ((parsed.memory as Record<string, unknown>).provider ?? null)
        : null;
  } catch {
    existing = null;
  }

  if (existing === provider) {
    log(`✓ Unchanged: ${path.basename(configPath)} (memory.provider)`, opts.quiet);
    return false;
  }

  const doc =
    raw.trim().length > 0 ? parseHermesDocument(raw, configPath) : parseDocument('memory: {}\n');
  doc.setIn(['memory', 'provider'], provider);
  const serialized = doc.toString({ collectionStyle: 'block' });

  if (opts.dryRun) {
    log(`[DRY RUN] Would write memory.provider=${provider} in: ${configPath}`, opts.quiet);
    return false;
  }

  const backup = saveHermesConfig(configPath, serialized, opts.run);
  if (backup) log(`📦 Backup created: ${backup}`, opts.quiet);
  log(`✅ ${existed ? 'Updated' : 'Created'}: ${path.basename(configPath)}`, opts.quiet);
  return true;
}

/**
 * Remove an MCP server entry from ~/.hermes/config.yaml. Returns true if a
 * change was written.
 */
export function removeMcpServerEntry(
  configPath: string,
  name: string,
  opts: UpsertOptions = {}
): boolean {
  if (!fs.existsSync(configPath)) return false;
  const raw = fs.readFileSync(configPath, 'utf8');
  const doc = parseHermesDocument(raw, configPath);
  const servers = doc.getIn(['mcp_servers']);
  if (!servers || !doc.hasIn(['mcp_servers', name])) {
    return false;
  }
  const parsed = parseYaml(raw || '{}') as Record<string, unknown> | null;
  const entry =
    parsed?.mcp_servers && typeof parsed.mcp_servers === 'object'
      ? (parsed.mcp_servers as Record<string, unknown>)[name]
      : undefined;
  if (opts.onlyIfAutoMem && !isAutoMemServerEntry(entry, { name, owned: opts.owned })) {
    return false;
  }

  if (opts.dryRun) {
    log(`[DRY RUN] Would remove mcp_servers.${name} from: ${configPath}`, opts.quiet);
    return false;
  }

  doc.deleteIn(['mcp_servers', name]);
  const backup = saveHermesConfig(configPath, doc.toString({ collectionStyle: 'block' }), opts.run);
  log(`🗑️  Removed mcp_servers.${name} from ${path.basename(configPath)}`, opts.quiet);
  if (backup) log(`   Backup: ${backup}`, opts.quiet);
  return true;
}

export function removeHermesMemoryProvider(
  configPath: string,
  provider: string,
  opts: UpsertOptions = {}
): boolean {
  if (!fs.existsSync(configPath)) return false;
  const raw = fs.readFileSync(configPath, 'utf8');
  const doc = parseHermesDocument(raw, configPath);
  const current = doc.getIn(['memory', 'provider']);
  if (current !== provider) {
    return false;
  }

  if (opts.dryRun) {
    log(`[DRY RUN] Would clear memory.provider=${provider} from: ${configPath}`, opts.quiet);
    return false;
  }

  doc.setIn(['memory', 'provider'], '');
  const backup = saveHermesConfig(configPath, doc.toString({ collectionStyle: 'block' }), opts.run);
  log(`🗑️  Cleared memory.provider=${provider} from ${path.basename(configPath)}`, opts.quiet);
  if (backup) log(`   Backup: ${backup}`, opts.quiet);
  return true;
}
