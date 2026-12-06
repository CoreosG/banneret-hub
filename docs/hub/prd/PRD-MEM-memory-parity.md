# PRD-MEM: Memory parity with provider memory

## Status

Approved PRD · 2026-12-01. Implementation in review for #206, including the approved grouped proposal card and its six-size layout tests.

The section "Memory scopes and memory models" is an approved direction, 2026-12-06. Not built. It replaces the
Memory row ladder (Off, This chat only, + project, + global) described in
[map/memory.md](../map/memory.md#memory-scope). The ladder stays in the map until this section ships. No
decision record carries the ladder, so the replacement is recorded here, not as a superseded record.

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

## Memory scopes and memory models

### Requirements

Memory boxes

- S1. Memory access is a set of boxes, not a ladder. Each thread has three boxes: **This chat** (the chat
  summary), **Project** (the project's notes) and **Personal** (the workspace's personal notes). The person
  ticks any combination. Examples: Project only; This chat and Personal; all three. No box ticked is Off.
- S2. The screen says "Personal", never "Global". These notes belong to one workspace, not to every workspace.
- S3. Standing rules (confirmed, undisputed personal notes of kind `user` or `feedback`) reach any thread that has
  Project or Personal ticked.
- S4. What a thread reads, which memory tools it gets and which stored skills it sees all follow the ticked
  boxes. A box that cannot apply is shown but cannot be ticked: Project in a chat with no project.
- S5. A proposal may go only to a ticked note box (Project, Personal or both). The agent names one box. Memory
  refuses a proposal for any box that is not ticked, and the agent sees why. With one note box ticked, that box
  is used.
- S6. A company sets the **allowed boxes** for each role instead of a ceiling. The person ticks within them. A
  box the company does not allow shows "Not allowed by <company>". A policy that cannot be read allows This chat
  only.
- S7. Role defaults when nothing else is set: ordinary chat gets This chat; project orchestrator gets This chat
  and Project; main orchestrator gets This chat and Personal.

Layering

- S8. When notes in different boxes disagree, the most specific wins by default: chat, then project, then
  personal.
- S9. Every such conflict is flagged to the person, who settles it with the existing contradiction card. This
  holds in every thread, not only in orchestrator threads with the reminder watcher on. The person's choice
  overrides the default.

Memory in agent-made threads

- S10. `t3_thread_launch`, `delegate_task` and `create_threads` each take a memory option: the boxes for the new
  thread, chosen when it is made or delegated.
- S11. The new thread's boxes are capped at the creator's own boxes and the company's allowed boxes. A box above
  the cap is dropped, and the tool result lists the boxes the thread got. An omitted option keeps today's rule:
  the thread starts at its role's built-in boxes.
- S12. Example: a project orchestrator starts one review with no boxes (unbiased) and one with Project (biased).

Memory models

- S13. **Settings › Memory** holds an ordered list of memory models: each entry is a provider and a model,
  including a local model. The list runs top to bottom. When an entry cannot answer, the next one is used,
  across providers (for example a small Claude model, then a small Codex model, then a local model).
- S14. Memory models do the memory work: write chat summaries, run rule reminders and contradiction checks,
  triage and dedupe proposals, find stale notes and raise memory warnings. The main agent's model is not used
  for this work.
- S15. Settings shows which entry is active and when and why the list last fell back.
- S16. Privacy: chat text goes to a memory model of another provider only if the person allows it. The list has
  a **Same provider only** option. When it is on, only entries of the thread's own provider are used. When it is
  off, every entry in the list may be used, so adding a provider to the list is the person's permission for it.
- S17. The list replaces two settings. The per-orchestrator text generator for reminders and the rule that the
  chat's own provider writes its summary are removed, with no old behaviour kept. The machine memory switch still gates all of
  this work (R6).
- S18. When no entry can answer, the memory work is skipped and a memory warning says so. The main agent's model
  is never the fallback.

### Acceptance criteria

8. A person ticks Project only: the thread reads project notes and standing rules, not the chat summary and
   not personal notes. Ticking This chat and Personal reads the chat summary and personal notes. Ticking
   nothing delivers nothing.
9. In a thread with Project ticked and Personal not ticked, a proposal for Personal is refused with a reason, and
   one for Project is accepted as a proposal.
10. A company allows only This chat and Project for ordinary chats. Personal cannot be ticked there and shows
    "Not allowed by <company>".
11. A project note and a personal note disagree. The thread follows the project note, and the person sees one
    contradiction card in that thread with the two notes. Settling it changes the winner.
12. A project orchestrator with This chat and Project starts a review thread with no boxes and another with
    Project. The first receives no notes; the second receives project notes. A request for Personal is dropped
    and the tool result says so.
13. With three memory models listed and the first one unavailable, the next one writes the chat summary, and
    Settings shows the second as active with the time of the fallback.
14. With Same provider only on, a Claude chat never sends its text to a Codex or local entry. With it off and
    the first entry failing, the next entry is used.
15. With every entry unavailable, no summary is written, no reminder fires, a memory warning appears and no
    request goes to the main agent's model.
16. After the change there is no per-orchestrator text generator choice and no rule that the chat's own provider
    writes the summary.

### Mechanism vs default

The boxes, the layering rule, the memory option on agent-made threads and the model list with its fallback are
mechanisms. Role defaults (S7) are shipped defaults. Allowed boxes are the company's own configuration. The
model list ships with one entry: the thread's own provider's small text model, with **Same provider only** on.
This keeps today's behaviour and sends no chat text to another provider until the person changes it. The
default is an agent decision. A person or company may change it.

### Open points with recommended answers

Each recommendation is an agent decision.

| Question                                                                                  | Recommended answer                                                                                          |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Does correction capture (R4) use the memory model list too?                               | Yes. It is memory work, and it keeps one place to choose models.                                            |
| Is a local model allowed when **Same provider only** is on?                               | Yes. Local models run on the person's own machine, so no text goes to another provider.                     |
| Where does the conflict card show in an ordinary thread, which has no Memory strip?       | In that thread as a card, and in the main orchestrator's review. MEM-02 then needs an edit when this ships. |
| Is the model list set per machine or per workspace?                                       | Per machine. Sign-ins and local models belong to a machine.                                                 |
| May a company limit which providers memory models can use?                                | Not in this change. Add it when a company asks.                                                             |
| Does a thread made without a memory option copy its creator's boxes?                      | No. It starts at its role's built-in boxes, as today. Copying would leak notes into unbiased work.          |

## Folds into

[map/memory.md](../map/memory.md), [map/orchestrators.md](../map/orchestrators.md) (memory option on agent-made
threads) and the glossary.
