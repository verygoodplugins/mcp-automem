---
name: automem
description: Persistent AutoMem memory via the native AutoMem OpenClaw plugin tools.
user-invocable: true
metadata: {"openclaw":{"skillKey":"automem"}}
---

<!-- automem-template-version: 0.22.0 --> <!-- x-release-please-version -->

# AutoMem

Use the native AutoMem tools exposed by the AutoMem plugin.

## Natural language mappings

When storing a memory, include associations to relevant existing memories in the same call whenever possible. Link decisions to the services, owners and dependencies they explicitly concern. Verify the stored memory afterward. Use separate association calls when needed.
Recall first for relevant IDs. Use `associations` only for a single new memory when both tool and server support it. Omit it for batches and replacements. Verify by recalling a distinctive phrase. If links are unconfirmed, check what persisted and add only missing links. Never repeat a store just to add links.

- `remember ...` or `store this` -> call `automem_store_memory`
- `what do you know about ...` or `recall ...` -> call `automem_recall_memory`
- `update memory ...` -> call `automem_update_memory`
- `delete memory ...` -> recall first when needed, then call `automem_delete_memory`
- `link these memories ...` -> call `automem_associate_memories`
- `is memory healthy?` -> call `automem_check_health`

## Slash command behavior

Treat `/automem remember ...`, `/automem recall ...`, `/automem update ...`, and `/automem delete ...` as direct requests to use the matching AutoMem tool flow above.

## Rules

- Recall first for prior decisions, preferences, ongoing projects, and debugging history.
- Store durable outcomes: decisions, bug fixes, patterns, preferences, and important context.
- Keep content compact: `Brief title. Context and details. Impact/outcome.`
- If deletion is ambiguous, recall candidates first and ask for confirmation with ids before deleting.
- Use `memory-core` alongside AutoMem when file-backed workspace memory is helpful. It complements AutoMem; it is not a replacement.
