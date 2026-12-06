# ORCH-01: Main orchestrators are personal; orchestrators are designated, never settled automatically

**Status:** Approved decision · 2026-12-01. Amended by ORCH-03 below (Approved decision · 2026-12-05).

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

- It does not say where the designation is stored. ORCH-03 below does, and PRD-ORCH-move-thread-to holds what
  is not built yet.
- It does not decide whether a designated main is an addressable company agent for asks (open).
- It does not cover company personas (ORCH-02).

## Rejected options

- **One company-wide main orchestrator.** Rejected: an orchestrator is personal.
- **One orchestrator per person at a time** (the earlier design). A person working in several company
  workspaces would have to keep re-designating, and one chat would mix companies' memory.
- **Creating a main orchestrator silently on Take** (shipped). Rejected: a person may not want one.

## Sources

Code: fork `apps/server/src/banneret/Orchestrator.ts`, `apps/web/src/banneret/orchestratorStore.ts`.

## ORCH-03: An orchestrator follows its thread to another machine; one designation per person, not per machine

**Status:** Approved decision · 2026-12-05. Amends the Personal settled point and the out-of-scope line of
PRD-ORCH-move-thread-to. It was revised once to stay closer to upstream's move.

### Context

Each person has one main orchestrator per workspace, but designation is a file on each machine, so a person with
three machines can hold three mains. Upstream's "Continue on another machine" moves an idle thread to a linked
machine with its conversation, once, chosen by the person; the thread gets a new id and the source keeps a
read-only copy. Without this decision the role stays on that copy and the moved thread is read as linked.

### Decision

1. **Build on upstream's move.** No second way to move a thread. The agent asks; the person picks the machine.
2. **The role follows the move** at `departed`. The destination is the only writer of the new designation.
3. **A moved thread is local once it is not fenced**: it arrived over full access, or the person adopted it. A
   thread a linked agent started stays linked.
4. **Banneret state rides upstream's thread-state carrier** (role, workspace, Memory value, tool levels, lease
   entries, whether the carried conversation may feed the summary), preferably as a generic field proposed
   upstream, otherwise a small fork patch once the carrier is released. A designated thread is not offered a
   move to a machine that cannot keep the role.
5. **The summary rebuilds from the carried conversation** on the destination, only when every carried run was
   eligible, with the destination's own secret scan. Notes never move.
6. **Designation is per person and workspace.** Company: the relay holds it. Personal: the holding machine, read
   by the person's own linked machines. A claim on a thread that a live thread names as its source is stale.
7. **An offline holder is shown, never replaced silently.** "Main orchestrator · on `<machine>` · offline", with
   wake where the link has a command and **Set up here instead**.
8. **A company thread never leaves its workspace by a move.** No project goes to No project. Cross-workspace
   grants are not carried. Lease entries travel. Remove machine warns and offers **Move them first**.

### Rejected options

- **A fork move mechanism, or a Banneret record beside upstream's.** Two ways to carry thread state.
- **Carrying the summary, or an encrypted summary copy on the relay.** The destination has the conversation and
  rebuilds it; a copy would amend the chat-memory rule.
- **Automatic take-over after a delay, and pending records with timers.** ORCH-01 forbids replacing an
  orchestrator without the person; the offline row plus **Set up here instead** covers a dead machine.
- **Designation per machine** (shipped before). It breaks one main per person per workspace.
- **Personal designation in an account service.** None exists; MACH-03 forbids calling one.
- **Copying notes on a move.** Notes belong to the workspace store; relay and Git copies sync them.

### Boundaries

Upstream's thread-state carrier, its source-copy marker and its wake command are not in a release this fork has.
What ships before them is in [map/orchestrators.md](../map/orchestrators.md), "Following a move"; the rest is in
[PRD-ORCH-move-thread-to](../prd/PRD-ORCH-move-thread-to.md) R3.

### Sources

Fork `apps/server/src/banneret/OrchestratorRelay.ts`, `handoffGuard.ts`, `Orchestrator.ts`; relay contract
[orchestrator designations](../../banneret/relay-v1/README.md#orchestrator-designations). Upstream
`apps/server/src/peer/handoff/ThreadHandoff.ts` and `orchestration-v2/ThreadImportService.ts`.
