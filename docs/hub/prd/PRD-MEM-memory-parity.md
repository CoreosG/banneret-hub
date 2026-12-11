# PRD-MEM: Memory parity with provider memory

## Status

Approved PRD · 2026-12-01. Partly built, including the approved grouped proposal card and its six-size layout tests.

The section "Memory scopes and memory models" is an approved direction, 2026-12-06. The map describes the
[memory boxes](../map/memory.md#memory-boxes), [proposal funnel](../map/memory.md#the-proposal-funnel),
[Memory page](../map/memory.md#change-memory-page-edits-and-undo-state-tables), [memory chip server side](../map/memory.md#the-memory-chips-server-side),
and [memory chip screens](../map/memory.md#the-memory-chips-screens). The screens cover the composer's memory
budget (S34), the memory models settings (S14, S16, S17, S19), and the roundup setting and card (S27).
The memory models settings name the shipped model while the list is empty and offer model APIs in **Add model**.
Chat summaries, rule reminders and note capture (R4) run on the memory models list (S15, S18). Idle learning (S36) and settable
fade times (S37) are built, with their rows in Settings → Memory. The remaining memory behavior is specified below
and tracked in the map's [known gaps](../map/memory.md#known-gaps).

S39–S41 are built ([provider files](../map/memory.md#provider-files)), with matching off by default. Their screens
are on the main orchestrator's Memory page.

- Agent decision, pending review: the screens sit on the Memory page opened from the orchestrator, not in Settings,
  because the provider-file call needs an orchestrator chat.

The provider files that matching and the reminder watcher read come from the provider profiles.

- Agent decision, pending review: no learned memory is read for Cursor, OpenCode or Antigravity, because their
  profiles do not say where it is.
- Agent decision, pending review: the Codex profile takes the files inside its memory folders, and the size of the
  summary Codex loads, from the Hub's earlier code, because the pages read name only the folders.
- Agent decision, pending review: the provider-file list now also shows `MEMORY.md` in Codex's `memories_v2/`
  folder, which reminders already read. It never holds a note back.
- Agent decision, pending review: matching, links and import still cover only Claude and Codex, the two whose
  account home folder the Hub works out.
- Agent decision, pending review: where Codex's profile says it takes the first instruction file with content, the
  list still takes the first that exists, as before.

The one card that moves notes about the person from a company workspace to Personal is built
([notes about you](../map/memory.md#notes-about-you)).

- Agent decision, pending review: the card is offered only where the orchestrator chat has Personal ticked and the
  company allows it.
- Agent decision, pending review: undoing the whole move offers the card again.
- Agent decision, pending review: Undo refuses a note whose text changed in Personal, so nothing written there goes
  to the company.
- Agent decision, pending review: the line left by an answer stays only while that chat is open; after that the
  Memory page is the way to move a note.

The main orchestrator imports the files of any project of its workspace, so it can do so while it sits under No
project ([import by link](../map/memory.md#provider-files)).

## Current behaviour

- The turn hook offers the private index to eligible Hub chats, including builders. It includes recently confirmed
  rules, respects provider scope, and reports how many eligible notes exceeded the index limit in the Memory panel.
- A path-scoped rule is sent on the first matching tool or file event in a thread. A confirmed pointer note can return
  up to 16 KiB of a project file through `banneret_memory_read`.
- Automatic capture runs on the memory models, the small model of the chat's provider when none is listed. The
  person reviews each proposal.
  Proposals from the same capture appear together and can be confirmed atomically, with five seconds to undo.
- **Use Banneret memory** gates agent delivery and automatic checks. Workflow reports count approval requests, and
  opening a legacy note store drops the approval-duration column.

## Requirements

- R1. The Hub delivers the note index to every Hub session of the person, on any provider, on the first turn,
  after a provider switch and after a compaction. It uses the existing per-turn note hook, which sends a note
  once per session [apps/server/src/banneret/memory/promptHook.ts].
- R2. The index includes `confirmed`, `trusted` and `pinned` notes. Confirmed notes are worded as standing rules
  the person confirmed. Proposed and disputed notes are never in the index as rules.
- R3. When notes do not fit in the index, the strip says how many were left out.
- R4. A small model reads a thread at task end and every ten of the person's messages and proposes notes of the
  four kinds. Each proposal waits for the person. Several from one task arrive as one card with "Confirm all".
  It keeps only the proposed sentence and its source and records nothing about when or how the person works.
- R5. A note may carry optional path globs, an optional provider list and an optional file pointer. A note with
  globs is delivered the first time a thread touches a matching path. `banneret_memory_read` returns a pointer
  note's file content, size-capped.
- R6. One machine setting, "Use Banneret memory", gates every delivery path: agent tools, the index, reminders,
  repeated-corrections checks and on-demand workflow reviews. Off means none of them run.
- R7. The workflow review stores no duration of a person's response; approval waits are counted, not timed.

## Acceptance criteria

1. A builder chat (not an orchestrator) on Codex and one on Claude each receive the index on their first turn,
   and again after a provider switch.
2. A note confirmed a minute ago appears in the next session's index as a standing rule.
3. With 300 notes, the strip shows "N notes did not fit" with the right N.
4. After a task ends in a thread where the person corrected the agent twice, one proposal card appears; nothing
   is saved until the person confirms.
5. A note with glob `apps/web/**` reaches the agent the first time it reads a file there, not before.
6. With "Use Banneret memory" off, no session receives the index, no reminder fires and no correction is queued.
7. After a workflow review over turns with approval requests, the stored report holds how many approvals there
   were and no waiting time.

## Mechanism vs default

R1–R5 are mechanisms. R7 follows the rule that the product tracks no human activity. The mechanism holds no value
for the capture model and its trigger counts; the shipped default template pack sets them, enabled out of the box
and replaceable. The index size is a safety limit (context size): on with today's values; a company may loosen it.
R6's default stays off (shipped value). Secret refusal stays a safety limit.

## Out of scope

Banneret-only mode ([PRD-MEM-banneret-only-mode](PRD-MEM-banneret-only-mode.md)); instruction files
([PRD-MEM-canonical-instructions-and-shim](PRD-MEM-canonical-instructions-and-shim.md)); persona memory.

## Open points

- Measure whether agents follow a confirmed rule delivered as a turn note as firmly as an instruction-file line.
  The cases live in `evals/banneret/memory-cases.ts`.

## Memory scopes and memory models

### Requirements

Memory boxes

- S1. Memory access is a set of boxes, not a ladder. Each thread has four boxes, each a layer of notes:
  - **This chat**: the running chat summary.
  - **Project**: notes for that one project.
  - **Workspace**: notes for everything in this workspace, across its projects. It is today's "global" store,
    renamed.
  - **Personal**: the person's own taste and rules, which follow them across all their workspaces (for example
    "plain language" or "small PRs").

  The person ticks any combination per thread. No box ticked is Off.

- S2. The screen says "Workspace" where it says "global" today, and the word "global" is retired. "Personal" is a
  new layer, not a rename. Layers are labelled **Workspace · <name>** and **Personal · all your workspaces**, so
  the Personal box is never mistaken for the Personal workspace (the Solo workspace).
- S3. Standing rules (confirmed, undisputed notes of kind `user` or `feedback`) are kept in Personal. They reach
  every thread that has Personal ticked and no other thread.
- S4. What a thread reads, which memory tools it gets and which stored skills it sees all follow the ticked
  boxes. A box that cannot apply is shown but cannot be ticked: Project in a chat with no project.
- S5. A proposal may go only to a ticked note box (Project, Workspace or Personal). The agent names one box.
  Memory refuses a proposal for any box that is not ticked, and the agent sees why. With one note box ticked,
  that box is used. A proposal for Personal says "applies in all your workspaces" on its card, so the person
  sees the reach before confirming.
- S6. A company sets the **allowed boxes** for each role, in that company's workspace, instead of a ceiling. The
  person ticks within them. A box the company does not allow shows "Not allowed by <company>". A policy that
  cannot be read allows This chat only. A company may disallow Personal in its own chats. A company never reads,
  copies or edits Personal notes.
- S7. Role defaults when nothing else is set: ordinary chat gets This chat; project orchestrator gets This chat,
  Project and Personal; main orchestrator gets This chat, Workspace and Personal.
- S8. Personal notes are never stored on a relay and never go into a relay copy or any company copy. They live
  on the person's own machines. They sync between those machines only through the person's own memory copy (the
  Git copy). A Personal note is never written into a workspace's own store.

Layering

- S9. When notes in different boxes disagree, the most specific wins by default: chat, then project, then
  workspace, then personal.
- S10. Every such conflict is flagged to the person, who settles it with the existing contradiction card. This
  holds in every thread, not only in orchestrator threads with the reminder watcher on. The person's choice
  overrides the default.

Memory in agent-made threads

- S11. `t3_thread_launch`, `delegate_task` and `create_threads` each take a memory option: the boxes for the new
  thread, chosen when it is made or delegated.
- S12. The new thread's boxes are capped at the creator's own boxes and the company's allowed boxes. A box above
  the cap is dropped, and the tool result lists the boxes the thread got. An omitted option keeps today's rule:
  the thread starts at its role's built-in boxes.
- S13. Example: a project orchestrator starts one review with no boxes (unbiased) and one with Project (biased).

Memory models

- S14. **Settings › Memory** holds an ordered list of memory models: each entry is a provider and a model,
  including a local model. The list runs top to bottom. When an entry cannot answer, the next one is used,
  across providers (for example a small Claude model, then a small Codex model, then a local model).
- S15. Memory models do the memory work: write chat summaries, run rule reminders and contradiction checks,
  triage and dedupe proposals, find stale notes and raise memory warnings. The main agent's model is not used
  for this work.
- S16. Settings shows which entry is active and when and why the list last fell back.
- S17. Privacy: chat text goes to a memory model of another provider only if the person allows it. The list has
  a **Same provider only** option. When it is on, only entries of the thread's own provider are used. When it is
  off, every entry in the list may be used, so adding a provider to the list is the person's permission for it.
- S18. The list replaces two settings. The per-orchestrator text generator for reminders and the rule that the
  chat's own provider writes its summary are removed, with no old behaviour kept. The machine memory switch still gates all
  of this work (R6).
- S19. When no entry can answer, the memory work is skipped and a memory warning says so. The main agent's model
  is never the fallback.

The notes list

- S20. The notes list groups notes by layer: This chat, Project (with the project's name), Workspace (with the
  workspace's name) and Personal. Each group shows its count.
- S21. Each row shows a layer badge with an icon, where the note came from and its trust. The source reads
  like "from chat X · date", "you said it 3×", "imported from CLAUDE.md", "proposed by <orchestrator>" or "added
  by you". The trust is one of the existing states (proposed, confirmed, trusted, pinned, disputed, stale,
  archived).
- S22. The detail view adds a source link that opens the message the note came from, where the note applies, when
  it was last used and how many times it was used. Last used and use count describe the note, not the person.
  Nothing about when or how the person works is stored.
- S23. A proposal shows its target layer with a **Change** link. Change offers only the layers ticked for the
  thread (S5) and the company allows (S6).

The proposal funnel

- S24. Subagents and ordinary chats never propose to the person. Their memory and skill proposals become
  **candidates**. A candidate goes to the orchestrator above it: the project orchestrator when the project has
  one, otherwise the main orchestrator. A candidate keeps the layer its sender had ticked (S5).
- S25. The orchestrator triages its candidates. It may discard one, merge repeats, rewrite the wording, or
  forward it. Memory models do the cheap part: finding duplicates and similar candidates, counting how many
  times the same thing came up, and flagging stale notes (S15). The orchestrator decides whether a candidate is
  worth the person's time. A project orchestrator forwards to the main orchestrator what it judges worth
  proposing.
- S26. The person has one review queue, at the main orchestrator: the main orchestrator's panel, then Memory,
  then **To review**. It covers every project orchestrator and every layer. Each item shows its origin chain
  (for example subagent, project orchestrator, main), its target layer with the **Change** link (S23), how many
  times it came up, and the orchestrator's one-line reason.
- S27. Memory never interrupts the person. Proposals are batched: the main orchestrator's panel shows a quiet
  count, and the person may turn on a roundup, daily or the next time they open the main chat. Nothing notifies
  the person about memory unless they ask for it.
- S28. A candidate the orchestrator dropped stays visible for a while in a collapsed list, **Dropped by
  orchestrator (n)**. The person can restore one into **To review**. After that time it is removed.
- S29. A correction the person typed twice (the repeated-corrections check) becomes a proposal through the same
  queue, shown with "you said it 2×" as its source. The orchestrator may merge it with a repeat but may not
  discard it.
- S30. No agent confirms, edits into place or removes a note. Only the person confirms, in **To review** or in
  the notes list. This keeps [MEM-01](../decisions/MEM-01-memory-is-an-added-layer.md) point 6.
- S31. Candidates and the queue stay on the person's machine. A relay and a company never receive them. A
  contradiction (S10) is not a candidate: it stays a card in the thread where it arises.
- S32. This changes where review happens. Review happens only at the main orchestrator: its panel, then the
  **Memory** tab, then **To review** (S26). The memory strip moves into that tab. Ordinary threads show no
  proposal cards, only a "Sent to orchestrator" line. The amended
  [MEM-02](../decisions/MEM-02-memory-reviewed-in-orchestrator-chat.md) records this, and the map follows when
  it ships.

Design basis

Learned from how Claude Code and Codex handle memory. The differences stay: the person confirms every note (S30),
and memory works across providers and machines.

- S33. **Rules in full, other notes as an index.** Standing rules are delivered in full. Every other note is sent
  as an index of titles, and the agent opens a note with a memory tool when it needs it.
- S34. **A memory budget per chat.** What memory adds to a turn (rules, index, chat summary and path-scoped
  notes) is measured against the chat's context window. At about 5% the chat warns. Past about 10% only the
  index is sent. The person may change both limits. A company may lower them and may not raise them. The chat
  shows the cost, for example "Memory: 7.8k tokens/turn (4%)". The existing index size limits (R3) stay.
- S35. **Path-scoped notes.** A note may carry path globs, for example "only when touching `migrations/**`",
  that the person sets and edits on the note. A note with globs is delivered the first time the thread touches a
  matching path (R5).
- S36. **Learning from idle chats.** After a chat has been idle for a set time, a memory model reads it and
  raises candidates (S24), which go through the funnel. This is skipped when the usage guard says the remaining
  allowance is low.
- S37. **Unused notes fade.** A note not used for N days is flagged stale, then archived. N is a setting for each
  step, with the existing values as shipped defaults. Memory models find the stale notes (S15).
- S38. **Delivered again after compaction and a provider switch** (R1), and the budget is measured again then.

Cross-provider without double loading

- S39. A note that already exists in a provider's own memory or instruction files (found by memory models
  matching against `CLAUDE.md`, Claude auto memory, `AGENTS.md` and Codex memories) is still delivered to the
  other providers and is skipped for the provider that has it. A provider's file counts only when that provider
  loads it in the session: instruction files always, learned memory only when the workspace is in Layered mode.
  In Banneret-only mode a provider's learned memory is off, so its notes are delivered to it.
- S40. Each note records where it also exists and where it is sent, for example "also in: Claude
  (`CLAUDE.md`:14)" and "sent to: Codex only". The match is checked again when those files change. The person
  can choose **Send anyway** for a provider on a note.
- S41. Importing a provider's notes links each one to its source instead of copying it. Memory only reads
  provider files and never writes them.
- S42. Banneret-only mode switches off only the providers' learned memory: Claude auto memory
  (`CLAUDE_CODE_DISABLE_AUTO_MEMORY`, `autoMemoryEnabled`) and Codex memories (`memories.use_memories`,
  `memories.generate_memories`). `CLAUDE.md`, `AGENTS.md` and rules files are instructions and always stay
  ([PRD-MEM-banneret-only-mode](PRD-MEM-banneret-only-mode.md)).

- Agent decision, pending review: provider-file matching is off until it is turned on for the machine.
- Agent decision, pending review: only what a provider loads when a session starts holds a note back, so Claude's
  topic files and Codex's `MEMORY.md` can be imported but never stop a delivery.
- Agent decision, pending review: a word-for-word match needs no model; a reworded one is judged by a memory model
  in the background, so one delivery may still carry the note.
- Agent decision, pending review: a "link" is a file on the machine and a line in it; web addresses are not fetched.
- Agent decision, pending review: a linked note keeps the words the person confirmed, and a changed source is
  offered to them, never applied by itself.
- Agent decision, pending review: rules from a home file are imported into Personal, and rules from a project file
  into Project.
- Agent decision, pending review: a file with anything the secret list matches is refused whole.
- Agent decision, pending review: the existing file-picker import still copies, because a picked file has no path
  to link to.
- Agent decision, pending review: the main orchestrator chooses the project in the import dialog, among the
  projects of its own workspace, and the rules are proposed to that project and reviewed by the main orchestrator.
- Agent decision, pending review: the main orchestrator's Memory page keeps listing those notes once confirmed.
  **To review** shows every note's source as text, theirs included; the link controls stay on the Memory page.
- Agent decision, pending review: once such a note no longer follows its file, the page says "From <project> ·
  <file> (no longer linked)" with no button, including while its project is outside the workspace; the link is
  followed again if the project returns.
- Agent decision, pending review: project orchestrators get no Memory page of their own, because S45 puts the page
  at the main orchestrator and in Settings.

Screens

- S43. The thread's memory control holds the four boxes and nothing else. The "New notes go to" picker is
  removed. The target layer is set on each proposal, shown as "Saves into Project · Change" (S23).
- S44. A **Memory page** lets the person manage notes by hand, one list per layer (S20). A **+ New note** button
  on the main orchestrator's panel and on the page makes a note from a layer, text, kind and optional paths. The
  person can edit a note, mark it pinned, delete it with **Undo**, and search the notes. A note the person makes is
  confirmed at once and shows "added by you". The company cannot stop the person making a Personal note.
- S45. The Memory page is approved. It is reached from the main orchestrator's panel and from Settings › Memory.
  It is the manual management view and not a review screen: review stays in **To review** (S26). The amended
  [MEM-02](../decisions/MEM-02-memory-reviewed-in-orchestrator-chat.md) records the page, replacing its earlier
  rejection of one.

### Acceptance criteria

8. A person ticks Project only: the thread reads project notes, not the chat summary, not workspace notes, not
   Personal notes and not standing rules. Ticking This chat and Workspace reads the chat summary and workspace
   notes. Ticking Personal delivers the standing rules. Ticking nothing delivers nothing.
9. In a thread with Project ticked and Personal not ticked, a proposal for Personal is refused with a reason, and
   one for Project is accepted as a proposal. A Personal proposal's card says "applies in all your
   workspaces" before the person confirms it.
10. A company allows only This chat and Project for ordinary chats. Personal cannot be ticked there and shows
    "Not allowed by <company>". Personal notes the person made elsewhere are not read, copied or changed by the
    company, and the person's own Personal notes still reach their chats in other workspaces.
11. A project note, a workspace note and a Personal note disagree. The thread follows the project note, and the
    person sees one contradiction card in that thread with the notes. Settling it changes the winner. With the
    project note absent, the workspace note wins over the Personal note.
12. A project orchestrator with This chat, Project and Personal starts a review thread with no boxes and
    another with Project. The first receives no notes; the second receives project notes. A request for
    Workspace is dropped, because the creator does not have it, and the tool result says so.
13. A Personal note confirmed on one machine appears on another of the person's machines only after their own
    memory copy syncs. It is absent from the relay's copy and from any company copy, and no workspace's store
    holds it.
14. With three memory models listed and the first one unavailable, the next one writes the chat summary, and
    Settings shows the second as active with the time of the fallback.
15. With Same provider only on, a Claude chat never sends its text to a Codex or local entry. With it off and
    the first entry failing, the next entry is used.
16. With every entry unavailable, no summary is written, no reminder fires, a memory warning appears and no
    request goes to the main agent's model.
17. After the change there is no per-orchestrator text generator choice and no rule that the chat's own provider
    writes the summary.
18. The notes list shows four groups with counts that match the notes. A Project group is named for its project
    and a Workspace group for its workspace.
19. A note from a repeated correction reads "you said it 3×", an imported one "imported from CLAUDE.md", and one
    the person typed "added by you". Each row has a layer badge and its trust.
20. Opening a note shows its source link, where it applies, last used and use count. Following the link opens the
    source message. The store holds no field about when or how long the person worked.
21. A pending proposal shows its target layer. **Change** lists only the layers the thread ticks and the company
    allows, and picking one moves the proposal there before it is confirmed.
22. A subagent in a project that has a project orchestrator proposes a note. The person sees no card. The
    subagent's chat shows only a "Sent to orchestrator" line. The project orchestrator's candidates keep it. With no project orchestrator, the main
    orchestrator's candidates keep it.
23. A project orchestrator forwards a candidate. It appears in **To review** at the main orchestrator with its
    origin chain, target layer, count and one-line reason. A candidate the project orchestrator discards never
    reaches **To review** and shows under **Dropped by orchestrator (n)**, collapsed.
24. Two subagents raise the same rule. The queue shows one item with a count of 2, and the origin chain names
    both.
25. With the roundup off, nothing pings the person for memory: no sound, no push notice, no unread badge on a
    thread. The main orchestrator's panel shows a quiet count. With a daily roundup on, the person sees the
    roundup once a day and when they next open the main chat, and the roundup lists only what is in **To review**.
26. A dropped candidate older than its keep time is gone from the list. A restored one appears in **To review**.
27. The person types the same correction in two separate messages. One item appears in **To review** with
    "you said it 2×". The orchestrator can merge it with a repeat but has no way to discard it.
28. An agent that calls confirm on any item is refused. Only the person's own confirm in **To review** makes a
    proposal a note.
29. With no main orchestrator designated, the thread's "Sent to orchestrator" line says none is set up and links
    to **Set up orchestrator**. No proposal card appears in the thread.
30. A chat with 40 notes receives its standing rules in full and a title index for the rest. An agent opens one
    note by its title, and the note's text arrives in that turn.
31. A chat whose memory costs 5% of its context window shows a warning, and one past 10% sends only the index.
    The chat shows "Memory: N tokens/turn (P%)" with the right figures. A company lowers the limits to 3% and 6%.
    The person cannot set them higher than that.
32. A note with the path `migrations/**` reaches the agent the first time it touches a file there, not before.
    The person can add and remove the path on the note's own screen.
33. A chat idle past the set time yields candidates from a memory model. With the usage guard reporting low
    allowance, nothing is read and nothing is raised.
34. A note unused past its stale limit is flagged stale. Past its archive limit it is archived. Changing N
    changes when this happens.
35. A rule exists in `CLAUDE.md` line 14 and as a note. A Claude session in Layered mode does not receive the
    note, and a Codex session does. The note shows "also in: Claude (`CLAUDE.md`:14)" and "sent to: Codex only".
    Editing line 14 makes the match run again. **Send anyway** for Claude delivers it to Claude.
36. The same rule exists only in Claude auto memory. In Banneret-only mode, a Claude session has auto memory
    off, and the note is delivered to it. No provider file is changed by memory.
37. Importing a provider's notes creates notes that link to their source, and the files are unchanged.
38. A chat's memory control shows four boxes and no "New notes go to" picker. A proposal reads "Saves into
    Project · Change". The Memory page lists notes by layer, searchable, headed "Workspace · <name>" and
    "Personal · all your workspaces". **+ New note** makes a confirmed note with "added by you". Deleting shows
    **Undo**, and Undo brings the note back.

### Mechanism vs default

The four boxes, the layering rule, the memory option on agent-made threads and the model list with its fallback
are mechanisms. The rule that Personal notes stay off every relay and company copy (S8) is a safety limit: it is
always on. The proposal funnel, the budget, the index with on-demand notes, the matching against provider files and the Memory page are mechanisms. The budget limits (5% and 10%), the idle time and the fade times are shipped defaults. Role defaults (S7) are shipped defaults, and so are the roundup (off) and the keep time for
dropped candidates. Allowed boxes are the company's own configuration. The
model list ships with one entry: the thread's own provider's small text model, with **Same provider only** on.
This keeps today's behaviour and sends no chat text to another provider until the person changes it. The
default is an agent decision. A person or company may change it.

### Open points with recommended answers

Each recommendation is an agent decision.

| Question                                                                                | Recommended answer                                                                                                                                                    |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does correction capture (R4) use the memory model list too?                             | Yes. It is memory work, and it keeps one place to choose models.                                                                                                      |
| Is a local model allowed when **Same provider only** is on?                             | Yes. Local models run on the person's own machine, so no text goes to another provider.                                                                               |
| Where does the conflict card show in an ordinary thread, which has no Memory strip?     | In that thread as a card, and in the main orchestrator's review. MEM-02 is amended for this.                                                                          |
| Is the model list set per machine or per workspace?                                     | Per machine. Sign-ins and local models belong to a machine.                                                                                                           |
| May a company limit which providers memory models can use?                              | Not in this change. Add it when a company asks.                                                                                                                       |
| What happens to the confirmed `user` and `feedback` notes already in a workspace store? | Nothing moves on its own. The person gets one card to promote chosen notes to Personal, because a note from a company workspace may not be theirs to carry elsewhere. |
| Where does the Personal store sit on a machine?                                         | One store per machine, outside every workspace's store, and never in a relay login's store.                                                                           |
| What does the source link do when the message is no longer on this machine?             | Show the stored source sentence and say the message is unavailable here. This is likely for a Personal note from another workspace.                                   |
| How long do dropped candidates stay visible?                                            | Seven days, then they are removed. A person or company may change the time.                                                                                           |
| What if a thread has no orchestrator above it and no main orchestrator is designated?   | The thread's "Sent to orchestrator" line says none is set up and links to **Set up orchestrator**.                                                                    |
| May the orchestrator change a candidate's target layer?                                 | Yes, to a layer it has ticked itself. The person can still **Change** it within the allowed layers.                                                                   |
| What happens to standing rules past the 10% limit, when only the index is sent?         | Their titles stay in the index, marked as rules to open before acting. The cost is small and the rule is not lost.                                                    |
| What is the budget when the model's context window size is not given?                   | Show tokens only, and keep the existing index size limits (R3).                                                                                                       |
| How long is a chat idle before a memory model learns from it?                           | Thirty minutes. A person or company may change it.                                                                                                                    |
| Is the usage guard defined here?                                                        | No. It is defined elsewhere. This section only uses its signal that allowance is low.                                                                                 |
| Does the provider-file matching follow the same-provider-only rule (S17)?               | Yes. A provider's file text goes to another provider's memory model only when the person allowed it.                                                                  |
| How long does **Undo** last after a delete?                                             | Five seconds, as for confirming a grouped proposal.                                                                                                                   |
| Where is the Memory page reached from?                                                  | The main orchestrator's panel and Settings › Memory.                                                                                                                  |
| Does a thread made without a memory option copy its creator's boxes?                    | No. It starts at its role's built-in boxes, as today. Copying would leak notes into unbiased work.                                                                    |

### Agent decisions from the build of S15, S18, S36 and S37

- Agent decision, pending review: with no entry listed (never set, or emptied), the shipped entry runs: the small text model of the provider whose chat is read.
- Agent decision, pending review: "Same provider only" is judged against the provider whose turns are read, so a summary refreshed at a switch stays with the provider before it.
- Agent decision, pending review: with "Same provider only" on, reminders leave another provider's home-folder rule files out; files in the project count as shared.
- Agent decision, pending review: a model API entry counts as remote even when its address is on this machine, so it needs "Same provider only" off.
- Agent decision, pending review: **Add model** offers the enabled model APIs set up in Settings → Providers, and says a picked one is used only while "Same provider only" is off.
- Agent decision, pending review: while the list is empty, settings name the shipped model of every provider that is on, because which one runs depends on the chat.
- Agent decision, pending review: a reminder check on running work gets 20 seconds, one at a time per chat; the check before a turn keeps 1.5 seconds.
- Agent decision, pending review: idle learning ships off, with 30 minutes as the idle time. The person turns it
  on in Settings → Memory, which writes `memory-capture.json`.
- Agent decision, pending review: the Settings rows belong to the machine and show where Hub memory is on. The idle
  time is asked for only while idle learning is on. Capture itself stays a file setting.
- Agent decision, pending review: idle learning leaves chats idle for more than a day past that time, and reads at most two chats a minute.
- Agent decision, pending review: the allowance is low when the usage guard shows the memory model's account warned, stopped or switched in any workspace.
- Agent decision, pending review: idle learning skips what the task-end or ten-message capture already read.
- Agent decision, pending review: task-end and ten-message capture read only the turns of the provider that ran the one that set them off, as idle learning does.
- Agent decision, pending review: the model choice in `memory-capture.json` is gone and a saved one is ignored; the file keeps the switches and counts.
- Agent decision, pending review: capture does not wait for the usage guard; only idle learning does.
- Agent decision, pending review: fade times are the machine's `memory-fade.json`, with their own pair for skills; a pair that archives before it is stale keeps the shipped days when it is typed into the file, and Settings → Memory refuses it.
- Agent decision, pending review: staleness is worked out from the note's last use, so no memory model is asked to find stale notes.

## Folds into

[map/memory.md](../map/memory.md), [map/memory-copies-and-knowledge.md](../map/memory-copies-and-knowledge.md)
(Personal notes stay out of relay and company copies), [map/skills-and-instructions.md](../map/skills-and-instructions.md)
(skill candidates), [map/orchestrators.md](../map/orchestrators.md) (memory
option on agent-made threads) and the glossary.
