# MEM-01: Built-in memory is an added layer; Banneret-only is an opt-in mode

## Status

Approved decision · 2026-12-01

## Context

A person runs several providers. Each provider has its own learned memory and its own instruction files.
Corrections given to one provider do not reach another. The Hub needed one place for a person's notes
without taking anything away from the providers.

## Decision

1. **Layered is the default.** Banneret notes are added on top of each provider's own memory and instruction
   files. The Hub never switches provider memory off by default.
2. **Banneret-only mode is opt-in.** A person may choose it for a workspace on one machine. In that mode the
   Hub starts provider sessions with the provider's learned memory switched off. Instruction files stay on.
3. **Where the mode is set:** per workspace, on each machine, in Settings → Memory. There is no
   per-orchestrator override, so two threads in one repository follow the same memory.
4. **Parity is a condition.** Banneret-only is offered on a machine only when built-in memory loads at start,
   is treated as standing rules and captures without the agent's help; otherwise Settings shows it unavailable
   with the reason. Without these, switching provider memory off would leave the person with less memory than
   before.
5. **Contradictions become disputes.** A confirmed note that contradicts provider memory or an instruction
   file is flagged for the person. Neither the agent nor the watcher chooses a winner.
6. **Nothing is saved silently.** Agents, the repeated-corrections check, the watcher and the workflow review only
   propose. The person confirms.

## Boundaries

- Covers a person's private notes. Persona memory (shared, on the relay) is decided under
  [orchestrators](../map/orchestrators.md).
- "Provider memory off" means the learned part only (for example Claude auto-memory, Codex memories), never
  the instruction files.
- A plain terminal session outside the Hub keeps the provider's memory in every mode.

## Rejected options and why

- **A machine-wide switch that turns provider memory off** (an earlier design, removed before 0.1.1307): with the Banneret index
  optional and limited to pinned and trusted notes, it was a downgrade.
- **Per-orchestrator mode:** a builder and its orchestrator in one repository could follow different memories.
- **Writing the note index into the provider's personal instruction file** so it loads in a terminal: those
  files are shared by every workspace on the machine, so one company's notes would reach another's sessions.

## Sources

[docs/banneret/provider-profiles.md:115]; [apps/server/src/banneret/memory/store.ts:14-15].
