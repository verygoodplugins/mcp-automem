import { MCP_SIDECAR_FIX, hasMcpSidecarPath, isMcpSidecarHealth } from './env.js';

// What answers at a base URL: the AutoMem REST API that AUTOMEM_API_URL needs,
// or the MCP bridge (automem/mcp-sse-server), a separate service that serves
// /mcp to remote MCP clients. Classifying takes and sends no credential, so a
// caller can look at a host before sending it the API key.

export interface EndpointFetchResponse {
  ok: boolean;
  status: number;
  /** Final URL after redirects, when the fetch implementation reports it. */
  url?: string;
  headers?: { get(name: string): string | null };
  body?: {
    cancel(): Promise<unknown>;
    getReader?(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<unknown>;
    };
  } | null;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
}

export type EndpointFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: 'follow' | 'manual';
  }
) => Promise<EndpointFetchResponse>;

export type AutoMemEndpointClassification =
  /** `health` is the /health body, so callers need no second request for it. */
  | { kind: 'rest-api'; health: Record<string, unknown> }
  /** AutoMem 0.17.0 or later with no AUTOMEM_API_TOKEN: every route answers 503. */
  | { kind: 'rest-api-no-token' }
  | { kind: 'mcp-bridge'; oauth: boolean; mcpUrl: string }
  | {
      kind: 'unknown';
      reason: 'http-error' | 'invalid-json' | 'no-status' | 'not-automem' | 'redirected';
      httpStatus: number;
      /** The server's own error text, for `http-error`. */
      detail?: string;
      /** Where /health was answered from, for `redirected`. */
      redirectOrigin?: string;
    }
  /** The URL itself cannot be used. Nothing was sent, and trying again cannot help. */
  | { kind: 'invalid-url'; message: string }
  | { kind: 'unreachable'; error: unknown };

export interface ClassifyEndpointOptions {
  fetchFn?: EndpointFetch;
  /** Limit for /health, and for the check of an open bridge. Headers and body. Default 10000 ms. */
  timeoutMs?: number;
  /** Absolute `Date.now()` cutoff for all requests together. */
  deadlineAt?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const BRIDGE_PROBE_TIMEOUT_MS = 3_000;

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

/**
 * Run one request, headers AND body, under its own timer. `raceAbort` ends a
 * body read that ignores the signal.
 */
export async function runTimedProbe<T>(
  limits: { timeoutMs: number; deadlineAt?: number },
  work: (helpers: {
    signal: AbortSignal;
    raceAbort: <U>(promise: Promise<U>) => Promise<U>;
  }) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const remainingMs =
    limits.deadlineAt === undefined ? limits.timeoutMs : limits.deadlineAt - Date.now();
  if (remainingMs <= 0) throw abortError();
  const timer = setTimeout(() => controller.abort(), Math.min(limits.timeoutMs, remainingMs));
  const raceAbort = async <U>(promise: Promise<U>): Promise<U> => {
    if (controller.signal.aborted) throw abortError();
    return await new Promise<U>((resolve, reject) => {
      const onAbort = () => reject(abortError());
      controller.signal.addEventListener('abort', onAbort, { once: true });
      promise.then(resolve, reject).finally(() => {
        controller.signal.removeEventListener('abort', onAbort);
      });
    });
  };
  try {
    return await work({ signal: controller.signal, raceAbort });
  } finally {
    clearTimeout(timer);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function parseHttpUrl(value: string): URL | undefined {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Why a value is not a web address at all, or undefined. The text never repeats the value. */
export const describeNonHttpUrl = (value: string): string | undefined =>
  parseHttpUrl(value) ? undefined : 'The AutoMem API URL is not a valid http:// or https:// URL.';

/**
 * Why a value cannot be an AutoMem API URL, or undefined when it can. Call it
 * before a request or a log line: credentials, a query and a fragment can hold a
 * key, and none of them works in a base URL. The text never repeats the value.
 */
export function describeInvalidApiUrl(endpoint: string): string | undefined {
  const url = parseHttpUrl(endpoint);
  if (!url) return describeNonHttpUrl(endpoint);
  if (!url.username && !url.password && !url.search && !url.hash) return undefined;
  const bridge = hasMcpSidecarPath(url.href)
    ? ` It also ends in /mcp, which is the MCP bridge: ${MCP_SIDECAR_FIX}.`
    : '';
  return `The AutoMem API URL must not contain credentials, a query or a fragment.${bridge}`;
}

/**
 * Origin and path of a URL without trailing slashes: the one base every request
 * URL is built on, and the only form of a URL that is safe to print.
 */
export function toBaseUrl(value: string): string {
  const url = parseHttpUrl(value);
  return url ? `${url.origin}${url.pathname.replace(/\/+$/, '')}` : '<invalid URL>';
}

// Fetch refuses these in a header, with an error that repeats the whole value.
function hasUnsendableCharacter(value: string): boolean {
  return [...value].some((char) => {
    const code = char.codePointAt(0)!;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code > 0xff;
  });
}

/**
 * Why a key cannot be sent, or undefined when it can. Whitespace around it is
 * ignored, as fetch drops it. The text never repeats the key.
 */
export function describeInvalidApiKey(key: string, label = 'AUTOMEM_API_KEY'): string | undefined {
  return hasUnsendableCharacter(key.trim())
    ? `${label} contains a line break or another character that cannot be sent in a header. Set it again as a single line.`
    : undefined;
}

/** The Authorization value for a key, refused before fetch can print it in an error. */
export function bearerAuthorization(key: string, label?: string): string {
  const problem = describeInvalidApiKey(key, label);
  if (problem) throw new Error(problem);
  return `Bearer ${key.trim()}`;
}

/** A /health status that says who may ask, not which service this is. */
export function isHealthRefused(httpStatus: number): boolean {
  return httpStatus === 401 || httpStatus === 403;
}

/**
 * Whether a base URL that did not prove to be REST is the bridge, and has OAuth
 * on. Only its own /mcp counts: another service on the host may be a bridge.
 */
async function probeBridge(
  base: string,
  fetchFn: EndpointFetch,
  deadlineAt: number | undefined
): Promise<{ oauth: boolean } | undefined> {
  const limits = { timeoutMs: BRIDGE_PROBE_TIMEOUT_MS, deadlineAt };
  // A redirect is never followed: another origin says nothing about this one.
  const probe = async <T>(
    url: string,
    accept: string,
    read: (response: EndpointFetchResponse, json: () => Promise<unknown>) => Promise<T>
  ): Promise<T | undefined> => {
    try {
      return await runTimedProbe(limits, async ({ signal, raceAbort }) => {
        const response = await raceAbort(
          fetchFn(url, { headers: { Accept: accept }, redirect: 'manual', signal })
        );
        return read(response, () => raceAbort(response.json?.() ?? Promise.resolve(undefined)));
      });
    } catch {
      return undefined;
    }
  };

  // RFC 9728 puts the resource's path after the well-known prefix. A bridge
  // answers every path below that prefix, so what it names has to match.
  const { origin } = new URL(base);
  const mcpUrl = `${base}/mcp`;
  const advertised = await probe(
    `${origin}/.well-known/oauth-protected-resource${mcpUrl.slice(origin.length)}`,
    'application/json',
    async (response, json) => response.ok && asRecord(await json()).resource === mcpUrl
  );
  if (advertised) return { oauth: true };

  // Also reached when the bridge's public URL is not the one we were given.
  return probe(mcpUrl, 'application/json, text/event-stream', async (response, json) => {
    if (response.status !== 401) {
      // Could be an open event stream; do not wait for it.
      void response.body?.cancel().catch(() => {});
      return undefined;
    }
    if (/\bresource_metadata=/i.test(response.headers?.get('www-authenticate') ?? '')) {
      void response.body?.cancel().catch(() => {});
      return { oauth: true };
    }
    const { error } = asRecord(await json());
    return typeof error === 'string' && error.startsWith('Missing API token')
      ? { oauth: false }
      : undefined;
  });
}

const INITIALIZE_REQUEST = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'mcp-automem-check', version: '1' },
  },
});
const MAX_INITIALIZE_ANSWER_CHARS = 262_144;

function isInitializeResult(text: string): boolean {
  try {
    const message = asRecord(JSON.parse(text));
    return message.jsonrpc === '2.0' && Boolean(asRecord(message.result).serverInfo);
  } catch {
    return false;
  }
}

/**
 * The data of each event so far. One event can spread its data over several lines. The last
 * one may still be incomplete: a stream can also end, or pause, without the blank line.
 */
const eventsOf = (stream: string): string[] =>
  stream
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((event) =>
      event
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5))
        .join('\n')
    );

/** Whether a body holds an `initialize` result. An event stream may stay open after it. */
async function readsInitializeResult(
  response: EndpointFetchResponse,
  raceAbort: <U>(promise: Promise<U>) => Promise<U>
): Promise<boolean> {
  const isEventStream = /^text\/event-stream\b/i.test(response.headers?.get('content-type') ?? '');
  const hasResult = (text: string) =>
    isEventStream ? eventsOf(text).some(isInitializeResult) : isInitializeResult(text);

  const reader = response.body?.getReader?.();
  if (!reader) return hasResult(await raceAbort(response.text?.() ?? Promise.resolve('')));
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length <= MAX_INITIALIZE_ANSWER_CHARS) {
      const { done, value } = await raceAbort(reader.read());
      if (done) return hasResult(text);
      text += decoder.decode(value, { stream: true });
      if (isEventStream && hasResult(text)) return true;
    }
    return false;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** Statuses of a gateway or a busy server. They do not say who may use the bridge. */
function isNoVerdict(httpStatus: number): boolean {
  return httpStatus >= 500 || httpStatus === 408 || httpStatus === 429;
}

/**
 * Whether the bridge at a base URL serves `<base>/mcp` to anyone: `open` when it
 * answers an `initialize` that carries no credential. `unknown` when it gave no
 * answer in time or a gateway answered for it, so never treat that as `closed`.
 * Never follows a redirect.
 */
export async function probeOpenBridge(
  base: string,
  fetchFn: EndpointFetch,
  limits: Pick<ClassifyEndpointOptions, 'timeoutMs' | 'deadlineAt'> = {}
): Promise<'open' | 'closed' | 'unknown'> {
  try {
    return await runTimedProbe(
      // As long as /health gets: a slow bridge can be an open one.
      { timeoutMs: limits.timeoutMs ?? DEFAULT_TIMEOUT_MS, deadlineAt: limits.deadlineAt },
      async ({ signal, raceAbort }) => {
        const response = await raceAbort(
          fetchFn(`${base}/mcp`, {
            method: 'POST',
            headers: {
              Accept: 'application/json, text/event-stream',
              'Content-Type': 'application/json',
            },
            body: INITIALIZE_REQUEST,
            redirect: 'manual',
            signal,
          })
        );
        if (response.ok) {
          return (await readsInitializeResult(response, raceAbort)) ? 'open' : 'closed';
        }
        void response.body?.cancel().catch(() => {});
        return isNoVerdict(response.status) ? 'unknown' : 'closed';
      }
    );
  } catch {
    return 'unknown';
  }
}

/**
 * Work out which AutoMem service, if any, answers at a base URL. Sends no
 * credential. A REST API is settled by its /health alone; the bridge probes run
 * only when /health answered without proving REST, or refused to answer.
 */
export async function classifyAutoMemEndpoint(
  endpoint: string,
  options: ClassifyEndpointOptions = {}
): Promise<AutoMemEndpointClassification> {
  const fetchFn: EndpointFetch = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  const limits = {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    deadlineAt: options.deadlineAt,
  };

  // An /mcp URL names its bridge whatever follows the path, so its query is dropped.
  const mcpUrlGiven = hasMcpSidecarPath(endpoint.trim());
  const problem = describeInvalidApiUrl(
    mcpUrlGiven ? endpoint.trim().replace(/[?#].*$/, '') : endpoint
  );
  if (problem) return { kind: 'invalid-url', message: problem };
  const { origin } = new URL(endpoint.trim());
  const given = toBaseUrl(endpoint);
  const base = mcpUrlGiven ? toBaseUrl(given.replace(/\/mcp(\/sse)?$/i, '')) : given;
  const healthUrl = `${base}/health`;

  let response: EndpointFetchResponse;
  let body: unknown;
  let validJson = true;
  try {
    response = await runTimedProbe(limits, async ({ signal, raceAbort }) => {
      const answer = await fetchFn(healthUrl, {
        headers: { Accept: 'application/json' },
        signal,
      });
      try {
        body = answer.json ? await raceAbort(answer.json()) : undefined;
      } catch (error) {
        if ((error as Error).name === 'AbortError') throw error;
        validJson = false;
      }
      return answer;
    });
  } catch (error) {
    return { kind: 'unreachable', error };
  }

  const httpStatus = response.status;
  const answeredBy = response.url ? new URL(response.url).origin : origin;
  if (answeredBy !== origin) {
    return { kind: 'unknown', reason: 'redirected', httpStatus, redirectOrigin: answeredBy };
  }
  const mcpUrl = `${base}/mcp`;
  const health = asRecord(body);
  // A gateway that wants the key on every path, or a proxy that hides /health,
  // answers in its own words, often HTML. Only the bridge can be ruled out here.
  if (isHealthRefused(httpStatus)) {
    const bridge = await probeBridge(base, fetchFn, options.deadlineAt);
    if (bridge) return { kind: 'mcp-bridge', ...bridge, mcpUrl };
  } else if (!validJson) {
    return { kind: 'unknown', reason: 'invalid-json', httpStatus };
  }
  if (!response.ok) {
    const detail = [health.message, health.detail].find((text) => typeof text === 'string');
    // The text, not the status: a proxy also answers 503 while a server boots.
    if (httpStatus === 503 && /^API token not configured/i.test(String(detail ?? ''))) {
      return { kind: 'rest-api-no-token' };
    }
    return {
      kind: 'unknown',
      reason: 'http-error',
      httpStatus,
      ...(detail ? { detail: String(detail) } : {}),
    };
  }

  // Every REST release reports its two databases here; no bridge release does.
  if ('falkordb' in health || 'qdrant' in health) return { kind: 'rest-api', health };

  // Bridges that still sent this payload predate OAuth sign-in.
  if (isMcpSidecarHealth(health)) return { kind: 'mcp-bridge', oauth: false, mcpUrl };
  if (typeof health.status !== 'string') {
    return { kind: 'unknown', reason: 'no-status', httpStatus };
  }
  const bridge = await probeBridge(base, fetchFn, options.deadlineAt);
  return bridge
    ? { kind: 'mcp-bridge', ...bridge, mcpUrl }
    : { kind: 'unknown', reason: 'not-automem', httpStatus };
}
