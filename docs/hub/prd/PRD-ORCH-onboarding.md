# PRD-ORCH-onboarding: first-time main orchestrator setup

## Status

Approved PRD · 2026-12-01. Built. The behaviour is in [map/orchestrators.md](../map/orchestrators.md), "Setting up
the main orchestrator", "The sidebar row" and "Take and hand-off routing". The agent decisions below are pending
approval and are built as written; the PRD stays until an approver has reviewed them.

## Current behaviour

Described in the map. Before this PRD, opening the row and a Take with no orchestrator made one without asking.

## Requirements

- **R1.** The first time a person opens **Main orchestrator** in a workspace with no main orchestrator and no
  recorded choice, the Hub shows a setup card instead of creating a thread. This applies to Personal and to
  company workspaces.
- **R2.** The card is one screen and says, in plain words, what a main orchestrator does: it coordinates the
  person's project orchestrators, receives tasks the person hands it, and keeps the person's memory and rules.
- **R3.** The card offers a recommended setup, each value editable before confirming:
  - model (preselected, see Settled points);
  - who can wake it (the existing wake setting, see [chat](../map/chat.md)), preselected to its owner only;
  - tool access level (the existing levels, see [safety](../map/safety.md));
  - memory on (see [memory](../map/memory.md)).
- **R4.** The card's actions are: **Create my main orchestrator** (new thread), **Use an existing thread**
  (picker of active threads in the workspace), **Not now**, and **I don't want one**.
- **R5.** After **Not now** or **I don't want one**, the sidebar row reads **Set up orchestrator** in a quiet style.
  Clicking it reopens the card. **Not now** shows the card again on the next click; **I don't want one** does too,
  but nothing else ever prompts.
- **R6.** The card has a section **Also check: Project orchestrator**. It explains that each project may have its
  own orchestrator, which can be designated, demoted, retired or replaced, and links to designating one for the
  current project.
- **R7.** The card can be reopened from the main orchestrator's thread menu (**Orchestrator setup…**).
- **R8.** The Hub never creates an orchestrator without the person choosing to. A Take with no orchestrator to
  receive it claims the task and reports "Taken. No orchestrator to send it to." with a **Set up orchestrator**
  action. It does not create a thread.
- **R9.** The setup choice is stored per person per workspace and machine, with the states in the table below.
- **R2 and R3 in Personal** (agent decision, pending approval). The card has no wake row, because Personal has no
  relay chat. It keeps the memory row and the tool access row, and says the same in its intro: the orchestrator
  keeps the person's memory and rules.

| State                | Event                             | Next state                                   |
| -------------------- | --------------------------------- | -------------------------------------------- |
| Unasked              | open the row                      | card shown, still Unasked                    |
| Unasked              | Create or Use existing            | SetUp (a main is designated)                 |
| Unasked              | Not now                           | Deferred                                     |
| Unasked              | I don't want one                  | Declined                                     |
| Deferred or Declined | click **Set up orchestrator**     | card shown                                   |
| Deferred or Declined | Create or Use existing            | SetUp                                        |
| SetUp                | main retired, archived or settled | Deferred (row shows **Set up orchestrator**) |
| any                  | restart                           | same (persistent)                            |

## Acceptance criteria

1. In a workspace with no main orchestrator, clicking **Main orchestrator** shows the card and creates no thread.
2. **Create my main orchestrator** creates one thread with the chosen model, wake setting, tool level and memory
   setting, designates it, and opens it.
3. **I don't want one** leaves no thread, and the row then reads **Set up orchestrator**.
4. A Take, with "Just claim it" unchecked and no orchestrator, claims the task, creates no thread and shows
   "Taken. No orchestrator to send it to."
5. The card appears in the Personal workspace too.
6. The card fits one screen at the six viewport sizes of the layout matrix and can be dismissed with Esc.
7. **Orchestrator setup…** in the main orchestrator's menu reopens the card with the current values.

## Mechanism vs default

Mechanism: the card, the stored choice, the quiet row. Defaults: the recommended values in R3, which are the
fork's defaults and may be changed by a company template.

## Out of scope

The settings themselves (wake, tool levels, memory) belong to their areas. Moving threads and replacing
orchestrators: [PRD-ORCH-move-thread-to](PRD-ORCH-move-thread-to.md).

## Settled points

- **Which model to preselect.** The aim is to preselect the strongest available model. The Hub has no ranking of
  models, so the card preselects the default model for a new thread
  ([map/orchestrators.md](../map/orchestrators.md), "Default model for a new orchestrator thread"), and a company
  template may name a preferred model.

## Agent decisions (pending approval)

- **The choice is stored per machine, in `orchestrators.json` under the workspace key, beside the designation.**
  Basis: the designation is per machine until the relay holds it
  ([PRD-ORCH-move-thread-to](PRD-ORCH-move-thread-to.md)); a choice stored elsewhere could disagree with the
  designation it describes. It moves with the designation when that moves.
- **Personal has the card, without a wake row, and its main orchestrator gets Banneret's memory** (strip, review
  cards, workflow review, reminder watcher). Basis: Personal already has a memory store, keyed by workspace and an
  empty login, and the Hub serves memory to threads that belong to no workspace; the PRD's R2 names memory. The
  company controls stay company-only: `banneret_pause`, `projectOrchestratorFor`, `memory.targets`.
- **Escape and the close button record nothing.** Only the two buttons record an answer. Basis: the state table keeps
  "open the row" in Unasked.
- **Use an existing thread only designates.** The thread keeps its model, tool access and wake setting. The picker
  lists the active threads of the workspace and No project; a thread from another workspace is reached from its own
  menu, which moves it first. Basis: designating must not change a thread the person did not mean to change.
- **Tool access defaults to Read and write and is applied to the thread's Banneret tools.** Basis: routing and
  memory need writes; shell and files follow the thread's CLI mode.
- **Who can wake it is applied through the thread's own wake setting, after the thread is made, where the relay
  offers agent chat.** It gives the thread a chat handle with the default name. Basis: R3 names the existing wake
  setting; there is no other.
- **Memory is the machine's switch, set on the card at creation and shown as a fact in the edit card. The card
  preselects the switch as the machine has it, not "on" as R3 reads.** Basis: the switch is machine-wide, so Save
  must not flip it unseen, and a Personal card must not turn memory on for company threads. A person who wants it on
  flips the switch on the card.
- **The card always explains project orchestrators in one line, and offers "Designate one for <project>" only while
  a project of the workspace is open.** Basis: R6 asks for the explanation and a link to the current project; with no
  project open there is nothing to link, and the explanation still tells the person the choice exists.
- **A person who declined sees the same Take notice and action as one who deferred.** Basis: R8 says the Take
  reports and offers; "nothing else ever prompts" is about unasked prompts.
- **A palette item "Set up orchestrator…" is listed only while the active workspace has no main.** Basis: the same
  reverse-state rule as the row.
- **Agents may create and set the main orchestrator through `banneret_orchestrator`, only when their person asks,
  and never record the person's answer.** Basis: a capability a person triggers is reachable by tools; ORCH-01 keeps
  the choice with the person, so `defer` and `decline` are not agent actions. After "I don't want one", `create` and
  `set` of the main are refused with a pointer to the Set up orchestrator row. `create` is refused when a main is
  already set, so a stale card cannot report a thread it did not make.
- **The native phone apps get no setup card.** Basis: they are [out of scope](../map/desktop-service-cli.md#phones).

## Folds into

[map/orchestrators.md](../map/orchestrators.md), "The sidebar row" and "Take and hand-off routing".

## Sources

Fork files cited above.
