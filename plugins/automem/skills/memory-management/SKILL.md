---
name: memory-management
description: |
  Persistent memory management for AI assistants via AutoMem. Use this skill when:
  - Starting a session (recall project context, decisions, patterns)
  - Making architectural decisions or library choices
  - Fixing bugs (store root cause and solution)
  - Learning user preferences or code style
  - Debugging issues (search for similar past problems)
allowed-tools:
  # Local plugin `automem` (Claude Code namespaces plugin tools)
  - mcp__plugin_automem_memory__store_memory
  - mcp__plugin_automem_memory__recall_memory
  - mcp__plugin_automem_memory__associate_memories
  - mcp__plugin_automem_memory__update_memory
  - mcp__plugin_automem_memory__check_database_health
  # Remote plugin `automem-remote`
  - mcp__plugin_automem-remote_memory__store_memory
  - mcp__plugin_automem-remote_memory__recall_memory
  - mcp__plugin_automem-remote_memory__associate_memories
  - mcp__plugin_automem-remote_memory__update_memory
  - mcp__plugin_automem-remote_memory__check_database_health
  # User-level `memory` MCP server (CLI/manual installs)
  - mcp__memory__store_memory
  - mcp__memory__recall_memory
  - mcp__memory__associate_memories
  - mcp__memory__update_memory
  - mcp__memory__check_database_health
---

# Memory Management Skill

Use AutoMem to maintain persistent context across conversations and coding sessions.

## Your Connection

Tool names here are short names. Call the AutoMem tool your host lists with that ending, whatever prefix the host adds.

- If store_memory is not offered, this connection is read-only: recall as usual and skip every storage and association step.
- Use only parameters the live tool schema lists. Older bridges may ignore unsupported fields. For corrections use `supersedes_memory_id` when supported. Otherwise verify the replacement and link old → new with `INVALIDATED_BY`.
- If two AutoMem servers are offered, use one and tell the user to disable the other plugin.
- Empty recall: continue silently, unless the user asked what you remember. If the AutoMem tools are missing, or AutoMem is unreachable, times out, rejects the credential, or returns a server error, tell the user once per session in one line that names the cause, then continue without memory. For an unreachable service or a server error, suggest check_database_health; for a rejected credential, tell the user to sign in again, or check the saved key.

This skill teaches the current AutoMem playbook: **Recall early, store durable outcomes, avoid session-summary noise.**

## Phase 1: Session Start (Recall)

### Always Recall For

- Project context questions (architecture, tooling, deployment)
- Architecture discussions or decisions
- User preferences and code style
- Debugging issues (search for similar past problems)
- Refactoring (understand why current structure exists)
- Integration or API work (check past implementations)
- Performance optimization discussions

### Standard Recall Pattern

- **Preferences first**: recall with `tags: ["preference"]`, `limit: 20`, `sort: "updated_desc"`
- **Task context second**: one semantic query built from actual nouns in the request, optional project slug if unambiguous
- **Debugging on demand**: recall with the error text as the semantic query and NO tags — bugfix/solution tagging is incomplete, and a tag gate hides cross-corpus fixes

### Skip Recall For

- Pure syntax questions ("How does Array.map work?")
- Trivial edits (typos, formatting, simple renames)
- Direct factual queries about current code
- File content requests that can be answered by reading

### Recall Examples

```javascript
// Preferences first
recall_memory({
  tags: ["preference"],
  limit: 20,
  sort: "updated_desc"
})

// Task context recall
recall_memory({
  query: "authentication timeout PostgreSQL auth.ts retry logic",
  tags: ["myapp"],   // drop if ambiguous
  time_query: "last 90 days",
  limit: 30
})

// Debug similar errors (no tag gate — a hard gate hides cross-corpus fixes)
recall_memory({
  query: "TimeoutError authentication request timed out",
  limit: 20
})
```

## Phase 2: During Work (Store)

### What to Store with Importance Levels

Bug fixes: Insight, importance 0.75, confidence 0.85. Articulated patterns: Pattern, importance 0.8. User corrections: Preference, importance 0.9, confidence 0.95.

| Type | Importance | When to Store |
|------|------------|---------------|
| **Decision** | 0.9 | Architecture, library choices, pattern decisions |
| **Insight** | 0.75 | Root cause discoveries, key learnings, bug fixes |
| **Pattern** | 0.8 | Reusable approaches, best practices |
| **Preference** | 0.9 for corrections | User config choices, style preferences |
| **Context** | 0.5-0.7 | Feature summaries, refactoring notes |

### Storage Format

```text
Content: "Brief title. Context and details. Impact/outcome."
Tags: [category, project-slug, language]
Type: Decision | Pattern | Insight | Preference | Style | Habit | Context
```

Use bare tags only. No namespace prefixes (`project/*`, `lang/*`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid.

### Storage Examples

**Decision:**
```javascript
store_memory({
  content: "Chose PostgreSQL over MongoDB. Need ACID guarantees for transactions. Impact: Ensures data consistency.",
  type: "Decision",
  tags: ["decision", "myapp", "database"],
  importance: 0.9,
  confidence: 0.9,
  metadata: {
    alternatives_considered: ["MongoDB", "DynamoDB"],
    deciding_factors: ["ACID", "relationships", "team_expertise"]
  }
})
```

**Bug Fix:**
```javascript
store_memory({
  content: "Auth timeout on slow connections. Root: Missing retry logic. Solution: Added exponential backoff with 3 retries.",
  type: "Insight",
  tags: ["bugfix", "solution", "myapp", "auth"],
  importance: 0.75,
  confidence: 0.85,
  metadata: {
    error_signature: "TimeoutError: Authentication request timed out",
    solution_pattern: "exponential-backoff-retry",
    files_modified: ["src/auth/client.ts"]
  }
})
```

**User Correction:**
```javascript
store_memory({
  content: "User corrected the previous nesting preference: use early returns over nested conditionals in validation code.",
  type: "Preference",
  tags: ["preference", "correction", "code-style"],
  importance: 0.9,
  confidence: 0.95
})
```

Recall the prior preference and invalidate it with `INVALIDATED_BY` when it exists.

### Store and associate

When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.
Recall first for relevant IDs. Use `associations` only for a single new memory when both tool and server support it. Omit it for batches and replacements. Verify by recalling a distinctive phrase. If links are unconfirmed, check what persisted and add only missing links. Never repeat a store just to add links.

Use a confirmed service contact ID in `associations: [{ target_id: "<UUID>", type: "RELATES_TO" }]`. For a report that led to a new fix, use the report ID with `type: "LEADS_TO"` and `direction: "in"`.

Prefer `update_memory` over near-duplicate stores when a fact changed in place.

## Best Practices

### Do

- Load context automatically at session start
- Store high-signal events (decisions, bugs, patterns)
- Create specific relationship types when the link is explicit
- Include rich metadata in memories
- Present recalled information naturally
- Tag consistently with bare tags only

### Don't

- Store secrets, API keys, or sensitive data
- Store trivial changes (typos, formatting)
- Create associations without verifying relevance
- Use platform tags or date tags
- Announce "I'm searching my memory" constantly
- Store large code blocks (store patterns/decisions instead)
- Store end-of-session summaries by default

## Natural Integration

When recalling memories, weave context seamlessly into responses. Avoid robotic phrases like "searching my memory database" and present memories as normal working context.
