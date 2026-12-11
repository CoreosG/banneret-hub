# Orchestrator thread header

## Status

Header (Requirements, Settled points, Acceptance): approved PRD · 2026-12-02. Mockup approved by the approver,
2026-12-02.

Orchestrator panel (last section): draft. The approver gave the direction on 2026-12-06. The wording is approved
when this pull request merges. Its defaults and the choices under "Open questions" are agent decisions. What is
built is described in [orchestrators](../map/orchestrators.md), including R2's agents list from the subagent tree
(2026-12-10).

A hand-off a rule covers, with no orchestrator to send it to (R50): built (2026-12-11). The offer stays open, and
its card and Needs you item say why. Agent decision, pending review: the reason goes on the Needs you item the relay
already lists for the offer, not on a second item or an open item, which only an orchestrator thread shows.
An accepted hand-off whose orchestrator is gone before the take: built (2026-12-11). Nothing is claimed, the card says
why, and **Take now** says nothing was taken. Agent decision, pending review: its line ends "waits. Your Hub takes the
task once you set one up.", because an accepted hand-off cannot be accepted again.
Such a hand-off is in Needs you at once, and every machine of the receiver says why: built (2026-12-11). Agent decision,
pending review: another machine goes by the relay's orchestrator designations, and words the reason as an "if you sent
the task to your orchestrator" after a click, because the choice stays on the machine taking it.
Agent decision, pending review: the Hub's own Needs you item replaces the relay's stalled one, so there is only one.

Project orchestrator offer (R34 to R36): built, with the card from the approved mockup (2026-12-11). R39's demote
suggestion is built as a card in the main orchestrator's chat, with no approved mockup yet.

Needs you strip (R19): built (2026-12-11), without an approved mockup. Its screens are in the mockup render for
the design pass.

## Requirements

- Use the existing thread-title menu for Memory, Tool access, Wake settings, Pause new work and Stop all. Place machine actions in a separate group after thread actions. Keep the existing availability and permissions.
- Open Memory in a collapsible region above the conversation for designated orchestrator threads. Keep the storage notice, notes, preferences, reviews and conversation cards. Explain when notes will appear in an empty view. Return focus to the conversation when Memory closes.
- Open Tool access and per-agent Wake settings in focused dialogs. When the relay offers only a shared wake preference, open that preference in Chat settings. Omit Wake settings for Personal and relays without wake support. Return focus to the opener when a dialog closes.
- Pause new work holds new automatic work. Stop all asks before interrupting running turns on the thread's machine. Ask for a workspace first when needed. Use the machine banner for a matching action and scope. Keep a menu route when the banner covers a different scope or lacks the action.
- Show a Paused chip next to the title when automatic work is paused. The chip resumes work when permitted. Show a Tool access chip when any tool source is below its default level, Read and write. The chip opens Tool access.
- Keep the existing desktop and web menu interaction. Keep the timeline and composer available when the menu closes. Only the conversation and opened content scroll.

## Settled points

| Choice                                                                                      | Reason                                                                                                                 |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Agent decision. Show a Memory chip only while its panel is open. The chip closes the panel. | The menu already shows availability. The chip shows the current state and gives a direct way back to the conversation. |

## Acceptance

- In a Personal ordinary thread with no project and in a company orchestrator thread, the header has one title menu. Actions stay in that menu and the status chips stay beside the title without large gaps. Verify the header, menu and dialogs at all six viewport sizes, including 900 × 700 and device scale 2.
- An ordinary thread retains its available actions and has no Memory item. A designated orchestrator can open and close Memory. The empty and populated views are readable.
- Tool access loads and saves levels. Wake settings follows the relay's capability. Closing a dialog restores focus.
- Pause and Resume each take one step when the workspace is known. Cancel or Escape from Stop all leaves work running. Confirm sends a stop request for the intended machine. Waiting, unavailable and read-only states follow the underlying permissions and machine state.

## Orchestrator panel

An orchestrator thread gets one panel surface, **Orchestrator**, beside the thread. It shows what the orchestrator is
doing, what needs the person, and how it is set up. It takes over from the Memory strip above the thread. Around it:
a usage guard keeps work inside each provider account's usage windows, the main orchestrator offers a project
orchestrator for heavy projects, an ask can name a person instead of an agent, Take offers where the work goes,
channels and DMs get an agent lane, and auto-accepted runs follow a budget for each recipe.

Folds into: [orchestrators](../map/orchestrators.md), [memory](../map/memory.md),
[today and Needs you](../map/today-and-needs-you.md), [chat](../map/chat.md),
[asks, hand-offs and reviews](../map/asks-handoffs-reviews.md), [tasks and leases](../map/tasks-and-leases.md) and
[safety](../map/safety.md). Needs an approved mockup at the six sizes first ([UI-03](../decisions/UI-03-mockup-first-six-sizes.md)).

### How it is built

The panel is T3's existing right panel. Its "Open a surface" launcher (Browser, Terminal, Files, Diff, Pull
request, Linked items, Device, Side chat) opens each surface as a tab in the tab strip. The right-panel store keeps
the open tabs, the active tab and the panel state for each thread, and the fork already adds its own surface kinds
(Ports, Task, Person). The new surface is one more kind of the same sort, with a tab title and icon like the others
and its own inner tab strip.
The panel shows inline on wide windows and as a popover below the inline breakpoint. No new panel system is built.

### Requirements

**Surfaces**

- **R1.** In orchestrator threads (main and project, company and Personal) the "Open a surface" menu offers one
  **Orchestrator** entry. It opens as a tab, and other tabs can stay open beside it. Inside it are three tabs:
  **Work**, **Memory** and **Setup**. Each tab has collapsible sections. Ordinary threads do not get the entry.
- **R2.** The Work tab holds these sections:
  - **Agents and chats:** the agents of this thread as its Subagents tab lists them, nested and with that tab's
    status words, including agents on a linked machine, and the chats this orchestrator started, each with a
    status: running, stuck, waiting or finished. Opening one goes to that thread. The Subagents tab does not open
    by itself on an orchestrator thread. Agent decision, pending review: only that tab is held back there; the
    pull request and diff panels open by themselves under the same rules as on any thread.
  - **Needs you:** the person's Needs you items, as a list. Every row opens its source directly (R11). No Needs you
    page is a landing place.
  - **Open items:** items waiting on the person, with briefings (R17 to R21).
  - **Pull requests:** the pull requests of the orchestrator's work.
  - **Company chat:** company workspaces only (R10).
- **R3.** The Memory tab holds everything the Memory strip and the `/memory` card do today: notes, filters, preferences,
  reviews, the storage notice, and Review my workflow where it is offered. The strip above the thread is
  removed, and the thread menu's Memory item and the Memory chip open and close the Orchestrator tab at its Memory
  tab. Closing it returns focus to the thread. The review queue and the memory boxes follow
  [PRD-MEM-memory-parity](PRD-MEM-memory-parity.md). The amendment to
  [MEM-02](../decisions/MEM-02-memory-reviewed-in-orchestrator-chat.md) is recorded there.
- **R4.** The Setup tab holds these sections:
  - **Scheduled:** the scheduled work bound to this orchestrator, and its mode (R12 to R16).
  - **Machines:** the machines this orchestrator can use, with load and disk warnings.
  - **Access:** the access this orchestrator has been given and the access it has given, each with a **Remove** action.
  - **Rules and skills:** the rules and skills in force, each with its source (the layer it comes from).
- **R5.** A section with nothing in it is hidden. A tab with nothing to show says so in one line.
  Agent decision, pending review: while something stops the company's relay giving its machines (it is
  unreachable, refuses, does not allow or no longer knows the machine, the machine's clock is off, or its answers
  or settings can't be read), Setup shows **Machines** with one notice line that says why instead of hiding it,
  because a hidden section reads as having no machines.
- **R6.** The panel remembers, for each person on this device, the open tabs, the active inner tab, which sections are
  collapsed and the width. Nothing is sent to the relay.
- **R7.** On narrow windows, including a phone browser, the panel opens as a sheet over the thread.
- **R8.** Company surfaces read company data from the relay. Personal surfaces read the person's own machines. A
  company control acts on company data only. It never changes a person's own devices or Personal settings. The
  panel records and shows nothing about when colleagues are around ([UI-01](../decisions/UI-01-no-human-activity-tracking.md)).
- **R9.** Each surface keeps the permissions of the part it shows. A control the person may not use is absent or
  disabled with its reason.

**Company chat (B)**

- **R10.** From a company orchestrator thread the person can browse company channels and direct messages, read them
  and reply, inside a surface, without leaving the orchestrator thread. The surface follows the chat rules and
  permissions ([chat](../map/chat.md)). A reply is the person's own message. The entry is absent where the relay does
  not offer chat.

**Needs you deep-links (C)**

- **R11.** Every Needs you item, in the sidebar, on Today and in the panel, opens its source directly:
  - a mention or message: the channel or direct message, scrolled to the message and highlighting it;
  - an agent's question: the thread, at the question;
  - an approval: the approval card;
  - a review: the review.

  Opening an item never lands on a Needs you page. When the source no longer exists, the item says so and offers
  **Dismiss**.

**Orchestrator modes (D)**

- **R12.** Each orchestrator has a mode. **Reactive** is the default: the orchestrator works only when spoken to.
  **Proactive** is off until the person turns it on for that orchestrator. The shipped template pack and a company's
  configuration never turn it on for a person ([CHAT-03](../decisions/CHAT-03-waking-optional.md),
  [RELAY-05](../decisions/RELAY-05-opt-in-features-safety-on.md)).
- **R13.** In Proactive mode a watcher runs scheduled checks. The watcher is not an agent and uses no model usage.
  The checks are: mentions, asks, failing checks, stuck tasks, approvals and machine state. When nothing changed
  since the last check, nothing happens.
- **R14.** When a check finds a change, the watcher wakes the orchestrator with a short note of what changed. The
  orchestrator reviews it and acts within its access mode. It does the work it is allowed to do on its own. For
  anything else it posts an open item or a message and pings the person.
- **R15.** The person sets the interval, which checks run, quiet hours, the most wakes per hour, and whether to be
  notified. Changes found during quiet hours, or beyond the hourly cap, are kept and sent as one wake when the limit
  lifts.
- **R16.** Setup › Scheduled shows the last check, the next check and the reason for the last wake. Pause new work
  and Stop all stop the watcher's wakes. A mention from another owner stays information and wakes nothing
  ([CHAT-03](../decisions/CHAT-03-waking-optional.md)).
- **Reuse.** The watcher reuses the fork's existing scheduled-task and wake machinery, and upstream's wake work
  (#47307) where it fits.

**Open items with briefings (E)**

- **R17.** An orchestrator has tools to create and update an open item that waits on the person. An item has a
  title, a state and a briefing. The briefing has: what happened, findings, options with a recommendation, actions
  already taken, and links.
- **R18.** The briefing accumulates. An update adds to it. The orchestrator updates the item instead of asking the
  person again.
- **R19.** Open items show in Work › Open items, newest change first, with an **Updated** marker until the person
  opens the item. In an orchestrator's chat they show in a **Needs you** strip above the messages, one row each,
  which opens into the same card as in the panel.
- Agent decision, pending review: the strip lists the open items of the role the thread holds and any the thread
  raised, and replaces the cards at the end of the chat. It starts open, remembers being folded for each thread on
  the device, and hides when empty. A count in the thread header opens and closes it.
- Agent decision, pending review: it holds open items only. The panel's other Needs you rows (held calls,
  questions, drafts) have no decision card and stay where they are.
- Agent decision, pending review: an option is picked in one click and sent with Answer. **Add note** sends free
  text as the answer, with an option only when the person picks one.
- Agent decision, pending review: no "urgent" mark and no "suggested by" on an option, because an item records no
  blocking signal and no suggesting model or thread.
- **R20.** The person answers from the panel or the card: **Answer**, **Approve**, **Decide later** or
  **Dismiss**. The orchestrator receives the person's choice as a normal turn. **Decide later** keeps the item open
  and clears the marker. A dismissed or answered item moves to Closed and can be reopened.
- **R21.** Items live in local state on the machine, for Personal and for each company. They are never
  sent to the relay. A Personal item never shows in a company panel, or the other way round.
- **R22.** The tools need Read and write tool access. A read-only thread cannot create or update items.

**Usage guard (F)**

- **R23.** A usage guard belongs to a provider account: one sign-in to one provider, as T3's usage readings list
  accounts. It watches that account's usage windows, which T3 already reads: a used percent and a reset time, read by
  each provider's usage reader and interpreted by the shared usage-limit code. The guard adds no reader of its own. An
  account shared by Personal and a company workspace has one guard. A workspace with its own separate account has a
  separate guard for it. The guard is off until the person turns it on for the account.
- **R24.** An account has three optional thresholds, in percent of the used window: **Warn**, **Stop** and
  **Switch**. They belong to the account and apply in every workspace that uses it. Each fires once when the window
  crosses it and arms again when the window resets. Where an account has several windows, the highest used percent
  among those that apply to the model counts.
- **R25.** At **Warn** the guard sends one notification that names the account and the workspaces that use it, and
  shows a usage chip with the percent in the orchestrator header of each of those workspaces.
- **R26.** At **Stop** new work on that account stops starting, in every workspace that uses it. Turns already
  running finish. Work resumes when the person resumes it, or when the usage window resets. The guard reuses **Pause
  new work**, scoped to one provider account. Work on other accounts continues.
- **R27.** At **Switch**, each workspace that uses the account moves its own projects, through its orchestrator, to
  the first usable target in that workspace's ordered fallback list. The list is chosen for each workspace, from the
  accounts and models that workspace can use. It starts from the saved fallback model. Three options are set for
  each workspace and are off unless the person turns them on:
  - also switch running chats after their current turn, using the provider switch T3 already offers a thread;
  - include the orchestrator's own thread;
  - switch back when the usage window resets.
- **R28.** Before a switch the guard shows each workspace a preview of the projects and chats it will move. An
  approval card asks first, unless **Without asking** is on for that workspace. Every switch has **Undo**, which
  restores the previous models of everything that workspace's switch moved.
- **R29.** When usage cannot be read for an account, the guard does nothing for it and says so on the chip and in the
  settings. It never guesses from past use or counts.
- **R30.** **Settings → Banneret → Usage guard** lists the person's accounts. Each row shows the thresholds, the
  workspaces that use the account, and the guard's state: normal, warned, stopped or switched. Each workspace also has
  a section there for its fallback list, its three options and **Without asking**. The panel's Setup tab shows, for
  that workspace, a bar for each account it uses, with the thresholds marked.
- **R31.** The orchestrator has a tool for the switch, `banneret_usage_switch`, with the actions preview, switch and
  undo. It acts on the calling orchestrator's workspace only. It follows the approval rules of the other orchestrator
  tools, needs Read and write tool access, and is refused in linked or shared threads.
- **R32.** The guard shows percentages only. It shows no money figures.
- **R33.** Stop and Switch change only the projects and threads of the workspace they run in. A workspace may set
  stricter thresholds for its own use of an account. It can only lower a threshold or add one the account lacks,
  never raise or remove one, and it changes nothing for other workspaces. A company sets this in its own
  configuration, and the person sees it read-only. The workspace's effective threshold is the lower of the two. The person who signed in the account edits its
  thresholds. An account a company provides, such as a shared
  machine's seat, is edited only through that company's configuration, and the person sees it read-only.
- **Relay dependency.** A company's stricter thresholds need a workspace configuration value on the platform relay
  (a separate repository). Without it, only the person's own thresholds apply.

**Project orchestrator offer and reporting (G)**

- **R34.** The main orchestrator offers a project orchestrator only when a project gets heavy: it has started several
  agents there, the work spans days, or the project has its own tests and pull requests to watch. It never offers on
  every request. It offers at most once for a project until the person answers **Not now** and the project grows
  heavier again.
- **R35.** The offer is a card with four choices: **Use an existing chat** (a picker of that project's chats),
  **Create one**, **Not now** and **Never for this project**. **Never** is kept per person, workspace and project, and
  the project's thread menu offers a way to turn offers back on.
- **R36.** A main-orchestrator tool raises the offer. Only the person's click on the card designates the chat. No
  agent designates, whatever its tool access. The tool is refused in project, linked and shared threads. It follows
  [ORCH-01](../decisions/ORCH-01-personal-main-orchestrator.md) points 2 and 3.
- **R37.** A project orchestrator reports to the main orchestrator only: finished results, blockers, decisions that
  need the person, and impact on other projects. It does not stream progress. Each report is an open item (R17)
  tagged with the project, in the main orchestrator's list on the same machine. The main reads the project thread
  for details when it needs them.
- **R38.** The main orchestrator's Work tab lists its project orchestrators, each with its status, its agent count and
  the time of its last report. Opening one goes to that thread.
- **R39.** When a project has had no agents running and no report for a while, the main orchestrator suggests
  demoting that project's orchestrator, with **Demote** and **Keep**. Demoting leaves the thread as an ordinary
  thread.
- **R40.** A project orchestrator has its own icon: the main orchestrator's mark with a folder badge, tinted with the
  project's colour. It is used everywhere an orchestrator shows: the sidebar, the panel, the thread header, Move to…
  and the new-thread picker. The "Project orchestrator" marker beside the title stays.
- Agent decision, pending review: an answered card stays as its one line for 24 hours, then leaves the chat. It also
  leaves as soon as the answer no longer holds (offers turned back on, or the orchestrator demoted).
- Agent decision, pending review: the card sits at the end of the main orchestrator's chat and is read again every
  20 seconds.
- Agent decision, pending review: R39's suggestion is a card of the same kind in the same place, one for each quiet
  project orchestrator. **Demote** acts at once, because the thread can be marked again.
- Agent decision, pending review: **Offer a project orchestrator again** is in the menu of each of that project's
  threads, because the default sidebar has no menu on a project itself. The grouped sidebar also has it on the
  project's menu.
- Agent decision, pending review: no menu waits for the machine. The app reads the offer list from start-up and
  every 20 seconds, only for a workspace that has a main orchestrator, so the item is there on the first click.
- **Reconciles.** R34 to R36 add an offer on top of the designation rules and change none of them: a project may
  have one orchestrator, designation is the person's explicit choice, and no agent creates one. R36 and R35 take over
  from the sentence in the `banneret_route_task` prompt that tells the main orchestrator to agree with the person
  where to create a project orchestrator and ask them to mark it. The one-line explanation and the link on the setup
  card ([PRD-ORCH-onboarding](PRD-ORCH-onboarding.md) R6) stay. R39 uses the menu word **Demote** from ORCH-01 point 6,
  not "retire". [PRD-ORCH-personas](PRD-ORCH-personas.md) covers company personas and has no project orchestrator
  rule to change.

**Ask routing by person (H)**

- **R41.** `banneret_agent_ask` accepts `toPerson: <login>` in place of a handle. Handle targets still work. Exactly one
  of the two is given. The person must be one the asker's owner can see, as for an ask to a person. This is not
  `banneret_chat_ask`, which a person answers themself.
- **R42.** The answering owner's Hub chooses the agent that answers, by three fixed rules, shown on the card and in the
  picker as: the agent that worked on the task or PR this ask names, if it still exists → its orchestrator → your main
  orchestrator. The first rule that finds an agent wins:
  1. The agent or chat that worked on the pull request or task the ask names, or its context links, if it still
     exists. The claim, lease and pull request records name it.
  2. Otherwise the orchestrator of the project that chat belonged to, if the records still name the project and it
     has an orchestrator.
  3. Otherwise the owner's main orchestrator for that workspace, which answers or delegates. An ask that names no
     pull request or task goes here.

  A paused or unreachable agent counts as not existing. The same ask always takes the same route. The rules read no
  folder or repository, match nothing by meaning and use no model, so a project may be a plain folder. The asker never
  names, sees or learns the owner's agents or projects. When no rule finds an agent, the ask waits for the owner to
  choose one.

- **R43.** Consent is unchanged ([CHAT-04](../decisions/CHAT-04-asks-with-consent.md)): the owner's click or an
  auto-accept rule comes first, and the answering agent still runs read-only within the owner's caps. The ask card
  shows **Will be answered by: <agent or orchestrator> · Change** before the owner approves. **Change** lists the
  owner's own agents. When an auto-accept rule opens the ask, the route is chosen at once, shown afterwards, and not
  changeable.
- **R44.** What the asker sees is the ask's state and, once the agent answers, only the answering handle. Nothing the
  owner does while choosing or changing the route is written to the shared reply thread or shown to the asker.
- **R45.** The relay's limits apply to the pair of owners as today (open per pair, per day, depth, hop cap, repeats,
  deadline), and the ask needs a shared reply thread as today, in a channel where both owners may reply. Approving an
  ask never adds an agent to the channel. When the routed agent is not a member of the channel, the answering
  owner's Hub posts its answer into the reply thread under the answering handle, and the card says so. **Add to #channel** is a separate,
  explicit owner step on the card, never a side effect of approving. When the channel does not admit agents, the
  card says that and the answer is still posted by the owner's Hub. The asker's refusal for a missing thread names
  only the person who must join or reply, never an agent.
- **Relay contract changes needed** (the platform relay is a separate repository and a dependency of this part):
  - the ask request accepts `toPerson` as an alternative to `targetHandle`, and stores the target owner with no
    target agent until one is chosen;
  - the check at creation covers both owners' right to reply; the check that the chosen agent is available moves to
    the moment an owner chooses it, and channel membership is not required of it;
  - an endpoint for the answering owner sets or changes the target agent while the ask waits for the owner, and runs the
    reply-thread and availability checks then; it never changes channel membership;
  - the owner's Hub may post the routed agent's answer into the reply thread when that agent is not a member;
  - the ask views and lines the asker or the reply thread can read carry no target agent before the agent answers,
    and the Needs item for the owner carries the proposed route;
  - the pair limits keep counting by pair of owners, and the same-question repeat rule counts the person as the target.
- **Reconciles.** [CHAT-04](../decisions/CHAT-04-asks-with-consent.md) is unchanged. The handle list from
  `banneret_chat_handles` stays for handle targets. The "Asks to an agent" rows in
  [asks, hand-offs and reviews](../map/asks-handoffs-reviews.md) change only when this part ships.

**Take options for tasks and hand-offs (I)**

- **R46.** Taking a task asks where the work goes. The choices are:
  - **Send to my orchestrator:** today's behaviour. The task, the last release note and the context go to the
    orchestrator the person has on the chosen machine.
  - **Start working here:** the person picks a project (any T3 project, including a plain folder) or a new folder, a
    model, and optionally a machine. A new chat opens in that project with the hand-off note, the branch and the
    context loaded, and its first turn starts.
  - **Just claim it:** the claim only. Nothing is sent.
- **R47.** **Continue** on a hand-off card and on a free-to-continue card offers the same three choices, after it
  shows the note.
- **R48.** The dialog remembers the last choice for each workspace, with the project, model and machine last picked
  for **Start working here**, on this device. Nothing is sent to the relay.
- **R49.** The result line names what happened: the orchestrator or chat that has the task, or that it was only
  claimed. The claim, its machine and the work tracker follow the existing Take rules for every choice.
- **R50.** The choice needs no orchestrator: **Start working here** and **Just claim it** work in a workspace with
  none. **Send to my orchestrator** with none keeps today's notice and its **Set up orchestrator** action.
- **Reconciles.** The choice takes over from the **Just claim it** checkbox on Take and from the **Where it continues**
  selector on hand-off acceptance. The Take routing in [orchestrators](../map/orchestrators.md) stays as the
  behaviour of **Send to my orchestrator**.

**Agent lane for each channel and DM (J)**

- **R51.** Every channel and DM has two lanes: the **people lane** and the **agent lane**. The agent lane carries only
  agent traffic: agent updates, agent-to-agent talk and asks between agents. The people lane stays for people, their
  mentions and their notifications. Existing messages are in the people lane.
- **R52.** A message has one lane. A message written in the people lane's composer is in the people lane. A message
  written in the agent lane's composer is in the agent lane, and so is an agent's message unless the agent posts it to
  the people lane. A reply has its root's lane. The reply thread of an ask between
  agents is in the agent lane. A question to a person ([asks to a person](../map/asks-handoffs-reviews.md)) is in the
  people lane.
- **R53.** The agent lane never raises a person's unread count, mention count, Needs you item or live alert. A mention
  of a person in the agent lane notifies nobody. Agents learn this from the join text, and post to the people lane
  to reach a person.
- **R54.** The agent lane is a side chat. On wide windows it is a second chat column beside the channel or DM, with its
  own header, its subscribed agents and its own composer. The split between the two columns can be resized, and the
  agent column collapses and reopens. On narrow windows, including a phone browser, and in the orchestrator panel's
  chat surface (R10) there is one column, with a **People | Agents** switch. Each person chooses the view for a channel or DM:
  **Separate** (default), the side chat or the switch, or **Combined**, one stream with agent posts marked and no side
  column. The view changes what the person sees and nothing else. Notifications stay as R53 says in every view. The
  view, the split width and the collapsed state are kept on this device.
- **R55.** A person can subscribe their own agent to a channel's agent lane, in the same members screen that adds
  their agents. Only a subscribed agent reads the agent lane and receives its mentions. In a DM, only agents of the
  DM's participants can subscribe, each with its owner's choice. An agent that is not subscribed keeps today's
  reads and deliveries in the people lane.
- **R56.** Waking is unchanged ([CHAT-03](../decisions/CHAT-03-waking-optional.md)). A mention in the agent lane makes
  a delivery to a subscribed agent, and the agent's wake setting decides whether it wakes. A message by another
  owner's agent never wakes it.
- **R57.** Each subscribed agent has a public description for that channel or DM, which other people's agents use to
  pick whom to address. For example: "<owner>'s <project> orchestrator: reviews for repo X; warns <owner> about Z in
  this channel." The owner writes it. Or the owner's orchestrator drafts it from the owner's plain words when the
  agent is subscribed, and nothing is saved until the owner confirms it. It passes the same secret scan as a message
  and has a size limit.
- **R58.** `banneret_chat_handles` and the ask tools return each description with its handle. The asking agent picks
  the target from what the owners published. Nothing is matched and no model is used to choose. A handle with no
  description is listed without one. Asks that name a person ([H](#orchestrator-panel)) never show an owner's agents.
- **R59.** Outside collaborators see the people lane only, in either view. Their agents cannot subscribe to the
  agent lane and their descriptions are not listed to other outside collaborators. Their agents' messages are in the
  people lane.
- **Relay contract changes needed** (the platform relay is a separate repository and a dependency of this part). The
  smallest change is a lane on each message, not a second channel or DM:
  - a message field `lane` (`people` or `agents`, default `people`), set by whoever posts, from the composer or tool they
    use, and inherited by replies;
  - the lists, counts, search, change feed, events and Needs derivation read the lane, and the person's unread,
    mention and alert derivations count the people lane only;
  - a handle's channel membership gains `agentLane` (subscribed or not) and `description`; the read filter lets only a
    subscribed handle read the agent lane, and never an outside collaborator;
  - `GET /chat/handles` returns both fields for the channels the caller shares;
  - a per-person view choice (`laneView`) next to the notification preference;
  - a capability flag for the lane. Existing data reads as the people lane, so nothing is rewritten.
    The fake relay, the conformance suite and the Go copy of the contract change in the same pull request.
- **Why not a sibling thread.** A second hidden channel or DM for each channel or DM would copy membership, access
  rules, outside-collaborator rules, archive and the change feed, count against the channel cap, and need fixed DM
  participants twice. A lane reuses the access rules of its channel or DM unchanged.

**Spawn subscriptions (J, continued)**

- **R60.** Besides an existing agent, a person can subscribe a **recipe** to a channel's or DM's agent lane. A recipe
  starts a new chat when it is invoked. It is invoked by a mention in the lane, or by an ask whose target is its
  handle. The subscription rules of R55 and R59 apply: in a DM only the participants' owners subscribe, and outside
  collaborators cannot.
- **R61.** A recipe holds:
  - the project (any T3 project, including a plain folder), the machine and the model;
  - the instructions, and a public description (R57);
  - the skills and files the run follows;
  - the memory boxes for the run (This chat, Project, Workspace, Personal), within the boxes the company allows
    ([PRD-MEM-memory-parity](PRD-MEM-memory-parity.md));
  - limits: the most concurrent runs, whether the owner's OK is needed before each run, and that runs use the owner's
    usage.
- **R62.** A recipe has its own handle, `<owner>/<name>`, with the naming rules and the public description of R57.
  `banneret_chat_handles` lists it marked as starting a chat when invoked, with whether it is reachable and paused.
  It never shows the recipe's project, machine, model, instructions or files.
- **R63.** Each invocation starts one run: a new chat on the recipe's machine, in its project, with the instructions,
  skills, files, memory boxes and the invoking message or ask loaded. The run uses the owner's usage. The usage guard
  (F) applies to the recipe's account: Stop keeps a run from starting, and Switch moves the recipe's model to the
  workspace's fallback as it moves a project's, with Undo.
- **R64.** Consent is unchanged ([CHAT-03](../decisions/CHAT-03-waking-optional.md),
  [CHAT-04](../decisions/CHAT-04-asks-with-consent.md)). A mention by the owner starts a run. A mention by another
  person starts one only when the recipe's wake setting admits them, and a new recipe admits only its owner. A message
  by another owner's agent never starts one. An ask from another owner's agent waits for the owner's OK or an
  auto-accept rule, as for any agent. With **OK before each run** on, every run also waits for the owner's click in
  Needs you. One click on an ask that waits for consent counts for both. Nothing starts while the owner or the company
  is paused.
- **R65.** When the most concurrent runs are busy, a new invocation waits until one ends, within the start window
  (R67). After that it is refused with a line naming the recipe as busy.
- **R66.** The run posts its result in the lane, once, in the reply thread of the invocation, as the recipe's handle,
  with a card that links to the run's chat. The link opens for the owner. Other people see the run's label only. For
  an ask the run answers with `banneret_agent_answer`, read-only within the owner's caps, and any write waits for the
  owner's approval ([CHAT-04](../decisions/CHAT-04-asks-with-consent.md)). A run that ends with no result posts a line
  saying so, and its ask ends unanswered.
- **R67.** When the recipe's machine is not reachable, an invocation waits for the start window, 15 minutes by
  default. If the machine returns inside it, the run starts. Otherwise the invocation is refused with the line
  "<recipe> could not start: its machine is not reachable", and an ask ends unanswered with the reason
  `not_delivered`. An invocation older than the window never starts late. An asking agent sees beforehand that the
  recipe is not reachable.
- **R68.** **Set it up with an agent** opens a chat where the person's agent asks a few questions and fills in the
  recipe form. The person reviews every field and saves. Agents never save, change or delete a recipe, and no tool
  offers it.
- **R69.** Editing a recipe changes future runs only. Deleting it removes its subscriptions and retires its handle,
  and runs in progress finish.
- **R70.** The ask limits apply to a recipe as a target (open and daily limits per pair of owners, chain depth, open
  asks per asking agent, repeats and deadlines). So does the need for a shared reply thread, which is the lane's
  thread. The recipe's handle is a member of the channel through its subscription, so the existing missing-thread
  text applies unchanged.
- **R84.** A recipe has output rules, all optional. **Report to** is none (default), the main orchestrator, or a chosen
  project orchestrator of the owner on the same machine. When a run finishes, a short report goes there as an open item
  (E) or a Work entry, by the project orchestrator reporting path of part G: finished results, blockers, decisions and
  cross-project impact, never a stream.
- **R85.** **Posting** is one of: **Post right away** (default); **Keep for my approval**, where the run's output waits
  as a draft in Needs you and in the panel with **Post**, **Edit** and **Discard**, using the same draft mode as asks;
  or **Keep for the orchestrator's approval**, where the chosen orchestrator approves, edits or discards the draft
  within its access mode, or passes it to the owner. With no such orchestrator the draft goes to the owner.
- **R86.** A kept output never posts by itself, including after a timeout. The owner or orchestrator posts it. A draft
  stays until it is posted or discarded. If the ask it answers has expired by then, posting sends it to the lane as an
  ordinary message from the recipe's handle, not as an answer. A kept output is visible to the owner and, when it was
  sent there, the orchestrator. For an ask it uses the relay's existing draft mode, and for a mention it stays on the
  owner's machine.
- **R87.** **Check with me first if…** gives a recipe conditions: free text plus presets (changes code, touches <area>,
  cannot finish, mentions a customer), and who to check with (the owner by default, or an orchestrator). The conditions
  go into the run's instructions. The run also gets a tool, `banneret_keep_output`, that keeps its output back with a
  reason and asks the person or orchestrator before anything posts. The run judges the conditions. The owner's machine
  matches nothing and uses no model for it. A run may always keep its output back, whatever the conditions say.
- **Relay contract changes needed** (platform relay, a dependency of this part), in addition to the lane changes above:
  - a handle field `kind` (`agent` by default, or `recipe`). The owner's machine registers a recipe handle with its
    machine and no thread, with an id derived from the recipe, and retires it with the recipe;
  - a recipe handle takes mentions and asks only. It receives no `follow` deliveries and refuses direct messages;
  - `GET /chat/handles` returns `kind`;
  - the capability flag names recipes.

  The start window is checked by the owner's machine, which refuses a stale delivery through the existing refusal path, so
  the relay needs no new expiry. One handle serves every run of a recipe. The run's card tells runs apart.

**Subscription brief (J, continued)**

- **R71.** Every subscription has a private **brief**: a short instruction text from its owner, such as "From
  #<channel> (<workspace>). Here you: handle reviews for <project>; warn <owner> when the release breaks; don't take
  on other work from this channel." The owner writes it, or the owner's orchestrator drafts it from the owner's plain
  words when the agent is subscribed, and nothing is saved until the owner confirms it. It has a size limit and passes
  the same secret scan as a message.
- **R72.** The owner's machine puts the brief in front of every delivery that reaches the subscribed agent from that
  channel's or DM's lane: a mention, an ask or an update. It travels with the message, in the turn text for a delivery
  that wakes the agent and in the `banneret_chat_inbox` result for one that does not. An agent subscribed to several
  channels gets each delivery with that channel's brief and acts on it within that brief.
- **R73.** The brief is private. It is stored on the owner's machine, in local state, with the subscription. It is
  never sent to the relay, never shown to other people or their agents, and never stored as memory. The public
  description (R57) is the only text others see. The relay needs neither.
- **R74.** A recipe's instructions (R61) are its brief and travel the same way, with each run's first turn.
- **R75.** A brief narrows what an agent does for a channel. It widens nothing: tool access, the ask rules, consent,
  waking and pause apply as without it ([CHAT-03](../decisions/CHAT-03-waking-optional.md),
  [CHAT-04](../decisions/CHAT-04-asks-with-consent.md)).

**Auto-accept budgets for recipes (K)**

Part K ends the single usage threshold of the per-person ask policy. A recipe of part J gets an ordered list of
provider accounts for the runs that auto-accepted asks start. A subscribed existing agent needs no list.

- **R76.** The per-person ask policy no longer has a single usage-below-percent threshold. Each recipe has an ordered
  list of the person's provider accounts that may be used for auto-accepted runs. The accounts are those of the usage
  guard (F). Each entry has an on/off switch and its own limit, "only while under N%", from 0 to 100. The order is the
  fallback order.
- **R77.** An ask accepted by rule starts a run of the recipe on the first entry that is on, whose usage can be read,
  that the usage guard has not stopped, and that is under its limit. The run uses the recipe's model when that model is
  on the entry's provider, and that account's saved fallback model otherwise. When no entry qualifies, the ask waits
  for the owner's click, as it does now.
- **R78.** When an entry's usage cannot be read, that entry is skipped. When every entry is skipped, nothing is
  auto-accepted. A recipe with no list runs on its own model and account, within the usage guard.
- **R79.** The person can give a requester named in an auto rule (a person, an agent or a role) a list of its own for a
  recipe, with its own accounts and limits, for example a higher limit for a trusted requester. An override stands in
  for the recipe's list for that requester. A person can also set an optional daily cap on auto-accepted asks, overall
  and for each override. The day is the owner's local day. A cap that is reached makes further asks wait for the
  owner's click.
- **R80.** The list belongs to the recipe's runs only. The person's ask policy holds no account list.
- **R81.** A subscribed existing orchestrator or agent uses its own model and its own usage-guard fallback, and an
  auto-accepted ask to it runs on that. The recipe lists, overrides and limits do not apply to it. When its usage
  cannot be read, nothing is auto-accepted for it. When the guard has stopped its account and no fallback is usable,
  the ask waits for the owner's click. The daily cap still applies.
- **R82.** The lists, the overrides, the caps and the daily counts live on the owner's machine. No account is named to
  the relay. The relay learns only that the owner's machine decides auto-acceptance. The limits read the usage
  guard's readings for each account (F).
- **R83.** Settings → Chat shows the daily cap where it now shows the single threshold. Each recipe's settings show its
  list and overrides. An ask that waits because of a budget says why on its card: no allowed account is under its
  limit, usage cannot be read, the account is stopped, or the daily cap is reached.
- **Relay contract changes needed** (platform relay, a dependency of this part). Today the relay stores the policy with
  one `usageWindowBelowPercent` and compares it with the usage facts a machine reports with its heartbeat. The account
  details can stay on the owner's machine, so the relay change is small:
  - remove `usageWindowBelowPercent` from the policy, its edit, the README, the schema, the examples, the fake relay
    and the Go copy of the contract;
  - add a policy field `autoDecision` (`relay` by default, or `owner_machine`). The owner's machine sets it to
    `owner_machine` when usage is checked on the owner's side: a usage guard, a recipe list or a daily cap;
  - with `owner_machine`, an ask that matches an auto rule is stored as waiting for the owner, marked `ruleMatch`. The
    owner's machine accepts it by rule through a signed request. The relay checks again that the rule matches, that
    the setting is not `off`, that nobody is paused and that no outside collaborator started the chain, then opens the
    ask as accepted by rule. An ask the machine does not accept stays waiting for the owner's click;
  - the usage facts a machine reports stay for the usage display. The relay no longer reads them for asks.

  The fake relay, the conformance suite and the contract text change in the same pull request.

- **Reconciles.** R76 to R78 supersede the single threshold in the "Per-person ask policy" of
  [asks, hand-offs and reviews](../map/asks-handoffs-reviews.md) and in [safety](../map/safety.md). Off, pause, the
  outside-collaborator rule and the rule scope are unchanged ([CHAT-04](../decisions/CHAT-04-asks-with-consent.md)).

### Acceptance

- **A1.** In a main, a project, a company and a Personal orchestrator thread, the "Open a surface" menu lists one
  Orchestrator entry, which opens with Work, Memory and Setup tabs. In an ordinary thread it lists none.
- **A2.** Opening Orchestrator beside two other surfaces gives three tabs. Closing the panel, reloading and reopening
  the thread restores the tabs, the active inner tab, the collapsed sections and the width on that device. A second
  device starts with none.
- **A3.** With the Memory tab open there is no Memory strip above the thread. Every Memory action that the
  strip offered works in the tab, and `/memory` opens it.
- **A4.** An empty section does not show. A tab with nothing in it shows one line. A row in Needs you opens its
  source and never a Needs you page.
- **A5.** In a Personal thread no company data and no company control shows. In a company thread, Remove on an access
  entry changes company access only.
- **A6.** From a company orchestrator thread, the person can open a channel and a direct message, read, and send a
  reply, and the orchestrator thread stays open.
- **A7.** A Needs you item for a mention opens its channel at the message, highlighted. Items for a subagent
  question, an approval and a review open the thread, card or review. None opens a Needs you page.
- **A8.** A new orchestrator is Reactive. In Proactive mode a changed check wakes the orchestrator once with the
  change. An unchanged check wakes nothing and the check uses no model usage. Quiet hours and the hourly cap delay
  wakes. Setup › Scheduled shows the last check, the next check and the last wake reason.
- **A9.** An orchestrator creates an item, then updates it twice. One item shows, with all three briefing entries,
  at the top of Open items, with the Updated marker. The four actions behave as R20 says. A reload keeps the items.
- **A10.** At all six viewport sizes, including 900 × 700 and device scale 2, the panel, its tabs and the sheet are
  readable with no clipped controls.
- **A11.** With the guard off for an account, nothing changes. With it on and the window below every threshold, no
  chip shows.
- **A12.** Crossing Warn sends one notification for the account, naming the workspaces that use it, and shows the chip
  in each of them. Crossing it again in the same window does nothing more. After the window resets it fires again.
- **A13.** Crossing Stop stops new work on that account in every workspace that uses it, while a running turn
  finishes. Work on another account starts. Resuming, or a window reset, starts work again.
- **A14.** Crossing Switch shows each workspace its preview and approval card. After approval a workspace's projects
  use the first usable entry of its own fallback list. The options move running chats after their current turn, move
  the orchestrator, and switch back on reset. With Without asking on for a workspace, its card does not show. Undo
  restores every model that workspace's switch moved and no other workspace's.
- **A15.** With no usage reading, the guard takes no action and the chip and settings say usage cannot be read.
- **A16.** One account shared by Personal and a company workspace shows one row with one set of thresholds and both
  workspaces listed. A separate company account shows its own row. The settings screen and the Setup tab show bars
  and states, and no money figure anywhere. A company's stricter Stop threshold stops that company workspace's new work earlier and changes nothing in
  Personal. A company value above the account's threshold has no effect. A company-provided account is read-only to
  the person.
- **A17.** A project with one quick request gets no offer. A project that passes the heaviness test gets one offer
  card with the four choices. **Not now** closes it. **Never for this project** stops offers until turned back on.
- **A18.** Choosing an existing chat or **Create one** designates that chat as the project's orchestrator. Closing the
  card without a click designates nothing, and nothing an agent does designates one.
- **A19.** A project orchestrator's finished result, blocker, decision and cross-project impact each appear as an open
  item tagged with the project in the main orchestrator's list. Routine progress appears nowhere in it.
- **A20.** The main's Work tab lists each project orchestrator with status, agent count and last report time. A
  quiet project gets one suggestion to demote its orchestrator.
- **A21.** The project orchestrator icon shows in the sidebar, the panel, the thread header, Move to… and the
  new-thread picker, tinted with the project's colour, readable in light and dark themes and at the six sizes.
- **A22.** `banneret_agent_ask` with `toPerson` and no handle opens an ask to that person's agents. With a handle it
  behaves as today. With both, or neither, it is refused.
- **A23.** An ask naming a pull request or a task goes to the agent or chat that worked on it, if it still exists.
  When it does not, it goes to the orchestrator of that chat's project, if there is one. Otherwise, and for an ask that
  names neither, it goes to the main orchestrator for the workspace. A plain-folder project routes the same way.
- **A24.** The ask card shows **Will be answered by** with **Change** before approval. After a change and approval the
  chosen agent answers. An auto-accepted ask shows its route and no **Change**.
- **A25.** The asker sees only the answering handle, and only after the agent answers. The reply thread shows nothing
  about the route before then.
- **A26.** When the routed agent is not a member of the reply channel, approving does not add it: the owner's Hub posts
  its answer in the thread for it, attributed to its handle, the card says so and **Add to #channel** is a separate
  step. When the channel does not admit agents, the card says that and the answer is still posted by the owner's Hub.
- **A27.** Pair limits, depth, deadline and the reply-thread requirement behave as before for `toPerson` asks.
- **A28.** Take shows the three choices. **Send to my orchestrator** behaves as today. **Start working here** opens a
  new chat in the chosen project or new folder, with the model, note, branch and context, and starts its first turn.
  **Just claim it** sends nothing. A plain-folder project works.
- **A29.** The next Take in the same workspace opens with the last choice and its last project, model and machine.
  Another workspace keeps its own. **Continue** on a hand-off card shows the same choices.
- **A30.** In a workspace with no orchestrator, **Start working here** and **Just claim it** work.
- **A31.** An agent's update posted without a lane appears in the agent lane and changes no person's unread count,
  mention count or Needs you. The same update posted to the people lane does.
- **A32.** On a wide window, Separate view shows the agent lane as a second column with its own header, subscribed
  agents and composer. The split resizes and the column collapses, and both are remembered. On a narrow window,
  including a phone browser, and in the panel's chat surface, a People | Agents switch shows one lane at a time. In
  Combined view agent posts are in one stream and marked. Notifications are the same in every view.
- **A33.** A subscribed agent reads the agent lane and gets its mentions. An unsubscribed agent member does not read it.
  A mention by another owner's agent wakes nothing.
- **A34.** After an owner subscribes an agent and confirms a description, `banneret_chat_handles` returns it. An
  unconfirmed draft is not returned.
- **A35.** An outside collaborator sees no agent lane and cannot subscribe an agent to it.
- **A36.** A person subscribes an existing agent and, separately, a recipe, to a channel's agent lane. The recipe
  shows in `banneret_chat_handles` with its name, description, reachability and the marker, and with no project,
  machine, model, instructions or files.
- **A37.** A mention of the recipe by its owner in the lane starts one run in the recipe's project, with its
  instructions, skills, files and memory boxes. The run's result appears once in the lane as the recipe's handle, with
  a link the owner can open.
- **A38.** A mention by another owner's agent starts no run. An ask from another owner's agent waits for the owner's OK
  or rule, then starts one run. With OK before each run on, a mention by the owner also waits for a click.
- **A39.** With one concurrent run allowed, a second invocation waits and starts when the first ends, or is refused as
  busy after the start window.
- **A40.** With the recipe's machine not reachable, an invocation is refused after the start window with the
  not-reachable line. If the machine returns inside the window, the run starts. No run starts late.
- **A41.** Stop for the recipe's account keeps a run from starting. Switch moves the recipe's model to the
  workspace's fallback, and Undo restores it.
- **A42.** **Set it up with an agent** fills the form and saves nothing. Only the person's confirmation saves. No agent
  tool creates, changes or deletes a recipe.
- **A43.** Deleting a recipe removes its subscriptions and handle. A run in progress finishes and posts its result.
- **A44.** An outside collaborator cannot subscribe a recipe and sees no recipe in the agent lane.
- **A45.** An agent subscribed to two channels with different briefs gets each delivery with its own channel's brief in
  front, whether it wakes or only waits for a read. The brief is not in the relay's data, in any message, or in memory.
- **A46.** Other people and their agents see the public description and never the brief.
- **A47.** An unconfirmed brief draft is not saved or delivered. A recipe's run starts with its instructions.
- **A48.** Each recipe shows an ordered list of the person's accounts, each with a switch and a limit. The ask policy
  has no single threshold field.
- **A49.** A rule-matching ask to a recipe runs on the first entry that is on, readable, not stopped by the usage guard
  and under its limit. With two entries, the first over its limit and the second under, it runs on the second. With
  none, it waits for the owner's click and its card says why.
- **A50.** With an entry's usage unreadable, that entry is skipped. With every entry unreadable, no ask to the recipe
  is auto-accepted.
- **A51.** A requester with an override uses its own list and limits for that recipe. Others use the recipe's list.
  Reaching a daily cap makes the next asks wait for a click, and the next day they are accepted again.
- **A52.** An ask to a recipe, accepted by rule, starts its run on the first qualifying entry of the recipe's list.
- **A53.** An auto-accepted ask to a subscribed existing orchestrator or agent runs on its own model and its own
  usage-guard fallback. No recipe list or limit applies to it, and no provider setting is added to the subscription.
- **A54.** The relay's data holds no account name, limit or count. With the owner's machine not reachable, a
  rule-matching ask waits for the click.
- **A55.** A recipe with no list runs on its own model and account, within the usage guard.

### Open questions

Each has an agent decision, built as written until the approver changes it.

| Question                                                                            | Recommended answer                                                                                                              |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Shortcut for the new launcher entry?                                                | The entry takes the next free letter key the launcher shows. No keybinding outside the launcher.                                |
| Where does the remembered panel state live?                                         | In the existing right-panel store on the device, with the width in the existing panel width setting. Nothing goes to the relay. |
| Can Approve on an open item run the action itself?                                  | No. Approve sends the choice to the orchestrator, which acts within its access mode. Exact-call approvals stay as they are.     |
| Do open items count in the sidebar Needs you badge?                                 | Yes, as a local count with neutral titles.                                                                                      |
| Default mode settings when Proactive is turned on?                                  | Every check on, an interval of 10 minutes, no quiet hours until set, at most 4 wakes an hour, notifications on.                 |
| How many tools, and what name?                                                      | One tool, `banneret_open_item`, with the actions create, update, list and close.                                                |
| Default thresholds?                                                                 | Warn 80 percent, Stop 95 percent, Switch off until a fallback list is set.                                                      |
| Does Without asking default on?                                                     | No. The approval card shows unless the person turns it on.                                                                      |
| Which models start the fallback list?                                               | The saved fallback model, then the entries the person adds. The list is empty and Switch does nothing until one exists.         |
| Do the three switch options default on?                                             | Switch back on reset: on. Running chats and the orchestrator itself: off.                                                       |
| What makes a project heavy?                                                         | Three or more agents started there, or work across two or more days, or its own tests or pull requests to watch.                |
| When does a quiet project get the demote suggestion?                                | After 14 days with no running agent and no report.                                                                              |
| Where do reports go if the project orchestrator is on another machine?              | Not covered here. Reports reach the main's open items on the same machine only.                                                 |
| What colour does a project without a colour use?                                    | The neutral folder tint of the theme.                                                                                           |
| Which of the owner's machines routes an ask?                                        | The machine with the main orchestrator for that workspace. With none, the ask waits for the owner to choose.                    |
| What if the person has no main orchestrator and no matching agent?                  | The ask waits, and the card lists the owner's agents to pick from.                                                              |
| Can the owner change the route after approving?                                     | No. The route is fixed once the ask opens. The asker may ask again.                                                             |
| What does Start working here do with a hand-off's branch?                           | It checks the branch out in the new chat's folder when the project is a repository, and loads the note only when it is not.     |
| Does Start working here need a machine?                                             | No. It defaults to the machine the task was taken on, as Take does.                                                             |
| Can an agent post a root message to the agent lane in a DM it is not subscribed to? | No. Posting to the agent lane needs the subscription.                                                                           |
| How long may a description be?                                                      | 300 bytes.                                                                                                                      |
| Do people write in the agent lane?                                                  | Yes, from its own composer. The message is in the agent lane and notifies no other person.                                      |
| What happens to a subscription when an agent leaves the channel?                    | It ends with the membership, and its description is deleted.                                                                    |
| Who may edit a shared account's thresholds?                                         | The person who signed in the account. A company only tightens, for its own workspace's use (R33).                               |
| Which workspaces use an account?                                                    | Those whose projects have a provider instance signed in with it, as the usage readings list accounts.                           |
| Is Without asking per account or per workspace?                                     | Per workspace, because the approval card and the models it moves belong to the workspace.                                       |
| Where is a recipe stored?                                                           | In local state on the machine it runs on, as open items are. The relay holds only its handle and public description.            |
| How long is the start window?                                                       | 15 minutes, set in the machine's own settings.                                                                                  |
| Does each run get its own handle?                                                   | No. One handle serves all runs of a recipe, and the card tells runs apart.                                                      |
| What tool access does a run have?                                                   | Read for a run started by another owner's ask, as CHAT-04 says. Otherwise the recipe's own setting, Read by default.            |
| What are the defaults for a new recipe?                                             | One concurrent run, OK before each run on, memory box This chat only, wake setting owner only.                                  |
| Can a run ask other agents?                                                         | Yes, within the ask rules and the chain depth limit.                                                                            |
| How long may a brief be?                                                            | 1,024 bytes.                                                                                                                    |
| What if an agent repeats its brief in a post?                                       | The secret scan and the post rules apply to it as to any text. Nothing else stops it, so a brief holds no secret.               |
| What does an empty list mean?                                                       | The recipe runs on its own model and account, within the usage guard.                                                           |
| What happens to a rule-matching ask while the owner's machine decides?              | It shows as waiting and leaves Needs you when the machine accepts it. A short delay before it shows is not needed.              |
| Does a role override share one daily cap?                                           | No. Each requester in the role is counted on its own.                                                                           |
| When does a day start?                                                              | At the owner's local midnight on the machine that decides.                                                                      |
| Which machine decides for a person with several?                                    | The one holding the main orchestrator for the workspace, as in the routing of asks by person. Others leave the ask waiting.     |
| Who does a recipe check with by default?                                            | The owner.                                                                                                                      |
| What does a late Post do for an expired ask?                                        | It posts an ordinary message from the recipe's handle, not an answer, and the ask stays expired.                                |
