# PRD-MEM: Memory parity with provider memory

## Status

Approved PRD · 2026-12-01. Implementation in review for #206, including the approved grouped proposal card and its six-size layout tests.

## Current behaviour

- The turn hook offers the private index to eligible Hub chats, including builders. It includes recently confirmed
  rules, respects provider scope, and reports how many eligible notes exceeded the index limit in the Memory panel.
- A path-scoped rule is sent on the first matching tool or file event in a thread. A confirmed pointer note can return
  up to 16 KiB of a project file through `banneret_memory_read`.
- Automatic capture uses the provider's small text-generation model where available. The person reviews each proposal.
  Proposals from the same capture appear together and can be confirmed atomically, with five seconds to undo.
- **Use Banneret memory** gates agent delivery and automatic checks. Workflow reports count approval requests, and
  opening a legacy note store drops the approval-duration column.

## Requirements

- R1. The Hub delivers the note index to every Hub session of the person, on any provider, on the first turn,
  after a provider switch and after a compaction. It uses the existing per-turn note hook, which sends a note
  once per session [apps/server/src/banneret/memory/promptHook.ts].
- R2. The index includes `confirmed`, `trusted` and `pinned` notes. Confirmed notes are worded as standing rules
  the person confirmed. Proposed and disputed notes are never in the index as rules.
- R3. When notes do not fit in the index, the strip says how many were left out.
- R4. A small model reads a thread at task end and every ten of the person's messages and proposes notes of the
  four kinds. Each proposal waits for the person. Several from one task arrive as one card with "Confirm all".
  It keeps only the proposed sentence and its source and records nothing about when or how the person works.
- R5. A note may carry optional path globs, an optional provider list and an optional file pointer. A note with
  globs is delivered the first time a thread touches a matching path. `banneret_memory_read` returns a pointer
  note's file content, size-capped.
- R6. One machine setting, "Use Banneret memory", gates every delivery path: agent tools, the index, reminders,
  repeated-corrections checks and on-demand workflow reviews. Off means none of them run.
- R7. The workflow review stores no duration of a person's response; approval waits are counted, not timed.

## Acceptance criteria

1. A builder chat (not an orchestrator) on Codex and one on Claude each receive the index on their first turn,
   and again after a provider switch.
2. A note confirmed a minute ago appears in the next session's index as a standing rule.
3. With 300 notes, the strip shows "N notes did not fit" with the right N.
4. After a task ends in a thread where the person corrected the agent twice, one proposal card appears; nothing
   is saved until the person confirms.
5. A note with glob `apps/web/**` reaches the agent the first time it reads a file there, not before.
6. With "Use Banneret memory" off, no session receives the index, no reminder fires and no correction is queued.
7. After a workflow review over turns with approval requests, the stored report holds how many approvals there
   were and no waiting time.

## Mechanism vs default

R1–R5 are mechanisms. R7 follows the rule that the product tracks no human activity. The mechanism holds no value
for the capture model and its trigger counts; the shipped default template pack sets them, enabled out of the box
and replaceable. The index size is a safety limit (context size): on with today's values; a company may loosen it.
R6's default stays off (shipped value). Secret refusal stays a safety limit.

## Out of scope

Banneret-only mode ([PRD-MEM-banneret-only-mode](PRD-MEM-banneret-only-mode.md)); instruction files
([PRD-MEM-canonical-instructions-and-shim](PRD-MEM-canonical-instructions-and-shim.md)); persona memory.

## Open points

- Measure whether agents follow a confirmed rule delivered as a turn note as firmly as an instruction-file line.
  The cases live in `evals/banneret/memory-cases.ts`.

## Folds into

[map/memory.md](../map/memory.md).
