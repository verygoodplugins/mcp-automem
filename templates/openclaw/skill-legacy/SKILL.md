---
name: automem
description: Persistent AutoMem memory via the legacy curl-based AutoMem skill.
requires_env:
  - AUTOMEM_API_URL
optional_env:
  - AUTOMEM_API_KEY
user-invocable: true
metadata: {"openclaw":{"skillKey":"automem","primaryEnv":"AUTOMEM_API_KEY","requires":{"env":["AUTOMEM_API_URL"]}}}
---

<!-- automem-template-version: 0.22.0 --> <!-- x-release-please-version -->

# AutoMem Legacy Skill

This mode uses direct HTTP calls with `curl`.

## API usage

Base URL: `$AUTOMEM_API_URL`

When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.
Recall first for relevant IDs. Use `associations` only for a single new memory when both tool and server support it. Omit it for batches and replacements. Verify by recalling a distinctive phrase. If links are unconfirmed, check what persisted and add only missing links. Never repeat a store just to add links.

Store memory:

```bash
curl -s -X POST "$AUTOMEM_API_URL/memory" \
  -H "Content-Type: application/json" \
  ${AUTOMEM_API_KEY:+-H "Authorization: Bearer $AUTOMEM_API_KEY"} \
  -d '{
    "content": "Brief title. Context and details. Impact/outcome.",
    "tags": ["project-slug", "decision"],
    "importance": 0.7
  }'
```

Recall memory:

```bash
curl -s \
  ${AUTOMEM_API_KEY:+-H "Authorization: Bearer $AUTOMEM_API_KEY"} \
  "$AUTOMEM_API_URL/recall?query=QUERY&limit=20&format=detailed"
```

Update memory:

```bash
curl -s -X PATCH "$AUTOMEM_API_URL/memory/MEMORY_ID" \
  -H "Content-Type: application/json" \
  ${AUTOMEM_API_KEY:+-H "Authorization: Bearer $AUTOMEM_API_KEY"} \
  -d '{"content":"Updated context."}'
```

Delete memory:

```bash
curl -s -X DELETE "$AUTOMEM_API_URL/memory/MEMORY_ID" \
  ${AUTOMEM_API_KEY:+-H "Authorization: Bearer $AUTOMEM_API_KEY"}
```

## Rules

- Recall preferences first with `tags=preference`, then task context with one semantic query built from the user's actual nouns.
- For debugging, recall with the error symptom as the semantic query and no `tags=` parameters — bugfix/solution tagging is incomplete, and a tag gate hides cross-corpus fixes.
- Tags are a hard gate. Use bare tags only. No namespace prefixes (`project/*`, `lang/*`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid. For example, avoid platform tags like `openclaw`.
- Store durable outcomes only.
- Default project tags belong on stores, not on every recall.
- If delete targets are ambiguous, recall likely matches first and ask for confirmation before deleting.
- Use `memory-core` and local memory files alongside AutoMem when file-backed notes are useful.
- Only call `/health` when AutoMem requests are failing and you need to debug the connection.
