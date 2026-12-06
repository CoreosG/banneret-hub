# MEM-02: Memory is read by every thread and reviewed at the main orchestrator

## Status

Approved decision · 2026-12-01. Amended 2026-12-06: points 2 to 5 and the rejection of a memory page. Approved
amendment · 2026-12-06. See [Amendment](#amendment).

## Context

Notes need a place where the person sees and settles them. Earlier text said only orchestrator threads read
notes, which left other threads without the person's rules. Review in each orchestrator thread, and cards in
ordinary threads, spread the person's attention over many places and interrupted their work.

## Decision

1. **Every thread of a person reads that person's notes,** on any provider, where built-in memory is on.
2. **Review happens only at the main orchestrator.** Its panel has a **Memory** tab with a **To review** queue
   that covers every project orchestrator and every layer. The memory strip moves into that tab. Contradiction
   cards also show in the thread where the conflict arises.
3. **Ordinary threads show no proposal cards.** What an ordinary thread or a subagent suggests goes to its
   orchestrator as a candidate, and the thread shows only a "Sent to orchestrator" line. Project orchestrators
   triage their candidates and forward what is worth the person's time.
4. **A Memory page** is the manual management view: notes per layer, with **+ New note**, edit, mark pinned, delete with
   Undo and search. It is reached from the main orchestrator's panel and from Settings › Memory. It is not a
   review screen.
5. **Settings** hold machine switches, copies and schedules, and the link to the Memory page, not note review.

## Boundaries

- Delivery of notes to non-orchestrator threads is not built; see
  [PRD-MEM-memory-parity](../prd/PRD-MEM-memory-parity.md).
- Persona memory review is not covered.
- Until the change ships, the map describes today's review: the memory strip above an orchestrator thread, and
  the composer's Review popover.

## Rejected options and why

- **Notes only in orchestrator threads:** leaves other threads without the person's rules.
- **Review in each orchestrator thread, and cards in ordinary threads:** many places to look, and interruptions.
  One queue at the main orchestrator keeps a single place and no pings.

## Amendment

Amended 2026-12-06 and approved the same day. It supersedes these parts of the record as first approved:

- Point 2, which placed review in any orchestrator thread (main or project) as a strip above the conversation.
- Point 3, which showed correction proposals in a non-orchestrator thread with confirm, edit and dismiss.
- The rejection of a separate memory page. A Memory page for manual management is approved. The first rejection
  covered a page used to review proposals, and review stays in **To review**.
- Point 4, which is now point 5 and adds the link to the Memory page.

Points 1 and the boundaries on delivery and persona memory are unchanged. The requirements are in
[PRD-MEM-memory-parity](../prd/PRD-MEM-memory-parity.md#memory-scopes-and-memory-models).

## Sources

[apps/web/src/banneret/chat/AgentSettings.tsx:339-370]; [apps/web/src/banneret/MemoryStrip.tsx:179-316];
[apps/server/src/banneret/lease/LeaseService.ts:720-724, 947-970].
