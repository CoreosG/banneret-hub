# PRD-ORCH-onboarding: first-time main orchestrator setup

## Status

Approved PRD · 2026-12-01. Not built.

## Current behaviour

- Clicking the sidebar row **Main orchestrator** runs `ensure`. With no main orchestrator, the server creates a
  thread named `<company> orchestrator` in a No project folder and opens it, with no question
  [apps/web/src/banneret/EnterpriseSidebarRows.tsx:109-121] [apps/server/src/banneret/Orchestrator.ts:168-177].
- A **Take** with no project or main orchestrator does the same, silently [Orchestrator.ts:217-219]
  [docs/banneret/enterprise.md:165].
- Only company workspaces have the row; Personal has none [Orchestrator.ts:119-125].
- Nothing records that a person declined an orchestrator.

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
- **R9.** The setup choice is stored per person per workspace, with the states in the table below.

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
  models, so the card preselects the model from
  [PRD-ORCH-default-model-resolution](PRD-ORCH-default-model-resolution.md) R1, and a company template may name a
  preferred model.

## Open points

- Where the per-person choice is stored for a company workspace when the person uses several machines. This is
  related to where the main designation is stored, which the settled points of PRD-ORCH-move-thread-to cover.

## Folds into

[map/orchestrators.md](../map/orchestrators.md), "The sidebar row" and "Take and hand-off routing".

## Sources

Fork files cited above.
