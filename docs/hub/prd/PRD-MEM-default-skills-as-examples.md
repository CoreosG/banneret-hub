# PRD-MEM: Default skills presented as replaceable examples

## Status

Approved PRD · 2026-12-01. Partially built.

- Built: R1–R5, R8 (with a readable catalog), R9, R10. Replacing a default by name works.
- R6 works with a registry that serves `disabledDefaults`. The setting affects the Hub catalog on its next read.
- R7 uses catalog guides for the join page and optional locked skills for questions and reviews.
  The Hub serves the built-in answer guides as shipped skills. The relay supplies company replacements and withdrawals.

## Current behaviour

- Every default is written as an order and carries trust `trusted`, the same word as a note the person
  confirmed [apps/server/src/banneret/skills/catalog.ts:13-17].
- All eight are listed wherever the Hub serves skills, even when the tools they need are absent (for example
  lease tools in a Solo chat) [apps/server/src/banneret/skills/catalog.ts:116].
- A company can override a default by name but cannot remove one [apps/server/src/banneret/skills/catalog.ts:25-32].
- `lease-rules` repeats rules the join page states in code, so replacing it changes nothing that binds
  [apps/server/src/banneret/agents/join.ts:85-102].
- `start-a-task` starts with routing to a project orchestrator and never covers working in the current thread.
- No document lists the defaults or says how to replace one.

## Requirements

- R1. Each default opens with one line: "Default from Banneret Hub. Replace it with a skill of the same name."
- R2. The default layer has its own trust word, `shipped`.
- R3. `lease-rules` is renamed `take-a-task`.
- R4. `start-a-task` describes the plain case first (work in this thread when it is the right place), then
  routing.
- R5. A default is listed only where what it needs is offered (tasks, memory, chat, pool).
- R6. A company can edit, replace or remove each default. Removal is a relay setting per skill name.
- R7. Agent-facing texts and default skills (join rules, review and ask prompts, skill and memory rules, default
  skills) form the shipped template pack: enabled by default, served as skills over the relay; a company's admins
  control them and can edit, replace or switch off each one.
- R8. The join page states only the neutral part (tool names, how leases and asks work) and points to the
  effective skill for the rest.
- R9. The fork docs carry one table: name, purpose, what it needs, "replace by name".
- R10. `move-and-release-a-task` is split into two skills: `move-a-task` (move work to another machine) and
  `release-a-task` (release the claim when finishing, or when stopping without a move).

## Acceptance criteria

1. `banneret_skills_list` in a Solo chat with no tasks shows no task skills.
2. Every default's text starts with the replace line; its trust reads `shipped`.
3. A company that removes `write-a-hand-off` sees it absent from every member's catalog.
4. A company `take-a-task` replaces the default, and the join page no longer repeats the default's rules.

## Mechanism vs default

Listing conditions, removal and the trust word are mechanisms. The mechanism holds no value. The shipped
default template sets the default skills and the agent-facing texts in R7; it is enabled out of the box and
a company may replace it or switch it off. The defaults are presented as replaceable examples of good practice.

## Out of scope

The template pack's contents (PRD-PLUG-neutral-1-provider-seams, [providers](../map/providers.md)); a `hub-ux` default skill.

## Open points

None.

## Agent decisions

- The join page keeps the claim protocol and points to the available task guides. If the catalog cannot be read, it includes the built-in advice.
- Agent decision, pending review: `ask-a-human`, `how-to-write-a-skill` and `using-banneret-hub` need nothing; `write-a-hand-off` needs tasks; no default needs chat or pool.
- Agent decision, pending review: a Solo workspace offers tasks only through a tasks plugin.

## Folds into

[map/skills-and-instructions.md](../map/skills-and-instructions.md).
