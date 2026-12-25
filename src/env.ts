import fs from 'node:fs';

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
 * passed it as literal `${...}` text. Whatever URL is used instead is not the one
 * the host meant, so a key from the same environment is not sent to it.
 */
function lostUrlVariable(
  env: NodeJS.ProcessEnv
): 'AUTOMEM_API_URL' | 'AUTOMEM_ENDPOINT' | undefined {
  if (isUnexpandedPlaceholder(env.AUTOMEM_API_URL)) return 'AUTOMEM_API_URL';
  return isUnexpandedPlaceholder(env.AUTOMEM_ENDPOINT) &&
    resolveAutoMemApiUrl(env).source === 'default'
    ? 'AUTOMEM_ENDPOINT'
    : undefined;
}

function describeReplacedUrl(lost: string, usedFrom: string, keyWithheld: boolean): string {
  return `The host passed ${lost} as literal placeholder text instead of your value, so the URL in ${usedFrom} is in use.${
    keyWithheld ? ' The API key the host passed is not sent there.' : ''
  } Set the AutoMem API URL and API key together in the plugin settings, then fully restart the host.`;
}

/**
 * Let the project .env supply settings the host passed as literal `${...}` text.
 * dotenv skips every name that is already set, so the template would otherwise
 * hide a real value. An explicit blank still hides it: host configs write blanks
 * to shadow .env.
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
 * `hostEnv` is a copy of the environment from before the .env was read. It tells
 * where a value came from; both sides can hold the same one.
 */
export function fillUnexpandedSettings(
  env: NodeJS.ProcessEnv,
  projectEnv: Record<string, string> = {},
  hostEnv: NodeJS.ProcessEnv
): UnexpandedSettingNotes {
  const lost = lostUrlVariable(env);
  const fill = (names: string[]) => {
    for (const name of names) {
      if (projectEnv[name] && isUnexpandedPlaceholder(env[name])) env[name] = projectEnv[name];
    }
  };
  fill(['AUTOMEM_API_URL', 'AUTOMEM_ENDPOINT']);
  const projectUrl = resolveAutoMemApiUrl(projectEnv);
  const url = resolveAutoMemApiUrl(env);
  const usesProjectUrl =
    projectUrl.source !== 'default' && sameAutoMemEndpoint(projectUrl.url, url.url);
  const keyNames = ['AUTOMEM_API_KEY', 'AUTOMEM_API_TOKEN'];
  if (projectUrl.source === 'default' || usesProjectUrl) {
    if (!readEnvironmentApiKey(hostEnv)) fill(keyNames);
  } else if (keyNames.some((name) => isUnexpandedPlaceholder(hostEnv[name]))) {
    for (const name of keyNames) {
      if (hostEnv[name] === undefined) delete env[name];
    }
  }
  if (!lost || !usesProjectUrl) return {};

  env[lost] = url.url;
  const projectKey = readEnvironmentApiKey(projectEnv);
  const hostKey = readEnvironmentApiKey(env);
  const keyWithheld = hostKey !== undefined && hostKey !== projectKey;
  if (keyWithheld) {
    env.AUTOMEM_API_KEY = projectKey ?? '';
    env.AUTOMEM_API_TOKEN = '';
  }
  return { endpoint: describeReplacedUrl(lost, 'the project .env', keyWithheld) };
}

/** Plain-word notes on settings that arrived as literal `${...}` text. No values. */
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
  /** Set when that is why there is no API key for the URL in use. */
  apiKey?: string;
}

export function describeUnexpandedSettings(
  env: NodeJS.ProcessEnv = process.env
): UnexpandedSettingNotes {
  const anyUnexpanded = (names: string[]) =>
    names.some((name) => isUnexpandedPlaceholder(env[name]));
  const url = resolveAutoMemApiUrl(env);
  const lost = lostUrlVariable(env);
  if (url.source === 'default' && lost) {
    return {
      endpoint: `The host passed ${lost} as literal placeholder text instead of your value. Memory calls are refused, because the built-in default ${DEFAULT_AUTOMEM_API_URL} may be a different AutoMem. Set the AutoMem API URL (and API key) in the plugin settings, then fully restart the host.`,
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
  const keyWithheld = Boolean(lost && readEnvironmentApiKey(env));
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
    ...(lost ? { endpoint: describeReplacedUrl(lost, usedFrom, keyWithheld) } : {}),
    ...(keyIsTemplate
      ? {
          apiKey:
            'The host passed the AutoMem API key as literal placeholder text instead of your value, so no key is sent. Set the API key in the plugin settings, then fully restart the host.',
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
/** Local plugin connection stored separately from the MCP manifest and process env. */
export function readAutoMemConnectionFile(
  env: NodeJS.ProcessEnv = process.env
): { endpoint: string; apiKey?: string } | undefined {
  const file = env.AUTOMEM_CONNECTION_FILE;
  if (!file) return undefined;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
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
  } catch {
    // Never include the file contents or parser errors, which can contain secrets.
    throw new Error(
      'The AutoMem connection file is missing or invalid. Re-run the AutoMem installer.'
    );
  }
}
