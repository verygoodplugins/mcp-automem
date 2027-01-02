<!-- BEGIN AUTOMEM HERMES RULES -->
<!-- automem-template-version: 0.22.0 --> <!-- x-release-please-version -->
# Memory - AutoMem for Hermes

AutoMem is installed for Hermes in this project (`{{PROJECT_NAME}}`). Use it proactively for durable memory, not as a passive reference lookup.

{{HERMES_MODE_RULES}}

## Storage Discipline

- If store_memory is not offered, this connection is read-only: recall as usual and skip every storage and association step.
- When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.
- Recall first for relevant IDs. Use `associations` only for a single new memory when both tool and server support it. Omit it for batches and replacements. Verify by recalling a distinctive phrase. If links are unconfirmed, check what persisted and add only missing links. Never repeat a store just to add links.
- Use only parameters the live tool schema lists. Older bridges may ignore unsupported fields. For corrections use `supersedes_memory_id` when supported. Otherwise verify the replacement and link old → new with `INVALIDATED_BY`.
- Store corrections immediately when the user corrects a durable preference, naming, approach, or factual claim.
- Store decisions when the user settles a direction that affects future work.
- Store articulated patterns when the user says they always do something or wants a recurring behavior preserved.
- Do not store secrets, credentials, tokens, PII, session summaries, progress reports, or attentiveness notes.
- Use bare tags only. No namespace prefixes (`project/*`, `lang/*`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid.
- Use bare tags such as `automem`, `typescript`, `bugfix`, `decision`, and `preference`.
- Prefer current repository evidence over recalled memory when they conflict.
<!-- END AUTOMEM HERMES RULES -->
