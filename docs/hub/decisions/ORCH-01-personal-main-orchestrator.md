# ORCH-01: Main orchestrators are personal; orchestrators are designated, never settled automatically

**Status:** Approved decision · 2026-12-01

## Context

An earlier design allowed each person one orchestrator thread at a time and rejected several personal
orchestrators. The fork shipped designation per machine and per company, with a main orchestrator created on
demand. This decision sets who owns an orchestrator and how it is replaced.

Auto-settlement and silent replacement each drop a person's routing target without notice: the next Take then
creates a new orchestrator or fails. A person also works in several workspaces, and one orchestrator thread across
them would mix companies' memory.

## Decision

1. **A main orchestrator belongs to one person in one workspace.** Each person may have one main orchestrator
   per workspace, Personal included. No workspace has a company-wide main orchestrator.
2. **Project orchestrators are optional.** A person may designate one orchestrator per project.
3. **Designation is explicit.** The Hub never creates an orchestrator without the person choosing to. A first-time
   setup card offers it, and "I don't want one" is a real answer.
4. **Orchestrators are never settled automatically.** Neither T3's idle sweep nor a replacement settles one.
5. **Replacing asks.** When a person designates a new main orchestrator while one exists, the Hub asks whether to
   settle the current one: Settle, Keep both (the old one stays as an ordinary thread), or Cancel.
6. **The main orchestrator's menu offers Retire, Replace and Archive.** A project orchestrator's menu offers
   Demote, Replace and Archive.
7. **Words:** "main orchestrator" and "project orchestrator". "Coordinator" is not used for orchestrators.

## Boundaries

- It does not say where the designation is stored. See PRD-ORCH-move-thread-to (settled points there).
- It does not decide whether a designated main is an addressable company agent for asks (open).
- It does not cover company personas (ORCH-02).

## Rejected options

- **One company-wide main orchestrator.** Rejected: an orchestrator is personal.
- **One orchestrator per person at a time** (the earlier design). A person working in several company
  workspaces would have to keep re-designating, and one chat would mix companies' memory.
- **Creating a main orchestrator silently on Take** (shipped). Rejected: a person may not want one.

## Sources

Code: fork `apps/server/src/banneret/Orchestrator.ts`, `apps/web/src/banneret/orchestratorStore.ts`.
