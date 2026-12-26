import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// CLAUDE_PLUGIN_OPTION_* vars carry the Claude Code plugin's userConfig
// answers. Claude Code does not pass plugin options to a stdio MCP server by
// itself: plugins/automem/.mcp.json maps them into the server's environment as
// CLAUDE_PLUGIN_OPTION_API_URL / CLAUDE_PLUGIN_OPTION_API_KEY, and an unset
// option arrives as an empty string. AUTOMEM_* names stay out of .mcp.json: a
// config-level AUTOMEM_API_URL would shadow a user's own environment, including
// a legacy AUTOMEM_ENDPOINT (see tests/installer/plugin-mcp-config.test.ts).
// The lower-case spellings are still accepted for hosts that export them.
//
// Canonical name is AUTOMEM_API_KEY (matches the AutoMem service docs + repo,
// which are standardizing on _KEY). AUTOMEM_API_TOKEN is the deprecated alias,
// still read so the Railway template / SSE sidecar / existing deploys (which set
// AUTOMEM_API_TOKEN) keep working.

// A host that does not fill in a plugin variable hands the server the literal
// template text, e.g. `${user_config.api_key}`, `${AUTOMEM_API_URL}` or
// `${AUTOMEM_API_KEY:-}`. A value that is exactly one such template (which may
// hold another as its default) is treated as blank under every name; a real
// value that merely contains `${` is kept.
const UNEXPANDED_PLACEHOLDER = /^\$\{(?:[^{}]|\$\{[^{}]*\})*\}$/;

function isUnexpandedPlaceholder(value: string | undefined): boolean {
  return UNEXPANDED_PLACEHOLDER.test(String(value ?? '').trim());
}

// A host whose plugin form fills placeholders of the `${NAME:-}` form passes an
// unfilled API URL as a blank instead of as a template. It sets the marker
// AUTOMEM_REQUIRE_API_URL=1 to say so: with it a blank counts as unfilled, and
// without it a blank is deliberate.
function isApiUrlUnfilled(env: NodeJS.ProcessEnv): boolean {
  return (
    isUnexpandedPlaceholder(env.AUTOMEM_API_URL) ||
    (env.AUTOMEM_REQUIRE_API_URL === '1' && !env.AUTOMEM_API_URL?.trim())
  );
}

// The first of the upper-case then lower-case spelling that is non-blank after
// the placeholder rule, so a blank upper-case value never hides a real one.
function readPluginOption(env: NodeJS.ProcessEnv, upper: string, lower: string): string {
  return firstNonBlank([env[upper], env[lower]]) ?? '';
}

function firstNonBlank(candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    const value = String(candidate ?? '').trim();
    if (value && !isUnexpandedPlaceholder(value)) return value;
  }
  return undefined;
}

/** AUTOMEM_API_KEY, then the deprecated AUTOMEM_API_TOKEN. */
function readEnvironmentApiKey(env: NodeJS.ProcessEnv): string | undefined {
  return firstNonBlank([env.AUTOMEM_API_KEY, env.AUTOMEM_API_TOKEN]);
}

/** The plugin's api_key option, under any spelling the server accepts. */
function readPluginApiKey(env: NodeJS.ProcessEnv): string | undefined {
  return firstNonBlank([
    readPluginOption(env, 'CLAUDE_PLUGIN_OPTION_API_KEY', 'CLAUDE_PLUGIN_OPTION_api_key'),
    readPluginOption(env, 'CLAUDE_PLUGIN_OPTION_API_TOKEN', 'CLAUDE_PLUGIN_OPTION_api_token'),
  ]);
}

/**
 * Any key the environment carries, without checking which endpoint it belongs
 * to. The server itself uses resolveAutoMemApiKey, which pairs the plugin key
 * with the plugin URL.
 */
export function readAutoMemApiKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return readEnvironmentApiKey(env) ?? readPluginApiKey(env);
}

export const DEFAULT_AUTOMEM_API_URL = 'http://127.0.0.1:8001';

export type AutoMemApiUrlSource =
  'AUTOMEM_API_URL' | 'CLAUDE_PLUGIN_OPTION_API_URL' | 'AUTOMEM_ENDPOINT' | 'default';

// Precedence: the documented env var beats the plugin option (a user who
// exports AUTOMEM_API_URL, or sets it in the project .env, has configured
// explicitly); the plugin option beats the deprecated AUTOMEM_ENDPOINT; the
// localhost default comes last. Blank values and unexpanded `${...}` templates
// fall through so an unset option never overrides a working legacy setup.
export function resolveAutoMemApiUrl(env: NodeJS.ProcessEnv = process.env): {
  url: string;
  source: AutoMemApiUrlSource;
} {
  const candidates: Array<[Exclude<AutoMemApiUrlSource, 'default'>, string | undefined]> = [
    ['AUTOMEM_API_URL', env.AUTOMEM_API_URL],
    [
      'CLAUDE_PLUGIN_OPTION_API_URL',
      readPluginOption(env, 'CLAUDE_PLUGIN_OPTION_API_URL', 'CLAUDE_PLUGIN_OPTION_api_url'),
    ],
    ['AUTOMEM_ENDPOINT', env.AUTOMEM_ENDPOINT],
  ];
  for (const [source, candidate] of candidates) {
    const value = firstNonBlank([candidate]);
    if (value) return { url: value, source };
  }
  return { url: DEFAULT_AUTOMEM_API_URL, source: 'default' };
}

/**
 * The environment variable that would have named the server, had the host not
 * passed it as literal `${...}` text, or blank from a form that requires it.
 * Whatever URL is used instead is not the one the host meant, so a key from the
 * same environment is not sent to it.
 */
function lostUrlVariable(
  env: NodeJS.ProcessEnv
): 'AUTOMEM_API_URL' | 'AUTOMEM_ENDPOINT' | undefined {
  if (isApiUrlUnfilled(env)) return 'AUTOMEM_API_URL';
  return isUnexpandedPlaceholder(env.AUTOMEM_ENDPOINT) &&
    resolveAutoMemApiUrl(env).source === 'default'
    ? 'AUTOMEM_ENDPOINT'
    : undefined;
}

/** Why the variable lostUrlVariable names has no value, as the start of a note. */
function describeLostUrl(env: NodeJS.ProcessEnv, lost: string): string {
  return isUnexpandedPlaceholder(env[lost])
    ? `The host passed ${lost} as literal placeholder text instead of your value`
    : `The host passed no value for ${lost}`;
}

/** `keptBack` names the key that does not go to the URL in use, if there is one. */
function describeReplacedUrl(reason: string, usedFrom: string, keptBack?: string): string {
  return `${reason}, so the URL in ${usedFrom} is in use.${
    keptBack ? ` ${keptBack} is not sent there.` : ''
  } Set the AutoMem API URL and API key together in the plugin settings, then fully restart the host.`;
}

const SAVED_KEY_NOTE =
  'The key saved in the plugin form was not sent, because it goes only to the API URL saved in the form, and that is not the one in use. Save the API URL and the key you want together in the form, or export AUTOMEM_API_KEY together with AUTOMEM_API_URL (an exported key that equals the saved one counts as the saved one). If the form already has the right URL, remove the exported AUTOMEM_API_URL. Then fully restart the host.';

const EMPTY_EXPORT_NOTE = `An empty AUTOMEM_API_URL is exported and hides the API URL saved in the plugin form. Memory calls are refused, because the built-in default ${DEFAULT_AUTOMEM_API_URL} may be a different AutoMem. Remove the empty AUTOMEM_API_URL, or export AUTOMEM_API_URL and AUTOMEM_API_KEY together, then fully restart the host.`;

/**
 * The key saved in a host's plugin form, when the URL in use is not the one saved
 * with it. The host fills each setting from the user's exports first and the form
 * second, so an exported URL would otherwise arrive with the saved key of another
 * server. AUTOMEM_FORM_API_URL and AUTOMEM_FORM_API_KEY hold what the form alone
 * says; they only tell where a value came from, and are never used as settings.
 *
 * A host that passed the form's own URL, or a blank for a blank one, exported
 * nothing over it, so the rules for an unfilled URL apply as they are. They need
 * AUTOMEM_REQUIRE_API_URL=1, so a host must set that along with the form's values.
 *
 * Known limits: an exported key that equals the saved one counts as the saved one.
 * An exported key without a URL still goes to the saved URL, because an environment
 * key wins. The rule trusts the host to say what the form holds. Cursor also takes an
 * exported lower-case automem_api_url or automem_api_key for the form's value. On
 * Windows it is expected to take any case (not tested), and then nothing is withheld.
 */
function misplacedFormKey(hostEnv: NodeJS.ProcessEnv, urlInUse: string): string | undefined {
  const formKey = firstNonBlank([hostEnv.AUTOMEM_FORM_API_KEY]);
  if (!formKey || readEnvironmentApiKey(hostEnv) !== formKey) return undefined;
  const formUrl = firstNonBlank([hostEnv.AUTOMEM_FORM_API_URL]);
  if (!formUrl) return firstNonBlank([hostEnv.AUTOMEM_API_URL]) ? formKey : undefined;
  return sameAutoMemEndpoint(formUrl, urlInUse) ? undefined : formKey;
}

/**
 * Let the project .env supply settings the host passed as literal `${...}` text.
 * dotenv skips every name that is already set, so the template would otherwise
 * hide a real value. An explicit blank still hides it: host configs write blanks
 * to shadow .env (isApiUrlUnfilled has the one blank that is not explicit).
 *
 * When the host passed a key variable as a template, a .env key under either name
 * is used only if the .env names no server, or names the one in use. Otherwise it
 * is removed from `env` again, as dotenv has already copied it there. A real key
 * from the host is kept, and comes before one from the .env. When the .env URL
 * replaces a template, only the .env key goes with it; that returns a note, since
 * the template is gone afterwards.
 *
 * Not covered: a host that passes no key variable as a template. dotenv's own rule
 * holds there, so the .env key is used for whatever server is in use.
 *
 * With AUTOMEM_REQUIRE_API_URL=1 the host's URL and key are one form. When both are
 * blank, a .env URL in use brings its own key. When only the key is blank, no key from
 * the .env is used: a server without one is legitimate, and the .env key is no stand-in.
 *
 * A key from the form that does not belong to the URL in use (misplacedFormKey) is
 * treated as if the host had passed a blank key. The rules above then apply.
 *
 * `hostEnvBeforeProject` is a copy of the environment from before the .env was read. It tells
 * where a value came from; both sides can hold the same one.
 */
export function fillUnexpandedSettings(
  env: NodeJS.ProcessEnv,
  projectEnv: Record<string, string> = {},
  hostEnvBeforeProject: NodeJS.ProcessEnv
): UnexpandedSettingNotes {
  const hostEnv = { ...hostEnvBeforeProject };
  // Nothing after this function needs the form's own values, so nothing can pass them on.
  delete env.AUTOMEM_FORM_API_URL;
  delete env.AUTOMEM_FORM_API_KEY;
  const fromForm = hostEnv.AUTOMEM_REQUIRE_API_URL === '1';
  const formHasNoUrl = fromForm && isApiUrlUnfilled(hostEnv);
  // dotenv fills in a URL the form left unset, so env alone would not show the loss.
  const lost = formHasNoUrl ? 'AUTOMEM_API_URL' : lostUrlVariable(env);
  const reason = lost && describeLostUrl(env, lost);
  const fill = (names: string[]) => {
    for (const name of names) {
      const unfilled =
        name === 'AUTOMEM_API_URL' ? isApiUrlUnfilled(env) : isUnexpandedPlaceholder(env[name]);
      if (projectEnv[name] && unfilled) env[name] = projectEnv[name];
    }
  };
  fill(['AUTOMEM_API_URL', 'AUTOMEM_ENDPOINT']);
  const projectUrl = resolveAutoMemApiUrl(projectEnv);
  const url = resolveAutoMemApiUrl(env);
  const usesProjectUrl =
    projectUrl.source !== 'default' && sameAutoMemEndpoint(projectUrl.url, url.url);
  const projectKey = readEnvironmentApiKey(projectEnv);
  const keyNames = ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN'];
  const misplaced = misplacedFormKey(hostEnv, url.url);
  for (const name of keyNames) {
    if (misplaced && hostEnv[name]?.trim() === misplaced) env[name] = hostEnv[name] = '';
  }
  const dropCopiedKeys = () => {
    for (const name of keyNames) {
      if (hostEnv[name] === undefined) delete env[name];
    }
  };
  if (projectUrl.source === 'default' || usesProjectUrl) {
    if (!readEnvironmentApiKey(hostEnv)) fill(keyNames);
  } else if (keyNames.some((name) => isUnexpandedPlaceholder(hostEnv[name]))) {
    dropCopiedKeys();
  }
  if (fromForm && !readEnvironmentApiKey(hostEnv)) {
    if (formHasNoUrl && usesProjectUrl && projectKey) {
      env.AUTOMEM_API_KEY = projectKey;
      env.AUTOMEM_API_TOKEN = '';
    } else if (!formHasNoUrl && keyNames.some((name) => hostEnv[name]?.trim() === '')) {
      // dotenv skips the blank name, but still copies a key under the other one.
      dropCopiedKeys();
    }
  }
  // The .env can name the same key for its own server. Then it was sent after all.
  const keyNote = (): UnexpandedSettingNotes =>
    misplaced && resolveAutoMemApiKey(env) !== misplaced ? { key: SAVED_KEY_NOTE } : {};
  // describeUnexpandedSettings refuses the calls here, but no longer sees what the form holds.
  const emptyExport =
    formHasNoUrl &&
    url.source === 'default' &&
    !isUnexpandedPlaceholder(hostEnv.AUTOMEM_API_URL) &&
    firstNonBlank([hostEnv.AUTOMEM_FORM_API_URL]);
  if (emptyExport) return { endpoint: EMPTY_EXPORT_NOTE, ...keyNote() };
  if (!lost || !reason || !usesProjectUrl) return keyNote();

  env[lost] = url.url;
  const hostKey = readEnvironmentApiKey(env);
  const keyWithheld = hostKey !== undefined && hostKey !== projectKey;
  if (keyWithheld) {
    env.AUTOMEM_API_KEY = projectKey ?? '';
    env.AUTOMEM_API_TOKEN = '';
  }
  // Without a key from the host, the one replaced is a second key of the .env itself. A
  // plugin option can hold the same key as the host. Then it was sent after all.
  const passedKey = readEnvironmentApiKey(hostEnv);
  const keptBack =
    keyWithheld && passedKey && resolveAutoMemApiKey(env) !== passedKey
      ? 'The API key the host passed'
      : undefined;
  return { endpoint: describeReplacedUrl(reason, 'the project .env', keptBack), ...keyNote() };
}

/** Plain-word notes on settings that did not arrive as the user meant them. No values. */
export interface UnexpandedSettingNotes {
  /** Set when that is why the URL in use is not the one the host meant. */
  endpoint?: string;
  /**
   * Set when only the built-in default is left in place of AUTOMEM_API_URL or
   * AUTOMEM_ENDPOINT. Some other AutoMem may answer there, so nothing is read
   * from or written to it. An unfilled plugin option alone does not count: it has
   * always meant the local default.
   */
  refuseCalls?: true;
  /** Set when a key was left out: it arrived as a template, or belongs to another URL. */
  key?: string;
}

export function describeUnexpandedSettings(
  env: NodeJS.ProcessEnv = process.env
): UnexpandedSettingNotes {
  const anyUnexpanded = (names: string[]) =>
    names.some((name) => isUnexpandedPlaceholder(env[name]));
  const url = resolveAutoMemApiUrl(env);
  const lost = lostUrlVariable(env);
  if (url.source === 'default' && lost) {
    // A host can also run a copy of the plugin that has no form, so name the exports.
    const otherWays =
      env.AUTOMEM_REQUIRE_API_URL === '1'
        ? ', or a Remote MCP URL there to use an MCP bridge instead, or export AUTOMEM_API_URL and AUTOMEM_API_KEY together'
        : '';
    // Only Cursor's manifest sets this. A copy that comes from Claude Code has no form there.
    const fromClaudeCode =
      env.AUTOMEM_FALLBACK_CONNECTION === 'cursor'
        ? ' If Cursor has its own copy of the plugin and this one comes from Claude Code, you can switch the plugin off in Claude Code instead. That also removes AutoMem from Claude Code.'
        : '';
    return {
      endpoint: `${describeLostUrl(env, lost)}. Memory calls are refused, because the built-in default ${DEFAULT_AUTOMEM_API_URL} may be a different AutoMem. Set the AutoMem API URL (and API key) in the plugin settings${otherWays}, then fully restart the host.${fromClaudeCode}`,
      refuseCalls: true,
    };
  }
  if (
    url.source === 'default' &&
    anyUnexpanded(['CLAUDE_PLUGIN_OPTION_API_URL', 'CLAUDE_PLUGIN_OPTION_api_url'])
  ) {
    return {
      endpoint: `The host passed the AutoMem API URL as literal placeholder text instead of your value, so the built-in default ${DEFAULT_AUTOMEM_API_URL} is in use. Set the AutoMem API URL (and API key) in the plugin settings, then fully restart the host.`,
    };
  }
  const environmentKey = readEnvironmentApiKey(env);
  // The key may come from the host or from a project .env, so the note names the variables.
  const keptBack =
    environmentKey && resolveAutoMemApiKey(env, url) !== environmentKey
      ? 'A key in AUTOMEM_API_KEY or AUTOMEM_API_TOKEN'
      : undefined;
  const usedFrom =
    url.source === 'CLAUDE_PLUGIN_OPTION_API_URL' ? 'the plugin settings' : url.source;
  const keyIsTemplate =
    !resolveAutoMemApiKey(env, url) &&
    anyUnexpanded([
      'AUTOMEM_API_KEY',
      'AUTOMEM_API_TOKEN',
      'CLAUDE_PLUGIN_OPTION_API_KEY',
      'CLAUDE_PLUGIN_OPTION_api_key',
      'CLAUDE_PLUGIN_OPTION_API_TOKEN',
      'CLAUDE_PLUGIN_OPTION_api_token',
    ]);
  return {
    ...(lost
      ? { endpoint: describeReplacedUrl(describeLostUrl(env, lost), usedFrom, keptBack) }
      : {}),
    ...(keyIsTemplate
      ? {
          key: 'The host passed the AutoMem API key as literal placeholder text instead of your value, so no key is sent. Set the API key in the plugin settings, then fully restart the host.',
        }
      : {}),
  };
}

/** An endpoint spelling with surrounding whitespace and trailing slashes removed. */
export function normalizeAutoMemEndpoint(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/**
 * Whether two endpoint spellings address the same server, as the API client
 * sees it: AutoMemClient strips trailing slashes, so `https://x` and
 * `https://x/` match. This compares the normalized strings; it does not parse
 * URLs or fold case. An empty side never matches.
 */
export function sameAutoMemEndpoint(a: string, b: string): boolean {
  return Boolean(a) && Boolean(b) && normalizeAutoMemEndpoint(a) === normalizeAutoMemEndpoint(b);
}

/**
 * The key the server should send to the URL in use.
 *
 * An environment key (AUTOMEM_API_KEY, then AUTOMEM_API_TOKEN) wins: a user who
 * exports one has chosen it. The exception is a URL variable that arrived as a
 * template (lostUrlVariable): the key was meant for that URL, not for the one
 * used instead. Otherwise the plugin key is used unless
 * the plugin also has a URL and the URL in use is a different endpoint (for
 * example AUTOMEM_API_URL names a hosted server while the plugin was set up for
 * a local one). That keeps a key saved for one server from being sent to
 * another. A plugin key with no plugin URL is bound to nothing, so it stands.
 */
export function resolveAutoMemApiKey(
  env: NodeJS.ProcessEnv = process.env,
  url: { url: string; source: AutoMemApiUrlSource } = resolveAutoMemApiUrl(env)
): string | undefined {
  const environmentKey = readEnvironmentApiKey(env);
  if (environmentKey && !lostUrlVariable(env)) return environmentKey;
  const pluginKey = readPluginApiKey(env);
  if (!pluginKey) return undefined;
  const pluginUrl = readPluginOption(
    env,
    'CLAUDE_PLUGIN_OPTION_API_URL',
    'CLAUDE_PLUGIN_OPTION_api_url'
  );
  if (pluginUrl && !sameAutoMemEndpoint(pluginUrl, url.url)) return undefined;
  return pluginKey;
}

/**
 * Whether resolveAutoMemApiKey is withholding the plugin key: there is no
 * environment key, the plugin has both a key and a URL, and the URL in use is
 * a different endpoint. The server warns once at startup when this is true.
 */
export function isPluginApiKeyWithheld(
  env: NodeJS.ProcessEnv = process.env,
  url: { url: string; source: AutoMemApiUrlSource } = resolveAutoMemApiUrl(env)
): boolean {
  return (
    !readEnvironmentApiKey(env) &&
    Boolean(readPluginApiKey(env)) &&
    resolveAutoMemApiKey(env, url) === undefined
  );
}

/**
 * Whether a legacy AUTOMEM_ENDPOINT is being outranked by the plugin's saved
 * API URL (the precedence in resolveAutoMemApiUrl). The plugin URL only reaches
 * the server through the plugin's .mcp.json mapping, so a user with an old
 * saved plugin URL and AUTOMEM_ENDPOINT may be moved without noticing; the
 * server warns once at startup when this is true.
 */
export function isLegacyEndpointShadowedByPlugin(
  env: NodeJS.ProcessEnv = process.env,
  url: { url: string; source: AutoMemApiUrlSource } = resolveAutoMemApiUrl(env)
): boolean {
  if (url.source !== 'CLAUDE_PLUGIN_OPTION_API_URL') return false;
  const legacy = firstNonBlank([env.AUTOMEM_ENDPOINT]) ?? '';
  return Boolean(legacy) && !sameAutoMemEndpoint(legacy, url.url);
}

// The MCP bridge (automem/mcp-sse-server, called the sidecar in older text and
// in the names below) is a separate service from the REST API this server talks
// to, and only remote MCP clients need it. A bridge URL pasted into
// AUTOMEM_API_URL answers /health with a 200 and a `status`, and then every REST
// call 404s. classifyAutoMemEndpoint (endpoint-classifier.ts) tells them apart.
export const MCP_SIDECAR_FIX =
  'use the AutoMem API base URL (the REST API) instead; the bridge URL belongs to a remote MCP connection';

// The /health payload of bridges older than automem 0.17.0, which advertised
// `transports` and `endpoints`. Newer ones answer only `status`, so false here
// does not rule a bridge out. A body with `falkordb` or `qdrant` is the REST
// API's own /health, even if a later release advertises the MCP URL there.
export function isMcpSidecarHealth(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  if ('falkordb' in body || 'qdrant' in body) return false;
  return 'endpoints' in body || 'transports' in body;
}

/**
 * Whether a URL ends in the bridge's /mcp or /mcp/sse. Reads the path as requests
 * are built on it (toBaseUrl): trimmed, and without any trailing slash.
 */
export function hasMcpSidecarPath(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url.trim()).pathname;
  } catch {
    return false;
  }
  return /\/mcp(\/sse)?\/*$/i.test(pathname);
}

function parseConnection(content: string): { endpoint: string; apiKey?: string } {
  const parsed: unknown = JSON.parse(content);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.endpoint !== 'string' ||
    !record.endpoint.trim() ||
    (record.apiKey !== undefined && typeof record.apiKey !== 'string')
  )
    throw new Error();
  const url = new URL(record.endpoint);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
  return {
    endpoint: record.endpoint,
    apiKey: typeof record.apiKey === 'string' && record.apiKey ? record.apiKey : undefined,
  };
}

/** Local plugin connection stored separately from the MCP manifest and process env. */
export function readAutoMemConnectionFile(
  env: NodeJS.ProcessEnv = process.env
): { endpoint: string; apiKey?: string } | undefined {
  const file = env.AUTOMEM_CONNECTION_FILE;
  if (!file) return undefined;
  try {
    return parseConnection(fs.readFileSync(file, 'utf8'));
  } catch {
    // Never include the file contents or parser errors, which can contain secrets.
    throw new Error(
      'The AutoMem connection file is missing or invalid. Re-run the AutoMem installer.'
    );
  }
}

/** Where the installer saves the connection of its Cursor plugin copy. */
export function cursorConnectionPath(homeDir: string): string {
  return path.join(homeDir, '.cursor', 'plugins', 'local', 'automem', 'cursor', 'connection.json');
}

/**
 * The connection the installer saved for Cursor, for a server that would otherwise
 * refuse every call.
 *
 * Cursor prefers a plugin that is enabled in Claude Code over the installer's copy of
 * it. That one has no form in Cursor, so the server it starts gets no URL. The Cursor
 * manifest sets AUTOMEM_FALLBACK_CONNECTION=cursor to allow this file then. Only the
 * host can ask for it, so pass the environment from before the project .env was read.
 *
 * The caller uses URL and key of the file together, or neither. A file that is there
 * but cannot be used gives `unused` instead, which says why without repeating any of it.
 *
 * `homeDir` is the home folder as the host gave it, taken before the .env was read too.
 * Anything but an absolute path counts as unknown, because it would lead into the folder
 * the server starts in, which can be a project of someone else.
 */
export function readCursorFallbackConnection(
  hostEnv: NodeJS.ProcessEnv,
  notes: UnexpandedSettingNotes,
  homeDir: string | undefined
): { connection?: { endpoint: string; apiKey?: string }; unused?: string } {
  if (hostEnv.AUTOMEM_FALLBACK_CONNECTION !== 'cursor' || !notes.refuseCalls) return {};
  // The form has a URL, and an empty export hides it. That one is meant, not this file.
  if (firstNonBlank([hostEnv.AUTOMEM_FORM_API_URL])) return {};
  if (!homeDir || !path.isAbsolute(homeDir)) return {};
  const unused = (why: string) => ({
    unused: `A connection is saved for Cursor in ${cursorConnectionPath('~')}, but it was not used, because ${why}. Run the AutoMem installer for Cursor again.`,
  });
  const file = cursorConnectionPath(homeDir);
  let content: string;
  let fd: number | undefined;
  try {
    if (!fs.lstatSync(file).isFile()) return unused('it is a link or not a file');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return unused('it is a link or not a file');
    // Windows has no such modes; the file is in the user's profile there.
    const uid = process.getuid?.();
    if (uid !== undefined && stat.uid !== uid) return unused('it belongs to another user');
    if (uid !== undefined && (stat.mode & 0o077) !== 0) return unused('other users can read it');
    content = fs.readFileSync(fd, 'utf8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === 'ENOENT' || code === 'ENOTDIR' ? {} : unused('it cannot be read');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  try {
    return { connection: parseConnection(content) };
  } catch {
    // Never the parser's error, which can contain the key.
    return unused('it is damaged');
  }
}

/** The user's home folder, or undefined where the system does not know it. */
export function readHomeDir(): string | undefined {
  try {
    return os.homedir();
  } catch {
    return undefined;
  }
}
