import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';
import { isDeepStrictEqual } from 'node:util';
import { describeNonHttpUrl } from '../endpoint-classifier.js';
import { normalizeAutoMemEndpoint, sameAutoMemEndpoint } from '../env.js';
import { normalizeMcpUrl } from './connection.js';
import { InstallError } from './install-error.js';
import { AUTOMEM_NPX_PACKAGE, DEFAULT_AUTOMEM_API_URL } from './templates.js';

export interface CommonOptions {
  dryRun?: boolean;
  quiet?: boolean;
  targetDir?: string;
  projectName?: string;
  yes?: boolean;
  /**
   * The run names no server, so a remote entry that the host has stays. Set by the host
   * commands; the guided installer always knows which server the user chose.
   */
  keepRemote?: boolean;
}

export function log(message: string, quiet?: boolean): void {
  if (!quiet) {
    console.log(message);
  }
}

/**
 * A plain JSON object — not null, not an array. The predicate every host config
 * reader needs before indexing into parsed JSON, kept here so the hosts share one
 * definition rather than each carrying a private copy.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether two paths name the same file. Resolves symlinks: a home folder or a rules file can
 * be one, and the same file is then spelled in two ways. A file that does not exist yet, the
 * normal case on a first install, is found by its folder, so that a symlinked `~/.grok` still
 * matches a path through its real directory.
 */
export function sameFile(a: string, b: string): boolean {
  const real = (file: string): string => {
    try {
      return fs.realpathSync(file);
    } catch {
      try {
        return path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
      } catch {
        return path.resolve(file);
      }
    }
  };
  return real(a) === real(b);
}

export function normalizeEndpoint(value: string): string {
  return normalizeAutoMemEndpoint(value);
}

/**
 * Endpoint equality as the API client sees it: AutoMemClient strips trailing slashes,
 * so `https://x` and `https://x/` are the same server. Shared because credential
 * pairing depends on it — a key must never follow a "changed" endpoint that is only
 * spelled differently, and must never ride along to one that genuinely differs.
 * The rule lives in `src/env.ts` so the server pairs the plugin key the same way.
 */
export function sameEndpoint(a?: string, b?: string): boolean {
  return sameAutoMemEndpoint(a ?? '', b ?? '');
}

/**
 * Whether two addresses name the same MCP bridge. A bridge also answers with a trailing
 * slash and at /mcp/sse, and a hand-written entry may use either. Never throws: an
 * address that no bridge can have equals only itself.
 */
export function sameMcpUrl(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a === b) return true;
  try {
    return normalizeMcpUrl(a) === normalizeMcpUrl(b);
  } catch {
    return false;
  }
}

/**
 * Whether a server entry connects to this MCP bridge, also with a query or a fragment behind
 * the address. Only for finding the user's own entries: the installer never writes such an
 * address, so one is no proof that an entry is the installer's. Use sameMcpUrl for that.
 */
export const isForMcpBridge = (entry: unknown, url: string | undefined): boolean =>
  url !== undefined &&
  isRecord(entry) &&
  typeof entry.url === 'string' &&
  (sameMcpUrl(entry.url, url) || sameMcpUrl(entry.url.split(/[?#]/)[0], url));

const CREDENTIAL_NAME = /authorization|token|key|secret|cookie/i;
const withoutVariables = (value: string): string => value.replace(/\$\{[^}]*\}/g, '');

/**
 * A sentence with a space behind it when the entry itself holds what may be a key or a token,
 * and not the name of a variable for it. Never a part of the value. Else an empty text.
 */
export function inlineTokenNote(entry: unknown): string {
  if (!isRecord(entry)) return '';
  if (typeof entry.url === 'string') {
    const query = withoutVariables(entry.url).split(/[?#]/).slice(1);
    if (query.some((part) => /=[^&]|^[^=&]+$/.test(part)))
      return 'The address in it has a query, which may hold a working token. ';
  }
  const inHeaders = [entry.headers, entry.http_headers].some(
    (headers) =>
      isRecord(headers) &&
      Object.entries(headers).some(
        ([name, value]) =>
          CREDENTIAL_NAME.test(name) &&
          typeof value === 'string' &&
          withoutVariables(value)
            .replace(/^\s*(bearer|basic)\b/i, '')
            .trim() !== ''
      )
  );
  const holds =
    inHeaders ||
    (typeof entry.bearer_token === 'string' && entry.bearer_token !== '') ||
    (isRecord(entry.env) && readApiKeyFrom(entry.env) !== undefined);
  return holds ? 'It may still hold a working token. ' : '';
}

/**
 * The two names AutoMem accepts for the same credential. `AUTOMEM_API_KEY` is
 * canonical (the service and its docs standardized on `_KEY`); `AUTOMEM_API_TOKEN`
 * is the deprecated alias the Railway template, the SSE sidecar, and existing
 * deploys still set, so every reader has to accept it — see `src/env.ts`. Ordered:
 * callers take the first match, so the canonical name wins when both are present.
 */
export const AUTOMEM_API_KEY_NAMES = ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN'] as const;

/** The two names AutoMem accepts for the endpoint, canonical first. */
export const AUTOMEM_ENDPOINT_NAMES = ['AUTOMEM_API_URL', 'AUTOMEM_ENDPOINT'] as const;

function firstNonEmpty(
  source: Record<string, unknown> | undefined,
  names: readonly string[]
): string | undefined {
  if (!source) return undefined;
  for (const name of names) {
    const value = String(source[name] ?? '').trim();
    if (value) return value;
  }
  return undefined;
}

/** The API key an env-like record carries, under either supported name. */
export function readApiKeyFrom(source?: Record<string, unknown>): string | undefined {
  return firstNonEmpty(source, AUTOMEM_API_KEY_NAMES);
}

/** The endpoint an env-like record carries, under either supported name. */
export function readEndpointFrom(source?: Record<string, unknown>): string | undefined {
  return firstNonEmpty(source, AUTOMEM_ENDPOINT_NAMES);
}

export interface InheritedApiKeyInputs {
  /** The endpoint this run will write. */
  endpoint: string;
  /** `--api-key`. An explicit flag is the operator naming the credential for this run. */
  explicitKey?: string;
  /** Endpoint already registered for this host, if any. */
  storedEndpoint?: string;
  /** Key already registered for this host, if any. */
  storedKey?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Resolve which API key a host install should write, pairing every *inherited* key
 * with the endpoint it was issued for.
 *
 * A key belongs to its endpoint. Handing one to a different server discloses the
 * secret to a host that was never meant to have it, and this has now been filed
 * against three separate callers, so the rule lives here rather than in each host.
 *
 * Precedence: explicit flag, then environment, then whatever is already installed.
 *
 * The two inherited sources are deliberately *not* symmetric:
 *
 *  - An env key with **no** env endpoint stands. A bare `export AUTOMEM_API_KEY` is
 *    a normal way to carry a credential; it is bound to nothing, so it cannot be
 *    bound to the wrong thing.
 *  - A stored key with **no** stored endpoint is dropped. A host config entry that
 *    names a key but no URL is malformed, and guessing that it meant the endpoint
 *    chosen for *this* run is exactly the disclosure this function exists to prevent.
 *
 * `CLAUDE_PLUGIN_OPTION_*` is intentionally not read here. Claude Code does not
 * pass plugin options to a stdio MCP server by itself; the plugin's `.mcp.json`
 * maps them into the memory server's environment, where `src/env.ts` pairs the
 * key with `CLAUDE_PLUGIN_OPTION_API_URL`. An installer that inherited them would
 * pick up a key whose paired URL it never consults. No installer flow puts them in
 * its own environment. The Codex and Cursor configs it writes blank them, and the
 * Claude Code plugin gets them only through its .mcp.json mapping of the saved
 * plugin options.
 */
export function resolveInheritedApiKey(inputs: InheritedApiKeyInputs): string | undefined {
  const explicit = inputs.explicitKey?.trim();
  if (explicit) return explicit;

  const env = inputs.env ?? process.env;
  const envKey = readApiKeyFrom(env);
  if (envKey) {
    const envEndpoint = readEndpointFrom(env);
    // Unbound key: nothing to mismatch against.
    if (!envEndpoint) return envKey;
    if (sameEndpoint(envEndpoint, inputs.endpoint)) return envKey;
  }

  const storedKey = inputs.storedKey?.trim();
  if (storedKey && sameEndpoint(inputs.storedEndpoint, inputs.endpoint)) {
    return storedKey;
  }

  return undefined;
}

/**
 * Refuses an `--endpoint` that is no http or https URL, such as a placeholder that was pasted
 * unchanged. For the start of a setup, before it reads or writes anything.
 */
export function assertEndpointFlag(endpoint: string | undefined): void {
  const problem = endpoint?.trim() ? describeNonHttpUrl(endpoint) : undefined;
  if (problem) throw new InstallError(problem);
}

/** The API URL and key that one entry in a host's config holds. */
export interface SavedApi {
  endpoint?: string;
  apiKey?: string;
  /** The entry is switched off, so its values were not in use. */
  off?: boolean;
}

/** What an entry with its connection in `env` holds. */
export function readSavedApi(entry: unknown): SavedApi {
  const env = isRecord(entry) && isRecord(entry.env) ? entry.env : undefined;
  return { endpoint: readEndpointFrom(env), apiKey: readApiKeyFrom(env) };
}

/**
 * The API URL and key for a local server: from this run, else from the entry that it
 * replaces, else from the entries that it removes. `saved` holds the last two in that
 * order. A saved key counts only for its own URL. Two saved entries that disagree stop a
 * run that has to choose between them. One that is switched off never does, and its values
 * are used only when nothing else has any. `known` is false when only the default is left.
 */
export function resolveLocalApi(options: {
  endpoint?: string;
  apiKey?: string;
  configPath: string;
  saved: readonly SavedApi[];
}): { endpoint: string; apiKey?: string; known: boolean } {
  const all = options.saved.filter((it) => it.endpoint);
  const on = all.filter((it) => !it.off);
  const saved = on.length > 0 ? on : all.slice(0, 1);
  const assertAgree = (agree: boolean) => {
    if (agree) return;
    throw new InstallError(
      `The AutoMem servers saved for ${options.configPath} have different API URLs or keys, and this run would keep only one. ` +
        'Set AUTOMEM_API_URL and AUTOMEM_API_KEY to the ones to use, or remove the other server, then re-run.'
    );
  };
  const given = options.endpoint?.trim() || readEndpointFrom(process.env);
  if (!given) assertAgree(saved.every((it) => sameEndpoint(it.endpoint, saved[0].endpoint)));
  const chosen = given || saved[0]?.endpoint;
  const endpoint = chosen || DEFAULT_AUTOMEM_API_URL;
  const known = Boolean(chosen);
  const apiKey = resolveInheritedApiKey({ endpoint, explicitKey: options.apiKey });
  if (apiKey) return { endpoint, apiKey, known };
  const keys = new Set(
    saved.filter((it) => sameEndpoint(it.endpoint, endpoint)).flatMap((it) => it.apiKey ?? [])
  );
  assertAgree(keys.size <= 1);
  const last = all.find((it) => it.apiKey && sameEndpoint(it.endpoint, endpoint));
  return { endpoint, apiKey: [...keys][0] ?? last?.apiKey, known };
}

/**
 * Whether an MCP server entry is AutoMem's, and therefore ours to replace or remove.
 *
 * Matched on identity, never on free text: an earlier version serialized the whole
 * entry (env values included) and searched it for `mcp-automem`, so an unrelated
 * server pointing at a host like `https://mcp-automem.internal` was classified as
 * ours and could be overwritten by setup or deleted by uninstall.
 *
 * Two things count as identity:
 *  - the package in `command`/`args` — the npm alias for the exact release, which we
 *    write, and `node /path/to/mcp-automem/dist/index.js`, what a linked dev checkout
 *    looks like. Matched as a whole path segment, so `mcp-automem.internal` does not
 *    qualify. An npm version or dist-tag suffix is part of the spec npm documents
 *    (`npm exec -- <pkg>[@<version>]`), so a pinned `…/mcp-automem@0.15.0` is the same
 *    package — without this, setup refuses to update a pinned entry and uninstall
 *    skips it.
 *  - AutoMem's own env var *names*. Hand-written entries legitimately vary the
 *    command, and a foreign server that sets `AUTOMEM_API_URL` itself is
 *    indistinguishable from AutoMem anyway. Names only — never values.
 *
 * A remote entry is a bare URL and has neither. It is ours only when `ownership`
 * says so: the entry's `name` and URL both equal the record the installer keeps
 * beside the host's config (`readOwnedEntry` in ownership.ts).
 */
const AUTOMEM_PACKAGE_SEGMENT = /(^|[/\\])(@verygoodplugins[/\\])?mcp-automem(@[^/\\]+)?([/\\]|$)/;

const AUTOMEM_ENV_KEYS: readonly string[] = [
  ...AUTOMEM_ENDPOINT_NAMES,
  ...AUTOMEM_API_KEY_NAMES,
  'AUTOMEM_CONNECTION_FILE',
  'AUTOMEM_PROCESS_TAG',
];

export function isAutoMemServerEntry(
  entry: unknown,
  ownership?: { name: string; owned?: { server: string; url: string } }
): boolean {
  if (!isRecord(entry)) return false;
  const record = entry;

  const candidates: string[] = [];
  if (typeof record.command === 'string') candidates.push(record.command);
  if (Array.isArray(record.args)) {
    for (const arg of record.args) {
      if (typeof arg === 'string') candidates.push(arg);
    }
  }
  if (candidates.some((value) => AUTOMEM_PACKAGE_SEGMENT.test(value))) return true;

  const env = record.env;
  if (
    isRecord(env) &&
    AUTOMEM_ENV_KEYS.some((name) => Object.prototype.hasOwnProperty.call(env, name))
  ) {
    return true;
  }

  const owned = ownership?.owned;
  return (
    owned !== undefined && ownership?.name === owned.server && sameMcpUrl(record.url, owned.url)
  );
}

/**
 * Whether an entry is exactly what the installer writes for a local server, whatever its
 * API URL and key are. `shape` is such an entry. Anything a user added makes it theirs.
 */
export function hasInstallerShape(entry: unknown, shape: unknown): boolean {
  const comparable = (value: unknown): unknown => {
    if (!isRecord(value) || !isRecord(value.env)) return undefined;
    const env = { ...value.env };
    if (typeof env.AUTOMEM_API_URL === 'string') env.AUTOMEM_API_URL = 'url';
    if (typeof env.AUTOMEM_API_KEY === 'string' && env.AUTOMEM_API_KEY) env.AUTOMEM_API_KEY = 'key';
    // Older installers wrote @latest. Only normalize that and our versioned
    // alias, so a user-supplied direct pin still protects a customized entry.
    let { args } = value;
    if (
      value.command === 'npx' &&
      Array.isArray(args) &&
      args.length === 2 &&
      args[0] === '-y' &&
      typeof args[1] === 'string' &&
      (args[1] === '@verygoodplugins/mcp-automem@latest' ||
        /^automem-server@npm:@verygoodplugins\/mcp-automem@\d+\.\d+\.\d+$/.test(args[1]))
    ) {
      args = ['-y', AUTOMEM_NPX_PACKAGE];
    }
    // Through JSON, because a parser may give its objects another prototype.
    return JSON.parse(JSON.stringify({ ...value, args, env }));
  };
  const own = comparable(shape);
  return own !== undefined && isDeepStrictEqual(comparable(entry), own);
}

/**
 * The names of the AutoMem servers that have to go when AutoMem is written under `name`,
 * because each one would load the same tools again. Those are the installer's own. Any
 * other is the user's to remove, so it stops the run. Call this before any change.
 */
export function findDoubledAutoMemServers(
  servers: Record<string, unknown>,
  options: {
    configPath: string;
    /** The name that AutoMem is written under. */
    name: string;
    owned?: { server: string; url: string };
    /** The MCP bridge being connected. */
    mcpUrl?: string;
    /** Whether the installer provably wrote this entry, beside what its record says. */
    isOwn(name: string, entry: unknown): boolean;
    /**
     * Whether this host does not start the server, by a key in this file that the host is
     * known to read. Most have none: Claude Code, Cursor and Copilot start a server with
     * `disabled: true` or `enabled: false`, and keep their own switch elsewhere.
     */
    isOff?(name: string, entry: unknown): boolean;
  }
): string[] {
  const { owned, mcpUrl } = options;
  // The record names one entry. Another one for the same bridge, also the recorded one
  // under a new name, looks like any that the user wrote, so it counts as the user's.
  const isInstallers = (name: string, entry: unknown): boolean =>
    (name === owned?.server && isRecord(entry) && sameMcpUrl(entry.url, owned.url)) ||
    options.isOwn(name, entry);
  // A server that the host does not start loads nothing twice. An entry of the installer
  // goes all the same.
  const counts = (name: string, entry: unknown): boolean =>
    isInstallers(name, entry) || !options.isOff?.(name, entry);
  const doubled = Object.entries(servers).filter(
    ([name, entry]) =>
      name !== options.name &&
      counts(name, entry) &&
      (isAutoMemServerEntry(entry, { name, owned }) ||
        isForMcpBridge(entry, owned?.url) ||
        isForMcpBridge(entry, mcpUrl) ||
        options.isOwn(name, entry))
  );
  for (const [name, entry] of doubled) {
    if (isInstallers(name, entry)) continue;
    const isBridge = isForMcpBridge(entry, owned?.url) || isForMcpBridge(entry, mcpUrl);
    const whose = isForMcpBridge(entry, owned?.url)
      ? 'and the installer did not write an entry with that name'
      : 'which the installer did not write';
    throw new InstallError(
      `Refusing to add a second AutoMem server: ${options.configPath} already has one, "${name}", ` +
        `${whose}. Every memory tool would appear twice. ` +
        (isBridge ? inlineTokenNote(entry) : '') +
        'Remove that entry, then re-run.'
    );
  }
  return doubled.map(([name]) => name);
}

/** What the installer decides on every run: where the server is, and how it signs in. */
const INSTALLER_KEYS = new Set([
  'url',
  'urlTemplate',
  'type',
  // Hermes: `sse` is another protocol than the one at /mcp.
  'transport',
  'enabled',
  'disabled',
  'command',
  'args',
  'env',
  'cwd',
  // Cursor: a file with more variables, which can name another server.
  'envFile',
  'auth',
  'http_headers_helper',
  // Codex: rejected without the helper that it is for.
  'http_headers_helper_env_vars',
  'bearer_token',
  'bearer_token_env_var',
  'bearer_token_file',
]);
const HEADER_KEYS = new Set(['headers', 'http_headers', 'env_http_headers']);
/** Kept only for the same bridge. Codex rejects its whole config when a stdio server has one. */
const BRIDGE_KEYS = new Set([
  ...HEADER_KEYS,
  'oauth',
  'oauth_resource',
  'scopes',
  // Grok Build
  'oauth_client_id',
  'oauth_client_secret_env_var',
  'oauth_scopes',
  // Hermes: one server's certificate, or that it is not checked.
  'ssl_verify',
  'client_cert',
  'client_key',
  // Cursor
  'tls',
  'headerSecretKeys',
  'placement',
  'connectFrom',
]);
/** Codex rejects its whole config when a remote server has one. */
const STDIO_KEYS = new Set(['env_vars']);
const CREDENTIAL_HEADER = /^(proxy-)?authorization$|^x-api-key$|^cookie$/i;

/**
 * The entry to write, with what the user added to the one that it replaces: tool filters
 * and approvals, timeouts, and so on. Losing a filter would switch a tool back on. A header
 * goes with it only to the same bridge, and never one that signs in. `existing` must be
 * AutoMem: the settings of another server are not meant for this one.
 */
export function withUserSettings<T extends object>(
  entry: T,
  existing: unknown
): T & Record<string, unknown> {
  const result = { ...entry } as T & Record<string, unknown>;
  const next: Record<string, unknown> = result;
  if (!isRecord(existing)) return result;
  const sameBridge = 'url' in entry && sameMcpUrl(existing.url, entry.url);
  const bothLocal = !('url' in entry) && typeof existing.command === 'string';
  for (const [key, value] of Object.entries(existing)) {
    if (INSTALLER_KEYS.has(key)) continue;
    if (BRIDGE_KEYS.has(key) && !sameBridge) continue;
    if (STDIO_KEYS.has(key) && !bothLocal) continue;
    if (!HEADER_KEYS.has(key) || !isRecord(value)) {
      next[key] = value;
      continue;
    }
    const headers = Object.entries(value).filter(([name]) => !CREDENTIAL_HEADER.test(name));
    if (headers.length === 0) continue;
    next[key] = { ...Object.fromEntries(headers), ...(isRecord(next[key]) ? next[key] : {}) };
  }
  return result;
}

export function backupPath(filePath: string): string {
  let candidate = `${filePath}.bak`;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${filePath}.bak.${counter}`;
    counter += 1;
  }
  return candidate;
}

/** Copy a config file before it changes; owner-only when it may hold a credential. */
export function copyConfigBackup(source: string, destination: string, secret: boolean): void {
  if (!secret) {
    fs.copyFileSync(source, destination);
    return;
  }
  // Never create a temporarily world-readable copy of a legacy credential.
  const fd = fs.openSync(destination, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, fs.readFileSync(source));
  } finally {
    fs.closeSync(fd);
  }
}

// OpenClaw keeps `.last-good` and `.clobbered.<time>` beside its own `.bak` files.
const BACKUP_SUFFIX = /^\.((bak|backup|removed)(\.\d+)?|last-good|clobbered\.[\w-]+)$/;
/**
 * A key or token with a value, in JSON, TOML, YAML or `.env`: ours by its variable, or in any
 * form that a server entry can carry one. No value are a `${NAME}` and the name of our own
 * variable, which `env_http_headers` of Codex holds. The other form is `--api-key` among the
 * arguments, where the value can be the next element, also on the next line.
 */
const KEY_WITH_VALUE = new RegExp(
  [
    /(?:AUTOMEM_\w*(?:KEY|TOKEN)|X-API-Key|apiKey|Authorization|bearer_?token)["']?[ \t]*[:=][ \t]*/,
    /["']{0,3}(?!(?:(?:Bearer|Basic|Token)[ \t]+)?\$\{)(?!AUTOMEM_(?:MCP_TOKEN|API_KEY|API_TOKEN)\b)[^\s"',}]/,
  ]
    .map((part) => part.source)
    .join('') +
    '|' +
    /--api-key(?:=|["']?(?:\s*,\s*|\s+)(?:-\s+)?)["']?(?!\$\{)[^\s"',}\]-]/.source,
  'i'
);

/** Whether a config, or a part of one, holds a credential. */
export const holdsKey = (text: string): boolean => KEY_WITH_VALUE.test(text);

/** The backups beside these files that may hold an AutoMem key. Reads, and reports no content. */
export function backupsWithKey(files: readonly string[]): string[] {
  return files.flatMap((file) => {
    // The rules files name the variables in their text.
    if (file.endsWith('.md')) return [];
    const folder = path.dirname(file);
    const name = path.basename(file);
    let entries: string[];
    try {
      entries = fs.readdirSync(folder);
    } catch {
      return []; // No such folder.
    }
    return entries
      .filter((entry) => entry.startsWith(name) && BACKUP_SUFFIX.test(entry.slice(name.length)))
      .map((entry) => path.join(folder, entry))
      .filter((backup) => {
        try {
          return holdsKey(fs.readFileSync(backup, 'utf8'));
        } catch {
          return false; // Not a readable file.
        }
      });
  });
}

const backupNote = (backups: readonly string[], until: string): string =>
  `Backups that may still hold the old key or token: ${backups.join(', ')}. You can delete them ${until}.`;

/**
 * Names the backups that may hold a key, once there is one that was not there at this call.
 * `files` are those that may be backed up. A run that `failed` may have to be repeated first.
 */
export function watchBackups(
  files: readonly string[]
): (outcome?: 'done' | 'failed') => string | undefined {
  const before = new Set(backupsWithKey(files));
  return (outcome = 'done') => {
    const after = backupsWithKey(files);
    if (after.every((backup) => before.has(backup))) return undefined;
    return backupNote(
      after,
      outcome === 'done'
        ? 'once the new setup works'
        : 'once this command has succeeded and the new setup works'
    );
  };
}

/**
 * Do the work of a command, then name the backups that may hold a key, if it made one, also
 * when the work fails. An uninstall names old ones too, because it is the last run that can.
 * `files` are those the command may back up. Not silenced by --quiet: a working key in a file
 * that nobody knows of is what the user has to hear about.
 */
export async function withBackupNote<T>(
  files: readonly string[],
  work: () => Promise<T>,
  uninstall = false
): Promise<T> {
  const newBackups = watchBackups(files);
  let outcome: 'done' | 'failed' = 'failed';
  try {
    const result = await work();
    outcome = 'done';
    return result;
  } finally {
    const left = uninstall ? backupsWithKey(files) : [];
    const note =
      left.length > 0 ? backupNote(left, 'when you no longer need them') : newBackups(outcome);
    if (note) console.error(note);
  }
}

export interface WriteResult {
  status: 'created' | 'updated' | 'unchanged' | 'dry-run';
}

export function writeFileWithBackup(
  targetPath: string,
  content: string,
  // `secret: true` restricts the file (and its backup) to 0o600 — pass it for
  // secret-bearing files like a .env carrying an API key or server token.
  opts: Pick<CommonOptions, 'dryRun' | 'quiet'> & { secret?: boolean }
): WriteResult {
  if (opts.dryRun) {
    log(`[DRY RUN] Would write: ${targetPath}`, opts.quiet);
    return { status: 'dry-run' };
  }

  const mode = opts.secret ? 0o600 : undefined;
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  const existed = fs.existsSync(targetPath);
  if (existed) {
    const current = fs.readFileSync(targetPath, 'utf8');
    if (mode !== undefined) {
      try {
        fs.chmodSync(targetPath, mode);
      } catch {
        // Best effort on platforms without POSIX permissions.
      }
    }
    if (current === content) {
      log(`✓ Unchanged: ${path.basename(targetPath)}`, opts.quiet);
      return { status: 'unchanged' };
    }
    const backup = backupPath(targetPath);
    if (mode === undefined) {
      fs.copyFileSync(targetPath, backup);
    } else {
      // Create a secret-bearing backup with restrictive permissions from the
      // first byte, even if the original was previously world-readable.
      const fd = fs.openSync(backup, 'wx', mode);
      try {
        fs.writeFileSync(fd, current, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
    }
    log(`📦 Backup created: ${backup}`, opts.quiet);
  }

  fs.writeFileSync(targetPath, content, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
  if (mode !== undefined) {
    // writeFileSync's `mode` only applies when the file is created; chmod ensures
    // an existing (possibly world-readable) file is tightened too.
    try {
      fs.chmodSync(targetPath, mode);
    } catch {
      // best-effort
    }
  }
  log(`✅ ${existed ? 'Updated' : 'Created'}: ${path.basename(targetPath)}`, opts.quiet);
  return { status: existed ? 'updated' : 'created' };
}

/**
 * The key a `.env` line assigns, or undefined if the line is not an assignment —
 * recognising the same syntax dotenv does, including an optional `export` prefix.
 *
 * The line-based writers must match exactly what the dotenv-based readers accept.
 * Widening the readers to dotenv without widening this is what let an
 * `export AUTOMEM_API_KEY=...` line survive a removal request: the reader saw the
 * stale key and asked for it to go, the remover did not recognise the line, and the
 * credential stayed live against the new endpoint. Shared by every writer so the two
 * halves cannot drift apart again.
 *
 * `exported` is reported so a rewrite can put the prefix back rather than silently
 * changing the meaning of the user's file.
 */
export function parseEnvAssignment(line: string): { key: string; exported: boolean } | undefined {
  const match = line.match(/^\s*(export\s+)?([A-Za-z0-9_]+)\s*=/);
  return match ? { key: match[2], exported: Boolean(match[1]) } : undefined;
}

// Quote .env values that would otherwise break dotenv parsing — empty strings and
// anything outside a conservative safe set (so whitespace, #, quotes, and shell
// metacharacters like $ ; {} stay inert). Shared by the setup and install writers
// so a value serializes identically regardless of which command wrote it.
export function formatEnvValue(value: string): string {
  if (value === '' || /[^A-Za-z0-9_@/:.,+-]/.test(value)) {
    const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return value;
}

// Merge KEY=value updates into an existing .env body without clobbering unrelated
// keys, comments, or blank lines: existing keys are rewritten in place and new keys
// appended. Uses hasOwnProperty (not `key in updates`) so a pre-existing line whose
// key collides with an Object.prototype member (e.g. `constructor`, `toString`) is
// preserved verbatim instead of corrupted. Pure (no I/O) so callers own the write.
export function mergeEnvContent(existing: string, updates: Record<string, string>): string {
  const lines: Array<{ key?: string; exported?: boolean; line: string }> = [];
  if (existing) {
    for (const line of existing.split(/\r?\n/)) {
      if (!line.trim()) {
        lines.push({ line });
        continue;
      }
      const assignment = parseEnvAssignment(line);
      if (assignment) {
        lines.push({ key: assignment.key, exported: assignment.exported, line });
      } else {
        lines.push({ line });
      }
    }
  }

  const updatedKeys = new Set<string>();
  for (const entry of lines) {
    if (entry.key && Object.prototype.hasOwnProperty.call(updates, entry.key)) {
      // The `export ` prefix is put back: dropping it would change what the line means
      // to a shell sourcing this file.
      const prefix = entry.exported ? 'export ' : '';
      entry.line = `${prefix}${entry.key}=${formatEnvValue(updates[entry.key])}`;
      updatedKeys.add(entry.key);
    }
  }

  for (const [key, value] of Object.entries(updates)) {
    if (!updatedKeys.has(key)) {
      lines.push({ key, line: `${key}=${formatEnvValue(value)}` });
    }
  }

  const content = lines
    .map((entry) => entry.line)
    .join(os.EOL)
    .replace(/\s+$/, '');
  return content.length ? `${content}${os.EOL}` : '';
}

// Drop KEY=value lines from an existing .env body, leaving every other line — including
// comments, blank lines, and unrelated keys — byte-identical. Deletion is a separate
// operation from mergeEnvContent on purpose: writing `KEY=` would work (the readers
// treat blank as absent) but leaves a confusing artifact that reads like a
// deliberately-emptied credential. Pure (no I/O) so callers own the write.
export function removeEnvContentKeys(existing: string, keys: readonly string[]): string {
  if (!existing || keys.length === 0) return existing;
  const doomed = new Set(keys);
  const kept = existing.split(/\r?\n/).filter((line) => {
    const assignment = parseEnvAssignment(line);
    return !assignment || !doomed.has(assignment.key);
  });
  const content = kept.join(os.EOL).replace(/\s+$/, '');
  return content.length ? `${content}${os.EOL}` : '';
}

export function readJsonFile<T = unknown>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function replaceTemplateVars(content: string, vars: Record<string, string>): string {
  let result = content;
  for (const [key, value] of Object.entries(vars)) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`{{${escapedKey}}}`, 'g'), () => value);
  }
  return result;
}

// --- Marked rules blocks -----------------------------------------------------
//
// Every host installs its memory rules as a marked block inside a Markdown file the
// user also owns (AGENTS.md, copilot-instructions.md). The markers are the only thing
// telling an installer which bytes are its own, so the shape of the markers in the
// file is a correctness question, not a formatting one — see upsertMarkedBlock.

export interface MarkedBlockMarkers {
  start: string;
  end: string;
}

export interface MarkedBlockScan {
  /** Occurrences of the start marker. */
  starts: number;
  /** Occurrences of the end marker. */
  ends: number;
  /** Index of the first start marker, or -1 when there is none. */
  startIndex: number;
  /** Index of the first end marker, or -1 when there is none. */
  endIndex: number;
  /** Neither marker appears anywhere in the content. */
  absent: boolean;
  /**
   * Markers alternate start, end, start, end … in equal numbers, with at least one
   * pair. Every start then owns its own end, so removing the marked regions cannot
   * swallow a stray marker or the user's content around it.
   */
  paired: boolean;
  /** `paired` with exactly one pair — the only shape an upsert is allowed to rewrite. */
  singlePair: boolean;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function indicesOf(haystack: string, needle: string): number[] {
  const found: number[] = [];
  let from = 0;
  for (;;) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) return found;
    found.push(idx);
    from = idx + needle.length;
  }
}

function countOf(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * Count and order the markers in `content`. Counting is the point: a file holding two
 * start markers and one end contains both markers, so an `indexOf`-based check calls it
 * well-formed and replaces from the first start through the end — silently deleting the
 * second marker and everything the user wrote between them.
 */
export function scanMarkedBlock(content: string, markers: MarkedBlockMarkers): MarkedBlockScan {
  const startPositions = indicesOf(content, markers.start);
  const endPositions = indicesOf(content, markers.end);
  const starts = startPositions.length;
  const ends = endPositions.length;

  let paired = starts === ends && starts >= 1;
  for (let i = 0; paired && i < starts; i += 1) {
    const nextStart = i + 1 < starts ? startPositions[i + 1] : Number.POSITIVE_INFINITY;
    paired = startPositions[i] < endPositions[i] && endPositions[i] < nextStart;
  }

  return {
    starts,
    ends,
    startIndex: starts ? startPositions[0] : -1,
    endIndex: ends ? endPositions[0] : -1,
    absent: starts === 0 && ends === 0,
    paired,
    singlePair: paired && starts === 1,
  };
}

/** Human-readable reason a scan is neither `absent` nor usable, for errors and warnings. */
export function describeMarkedBlockDefect(
  scan: MarkedBlockScan,
  markers: MarkedBlockMarkers
): string {
  if (scan.starts > 0 && scan.ends === 0) {
    return `it has ${markers.start} without a matching ${markers.end}`;
  }
  if (scan.ends > 0 && scan.starts === 0) {
    return `it has ${markers.end} without a matching ${markers.start}`;
  }
  if (scan.starts === 1 && scan.ends === 1) {
    return `its ${markers.end} precedes its ${markers.start}`;
  }
  if (scan.starts === scan.ends && !scan.paired) {
    return `its ${markers.start} and ${markers.end} markers do not pair up in order`;
  }
  return `found ${countOf(scan.starts, 'start marker')} and ${countOf(scan.ends, 'end marker')}`;
}

/**
 * Insert `block` into `existing`, replacing the marked block already there.
 *
 * Anything other than a clean file (no markers → append) or exactly one correctly
 * ordered pair (→ replace) is refused rather than repaired, because every other shape
 * destroys user content if rewritten anyway:
 *
 *  - One-sided (an interrupted run, or a hand edit that deleted half the block):
 *    appending leaves one start and two ends, so the *next* run replaces everything
 *    from the original start to the appended end.
 *  - Two starts before one end: replacing from the first start through the end deletes
 *    the second marker and whatever the user wrote between them — and the file looks
 *    well-formed to an `indexOf` check, which is why counting is the test.
 *
 * Repairing these means guessing which side of a stray marker the user's content belongs
 * on. That is their judgement to make, not ours.
 *
 * Output is normalized to exactly one trailing newline so re-runs are byte-stable.
 */
export function upsertMarkedBlock(
  existing: string | null,
  block: string,
  markers: MarkedBlockMarkers,
  filePath: string
): string {
  const normalize = (value: string): string => `${value.replace(/\n+$/, '')}\n`;
  if (!existing) {
    return normalize(block);
  }

  const scan = scanMarkedBlock(existing, markers);
  if (scan.absent) {
    const sep = existing.endsWith('\n') ? '\n' : '\n\n';
    return normalize(`${existing}${sep}${block}`);
  }

  if (!scan.singlePair) {
    throw new InstallError(
      `${filePath} does not contain exactly one ${markers.start} … ${markers.end} block ` +
        `(${describeMarkedBlockDefect(scan, markers)}). Rewriting it would delete the content ` +
        'between the stray markers. Restore or remove them (or point the rules path ' +
        'elsewhere), then re-run.'
    );
  }

  const before = existing.slice(0, scan.startIndex);
  const after = existing.slice(scan.endIndex + markers.end.length);
  // `after` opens with whatever separated the old block from the content below it, and
  // the block template carries its own trailing newline. Joining both blindly inserts
  // one more blank line every single run — normalizing only the end of the file hides
  // that when the block is last and lets it grow forever when it is not. Dropping the
  // block's newline needs `after` to supply one, which a hand-edited file may not, so
  // the seam puts one back rather than running the end marker into the next line.
  const seam = after && !after.startsWith('\n') ? '\n' : '';
  return normalize(`${before}${block.replace(/\n+$/, '')}${seam}${after}`);
}

/**
 * Remove every marked region from `content`, collapsing the blank lines left behind.
 *
 * Only safe on content whose scan reports `paired` — on a stray marker this walks from
 * a start to the *next* end and takes the user's content in between with it. Callers
 * check `scanMarkedBlock(...).paired` first and decide what an unpaired file means for
 * them. Trailing-newline shape is left to the caller, which is the only part that
 * differs between the hosts.
 */
export function stripMarkedBlock(content: string, markers: MarkedBlockMarkers): string {
  const pattern = new RegExp(
    `\\n?${escapeRegExp(markers.start)}[\\s\\S]*?${escapeRegExp(markers.end)}\\n?`,
    'g'
  );
  return content.replace(pattern, '\n').replace(/\n{3,}/g, '\n\n');
}

export function detectProjectName(cwd: string = process.cwd()): string {
  // 1) package.json name
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.name) return String(pkg.name).replace(/^@.*?\//, '');
    } catch {
      // Fall through
    }
  }
  // 2) git remote
  try {
    const remote = execSync('git remote get-url origin 2>/dev/null', {
      cwd,
      encoding: 'utf8',
    }).trim();
    if (remote) {
      const match = remote.match(/\/([^/]+?)(\.git)?$/);
      if (match) return match[1];
    }
  } catch {
    // Fall through
  }
  // 3) directory name
  return path.basename(cwd);
}

export type ExtraFlag =
  { kind: 'value'; set: (value: string) => void } | { kind: 'boolean'; set: () => void };

/**
 * Shared parser for the flags every host handler uses:
 *   --dir <path>, --name <value>, --dry-run, --quiet, --yes / -y
 *
 * Pass `extra` to register host-specific flags. Examples:
 *   { '--rules': { kind: 'value', set: (v) => (rulesPath = v) } }
 *   { '--clean-all': { kind: 'boolean', set: () => (cleanAll = true) } }
 *
 * Unknown flags are silently ignored, matching the existing handlers.
 */
export function parseCommonFlags(
  args: string[],
  extra: Record<string, ExtraFlag> = {}
): CommonOptions {
  const options: CommonOptions = {};

  const requireValue = (flag: string, i: number): string => {
    if (i + 1 >= args.length) {
      console.error(`Error: ${flag} requires a value`);
      process.exit(1);
    }
    return args[i + 1];
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--dir':
        options.targetDir = requireValue('--dir', i);
        i += 1;
        break;
      case '--name':
        options.projectName = requireValue('--name', i);
        i += 1;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--quiet':
        options.quiet = true;
        break;
      case '--yes':
      case '-y':
        options.yes = true;
        break;
      default: {
        const handler = Object.prototype.hasOwnProperty.call(extra, arg) ? extra[arg] : undefined;
        if (!handler) break;
        if (handler.kind === 'boolean') {
          handler.set();
        } else {
          const value = requireValue(arg, i);
          handler.set(value);
          i += 1;
        }
      }
    }
  }

  return options;
}
