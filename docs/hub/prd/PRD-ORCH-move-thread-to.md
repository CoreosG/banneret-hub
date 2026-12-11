# PRD-ORCH-move-thread-to: move a thread, and designate, replace, retire and archive orchestrators

## Status

Approved PRD · 2026-12-01. Partly built. Moving a thread (into a new worktree when the project asks for one,
running its setup script when a person moved it), copying it, designating in Personal, replacing, retiring, archiving and the settlement skip are built and described in
[map/orchestrators.md](../map/orchestrators.md). The machine-grouped destination picker, including search
and disabled reasons, is folded into “Moving a thread” on that page. A company's designation on the relay and
its follow of a move to another machine are built (ORCH-03 in
[ORCH-01](../decisions/ORCH-01-personal-main-orchestrator.md)), and described in "Following a move" there. So is the
first point of R3: Default's main and project orchestrators follow their thread over the person's links, which does
nothing until Linked environments is on; the rest of R3 is what is left. A move to a project's root inside the
thread's workspace runs on T3's own workspace move.
A hand-off to another machine decides whose the thread is on the machine it leaves, and a thread with no Git
remote picks its destination from the other machine's list, which filters as you type and offers a Default thread
a new project there (see "Following a move" and "Moving a thread").

## Current behaviour

- A move lands in the target project's root, in a new worktree of it when its settings ask for one for new
  threads, or in No project in the folder the thread already works in
  [apps/server/src/banneret/ThreadMove.ts] [apps/server/src/banneret/moveWorktree.ts].
- Designation is stored per machine, per workspace, in `orchestrators.json`
  [apps/server/src/banneret/OrchestratorState.ts:11-40]. Personal has no relay, so a machine asks the machines it
  links to which holds its main [apps/server/src/banneret/defaultRoles.ts].
- A company's relay also records which machine and thread hold each of the person's roles, so another machine
  shows it [apps/server/src/banneret/OrchestratorRelay.ts].

A link can have a wake command, offered under a machine that does not answer in **Continue on another machine**
[map/machines-and-environments.md](../map/machines-and-environments.md), "Linked environments". After a move, Needs
you offers the scheduled tasks left behind to be recreated or deleted, and the old copy can be shown
[map/orchestrators.md](../map/orchestrators.md), "What a move leaves behind".

## Requirements

- Agent decision, pending review: the fork has its own wake command until upstream's is released
  (pingdotgg/t3code#47307), kept in a file in the state dir, set only by `t3 environment wake` and run only from
  **Continue on another machine** by a person.
- Agent decision, pending review: no server change pauses tasks. T3 already switches one off when it next runs
  against a moved thread, so Needs you lists every task still sending to a moved thread.
- Agent decision, pending review: the toast after a move appears only when tasks were left behind, so a machine
  with none behaves as before.
- **R3 (ORCH-03, partly built).** A move carries more of the thread, and the person's other machines learn more:
  - A Personal orchestrator follows a move to another machine, and Personal machines read each other's
    designation over their links. (Built.)
  - The thread's Banneret state (role, Memory value, tool levels, lease entries, whether the carried
    conversation may feed the summary) travels in upstream's thread-state carrier once it is released.
  - The chat summary rebuilds on the destination from the carried conversation, only when every carried run was
    eligible.
  - A stale source copy is hidden by upstream's source-copy marker, and a link's wake command is offered on the
    offline row.
  - Scheduled tasks that send to a moved thread pause and appear in Needs you with **Recreate on `<machine>`**.

## Acceptance criteria

1. A move into a project whose settings ask for a worktree for new threads makes the thread's folder a new
   worktree of that project. (Built.)

## Agent decisions (pending approval)

- Agent decision, pending review: a company role the relay refuses for good is not kept when a person or an agent
  has just set it: the change is undone and they are told why. A role a background sync was publishing stays on the
  machine and is not sent again until it changes. Basis: reporting success would leave the person's other machines
  never seeing the role, and removing a role nobody was changing would take it from them.
- Agent decision, pending review: only a company's thread carries a company's rules on a hand-off. The sending
  machine decides whose it is; a Default or Solo thread moves between the person's machines even when one has
  joined a company, and a move that names no owner is refused on a machine with a company workspace that has not
  been left. Nothing arrives unassigned from a hand-off any more.
- Agent decision, pending review: a thread in a project may continue in the other machine's No project; a Solo
  workspace's may not, because No project there would drop its workspace.
- Agent decision, pending review: a destination the move would be refused for is left out of the list, not shown
  disabled. A machine left with none says why in its place.
- Agent decision, pending review: a destination that is not an existing folder is a reserved project id with no
  folder path: No project, and a new project, whose id carries the name asked for.
- Agent decision, pending review: the other machine's list leaves out a project that is an earlier No project
  folder there (T3 Code's or an earlier Hub's), so No project appears once. It is hidden, not renamed: the list
  already showed its path and it still read as a second No project.
- Agent decision, pending review: only a Default thread is offered a new project on another machine, because the
  new project would belong to no company or Solo workspace.
- Agent decision, pending review: a new project is offered where the person picks from the other machine's whole
  list (a thread with no Git remote), once the two machines are linked. A thread with a remote keeps "Add project
  and move", which clones it.
- Agent decision, pending review: the worktree on a move follows the project's own new-thread workspace setting,
  with no separate flag; if it cannot be created, the move is refused rather than landing in the checkout.
- Agent decision, pending review: the project's setup script runs in a move's new worktree only when a person
  moved the thread on this machine with **Move to…**; never for an agent's move, a linked machine's, a copy, or a
  thread arriving from another machine. A failed script is reported as on a new thread, and the move stays. This
  replaces the earlier decision that a move's new worktree runs no setup script.
- Agent decision, pending review: a move into a project that tracks repositories of its own lands in the checkout
  until a move can make a task folder.
- Agent decision, pending review: an untouched worktree made by a move does not force a copy on the next move, and
  it is left on disk.
- Agent decision, pending review: where a move runs on T3's own workspace move, T3's extra refusals apply (a
  checkpoint still being saved, a subagent's thread, a thread handed to another machine, a missing project folder),
  with no flag. `plan` says so for the checkpoint, and a move kept for a turn's end waits for it.

- **Recognize the server's old scratch project.** The sidebar and **Move to…** will show the saved project
  for `.t3/scratch` under the server account's home or its canonical path alongside the current scratch project
  in one **No project** row. Existing thread and task bindings stay in place. The server will refuse to create
  scratch under the upstream data directory. Basis: presentation keeps old threads findable and avoids
  creating new scratch records in the upstream directory.

- **A project named No project is shown as No project (project).** Its path also appears in the
  picker, so the machine's No project and an ordinary project with that name are easy to tell apart.

- **The copy rule covers a thread's own folder only.** Uncommitted changes in a project's shared root belong to
  every thread of that project, so a move leaves them where they are, and a copy would not carry them either.
  Basis: a thread working in the shared root has nothing of its own to lose; the rule exists so a move never
  strands work that only that thread holds (a worktree, or files in its No project folder).
- **A relay without the designation routes changes nothing (ORCH-03).** The Hub reads a 404 from them as "no
  support" and keeps designations on the machine; a thread holding a role is then refused a move. There is no
  capability flag. Basis: the routes are small and a flag would touch every enrolment path.
- **A Default role travels as the sending Hub's signed statement (ORCH-03).** A link goes one way, so the
  destination cannot ask the source. The statement names both machines, the thread and its roles, lasts five
  minutes, and counts only over a full-access link whose pairing proved the signing key; otherwise the thread
  lands without a role. Basis: it needs no link back and no new pairing step.
- **Only a move a person starts takes the main role (ORCH-03).** An agent's move takes the thread and leaves the
  role. A Hub restart before the thread has left also leaves it. Basis: ORCH-01 lets only a person change a main.
- **A destination with its own main asks, even with no company (ORCH-03).** The card reads **Make thread
  “`<moved>`” your main orchestrator instead of “`<current>`”**: **Approve once** gives the moved thread the role,
  **Deny** or no answer in ten minutes keeps the current one, and neither thread is settled. Basis: ORCH-01 forbids
  replacing a main unasked.
- **The machine a main left gives it up only once the destination holds it (ORCH-03).** Until then it shows
  **Offline** there. Basis: giving it up sooner could leave the person with no main.
- **Default shows a linked machine's main only while this one has none (ORCH-03).** There is no **Conflict**,
  Reclaim or Settle: setting up a main here asks first and leaves the other alone. Basis: Default has no record
  saying which of two mains replaced the other, and ORCH-01 forbids replacing one without the person.
- **A linked machine that stops answering shows as offline until this Hub restarts (ORCH-03).** Its last answer is
  kept in memory only. Basis: a stored one could go on naming a role that is long gone.
- **Settle for a main on another machine waits for that machine (ORCH-03).** The relay record carries the
  answer; the machine that holds the thread settles it when it next reads the record, once the thread is idle.
  Basis: the thread is on a machine that may be off, and PRD-ORCH-orchestrator-follows-handoff req 7 says the
  answer applies when the old machine is back.
- **A relay write comes before the local role (ORCH-03).** The destination of a move writes the relay record
  first and acts on the role only when that succeeded; the source keeps its role until the relay names the
  thread that landed. Basis: a failed half must leave one main, never none or two.
- **The relay records the holder it replaced (`previous`).** A machine drops its role only when the relay names
  that role as taken over from it. Two mains nobody took over are both left alone. Basis: ORCH-01 forbids
  replacing an orchestrator without the person.
- **Agents work in their own workspace and No project only.** `banneret_thread_move` and `banneret_orchestrator`
  refuse a project or workspace of another workspace. Basis: an agent acts for its person inside the workspace its
  thread belongs to; crossing workspaces stays a person's choice in the menu.

## Mechanism vs default

All of this is mechanism. No company setting changes it.

## Out of scope

Moving a task's work to another machine (that stays `banneret_move_task` and `delegate_task`). Company personas.

## Settled points

- **One main per person across machines.** In a company workspace, the relay keeps each person's designation
  (machine id and thread id), and other machines show it as "on `<machine>`"; in Personal, which has no relay, a
  machine shows it the same way when it links to the machine that holds it.

## Open points

- Whether a designated main orchestrator counts as an addressable company agent for asks. The code
  already gives it the company tools [apps/server/src/banneret/agents/AgentRelays.ts:113-123].

## Folds into

[map/orchestrators.md](../map/orchestrators.md), "Designation slot", "Moving a thread".

## Sources

Fork files cited above.
