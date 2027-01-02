// Public authorable relationship types for associate_memories.
// Internal/system relations may still appear in recall results returned by AutoMem.

/**
 * Authorable relation type metadata. Single source of truth for both
 * the enum values and human-readable descriptions used in tool schemas.
 */
export const RELATION_TYPE_METADATA = {
  RELATES_TO: 'General relationship (default)',
  LEADS_TO: 'Causal relationship (A caused B)',
  OCCURRED_BEFORE: 'Temporal ordering',
  PREFERS_OVER: 'Chosen alternative',
  EXEMPLIFIES: 'Concrete example of a pattern',
  CONTRADICTS: 'Conflicts with another memory',
  REINFORCES: "Strengthens another memory's validity",
  INVALIDATED_BY: 'Superseded by another memory',
  EVOLVED_INTO: 'Updated version of a concept',
  DERIVED_FROM: 'Implementation of a decision/pattern',
  PART_OF: 'Component of a larger effort',
} as const;

export const AUTHORABLE_RELATION_TYPES = Object.keys(RELATION_TYPE_METADATA) as ReadonlyArray<
  keyof typeof RELATION_TYPE_METADATA
>;

/**
 * @deprecated Use AUTHORABLE_RELATION_TYPES.
 * Kept as a compatibility alias for public authorable relation types.
 */
export const RELATION_TYPES = AUTHORABLE_RELATION_TYPES;

export const MEMORY_TYPES = [
  'Decision',
  'Pattern',
  'Preference',
  'Style',
  'Habit',
  'Insight',
  'Context',
] as const;

export type AuthorableRelationType = (typeof AUTHORABLE_RELATION_TYPES)[number];
/** @deprecated Use AuthorableRelationType. */
export type RelationType = AuthorableRelationType;
export type SupersedeRelationType = Extract<
  AuthorableRelationType,
  'INVALIDATED_BY' | 'EVOLVED_INTO'
>;
export type MemoryType = (typeof MEMORY_TYPES)[number];
export type RecallStateMode = 'current' | 'history';
export type RecallRecencyBias = 'auto' | 'on' | 'off';

export interface AutoMemConfig {
  endpoint: string;
  apiKey?: string;
  /**
   * Per-request abort timeout in ms. Default 25000. Set this when a transport
   * has its own latency budget — the remote bridge runs a tighter one.
   */
  timeoutMs?: number;
  /**
   * Retry budget for GET requests after network errors, timeouts, and 5xx.
   * Default 3. Writes (POST/PATCH/DELETE) are never replayed.
   */
  maxRetries?: number;
  /**
   * Why the endpoint or key is not the one the user set (see
   * describeUnexpandedSettings). Added to connection and auth errors. With
   * refuseCalls, only the health check runs; every other call fails with the note.
   */
  settingNotes?: { endpoint?: string; key?: string; refuseCalls?: boolean };
}

export interface MemoryRecord {
  content: string;
  type?: MemoryType;
  confidence?: number;
  id?: string;
  tags?: string[];
  importance?: number;
  embedding?: number[];
  metadata?: Record<string, any>;
  timestamp?: string;
  t_valid?: string;
  t_invalid?: string;
  updated_at?: string;
  last_accessed?: string;
}

export interface StoredMemory {
  memory_id: string;
  content: string;
  /** Server-generated 1-2 sentence summary (enrichment); absent until enriched. */
  summary?: string;
  tags: string[];
  importance: number;
  created_at: string;
  updated_at: string;
  metadata?: Record<string, any>;
  type?: MemoryType;
  confidence?: number;
  last_accessed?: string;
  /** Node state: why a current_only: false or history recall returned this memory. */
  t_valid?: string;
  t_invalid?: string;
  archived?: boolean;
}

export interface RecallResult {
  results: Array<{
    id: string;
    match_type: string;
    match_score?: number;
    relation_score?: number;
    final_score: number;
    score_components: Record<string, number>;
    source?: string;
    relations?: Array<Record<string, any>>;
    memory: StoredMemory & Record<string, any>;
    deduped_from?: string[];
    expanded_from_entity?: string;
    outside_tag_scope?: boolean;
    jit_enriched?: boolean;
    state_replaces?: string;
  }>;
  count: number;
  dedup_removed?: number;
  query?: string;
  sort?: string;
  keywords?: string[];
  time_window?: { start?: string | null; end?: string | null };
  tags?: string[];
  exclude_tags?: string[];
  tag_mode?: 'any' | 'all';
  tag_match?: 'exact' | 'prefix';
  state_mode?: RecallStateMode;
  tag_scope?: Record<string, any>;
  scope_fallback?: boolean;
  recency_bias?: RecallRecencyBias;
  score_filter?: Record<string, any>;
  queries?: string[];
  vector_search?: Record<string, any>;
  jit_enriched_count?: number;
  query_time_ms?: number;
  entities?: Array<Record<string, any>>;
  // Set in enumeration mode (recall with exhaustive: true) — server returns page metadata.
  mode?: 'ranked' | 'enumeration' | 'id_fetch';
  has_more?: boolean;
  limit?: number;
  offset?: number;
  expansion?: {
    enabled: boolean;
    seed_count: number;
    expanded_count: number;
    relation_limit: number;
    expansion_limit: number;
  };
  entity_expansion?: {
    enabled: boolean;
    expanded_count: number;
    entities_found: string[];
  };
  context_priority?: {
    language?: string;
    context?: string;
    priority_tags?: string[];
    priority_types?: string[];
    injected?: boolean;
  };
  state_filter?: {
    current_only?: boolean;
    suppressed_count: number;
    replacement_count: number;
    suppressed?: Array<Record<string, any>>;
    replacements?: Array<Record<string, any>>;
  };
}

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'error';
  backend: string;
  statistics: {
    falkordb?: any;
    qdrant?: any;
    graph?: string;
    timestamp?: string;
    memory_count?: number;
    vector_count?: number;
    sync_status?: string;
    vector_dimensions?: Record<string, any>;
    enrichment?: Record<string, any>;
  };
  error?: string;
  /** Set on a reachable service that may not be the one the user configured. */
  warning?: string;
}

/**
 * Per-item shape for batch store mode. Server-side `POST /memory/batch`
 * does NOT accept `id`, `embedding`, `t_valid`, or `t_invalid` per-item —
 * use single-store mode (top-level `content`) for those.
 */
export interface BatchMemoryInput {
  content: string;
  tags?: string[];
  importance?: number;
  metadata?: Record<string, any>;
  timestamp?: string;
  type?: MemoryType;
  confidence?: number;
}

export const INLINE_RELATION_TYPES = AUTHORABLE_RELATION_TYPES.filter(
  (type) => type !== 'INVALIDATED_BY' && type !== 'EVOLVED_INTO'
);

export interface InlineAssociation {
  target_id: string;
  type: (typeof INLINE_RELATION_TYPES)[number];
  direction?: 'out' | 'in';
  strength?: number;
}

export interface ConfirmedAssociation {
  index: number;
  memory1_id: string;
  memory2_id: string;
  relation_type: InlineAssociation['type'];
  strength: number;
}

export interface StoreMemoryArgs {
  content?: string;
  type?: MemoryType;
  confidence?: number;
  tags?: string[];
  importance?: number;
  embedding?: number[];
  metadata?: Record<string, any>;
  timestamp?: string;
  t_valid?: string;
  t_invalid?: string;
  updated_at?: string;
  last_accessed?: string;
  associations?: InlineAssociation[];
  idempotency_key?: string;
  supersedes_memory_id?: string;
  supersede_relation?: SupersedeRelationType;
  supersede_reason?: string;
  // Batch mode (XOR with `content`): up to 500 memories in one request.
  memories?: BatchMemoryInput[];
}

export interface StoreMemoryResult {
  // Single-store mode populates these:
  memory_id?: string;
  associations?: ConfirmedAssociation[];
  replayed?: boolean;
  // Supersede mode populates these:
  superseded_memory_id?: string;
  association_created?: boolean;
  // Batch-store mode populates these:
  memory_ids?: string[];
  stored?: number;
  qdrant?: string;
  enrichment?: string;
  query_time_ms?: number;
  // Always present:
  message: string;
}

export interface RecallMemoryArgs {
  // Mode 1 (ID fetch): when set, route to GET /memory/{id} and ignore everything else.
  memory_id?: string;
  // Mode 2 (tag enumeration): when true with `tags`, route to GET /memory/by-tag for paginated
  // exact-match listing. Pair with `limit` and `offset`. Ignores ranked-only options.
  exhaustive?: boolean;
  // Ranked-mode only: tags to exclude from results (any match excludes).
  exclude_tags?: string[];
  query?: string;
  queries?: string[];
  embedding?: number[];
  limit?: number;
  time_query?: string;
  start?: string;
  end?: string;
  tags?: string[];
  tag_mode?: 'any' | 'all';
  tag_match?: 'exact' | 'prefix';
  // Graph expansion
  expand_relations?: boolean;
  expand_entities?: boolean;
  auto_decompose?: boolean;
  expansion_limit?: number;
  relation_limit?: number;
  // Expansion filtering (reduces noise in expanded results)
  expand_min_importance?: number;
  expand_min_strength?: number;
  // Current-state filtering
  current_only?: boolean;
  state_debug?: boolean;
  state_mode?: RecallStateMode;
  // Scope/recency/score filtering
  recency_bias?: RecallRecencyBias;
  scope_fallback?: boolean;
  expand_respect_tags?: boolean;
  min_score?: number;
  adaptive_floor?: boolean;
  // Context hints for smarter recall
  context?: string;
  language?: string;
  active_path?: string;
  context_tags?: string[];
  context_types?: string[];
  priority_ids?: string[];
  // Pagination and output control
  per_query_limit?: number;
  sort?: 'score' | 'time_desc' | 'time_asc' | 'updated_desc' | 'updated_asc';
  format?: 'text' | 'items' | 'detailed' | 'json';
  offset?: number;
}

export interface AssociationInput {
  memory1_id: string;
  memory2_id: string;
  type: AuthorableRelationType;
  strength: number;
  context?: string;
  reason?: string;
  pattern_type?: string;
  confidence?: number;
  resolution?: string;
  observations?: any[];
  timestamp?: string;
  transformation?: string;
  role?: string;
}

export interface AssociateMemoryArgs {
  // Single-association mode.
  memory1_id?: string;
  memory2_id?: string;
  type?: AuthorableRelationType;
  strength?: number;
  context?: string;
  reason?: string;
  pattern_type?: string;
  confidence?: number;
  resolution?: string;
  observations?: any[];
  timestamp?: string;
  transformation?: string;
  role?: string;
  // Batch mode: up to 500 associations in one request.
  associations?: AssociationInput[];
}

export interface AssociateMemoryResult {
  success: boolean;
  message: string;
  created_count?: number;
  failed_count?: number;
  succeeded?: Array<Record<string, any>>;
  failed?: Array<Record<string, any>>;
  summary?: string;
  status?: string;
}

export interface UpdateMemoryArgs {
  memory_id: string;
  content?: string;
  tags?: string[];
  importance?: number;
  metadata?: Record<string, any>;
  timestamp?: string;
  t_valid?: string;
  t_invalid?: string;
  updated_at?: string;
  last_accessed?: string;
  type?: MemoryType;
  confidence?: number;
}

export interface DeleteMemoryArgs {
  // Single-delete mode (XOR with `tags`): delete one memory by ID.
  memory_id?: string;
  // Bulk-delete mode (XOR with `memory_id`): delete all memories tagged with ANY of these tags.
  // Tag matching is exact (case-insensitive), any-of mode. No dry-run.
  tags?: string[];
}

export interface DeleteMemoryResult {
  // Single-delete mode populates this:
  memory_id?: string;
  // Bulk-delete mode populates these:
  deleted_count?: number;
  tags?: string[];
  // Always present:
  message: string;
}
