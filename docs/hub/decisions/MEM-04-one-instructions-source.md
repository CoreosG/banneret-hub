# MEM-04: One instructions source, served and kept current, changed only on a machine that opts in

## Status

Approved decision · 2026-12-01

## Context

Each provider reads its own instruction file names. When files are written separately they drift. A person
switching providers then follows different rules. Changing a person's own machine setup without asking is a
safety problem.

## Decision

1. **`AGENTS.md` is the standard source** of instructions, at the personal, project and folder levels.
2. **A provider that does not read `AGENTS.md` is brought to it** without writing into a repository: first the
   provider's own setting, then the text handed over at session start, then a Hub note. For the personal file
   only, a three-line shim file that imports `AGENTS.md`. Injecting the text into the system prompt is not used.
3. **Nothing on a machine changes unless that machine's person opts in,** for that machine only. Before the
   first write the Hub shows every file it would create or change, keeps backups, and offers Undo.
4. **The Hub never writes a file a repository tracks by itself.** A person may merge their project's instruction
   files from a preview they apply; the Hub stages and commits nothing (agent decision, pending review,
   2026-12-11: [project files](../prd/PRD-MEM-canonical-instructions-and-shim.md#project-files)).
5. **Skills and instructions are served over the relay.** A machine that opted in to local setup is updated
   automatically between turns. A local edit is reported as drift and never overwritten.
6. **Hooks** reach other providers through one adapter (owned by [providers](../map/providers.md)).
7. **UI placement:** a "What this chat follows" group in the Memory strip, the switch notice in the
   conversation, and an Instructions section in Settings → Memory. No new page.

## Boundaries

- A company's or person's existing machine setup is never migrated by default.
- Choosing `CLAUDE.md` as a machine's source instead is left out until someone asks for it; it is not part of this decision.

## Rejected options and why

- **A generated instructions file committed to repositories:** changes what every teammate's agent reads.
- **System-prompt injection:** works only inside the Hub, misses folder files, can load text twice and weighs
  the same words differently per provider.
- **A separate Banneret source that generates every provider's file:** dropped in favour of the open standard.
- **Updates only on manual pull:** machines drift apart silently, and a person follows outdated rules without
  knowing.

## Sources

[docs/banneret/provider-profiles.md:7]; [CLAUDE.md:1].
