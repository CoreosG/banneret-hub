# MEM-02: Memory is read by every thread and reviewed in the orchestrator thread

## Status

Approved decision · 2026-12-01

## Context

Notes need a place where the person sees and settles them. A separate memory page competes with the thread
for attention. Earlier text said only orchestrator threads read notes, which left other threads without the
person's rules.

## Decision

1. **Every thread of a person reads that person's notes,** on any provider, where built-in memory is on.
2. **Review happens in an orchestrator thread (main or project):** a collapsible strip above the conversation, cards for
   proposals, disputes and contradictions, and the `/memory` command. There is no separate memory page.
3. **A non-orchestrator thread** shows only the correction proposals raised in it, with confirm, edit and
   dismiss.
4. **Settings** hold machine switches, copies and schedules, not note review.

## Boundaries

- Delivery of notes to non-orchestrator threads is not built; see
  [PRD-MEM-memory-parity](../prd/PRD-MEM-memory-parity.md).
- Persona memory review is not covered.

## Rejected options and why

- **A memory side panel or page:** competes with the orchestrator thread for the person's attention.
- **Notes only in orchestrator threads:** leaves other threads without the person's rules.

## Sources

[apps/web/src/banneret/chat/AgentSettings.tsx:339-370]; [apps/web/src/banneret/MemoryStrip.tsx:179-316];
[apps/server/src/banneret/lease/LeaseService.ts:720-724, 947-970].
