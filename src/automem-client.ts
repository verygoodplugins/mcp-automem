import type {
  AutoMemConfig,
  InlineAssociation,
  ConfirmedAssociation,
  BatchMemoryInput,
  MemoryRecord,
  RecallResult,
  StoredMemory,
  HealthStatus,
  StoreMemoryArgs,
  StoreMemoryResult,
  RecallMemoryArgs,
  AssociationInput,
  AssociateMemoryArgs,
  AssociateMemoryResult,
  UpdateMemoryArgs,
  DeleteMemoryArgs,
  DeleteMemoryResult,
  SupersedeRelationType,
} from './types.js';
import { INLINE_RELATION_TYPES } from './types.js';
import { MCP_SIDECAR_FIX, hasMcpSidecarPath } from './env.js';
import {
  bearerAuthorization,
  classifyAutoMemEndpoint,
  describeInvalidApiKey,
  describeInvalidApiUrl,
  isHealthRefused,
  toBaseUrl,
  type AutoMemEndpointClassification,
} from './endpoint-classifier.js';

const INLINE_FIELDS = ['associations', 'idempotency_key'] as const;
const BATCH_DISALLOWED_FIELDS = [
  'id',
  'embedding',
  't_valid',
  't_invalid',
  ...INLINE_FIELDS,
] as const;
const BATCH_TOP_LEVEL_SINGLE_FIELDS = [
  'content',
  'type',
  'confidence',
  'tags',
  'importance',
  'embedding',
  'metadata',
  'timestamp',
  't_valid',
  't_invalid',
  'updated_at',
  'last_accessed',
  'supersedes_memory_id',
  'supersede_relation',
  'supersede_reason',
  ...INLINE_FIELDS,
] as const;
const BATCH_MAX_ITEMS = 500;
const ASSOCIATION_BATCH_TOP_LEVEL_SINGLE_FIELDS = [
  'memory1_id',
  'memory2_id',
  'type',
  'strength',
  'context',
  'reason',
  'pattern_type',
  'confidence',
  'resolution',
  'observations',
  'timestamp',
  'transformation',
  'role',
] as const;
const ASSOCIATION_OPTIONAL_PROP_FIELDS = [
  'context',
  'reason',
  'pattern_type',
  'confidence',
  'resolution',
  'observations',
  'timestamp',
  'transformation',
  'role',
] as const;
const SUPERSEDE_RELATIONS: readonly SupersedeRelationType[] = ['INVALIDATED_BY', 'EVOLVED_INTO'];

function nonEmptyTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return tags.map((t) => (typeof t === 'string' ? t.trim() : '')).filter((t) => t.length > 0);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * AutoMem services older than 0.16.0 have no `associations` branch in POST /associate,
 * so a valid batch request falls through to single-association validation and comes back
 * as `'memory1_id' and 'memory2_id' are required` — naming the exact fields the client
 * did send, inside every item. That reads as a malformed client request rather than an
 * outdated service, so restate it as the version mismatch it is.
 */
function explainBatchAssociateRejection(error: unknown, itemCount: number): unknown {
  const status = (error as { status?: number } | null | undefined)?.status;
  const message = errorMessage(error);
  const isSingleModeValidation = status === 400 && /memory1_id|memory2_id/.test(message);
  if (!isSingleModeValidation) return error;

  const explained = new Error(
    `associate_memories: the AutoMem service rejected batch mode with "${message}". ` +
      'Batch `associations` requires AutoMem 0.16.0 or newer; older services ignore the ' +
      'array and validate the payload as a single association. Upgrade the AutoMem service, ' +
      `or send the ${itemCount} association(s) one per call.`
  ) as Error & { status?: number };
  explained.status = status;
  return explained;
}

// The API's own message and rule (automem/api/memory.py _validate_memory_id).
const INVALID_MEMORY_ID_MESSAGE = 'memory_id must be a valid UUID';

// What Python's int(s, 16) parses: optional whitespace on either end, a "+", a
// "0x" prefix, then hex digits with single underscores between them. int() reads
// any Unicode decimal digit as its ASCII value first, so every one counts as a
// digit, and a Unicode zero can start the prefix ("٠x"). The prefix's digit is
// captured so the caller can check that it is a zero.
const PY_SPACE = '[\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]*';
const PY_HEX_DIGIT = '(?:[a-fA-F]|\\p{Nd})';
const PY_HEX_INT_RE = new RegExp(
  `^${PY_SPACE}\\+?(?:(\\p{Nd})[xX]_?)?${PY_HEX_DIGIT}(?:_?${PY_HEX_DIGIT})*${PY_SPACE}$`,
  'u'
);
const DECIMAL_DIGIT_RE = /^\p{Nd}$/u;

// Unicode encodes each decimal digit set as one contiguous run from 0 to 9, so a
// digit's value is its distance from the start of its run of digits, mod 10.
function isDecimalZero(digit: string): boolean {
  const codePoint = digit.codePointAt(0)!;
  let runStart = codePoint;
  while (runStart > 0 && DECIMAL_DIGIT_RE.test(String.fromCodePoint(runStart - 1))) {
    runStart -= 1;
  }
  return (codePoint - runStart) % 10 === 0;
}

/**
 * True when Python's uuid.UUID(), which the API validates ids with, accepts `value`:
 * it drops "urn:" and "uuid:", strips braces from both ends and removes every hyphen,
 * then needs 32 characters that int(s, 16) parses. Nothing it accepts contains "/" or
 * ".", so an accepted id cannot reach another route under /memory/.
 */
export function isUuidAcceptedByApi(value: string): boolean {
  const hex = value
    .replaceAll('urn:', '')
    .replaceAll('uuid:', '')
    .replace(/^[{}]+|[{}]+$/g, '')
    .replaceAll('-', '');
  if ([...hex].length !== 32) return false;
  const match = PY_HEX_INT_RE.exec(hex);
  const prefixDigit = match?.[1];
  return match !== null && (prefixDigit === undefined || isDecimalZero(prefixDigit));
}

// An id goes into the URL path, where one the API would reject can reach a different
// route first: "by-tag" hits GET/DELETE /memory/by-tag, and ".." normalizes to "/".
// Refuse those with the API's own message before any request.
function memoryPath(memoryId: string): string {
  if (!isUuidAcceptedByApi(memoryId)) {
    throw new Error(INVALID_MEMORY_ID_MESSAGE);
  }
  return `memory/${encodeURIComponent(memoryId)}`;
}

function mapStoredMemory(raw: any) {
  return {
    memory_id: raw?.id || raw?.memory_id || '',
    content: raw?.content || '',
    summary: raw?.summary,
    tags: raw?.tags || [],
    importance: raw?.importance ?? 0,
    created_at: raw?.timestamp || raw?.created_at || '',
    updated_at: raw?.updated_at || raw?.timestamp || '',
    metadata: raw?.metadata || {},
    type: raw?.type,
    confidence: raw?.confidence,
    last_accessed: raw?.last_accessed,
    ...memoryStateFields(raw),
  };
}

// t_valid, t_invalid and archived explain why a current_only: false or history recall
// returned a memory. Kept only when the API sent a real value, so a null never reaches
// a client that validates structuredContent against the outputSchema.
function memoryStateFields(raw: any): Pick<StoredMemory, 't_valid' | 't_invalid' | 'archived'> {
  return {
    ...(typeof raw?.t_valid === 'string' ? { t_valid: raw.t_valid } : {}),
    ...(typeof raw?.t_invalid === 'string' ? { t_invalid: raw.t_invalid } : {}),
    ...(typeof raw?.archived === 'boolean' ? { archived: raw.archived } : {}),
  };
}

function wrapMemoryAsRecallResult(raw: any): RecallResult['results'][number] {
  const memory = mapStoredMemory(raw);
  return {
    id: memory.memory_id,
    match_type: 'direct',
    final_score: 1,
    score_components: {},
    relations: [],
    memory: memory as any,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateInlineStore(args: StoreMemoryArgs): InlineAssociation[] | undefined {
  const { associations, idempotency_key: key } = args;
  if (
    key !== undefined &&
    (typeof key !== 'string' || !UUID.test(key) || associations === undefined)
  ) {
    throw new Error('store_memory: idempotency_key requires a UUID and associations');
  }
  if (associations === undefined) return;
  if (
    args.memories !== undefined ||
    args.supersedes_memory_id !== undefined ||
    args.supersede_relation !== undefined ||
    args.supersede_reason !== undefined
  ) {
    throw new Error('store_memory: associations cannot be combined with batch or supersede fields');
  }
  if (!Array.isArray(associations) || associations.length < 1 || associations.length > 10) {
    throw new Error('store_memory: associations must contain 1 to 10 links');
  }

  const seen = new Set<string>();
  return associations.map((item, index) => {
    const label = `store_memory: associations[${index}]`;
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      Object.keys(item).some((k) => !['target_id', 'type', 'direction', 'strength'].includes(k))
    ) {
      throw new Error(`${label} accepts only target_id, type, direction, and strength`);
    }
    const { target_id, type, direction = 'out', strength = 0.5 } = item;
    if (typeof target_id !== 'string' || !UUID.test(target_id))
      throw new Error(`${label}.target_id must be a UUID`);
    if (!INLINE_RELATION_TYPES.includes(type))
      throw new Error(`${label}.type must be one of ${INLINE_RELATION_TYPES.join(', ')}`);
    if (direction !== 'out' && direction !== 'in')
      throw new Error(`${label}.direction must be out or in`);
    if (!Number.isFinite(strength) || strength < 0 || strength > 1)
      throw new Error(`${label}.strength must be between 0 and 1`);
    const identity = [target_id.toLowerCase(), type, direction].join('/');
    if (seen.has(identity)) throw new Error(`${label} duplicates an earlier link`);
    seen.add(identity);
    return { ...item, target_id: target_id.toLowerCase() };
  });
}

function confirmedInlineStore(
  memoryId: string,
  links: InlineAssociation[],
  response: { associations?: ConfirmedAssociation[]; replayed?: boolean; qdrant?: string } | null
): StoreMemoryResult {
  const rows = response?.associations;
  // Older servers can accept the memory and silently ignore the new fields.
  if (
    !memoryId ||
    !Array.isArray(rows) ||
    rows.length !== links.length ||
    !links.every(({ target_id, type, direction, strength = 0.5 }, index) => {
      const row = rows[index];
      return (
        row?.index === index &&
        row.relation_type === type &&
        row.strength === strength &&
        row.memory1_id === (direction === 'in' ? target_id : memoryId) &&
        row.memory2_id === (direction === 'in' ? memoryId : target_id)
      );
    })
  ) {
    throw new Error(
      `store_memory: ${memoryId ? 'memory ' + memoryId : 'a memory'} may already exist. The server did not confirm the requested associations. Verify before retrying. Use associate_memories for missing links.`
    );
  }
  return {
    memory_id: memoryId,
    associations: rows,
    replayed: response?.replayed === true,
    message: response?.replayed
      ? `Links confirmed. Vector index status is ${response.qdrant ?? 'unknown'}.`
      : 'Memory and associations stored successfully',
  };
}

function sanitizeAssociationInput(
  association: Partial<AssociationInput>,
  indexLabel: string
): AssociationInput {
  const memory1Id = typeof association.memory1_id === 'string' ? association.memory1_id.trim() : '';
  const memory2Id = typeof association.memory2_id === 'string' ? association.memory2_id.trim() : '';
  const type = association.type;
  const strength = association.strength;

  if (!memory1Id) {
    throw new Error(`associate_memories: ${indexLabel} memory1_id is required`);
  }
  if (!memory2Id) {
    throw new Error(`associate_memories: ${indexLabel} memory2_id is required`);
  }
  if (!type) {
    throw new Error(`associate_memories: ${indexLabel} type is required`);
  }
  if (typeof strength !== 'number' || !Number.isFinite(strength)) {
    throw new Error(`associate_memories: ${indexLabel} strength is required`);
  }
  if (strength < 0 || strength > 1) {
    throw new Error(`associate_memories: ${indexLabel} strength must be between 0 and 1`);
  }

  return {
    memory1_id: memory1Id,
    memory2_id: memory2Id,
    type,
    strength,
    ...Object.fromEntries(
      ASSOCIATION_OPTIONAL_PROP_FIELDS.flatMap((field) => {
        const value = association[field];
        return value === undefined ? [] : [[field, value]];
      })
    ),
  };
}

/**
 * Only GET is replayed after a timeout, dropped connection, or 5xx. Every
 * write the client sends (POST /memory, POST /memory/batch, POST /associate,
 * PATCH and DELETE /memory/...) can commit on the server even when the client
 * sees a failure: a slow server that commits a batch store after the 25s abort
 * gets a fresh copy of every memory on each replay. No non-GET endpoint is
 * allow-listed — recall and health are already GET, and /associate gives no
 * idempotency guarantee the client can rely on.
 */
function isReplayableMethod(method: string): boolean {
  return method === 'GET';
}

/**
 * Error for a write whose outcome the client cannot know. `status` is set when
 * the server answered (5xx or an unreadable body); `cause` keeps the original.
 */
function writeOutcomeUnknownError(
  method: string,
  path: string,
  reason: string,
  cause: unknown,
  status?: number
): Error & { status?: number; outcomeUnknown: true } {
  const route = `/${path.replace(/^\//, '').split('?')[0]}`;
  const error = new Error(
    `AutoMem ${method} ${route} outcome unknown: ${reason}. The write may have been applied, ` +
      'so it was not retried. Verify with recall_memory before retrying to avoid duplicates.',
    { cause }
  ) as Error & { status?: number; outcomeUnknown: true };
  error.outcomeUnknown = true;
  if (status !== undefined) error.status = status;
  return error;
}

/** Per-call overrides for a single request, e.g. a health probe that must not retry. */
export interface RequestOverrides {
  timeoutMs?: number;
  maxRetries?: number;
}

const RETRY_BASE_DELAY_MS = 500;
/** Limit for a look at /health on behalf of a call, which has its own timeout and retries. */
const HOST_LOOK_TIMEOUT_MS = 5_000;

async function waitBeforeRetry(reason: string, attempt: number, maxRetries: number): Promise<void> {
  const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
  console.error(
    `[AutoMem] ${reason}, retrying after ${delay}ms (attempt ${attempt + 1}/${maxRetries})...`
  );
  await new Promise((resolve) => setTimeout(resolve, delay));
}

type NonRestClassification = Exclude<AutoMemEndpointClassification, { kind: 'rest-api' }>;
type UnverifiedClassification = Extract<AutoMemEndpointClassification, { kind: 'unknown' }>;

const IF_BRIDGE = `If it is the MCP bridge, ${MCP_SIDECAR_FIX}`;

function isServerError(httpStatus: number): boolean {
  return httpStatus >= 500 && httpStatus < 600;
}

/** Why a classification may change on its own (the server is down or booting). */
function transientReason(result: AutoMemEndpointClassification): string | undefined {
  if (result.kind === 'unreachable') return 'Network error';
  if (result.kind !== 'unknown' || !isServerError(result.httpStatus)) return undefined;
  if (result.reason === 'invalid-json') return `Invalid JSON response (${result.httpStatus})`;
  return result.reason === 'http-error' ? `HTTP ${result.httpStatus}` : undefined;
}

/**
 * The host answered /health, but not in a way that says what it is: a gateway, a
 * proxy or a load balancer can do that in front of a working REST API. That
 * includes a redirect to another origin, as a gateway may send only requests
 * without a key to its sign-in page.
 */
function isUnverified(result: AutoMemEndpointClassification): result is UnverifiedClassification {
  return result.kind === 'unknown' && !transientReason(result);
}

/** What /health answered on an unverified host. */
function describeUnverified(result: UnverifiedClassification): string {
  const detail = result.detail ? ` (${result.detail})` : '';
  switch (result.reason) {
    case 'http-error':
      return `/health ${isHealthRefused(result.httpStatus) ? 'was refused with' : 'answered'} HTTP ${result.httpStatus}${detail}`;
    case 'invalid-json':
      return `/health answered HTTP ${result.httpStatus} without JSON`;
    case 'redirected':
      return `/health at AUTOMEM_API_URL redirects to ${result.redirectOrigin}`;
    default:
      return 'AUTOMEM_API_URL answers, but not like the AutoMem API (its /health does not report the databases)';
  }
}

/** Error suffix for a failed call when the look at /health was redirected. */
function redirectHint(result?: AutoMemEndpointClassification | { kind: 'rest-api' }): string {
  return result?.kind === 'unknown' && result.reason === 'redirected'
    ? `. ${describeUnverified(result)}. If AutoMem is there, set AUTOMEM_API_URL to that final address`
    : '';
}

export class AutoMemClient {
  private config: AutoMemConfig;
  /**
   * What /health showed about the host, once that settled that calls may go
   * there: it is the REST API, or nothing says it is not (isUnverified). Unset
   * while /health fails. A call that the host answers settles that it is the REST
   * API.
   */
  private host?: { kind: 'rest-api' } | UnverifiedClassification;
  private pendingHostCheck?: Promise<void>;

  constructor(config: AutoMemConfig) {
    this.config = config;
  }

  /** Error suffix for an AUTOMEM_API_URL that ends in a bridge /mcp path. */
  private bridgePathHint(): string {
    return hasMcpSidecarPath(this.config.endpoint)
      ? `. AUTOMEM_API_URL ends in /mcp, which is the MCP bridge: ${MCP_SIDECAR_FIX}`
      : '';
  }

  /** Error suffix when the URL in use is not the one the user set. */
  private endpointNote(): string {
    return this.config.settingNotes?.endpoint ? `. ${this.config.settingNotes.endpoint}` : '';
  }

  /**
   * Classify the endpoint without credentials, retrying while the server is down.
   * A health check also retries a 2xx that is not JSON, in case the body was cut.
   */
  private async classifyEndpoint(
    overrides?: RequestOverrides & { deadlineAt?: number },
    retryCutBody = false
  ): Promise<AutoMemEndpointClassification> {
    const maxRetries = overrides?.maxRetries ?? this.config.maxRetries ?? 3;
    for (let attempt = 0; ; attempt += 1) {
      const result = await classifyAutoMemEndpoint(this.config.endpoint, {
        timeoutMs: overrides?.timeoutMs ?? this.config.timeoutMs ?? 25_000,
        deadlineAt: overrides?.deadlineAt,
      });
      const reason = transientReason(result);
      const cutBody =
        retryCutBody &&
        result.kind === 'unknown' &&
        result.reason === 'invalid-json' &&
        result.httpStatus < 300;
      const retryReason = reason ?? (cutBody ? 'Invalid JSON response' : undefined);
      if (retryReason && attempt < maxRetries) {
        await waitBeforeRetry(retryReason, attempt, maxRetries);
        continue;
      }
      // A host once proved to be REST stays so through an odd /health answer, but
      // a finding that the URL is wrong always replaces what was known.
      if (result.kind === 'rest-api') this.host = { kind: 'rest-api' };
      else if (isUnverified(result)) this.host ??= result;
      else if (!reason) this.host = undefined;
      return result;
    }
  }

  /**
   * One short look at the host for a call, which must not wait for it long. The deadline
   * covers all of its requests: a gateway can refuse /health and leave the others open.
   */
  private lookAtHost(overrides?: RequestOverrides): Promise<AutoMemEndpointClassification> {
    const timeoutMs = Math.min(
      overrides?.timeoutMs ?? this.config.timeoutMs ?? HOST_LOOK_TIMEOUT_MS,
      HOST_LOOK_TIMEOUT_MS
    );
    return this.classifyEndpoint({ timeoutMs, maxRetries: 0, deadlineAt: Date.now() + timeoutMs });
  }

  /** Why an endpoint is not a usable, or not a verified, REST API. */
  private describeNonRest(result: NonRestClassification): string {
    switch (result.kind) {
      case 'invalid-url':
        return result.message;
      case 'mcp-bridge':
        return `AUTOMEM_API_URL is the MCP bridge, not the AutoMem API: ${MCP_SIDECAR_FIX}`;
      case 'rest-api-no-token':
        return 'The AutoMem server has no API token configured. Set AUTOMEM_API_TOKEN on the AutoMem server and restart it, then use the same value as the API key here';
      case 'unreachable':
        return result.error instanceof Error ? result.error.message : 'Unknown error';
    }
    if (result.reason === 'redirected') {
      return `AUTOMEM_API_URL redirects to ${result.redirectOrigin}; set AUTOMEM_API_URL to the final address`;
    }
    const serverFailure = transientReason(result);
    if (serverFailure) return result.detail ?? serverFailure;
    const found = `${describeUnverified(result)}, so the databases cannot be checked. Other calls may still work.`;
    return isHealthRefused(result.httpStatus)
      ? `${found} Check that AUTOMEM_API_KEY is right, or let /health through the proxy in front of AutoMem`
      : `${found} Check the URL. ${IF_BRIDGE}`;
  }

  /**
   * One look at the host before the first keyed call, to turn a wrong URL into an
   * error that names it. It is a diagnostic, not a security boundary: the call is
   * refused only when the URL is known to be wrong (the MCP bridge, or a server
   * with no token). A host that does not say what it is, or whose /health cannot be
   * reached, times out or answers 5xx, gets the call, key included, so that no
   * working setup depends on /health. So does one that redirects the look to another
   * origin: a gateway may do that only to requests without a key. If the call is
   * redirected too, fetch drops the key on the way, and wrongHostHint names the
   * redirect in the error.
   * Costs one check per client; concurrent first calls share it. A /health that
   * failed settles nothing: until a call succeeds, the next call looks again. The
   * look is a single short attempt, so a host that is down fails about as fast as
   * the call alone would. The price: a wrong host whose /health takes longer than
   * HOST_LOOK_TIMEOUT_MS is not caught, and gets the call as well.
   */
  private async ensureNotWrongHost(overrides?: RequestOverrides): Promise<void> {
    if (this.host) return;
    this.pendingHostCheck ??= (async () => {
      const result: AutoMemEndpointClassification = hasMcpSidecarPath(this.config.endpoint)
        ? { kind: 'mcp-bridge', oauth: false, mcpUrl: '' }
        : await this.lookAtHost(overrides);
      if (result.kind === 'rest-api' || isUnverified(result) || transientReason(result)) return;
      throw new Error(`${this.describeNonRest(result)}${this.endpointNote()}`);
    })().finally(() => {
      this.pendingHostCheck = undefined;
    });
    await this.pendingHostCheck;
  }

  /**
   * Error suffix for a failed call that suggests the URL is not the REST API: a
   * route it always has is missing, or the body is not JSON. A redirected look at
   * /health is named for every failure, as the call was probably redirected too.
   */
  private async wrongHostHint(
    httpStatus: number,
    isJson: boolean,
    overrides?: RequestOverrides
  ): Promise<string> {
    const pathHint = this.bridgePathHint();
    if (pathHint) return pathHint;
    const redirected = redirectHint(this.host);
    if (redirected) return redirected;
    if (this.host?.kind === 'unknown' && (httpStatus === 404 || !isJson)) {
      return `. ${describeUnverified(this.host)}, so AUTOMEM_API_URL may be the MCP bridge, or not AutoMem at all. ${IF_BRIDGE}`;
    }
    // The bridge answers REST routes it lacks with an HTML 404. The host is still
    // unknown for a keyless call, and for a keyed one whose look at /health failed.
    if (this.host || isJson || httpStatus !== 404) return '';
    const found = await this.lookAtHost(overrides);
    if (found.kind === 'rest-api') return '';
    return found.kind === 'mcp-bridge'
      ? `. ${this.describeNonRest(found)}`
      : redirectHint(found) || `. AUTOMEM_API_URL may be wrong. ${IF_BRIDGE}`;
  }

  private async makeRequest(
    method: string,
    path: string,
    body?: any,
    retryCount = 0,
    overrides?: RequestOverrides
  ): Promise<any> {
    if (this.config.settingNotes?.refuseCalls) {
      throw new Error(`Nothing was sent${this.endpointNote()}`);
    }
    // Before any request or log line: the URL can hold a key.
    const invalidUrl = describeInvalidApiUrl(this.config.endpoint);
    if (invalidUrl) throw new Error(`${invalidUrl}${this.endpointNote()}`);

    const url = `${toBaseUrl(this.config.endpoint)}/${path.replace(/^\//, '')}`;
    // The query can hold what the user searched for.
    const loggedUrl = toBaseUrl(url);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.config.apiKey) {
      headers.Authorization = bearerAuthorization(this.config.apiKey);
      // Not again for a retry of the same call: the host is down as it is.
      if (retryCount === 0) await this.ensureNotWrongHost(overrides);
    }

    const controller = new AbortController();
    const timeoutMs = overrides?.timeoutMs ?? this.config.timeoutMs ?? 25_000;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const options: RequestInit = {
      method,
      headers,
      signal: controller.signal,
    };

    if (body && method !== 'GET') {
      options.body = JSON.stringify(body);
    }

    const maxRetries = overrides?.maxRetries ?? this.config.maxRetries ?? 3;

    const retryAfter = async (reason: string): Promise<any> => {
      await waitBeforeRetry(reason, retryCount, maxRetries);
      return this.makeRequest(method, path, body, retryCount + 1, overrides);
    };

    const replayable = isReplayableMethod(method);

    try {
      // Network errors and timeouts: replay GET only. A write may already be
      // committed (see isReplayableMethod), so surface it as outcome-unknown.
      let response;
      try {
        response = await fetch(url, options);
      } catch (error) {
        if (replayable && error instanceof Error && retryCount < maxRetries) {
          return retryAfter('Network error');
        }

        console.error(`AutoMem API error (${method} ${loggedUrl}):`, error);
        const note = this.endpointNote();
        if (!replayable) {
          const reason = controller.signal.aborted
            ? `no response within ${timeoutMs}ms`
            : `network error (${errorMessage(error)})`;
          throw writeOutcomeUnknownError(method, path, `${reason}${note}`, error);
        }
        if (note && error instanceof Error) {
          throw new Error(`${error.message}${note}`, { cause: error });
        }
        throw error;
      }

      const serverError = isServerError(response.status);

      let data: any;
      try {
        // Truncated HTTP/2 bodies arrive as 2xx/5xx with invalid JSON. Retry
        // GET (recall/health) like a dropped connection. Never replay POST,
        // PATCH, or DELETE after a parse failure: a committed store whose 201
        // or gateway 5xx body was cut would mint a second UUID.
        data = await response.json();
      } catch (parseError) {
        if (replayable && (response.ok || serverError) && retryCount < maxRetries) {
          return retryAfter(`Invalid JSON response (${response.status})`);
        }
        const hostHint = await this.wrongHostHint(response.status, false, overrides);
        const message = `Invalid JSON response (${response.status})${hostHint}${this.endpointNote()}`;
        if (!replayable && (response.ok || serverError)) {
          throw writeOutcomeUnknownError(method, path, message, parseError, response.status);
        }
        throw new Error(message, { cause: parseError });
      }

      if (!response.ok) {
        // Retry 5xx for GET only; a write that 5xx'd may still have committed.
        if (replayable && serverError && retryCount < maxRetries) {
          return retryAfter(`HTTP ${response.status}`);
        }

        const baseMessage =
          (data as any)?.message || (data as any)?.detail || `HTTP ${response.status}`;

        const hostHint = await this.wrongHostHint(response.status, true, overrides);
        if (!replayable && serverError) {
          const error = writeOutcomeUnknownError(
            method,
            path,
            `${baseMessage}${hostHint}`,
            data,
            response.status
          );
          console.error(`AutoMem API error (${method} ${loggedUrl}):`, error);
          throw error;
        }

        const { endpoint: endpointNote, key: keyNote } = this.config.settingNotes ?? {};
        const note = [endpointNote, keyNote].filter(Boolean).join(' ');
        const hint =
          response.status === 401 || response.status === 403
            ? ` (check AUTOMEM_API_KEY or AUTOMEM_API_TOKEN is set for the MCP server process)${note ? `. ${note}` : ''}`
            : '';

        const error = new Error(`${baseMessage}${hint}${hostHint}`) as Error & {
          status?: number;
        };
        error.status = response.status;
        console.error(`AutoMem API error (${method} ${loggedUrl}):`, error);
        throw error;
      }

      // The URL works, so a later "Memory not found" must not cast doubt on it.
      // A /health answer is judged by its body instead (keyedHealth).
      if (path !== 'health') this.host = { kind: 'rest-api' };
      return data;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async storeMemory(args: StoreMemoryArgs): Promise<StoreMemoryResult> {
    if (Array.isArray(args.memories)) {
      const conflictingFields = BATCH_TOP_LEVEL_SINGLE_FIELDS.filter(
        (field) => args[field] !== undefined
      );
      if (conflictingFields.length > 0) {
        throw new Error(
          `store_memory: batch mode accepts per-item fields inside \`memories\` only. Remove top-level single-mode field(s): ${conflictingFields.join(', ')}.`
        );
      }
      return this.batchStore(args.memories);
    }

    if (typeof args.content !== 'string' || args.content.length === 0) {
      throw new Error('store_memory: `content` is required (or pass `memories` for batch mode)');
    }

    const associations = validateInlineStore(args);
    const supersedesMemoryId =
      typeof args.supersedes_memory_id === 'string' ? args.supersedes_memory_id.trim() : '';
    const supersedeRelation = args.supersede_relation || 'INVALIDATED_BY';
    if (supersedesMemoryId && !SUPERSEDE_RELATIONS.includes(supersedeRelation)) {
      throw new Error(
        `store_memory: supersede_relation must be one of ${SUPERSEDE_RELATIONS.join(', ')}`
      );
    }

    const body: MemoryRecord = {
      content: args.content,
      ...(args.type && { type: args.type }),
      ...(args.confidence !== undefined && { confidence: args.confidence }),
      tags: args.tags || [],
      importance: args.importance,
      embedding: args.embedding,
      metadata: args.metadata,
      timestamp: args.timestamp,
      ...(args.t_valid && { t_valid: args.t_valid }),
      ...(args.t_invalid && { t_invalid: args.t_invalid }),
      ...(args.updated_at && { updated_at: args.updated_at }),
      ...(args.last_accessed && { last_accessed: args.last_accessed }),
    };

    let supersededMemory: any | undefined;
    if (supersedesMemoryId) {
      const oldMemory = await this.fetchMemoryById(supersedesMemoryId);
      if (!oldMemory) {
        throw new Error(`store_memory: superseded memory not found: ${supersedesMemoryId}`);
      }
      supersededMemory = oldMemory;
    }

    // An older server may ignore even the retry key. Never replay a linked POST automatically.
    const response = associations
      ? await this.makeRequest(
          'POST',
          'memory',
          { ...body, associations, idempotency_key: args.idempotency_key },
          0,
          { maxRetries: 0 }
        ).catch((error: unknown) => {
          const { status, outcomeUnknown } = (error ?? {}) as {
            status?: number;
            outcomeUnknown?: true;
          };
          if (status && status >= 400 && status < 500) throw error;
          throw Object.assign(
            new Error(
              `${errorMessage(error)}. If the request was sent, it may have succeeded. Check by ID or exhaustive tag recall when possible. A ranked miss does not prove failure. Only replay an identical request with its original key on a server known to support inline idempotency.`,
              { cause: error }
            ),
            { status, outcomeUnknown }
          );
        })
      : await this.makeRequest('POST', 'memory', body);
    const memoryId = response?.memory_id ?? response?.id ?? response?.response?.memory_id;
    if (associations) return confirmedInlineStore(memoryId, associations, response);

    if (!supersedesMemoryId) {
      return {
        memory_id: memoryId,
        message: response.message || 'Memory stored successfully',
      };
    }

    if (!memoryId) {
      throw new Error('store_memory: replacement memory response did not include a memory_id');
    }

    const oldMetadata =
      supersededMemory?.metadata &&
      typeof supersededMemory.metadata === 'object' &&
      !Array.isArray(supersededMemory.metadata)
        ? supersededMemory.metadata
        : {};
    let oldMemoryUpdated = false;
    let associationCreated = false;
    try {
      await this.updateMemory({
        memory_id: supersedesMemoryId,
        t_invalid: new Date().toISOString(),
        metadata: {
          ...oldMetadata,
          deprecated: true,
          superseded_by: memoryId,
          supersede_relation: supersedeRelation,
          ...(args.supersede_reason && { supersede_reason: args.supersede_reason }),
        },
      });
      oldMemoryUpdated = true;

      await this.associateMemories({
        memory1_id: supersedesMemoryId,
        memory2_id: memoryId,
        type: supersedeRelation,
        strength: 0.9,
      });
      associationCreated = true;
    } catch (error) {
      let cleanupStatus = 'replacement cleanup not attempted';
      if (!oldMemoryUpdated) {
        try {
          await this.deleteMemory({ memory_id: memoryId });
          cleanupStatus = 'replacement cleanup succeeded';
        } catch (cleanupError) {
          cleanupStatus = `replacement cleanup failed: ${errorMessage(cleanupError)}`;
        }
      }

      throw new Error(
        `store_memory: supersede failed after creating replacement memory ${memoryId} (old_memory_updated=${oldMemoryUpdated}, association_created=${associationCreated}; ${cleanupStatus}): ${errorMessage(error)}`,
        { cause: error }
      );
    }

    return {
      memory_id: memoryId,
      superseded_memory_id: supersedesMemoryId,
      association_created: true,
      message: response.message || 'Memory stored successfully',
    };
  }

  private async batchStore(memories: BatchMemoryInput[]): Promise<StoreMemoryResult> {
    if (memories.length === 0) {
      throw new Error('store_memory: `memories` array must contain at least one item');
    }
    if (memories.length > BATCH_MAX_ITEMS) {
      throw new Error(
        `store_memory: \`memories\` array exceeds max ${BATCH_MAX_ITEMS} items (got ${memories.length})`
      );
    }

    const sanitized = memories.map((item, index) => {
      if (!item || typeof item !== 'object') {
        throw new Error(`store_memory: memories[${index}] must be an object`);
      }
      if (typeof item.content !== 'string' || item.content.trim().length === 0) {
        throw new Error(`store_memory: memories[${index}].content is required`);
      }
      for (const field of BATCH_DISALLOWED_FIELDS) {
        if ((item as any)[field] !== undefined) {
          throw new Error(
            `store_memory: memories[${index}].${field} is not allowed in batch mode (use single-store mode for ${field})`
          );
        }
      }
      const out: BatchMemoryInput = { content: item.content };
      if (item.tags !== undefined) out.tags = item.tags;
      if (item.importance !== undefined) out.importance = item.importance;
      if (item.metadata !== undefined) out.metadata = item.metadata;
      if (item.timestamp !== undefined) out.timestamp = item.timestamp;
      if (item.type !== undefined) out.type = item.type;
      if (item.confidence !== undefined) out.confidence = item.confidence;
      return out;
    });

    const response = await this.makeRequest('POST', 'memory/batch', { memories: sanitized });
    const memoryIds: string[] = Array.isArray(response.memory_ids) ? response.memory_ids : [];
    const stored: number = typeof response.stored === 'number' ? response.stored : memoryIds.length;
    return {
      memory_ids: memoryIds,
      stored,
      qdrant: response.qdrant,
      enrichment: response.enrichment,
      query_time_ms: response.query_time_ms,
      message: response.message || `Stored ${stored} memories`,
    };
  }

  async recallMemory(args: RecallMemoryArgs): Promise<RecallResult> {
    // Mode 1: ID fetch — short-circuit to GET /memory/{id}.
    if (typeof args.memory_id === 'string' && args.memory_id.trim().length > 0) {
      const memory = await this.fetchMemoryById(args.memory_id.trim());
      return {
        results: memory ? [wrapMemoryAsRecallResult(memory)] : [],
        count: memory ? 1 : 0,
        mode: 'id_fetch',
      };
    }

    // Mode 2: tag enumeration — route to GET /memory/by-tag for paginated exact-match listing.
    if (args.exhaustive === true) {
      const cleanTags = nonEmptyTags(args.tags);
      if (cleanTags.length === 0) {
        throw new Error('recall_memory: `exhaustive: true` requires non-empty `tags`');
      }
      if (args.tag_match && args.tag_match !== 'exact') {
        throw new Error(
          'recall_memory: enumeration mode (`exhaustive: true`) only supports exact tag matching; remove `tag_match: "prefix"`'
        );
      }
      if (args.tag_mode && args.tag_mode !== 'any') {
        throw new Error(
          'recall_memory: enumeration mode (`exhaustive: true`) only supports any-of tag matching; remove `tag_mode: "all"`'
        );
      }
      // Reject ranked-only params that would silently change the meaning of the query.
      // Without this, `recall_memory({ tags, exhaustive: true, time_query: "last 7 days" })`
      // would return *all* memories tagged X (ignoring the time window), which is misleading.
      const rankedOnlyParams: Array<keyof RecallMemoryArgs> = [
        'query',
        'queries',
        'embedding',
        'time_query',
        'start',
        'end',
        'exclude_tags',
        'expand_relations',
        'expand_entities',
        'auto_decompose',
        'expansion_limit',
        'relation_limit',
        'expand_min_importance',
        'expand_min_strength',
        'current_only',
        'state_debug',
        'state_mode',
        'recency_bias',
        'scope_fallback',
        'expand_respect_tags',
        'min_score',
        'adaptive_floor',
        'sort',
        'context',
        'language',
        'active_path',
        'context_tags',
        'context_types',
        'priority_ids',
        'per_query_limit',
      ];
      const conflicting = rankedOnlyParams.filter((key) => {
        const v = (args as Record<string, unknown>)[key];
        if (v === undefined || v === null) return false;
        if (Array.isArray(v)) return v.length > 0;
        return true;
      });
      if (conflicting.length > 0) {
        throw new Error(
          `recall_memory: enumeration mode (\`exhaustive: true\`) only accepts \`tags\`, \`limit\`, \`offset\`, \`tag_mode: "any"\`, \`tag_match: "exact"\`, and \`format\`. Remove ranked-only param(s): ${conflicting.join(', ')}.`
        );
      }
      return this.listByTag(cleanTags, args.limit, args.offset);
    }

    // Mode 3: ranked retrieval — existing /recall path.
    // /recall never reads `offset` (only GET /memory/by-tag pages), so forwarding it
    // would quietly return the first page again.
    if (args.offset !== undefined && args.offset > 0) {
      throw new Error(
        'recall_memory: `offset` only pages enumeration mode (`exhaustive: true` with `tags`); ranked recall has no offset. Remove `offset`, or raise `limit` for more ranked results.'
      );
    }

    const params = new URLSearchParams();

    // Support single query OR multiple queries
    if (args.query) {
      params.set('query', args.query);
    }

    if (Array.isArray(args.queries) && args.queries.length > 0) {
      args.queries.filter((q) => q && q.trim()).forEach((q) => params.append('queries', q));
    }

    if (args.limit) {
      params.set('limit', String(args.limit));
    }

    if (Array.isArray(args.embedding)) {
      params.set('embedding', args.embedding.join(','));
    }

    if (args.time_query) {
      params.set('time_query', args.time_query);
    }

    if (args.start) {
      params.set('start', args.start);
    }

    if (args.end) {
      params.set('end', args.end);
    }

    if (Array.isArray(args.tags)) {
      args.tags.forEach((tag) => params.append('tags', tag));
    }

    if (Array.isArray(args.exclude_tags) && args.exclude_tags.length > 0) {
      args.exclude_tags.forEach((tag) => params.append('exclude_tags', tag));
    }

    if (args.tag_mode && (args.tag_mode === 'any' || args.tag_mode === 'all')) {
      params.set('tag_mode', args.tag_mode);
    }

    if (args.tag_match && (args.tag_match === 'exact' || args.tag_match === 'prefix')) {
      params.set('tag_match', args.tag_match);
    }

    // Graph expansion options
    if (typeof args.expand_relations === 'boolean') {
      params.set('expand_relations', String(args.expand_relations));
    }

    if (typeof args.expand_respect_tags === 'boolean') {
      params.set('expand_respect_tags', String(args.expand_respect_tags));
    }

    if (typeof args.expand_entities === 'boolean') {
      params.set('expand_entities', String(args.expand_entities));
    }

    if (typeof args.auto_decompose === 'boolean') {
      params.set('auto_decompose', String(args.auto_decompose));
    }

    if (typeof args.expansion_limit === 'number') {
      params.set('expansion_limit', String(args.expansion_limit));
    }

    if (typeof args.relation_limit === 'number') {
      params.set('relation_limit', String(args.relation_limit));
    }

    // Expansion filtering (reduces noise)
    if (typeof args.expand_min_importance === 'number') {
      params.set('expand_min_importance', String(args.expand_min_importance));
    }

    if (typeof args.expand_min_strength === 'number') {
      params.set('expand_min_strength', String(args.expand_min_strength));
    }

    if (typeof args.current_only === 'boolean') {
      params.set('current_only', String(args.current_only));
    }

    if (typeof args.state_debug === 'boolean') {
      params.set('state_debug', String(args.state_debug));
    }

    if (args.state_mode && (args.state_mode === 'current' || args.state_mode === 'history')) {
      params.set('state_mode', args.state_mode);
    }

    if (args.recency_bias && ['auto', 'on', 'off'].includes(args.recency_bias)) {
      params.set('recency_bias', args.recency_bias);
    }

    if (typeof args.scope_fallback === 'boolean') {
      params.set('scope_fallback', String(args.scope_fallback));
    }

    if (typeof args.min_score === 'number') {
      params.set('min_score', String(args.min_score));
    }

    if (typeof args.adaptive_floor === 'boolean') {
      params.set('adaptive_floor', String(args.adaptive_floor));
    }

    // Context hints for smarter recall
    if (args.context) {
      params.set('context', args.context);
    }

    if (args.language) {
      params.set('language', args.language);
    }

    if (args.active_path) {
      params.set('active_path', args.active_path);
    }

    if (Array.isArray(args.context_tags) && args.context_tags.length > 0) {
      args.context_tags.forEach((tag) => params.append('context_tags', tag));
    }

    if (Array.isArray(args.context_types) && args.context_types.length > 0) {
      args.context_types.forEach((t) => params.append('context_types', t));
    }

    if (Array.isArray(args.priority_ids) && args.priority_ids.length > 0) {
      args.priority_ids.forEach((id) => params.append('priority_ids', id));
    }

    // Pagination and output control
    if (args.per_query_limit !== undefined && args.per_query_limit > 0) {
      params.set('per_query_limit', String(args.per_query_limit));
    }

    if (args.sort) {
      params.set('sort', args.sort);
    }

    if (args.format) {
      params.set('format', args.format);
    }

    const queryString = params.toString();
    const path = queryString ? `recall?${queryString}` : 'recall';

    const response = await this.makeRequest('GET', path);
    return {
      results: (response.results || []).map((result: any) => ({
        id: result.id,
        match_type: result.match_type,
        match_score: result.match_score,
        relation_score: result.relation_score,
        final_score: result.final_score ?? result.score ?? 0,
        score_components: result.score_components || {},
        source: result.source,
        // Servers may send either key; normalize to one so the formatter never
        // serializes the same relation list twice.
        relations: result.relations || result.related_to || [],
        deduped_from: result.deduped_from,
        expanded_from_entity: result.expanded_from_entity,
        outside_tag_scope: result.outside_tag_scope,
        jit_enriched: result.jit_enriched,
        state_replaces: result.state_replaces,
        memory: {
          memory_id: result.id,
          content: result.memory?.content || '',
          summary: result.memory?.summary,
          tags: result.memory?.tags || [],
          importance: result.memory?.importance ?? 0,
          created_at: result.memory?.timestamp || result.memory?.created_at || '',
          updated_at: result.memory?.updated_at || result.memory?.timestamp || '',
          metadata: result.memory?.metadata || {},
          type: result.memory?.type,
          confidence: result.memory?.confidence,
          last_accessed: result.memory?.last_accessed,
          ...memoryStateFields(result.memory),
        },
      })),
      count: response.count || (response.results ? response.results.length : 0),
      mode: 'ranked',
      dedup_removed: response.dedup_removed,
      query: response.query,
      sort: response.sort,
      keywords: response.keywords,
      time_window: response.time_window,
      tags: response.tags,
      exclude_tags: response.exclude_tags,
      tag_mode: response.tag_mode,
      tag_match: response.tag_match,
      state_mode: response.state_mode,
      tag_scope: response.tag_scope,
      scope_fallback: response.scope_fallback,
      recency_bias: response.recency_bias,
      score_filter: response.score_filter,
      queries: response.queries,
      vector_search: response.vector_search,
      jit_enriched_count: response.jit_enriched_count,
      query_time_ms: response.query_time_ms,
      entities: response.entities,
      expansion: response.expansion,
      entity_expansion: response.entity_expansion,
      context_priority: response.context_priority,
      state_filter: response.state_filter,
    };
  }

  private async fetchMemoryById(memoryId: string): Promise<any | null> {
    const path = memoryPath(memoryId);
    try {
      const response = await this.makeRequest('GET', path);
      return response?.memory ?? response ?? null;
    } catch (error) {
      // A missing ID should yield an empty result, not an exception. recallMemory's
      // ID-fetch branch maps `null` to `{ count: 0, results: [] }`.
      if ((error as { status?: number })?.status === 404) {
        return null;
      }
      throw error;
    }
  }

  private async listByTag(tags: string[], limit?: number, offset?: number): Promise<RecallResult> {
    const params = new URLSearchParams();
    tags.forEach((tag) => params.append('tags', tag));
    if (typeof limit === 'number' && limit > 0) {
      params.set('limit', String(Math.min(Math.floor(limit), 200)));
    }
    if (typeof offset === 'number' && offset > 0) {
      params.set('offset', String(Math.floor(offset)));
    }
    const response = await this.makeRequest('GET', `memory/by-tag?${params.toString()}`);
    const memories = Array.isArray(response.memories) ? response.memories : [];
    return {
      results: memories.map((m: any) => wrapMemoryAsRecallResult(m)),
      count: typeof response.count === 'number' ? response.count : memories.length,
      mode: 'enumeration',
      tags: response.tags ?? tags,
      limit: response.limit,
      offset: response.offset,
      has_more: typeof response.has_more === 'boolean' ? response.has_more : undefined,
    };
  }

  async associateMemories(args: AssociateMemoryArgs): Promise<AssociateMemoryResult> {
    if (Array.isArray(args.associations)) {
      const conflictingFields = ASSOCIATION_BATCH_TOP_LEVEL_SINGLE_FIELDS.filter(
        (field) => args[field] !== undefined
      );
      if (conflictingFields.length > 0) {
        throw new Error(
          `associate_memories: \`associations\` batch mode cannot be combined with single-association fields. Remove top-level single-mode field(s): ${conflictingFields.join(', ')}`
        );
      }
      if (args.associations.length === 0) {
        throw new Error('associate_memories: `associations` must contain at least one item');
      }
      if (args.associations.length > BATCH_MAX_ITEMS) {
        throw new Error(
          `associate_memories: \`associations\` exceeds max ${BATCH_MAX_ITEMS} items`
        );
      }

      const associations = args.associations.map((association, index) =>
        sanitizeAssociationInput(association, `associations[${index}]`)
      );
      let response;
      try {
        response = await this.makeRequest('POST', 'associate', { associations });
      } catch (error) {
        throw explainBatchAssociateRejection(error, associations.length);
      }
      const createdCount =
        typeof response.created_count === 'number'
          ? response.created_count
          : Array.isArray(response.succeeded)
            ? response.succeeded.length
            : undefined;
      const failedCount =
        typeof response.failed_count === 'number'
          ? response.failed_count
          : Array.isArray(response.failed)
            ? response.failed.length
            : 0;
      const summary =
        response.summary ||
        response.message ||
        `Created ${createdCount ?? associations.length} association${(createdCount ?? associations.length) === 1 ? '' : 's'}`;

      return {
        success: failedCount === 0 && response.status !== 'partial_success',
        message: summary,
        status: response.status,
        created_count: createdCount,
        failed_count: failedCount,
        succeeded: response.succeeded,
        failed: response.failed,
        summary,
      };
    }

    const association = sanitizeAssociationInput(args, 'single association');
    const response = await this.makeRequest('POST', 'associate', association);

    return {
      success: true,
      message: response.message || response.summary || 'Association created successfully',
      status: response.status,
    };
  }

  /** /health with the key, for a host that refused it without one and is not the bridge. */
  private async keyedHealth(
    overrides?: RequestOverrides
  ): Promise<Record<string, any> | undefined> {
    try {
      const body = await this.makeRequest('GET', 'health', undefined, 0, overrides);
      if (!body || !('falkordb' in body || 'qdrant' in body)) return undefined;
      this.host = { kind: 'rest-api' };
      return body;
    } catch {
      return undefined;
    }
  }

  /**
   * Healthy or degraded only from a real /health body. A host that does not show
   * one is an error here even when other calls to it work.
   */
  async checkHealth(overrides?: RequestOverrides): Promise<HealthStatus> {
    const failed = (error: string): HealthStatus => ({
      status: 'error',
      backend: 'automem',
      statistics: {},
      error: `${error}${this.endpointNote()}`,
    });
    const invalidUrl = describeInvalidApiUrl(this.config.endpoint);
    if (invalidUrl) return failed(invalidUrl);
    // No probe for an /mcp URL: the path already names the mistake.
    if (hasMcpSidecarPath(this.config.endpoint)) {
      return failed(this.describeNonRest({ kind: 'mcp-bridge', oauth: false, mcpUrl: '' }));
    }
    // Every call would be refused, so a green answer would mislead.
    const invalidKey = this.config.apiKey ? describeInvalidApiKey(this.config.apiKey) : undefined;
    if (invalidKey) return failed(invalidKey);
    const result = await this.classifyEndpoint(overrides, true);
    let response: Record<string, any>;
    if (result.kind === 'rest-api') {
      response = result.health;
    } else {
      // A gateway may want the key on /health too. A refusal after a redirect came
      // from another origin.
      const mayWantKey =
        isUnverified(result) &&
        result.reason !== 'redirected' &&
        isHealthRefused(result.httpStatus);
      const keyed =
        mayWantKey && this.config.apiKey ? await this.keyedHealth(overrides) : undefined;
      if (!keyed) return failed(this.describeNonRest(result));
      response = keyed;
    }
    const serviceStatus =
      response.status === 'healthy' || response.status === 'degraded' ? response.status : 'error';

    return {
      status: serviceStatus,
      backend: 'automem',
      statistics: {
        falkordb: response.falkordb,
        qdrant: response.qdrant,
        graph: response.graph,
        timestamp: response.timestamp,
        memory_count: response.memory_count,
        vector_count: response.vector_count,
        sync_status: response.sync_status,
        vector_dimensions: response.vector_dimensions,
        enrichment: response.enrichment,
      },
      error: serviceStatus === 'error' ? 'Service unhealthy' : undefined,
      // Some other AutoMem can be answering on the default URL.
      ...(this.config.settingNotes?.endpoint ? { warning: this.config.settingNotes.endpoint } : {}),
    };
  }

  async updateMemory(args: UpdateMemoryArgs): Promise<{ memory_id: string; message: string }> {
    const { memory_id, ...updates } = args;
    const memoryId = typeof memory_id === 'string' ? memory_id.trim() : '';
    if (!memoryId) {
      throw new Error('memory_id is required');
    }

    const response = await this.makeRequest('PATCH', memoryPath(memoryId), updates);
    return {
      memory_id: response.memory_id || memoryId,
      message: response.message || 'Memory updated successfully',
    };
  }

  async deleteMemory(args: DeleteMemoryArgs): Promise<DeleteMemoryResult> {
    const cleanTags = nonEmptyTags(args.tags);
    const hasTags = cleanTags.length > 0;
    const hasId = typeof args.memory_id === 'string' && args.memory_id.trim().length > 0;

    if (hasTags && hasId) {
      throw new Error(
        'delete_memory: pass either `memory_id` (single) or `tags` (bulk-by-tag), not both'
      );
    }

    if (hasTags) {
      return this.bulkDeleteByTag(cleanTags);
    }

    if (!hasId) {
      throw new Error('delete_memory: `memory_id` or `tags` is required');
    }

    const memoryId = args.memory_id!.trim();
    const response = await this.makeRequest('DELETE', memoryPath(memoryId));
    return {
      memory_id: response.memory_id || memoryId,
      message: response.message || 'Memory deleted successfully',
    };
  }

  private async bulkDeleteByTag(tags: string[]): Promise<DeleteMemoryResult> {
    const params = new URLSearchParams();
    tags.forEach((tag) => params.append('tags', tag));
    const response = await this.makeRequest('DELETE', `memory/by-tag?${params.toString()}`);
    const deleted = typeof response.deleted_count === 'number' ? response.deleted_count : 0;
    return {
      deleted_count: deleted,
      tags: response.tags ?? tags,
      message:
        response.message ||
        `Deleted ${deleted} memor${deleted === 1 ? 'y' : 'ies'} matching tag(s) ${tags.join(', ')}`,
    };
  }
}
