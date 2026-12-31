---
description: Store an insight, decision, or pattern to memory
---

# Memory Store

Store important information for future recall:

Bug fixes: Insight, importance 0.75, confidence 0.85. Articulated patterns: Pattern, importance 0.8. User corrections: Preference, importance 0.9, confidence 0.95.

1. **Identify Memory Type**:
   - **Decision** (0.9): Architecture, library, pattern choices
   - **Insight** (0.75): Bug fixes, root causes, learnings
   - **Pattern** (0.8): Reusable approaches, best practices
   - **Preference** (0.9 for corrections): User preferences, style choices
   - **Context** (0.5-0.7): Feature summaries, notes

2. **Format Content**:
   ```text
   Brief title. Context and details. Impact/outcome.
   ```

3. **Store with tags and known relationships**

   When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.
   Recall first for relevant IDs. Use `associations` only for a single new memory when both tool and server support it. Omit it for batches and replacements. Verify by recalling a distinctive phrase. If links are unconfirmed, check what persisted and add only missing links. Never repeat a store just to add links.

   ```javascript
   store_memory({
     content: "[formatted content]",
     type: "[Decision|Insight|Pattern|Preference|Context]",
     importance: [0.5-1.0],
     confidence: [0.6-0.95],
     tags: ["category", "project-slug", "language"],
     metadata: {
       files_modified: ["relevant/files.ts"],
       // Additional context as needed
     }
   })
   ```

   Use bare tags only. No namespace prefixes (`project/*`, `lang/*`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid.

   For instance, include `associations: [{ target_id: "<confirmed contact UUID>", type: "RELATES_TO" }]` on a decision about that service.

Recall first when the new memory updates or supersedes existing knowledge. Prefer `update_memory` over near-duplicate stores for facts that changed in place.

Ask the user what they want to store if not clear from context.

Use only parameters the live tool schema lists. Older bridges may ignore unsupported fields. For corrections use `supersedes_memory_id` when supported. Otherwise verify the replacement and link old → new with `INVALIDATED_BY`.

If store_memory is not offered, this connection is read-only: recall as usual and skip every storage and association step.
