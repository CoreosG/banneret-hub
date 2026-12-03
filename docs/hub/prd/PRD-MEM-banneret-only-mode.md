# PRD-MEM: Banneret-only memory mode

## Status

Approved PRD · 2026-12-01. Partial implementation. The server stores and applies the mode. The Settings
chooser, provider import offer and Memory strip notices await design approval under
[UI-03](../decisions/UI-03-mockup-first-six-sizes.md).

## Current behaviour

The [memory map](../map/memory.md#workspace-memory-mode) describes workspace settings and provider launch
behaviour. The existing Markdown import can stage provider notes for review. The Hub's provider interfaces
do not confirm the effective learned-memory state, so the session reports the override as unconfirmed.

## Requirements

- R1. Two modes per workspace on each machine: **Layered** (default) and **Banneret-only**. Stored on disk with
  the time of the last change.
- R2. In Banneret-only, every provider session the Hub starts in that workspace has the provider's learned memory
  switched off, using the switch named in that provider's profile. Instruction files stay on.
- R3. A running session is never changed. The strip says "This session started in Layered. The new mode applies
  from its next session."
- R4. Choosing Banneret-only first offers to import the provider's learned memory as proposals.
- R5. Banneret-only is offered on a machine only when built-in memory loads at start, is treated as standing
  rules and captures without the agent's help ([PRD-MEM-memory-parity](PRD-MEM-memory-parity.md)); otherwise
  Settings shows it unavailable with the reason.
- R6. A provider whose profile has no known memory switch cannot be put in Banneret-only. The UI says so.
- R7. The Hub checks that learned memory is actually off for a session it started (for example an environment
  variable that overrides a settings file). If it cannot confirm it, the strip says so; it never claims the mode
  is in effect.
- R8. A session outside the Hub keeps provider memory. The Settings text says so.

| Mode state (per workspace, per machine, on disk) | Event                                              | Next            | Effect                                                           |
| ------------------------------------------------ | -------------------------------------------------- | --------------- | ---------------------------------------------------------------- |
| `layered`                                        | Person chooses Banneret-only                       | `banneret_only` | Sessions started from now have learned memory off                |
| `banneret_only`                                  | Person chooses Layered                             | `layered`       | Sessions started from now get their memory back; notes untouched |
| either                                           | Session started before the change is still running | unchanged       | Strip notice; nothing changes mid-session                        |
| either                                           | Restart                                            | unchanged       | Sessions restart under the stored mode                           |

## Acceptance criteria

1. A fresh machine shows Layered for every workspace.
2. After choosing Banneret-only, a new Claude session started by the Hub does not load auto-memory, and a new
   Codex session does not load memories; `CLAUDE.md` and `AGENTS.md` still load.
3. A session running at the moment of the switch keeps its memory until it ends, and the strip says so.
4. A provider without a known switch shows "not available for <provider>" and keeps its memory.
5. Restarting the Hub keeps the mode.

## Mechanism vs default

Both modes are mechanisms. With nothing chosen, a workspace is Layered. Banneret-only is opt-in: a person turns it
on for themselves, per workspace on each machine. The shipped default template pack never turns it on, and no
company setting forces it on a person.

## Out of scope

Instruction files (never switched off); persona memory.

## Open points

None.

## Folds into

[map/memory.md](../map/memory.md).
