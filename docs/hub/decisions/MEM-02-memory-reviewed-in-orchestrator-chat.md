# MEM-02: Memory is read by every thread and reviewed in the orchestrator thread

- **Status:** accepted
- **Kind:** approved decision
- **Approved:** Approved by the approver on 2026-12-01.
- **Date:** 2026-12-01
- **Supersedes:** none
- **Superseded by:** none as a record; amended in part (the strip in point 2 and the rejection of a notes panel beside the thread), see Amendment

## Context

Notes need a place where the person sees and settles them. A separate memory page competes with the thread
for attention. Earlier text said only orchestrator threads read notes, which left other threads without the
person's rules.

## Decision

1. **Every thread of a person reads that person's notes,** on any provider, where built-in memory is on.
2. **Review happens in an orchestrator thread (main or project):** a collapsible strip above the conversation, cards for
   proposals, disputes and contradictions, and the `/memory` command. There is no separate memory page.
   _Superseded in part: see Amendment. The strip moves into the orchestrator panel._
3. **A non-orchestrator thread** shows only the correction proposals raised in it, with confirm, edit and
   dismiss.
4. **Settings** hold machine switches, copies and schedules, not note review.

## Boundaries

- Delivery of notes to non-orchestrator threads is not built; see
  [PRD-MEM-memory-parity](../prd/PRD-MEM-memory-parity.md).
- Persona memory review is not covered.

## Rejected options and why

- **A notes panel beside the thread, or a memory page:** competes with the orchestrator thread for the person's
  attention. _The panel part is superseded: see Amendment. A separate memory page stays rejected._
- **Notes only in orchestrator threads:** leaves other threads without the person's rules.

## Amendment

The approver directed on 2026-12-06 that memory review moves into the orchestrator panel. The wording is approved
when the pull request that carries it merges.

- The collapsible strip above the thread is replaced by a Memory tab in the orchestrator's right panel,
  opened from the "Open a surface" menu, the thread menu's Memory item and the Memory chip. See the "Orchestrator
  panel" section of [PRD-ORCH-thread-header](../prd/PRD-ORCH-thread-header.md).
- The earlier rejection of a notes panel beside the thread no longer holds. The panel is the right panel T3 already has, shared
  with the other orchestrator surfaces, so memory no longer competes with the thread for space above it.
- Points 1, 3 and 4 and the rejection of a separate memory page stand.
- Until the panel is built, the strip described in [memory](../map/memory.md) is how memory is reviewed.

## Sources

[apps/web/src/banneret/chat/AgentSettings.tsx:339-370]; [apps/web/src/banneret/MemoryStrip.tsx:179-316];
[apps/server/src/banneret/lease/LeaseService.ts:720-724, 947-970].
