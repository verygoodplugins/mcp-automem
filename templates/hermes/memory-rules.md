<!-- BEGIN AUTOMEM HERMES RULES -->
<!-- automem-template-version: 0.19.3 --> <!-- x-release-please-version -->
# Memory - AutoMem for Hermes

AutoMem is installed for Hermes in this project (`{{PROJECT_NAME}}`). Use it proactively for durable memory, not as a passive reference lookup.

{{HERMES_MODE_RULES}}

## Storage Discipline

- If store_memory is not offered, this connection is read-only: recall as usual and skip every storage and association step.
- Store corrections immediately when the user corrects a durable preference, naming, approach, or factual claim.
- Store decisions when the user settles a direction that affects future work.
- Store articulated patterns when the user says they always do something or wants a recurring behavior preserved.
- Do not store secrets, credentials, tokens, PII, session summaries, progress reports, or attentiveness notes.
- Use bare tags only. No namespace prefixes (`project/*`, `lang/*`), no platform tags, and no date-stamped tags. Keep source attribution in metadata and dates in timestamp / t_valid / t_invalid.
- Use bare tags such as `automem`, `typescript`, `bugfix`, `decision`, and `preference`.
- Prefer current repository evidence over recalled memory when they conflict.
<!-- END AUTOMEM HERMES RULES -->
