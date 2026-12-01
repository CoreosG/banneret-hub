# MEM-03: Layered skills with company locks; built-in defaults are replaceable examples

## Status

Approved decision · 2026-12-01

## Context

Agents need procedures. A person, a project and a company each want their own, and the Hub has useful ones to
ship. Policy belongs to the company, so every shipped procedure must be replaceable and possible to switch off.

## Decision

1. **Layers.** For one skill name, the personal skill wins, then the project's, then the company's, then the
   built-in default.
2. **Company lock.** A company may lock a skill; no later layer replaces it, including a personal one.
3. **Built-in defaults are examples.** Each says it is a default and how to replace it, carries its own trust
   word (`shipped`), and is listed only where the tools it needs are offered. A company can edit, replace or
   remove any of them.
4. **The shipped template pack.** Agent-facing texts and default skills (join rules, review and ask prompts, skill
   and memory rules, default skills) form the shipped template pack: enabled by default, served as skills over the
   relay; a company's admins control them and can edit, replace or switch off each one. They are presented as
   replaceable examples of good practice, not as rules the product sets for anyone.
5. **Agents propose, people approve.** An agent-written skill starts as a proposal for its owner.
6. **No automatic skill assignment.** The Hub does not pick skills for agents or people on its own.

## Boundaries

- How skills reach machines (served over the relay, local setup, drift) is MEM-04 and
  [PRD-MEM-skills-served-with-drift-report](../prd/PRD-MEM-skills-served-with-drift-report.md).
- Persona skill bundles are under [orchestrators](../map/orchestrators.md).

## Rejected options and why

- **Defaults as rules that bind everyone:** contradicts the rule that the product ships mechanisms and companies set policy.
- **Skills auto-assign:** the Hub would choose procedures the person or company did not pick, and a wrong pick is
  hard to see.

## Sources

[apps/server/src/banneret/skills/catalog.ts:13-32, 115-121]; [docs/banneret/agents.md:543-561].
