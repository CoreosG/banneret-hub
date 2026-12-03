# PRD-MEM: Memory parity with provider memory

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- The note index reaches an agent only through `banneret://join`, and only in orchestrator threads
  [apps/server/src/banneret/agents/mcp.ts:220-228]. Other threads must call `banneret_memory_search`.
- The index holds only `pinned` and `trusted` notes; a note confirmed yesterday is absent until used by three
  threads [apps/server/src/banneret/memory/store.ts:26, 532-543].
- Index entries are labelled "data" even when the person confirmed them [apps/server/src/banneret/memory/store.ts:14-15].
- Nothing says how many notes did not fit in the 6,144-byte index [apps/server/src/banneret/memory/store.ts:539].
- The index is not sent again after a compaction or a provider switch; the switch note only asks orchestrators
  to re-read the join page [apps/server/src/banneret/memory/switchNote.ts:12-16].
- Capture is a word match on the person's sentences plus agent proposals; no model proposes notes
  [apps/server/src/banneret/memory/corrections.ts:22-38].
- Notes have no path or provider scope and cannot point at a file [apps/server/src/banneret/memory/store.ts:51-53].
- The machine switch "Use Banneret memory" hides only the agent tools [apps/server/src/banneret/agents/mcp.ts:130-133].
  With it off, orchestrator threads still get the index, reminders and repeated-corrections checks
  [apps/server/src/banneret/memory/access.ts:65-75], [apps/server/src/banneret/memory/watcher.ts:75],
  [apps/server/src/banneret/memory/nudge.ts:20]. The index header then names a tool that is not offered. The
  scheduled weekly review already stops when the switch is off [apps/server/src/banneret/memory/workflowHandlers.ts:144].
- The workflow review adds up how long each approval request waited for the person's answer and stores the total
  [apps/server/src/banneret/memory/workflowHandlers.ts:62-67], [apps/server/src/banneret/memory/WorkflowReview.ts:79-91].
  That measures the person's response time.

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

- Agent decision, pending approval. Ask for confirmation before deleting a note or proposal. The existing
  delete operation removes stored metadata and usage records that the client cannot recreate exactly.

- Whether agents follow a confirmed rule delivered as a turn note as firmly as an instruction-file line. If not,
  the index moves into the session instructions. Measure this with `evals/banneret/memory-cases.ts`.
- On Codex each note entry is cut at 4,000 bytes, so the index may need two entries.

## Folds into

[map/memory.md](../map/memory.md).
