# Memory

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Built-in memory is a private store of notes that a person keeps across every provider the Hub runs.
Layered mode adds built-in notes alongside provider memory. Banneret-only supplies session launch switches
for supported providers. Instruction files still load in both modes.
Agents propose notes. Only the person confirms, edits, pins, dismisses or removes them.
Pending proposals appear in the composer's **Review** popover. In an orchestrator thread they are also
available in the Memory panel and through `/memory`. Confirmed notes tied to the current thread can appear
in its timeline.
Three helpers sit on top of the store:

- a repeated-corrections check that turns a repeated correction into a proposed rule;
- an optional reminder watcher that quotes confirmed rules while an orchestrator works and flags contradictions;
- optional learning from idle chats ([Idle learning](#idle-learning));
- a workflow review that counts local evidence and asks the chat's model for suggestions.

Persona memory (shared, on the relay) is a separate thing: see [orchestrators](orchestrators.md).
Copies of the store and Markdown knowledge search are on [memory copies and knowledge](memory-copies-and-knowledge.md).
Skills are on [skills and instructions](skills-and-instructions.md).

## Parts

| Part                                                                     | Where                 | Source                                                                                                                                                                                                     |
| ------------------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Note store (SQLite, one file per workspace and relay login)              | app server            | [apps/server/src/banneret/memory/store.ts:40-84]                                                                                                                                                           |
| Access rules: which thread may open which store                          | app server            | [apps/server/src/banneret/memory/access.ts:87-176]                                                                                                                                                         |
| Who serves memory to a thread (built-in, plugin, relay capability owner) | app server            | [apps/server/src/banneret/memory/access.ts:65-75]                                                                                                                                                          |
| Machine switch "Use Banneret memory"                                     | app server + Settings | [apps/server/src/banneret/memory/settings.ts:6-33], [apps/web/src/banneret/MemorySettings.tsx:130-138]                                                                                                     |
| Memory scope (the Memory row) and agent access                           | app server + web      | [packages/contracts/src/banneretThreadSettings.ts], [apps/server/src/banneret/plugins/threadSettings.ts], [apps/server/src/banneret/memory/agentAccess.ts], [apps/web/src/banneret/BanneretSettings.tsx]   |
| Chat memory (per-chat summary)                                           | app server            | [apps/server/src/banneret/memory/chatMemory.ts], [apps/server/src/banneret/memory/chatSummary.ts]                                                                                                          |
| Memory models list                                                       | app server            | [apps/server/src/banneret/memory/memoryModels.ts], [apps/server/src/banneret/memory/memoryModelAccess.ts]                                                                                                  |
| Idle learning and fade times                                             | app server, web       | [apps/server/src/banneret/memory/idleLearning.ts], [apps/server/src/banneret/memory/noteFade.ts], [apps/web/src/banneret/memoryChip/MemoryLearningSettings.tsx]                                            |
| Agent tools `banneret_memory_*`                                          | app server MCP        | [apps/server/src/banneret/agents/tools.ts:437-545], [apps/server/src/banneret/agents/handlers.ts:406-437]                                                                                                  |
| Note index and path delivery                                             | app server            | [apps/server/src/banneret/memory/indexDelivery.ts], [apps/server/src/banneret/memory/watcher.ts]                                                                                                           |
| Model capture and proposal groups                                        | app server            | [apps/server/src/banneret/memory/capture.ts], [apps/server/src/banneret/memory/store.ts]                                                                                                                   |
| Repeated-corrections check                                               | app server            | [apps/server/src/banneret/memory/corrections.ts:4-54], [apps/server/src/banneret/memory/nudge.ts], [apps/server/src/banneret/memory/store.ts:117-209]                                                      |
| Reminder watcher and contradictions                                      | app server            | [apps/server/src/banneret/memory/watcher.ts:55-225], [apps/server/src/banneret/memory/reminders.ts]                                                                                                        |
| Provider rule reader (read-only)                                         | app server            | [apps/server/src/banneret/memory/providerRules.ts:6-72]                                                                                                                                                    |
| Provider files: matching and linked import                               | app server            | [apps/server/src/banneret/memory/providerFiles.ts], [apps/server/src/banneret/memory/providerMatch.ts], [apps/server/src/banneret/memory/providerLinks.ts]                                                 |
| Workflow review                                                          | app server + web      | [apps/server/src/banneret/memory/WorkflowReview.ts], [apps/server/src/banneret/memory/workflowHandlers.ts], [apps/server/src/banneret/memory/workflowModel.ts], [apps/web/src/banneret/WorkflowReview.tsx] |
| Provider switch notice                                                   | app server + web      | [apps/server/src/banneret/memory/providerSwitch.ts], [apps/server/src/banneret/memory/switchNote.ts], [apps/web/src/banneret/ProviderSwitchNotice.tsx]                                                     |
| Memory panel, cards, `/memory`                                           | web                   | [apps/web/src/banneret/MemoryStrip.tsx], [apps/web/src/banneret/memoryCommand.ts:47-84], [apps/web/src/banneret/chat/ThreadHeader.tsx]                                                                     |
| Import and export                                                        | web + app server      | [apps/web/src/banneret/MemoryTransfer.tsx], [apps/server/src/banneret/memory/files.ts:26-149]                                                                                                              |
| Memory RPCs `memory.*`                                                   | app server            | [apps/server/src/banneret/lease/LeaseService.ts:720-1000]                                                                                                                                                  |

## Behaviour

### The store

- One SQLite file per pair (workspace id, relay login), named by the SHA-256 of that pair
  [apps/server/src/banneret/memory/access.ts:23-26].
- It lives at `<stateDir>/banneret/memory/<hash>.sqlite`; the folder is created with mode 0700
  [apps/server/src/banneret/memory/access.ts:107-111, 141], [apps/server/src/banneret/Workspaces.ts:21-25].
- Notes are stored unencrypted. The panel says so: "Stored unencrypted on this machine"
  [apps/web/src/banneret/MemoryStrip.tsx:269], [docs/banneret/agents.md:504].
- Every operation runs in one `begin immediate` transaction with a 3,000 ms busy timeout. Watcher reads use a
  0 ms timeout, so a turn never waits on the lock [apps/server/src/banneret/memory/store.ts:50, 75-80],
  [apps/server/src/banneret/memory/access.ts:145-152].

Table `notes` [apps/server/src/banneret/memory/store.ts:51-53]:

| Field                                                                                                   | Meaning                                                                                                                  |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `key`                                                                                                   | Primary key. Lowercase words joined by hyphens, at most 96 characters [apps/server/src/banneret/agents/tools.ts:421-424] |
| `text`                                                                                                  | 1 to 4,096 characters [apps/server/src/banneret/memory/store.ts:416], [apps/server/src/banneret/memory/files.ts:91-100]  |
| `kind`                                                                                                  | `user`, `feedback`, `project`, `reference` or `skill` [apps/server/src/banneret/memory/store.ts:34]                      |
| `projectId`                                                                                             | Null for a workspace note; the thread's project for a project note [apps/server/src/banneret/memory/store.ts:254]        |
| `source`, `createdAt`, `confirmedAt`, `lastUsedAt`, `useCount`, `disputedAt`, `disputeReason`, `pinned` | As named                                                                                                                 |

Other tables in the same file: `review` (a version id per note, the proposal's reason, who flagged it),
`uses` (one row per note and chat), `corrections`, `pendingCorrections`, `nudges`, `imports`,
`knowledgeFolders`, an FTS5 `search` index, the reminder tables, the workflow tables and the Git copy tables
[apps/server/src/banneret/memory/store.ts:54-74], [apps/server/src/banneret/memory/reminders.ts:7-13],
[apps/server/src/banneret/memory/WorkflowReview.ts:5-9], [apps/server/src/banneret/memory/syncState.ts:4-9].

Visibility: a chat sees workspace notes plus the project notes of its own project
[apps/server/src/banneret/memory/store.ts:19]. The main orchestrator also sees correction proposals from every
project [apps/server/src/banneret/memory/store.ts:18, 299].

### Personal

A thread in the Default workspace has no workspace owner. Its store uses `[null, null]` as the workspace and login
pair. On a default install it lives under `~/.banneret/userdata/banneret/memory/` on the machine
running the thread. Its notes and review state survive a restart.
[apps/server/src/banneret/memory/access.ts], [apps/server/src/os-jank.ts].

With the machine's memory switch on, the Default workspace's main orchestrator can propose and use notes through
the memory tools. The person opens **Memory** from the thread title menu to see counts and review
notes. Eligible threads in Default receive confirmed notes through the per-turn context hook. When
Orchestrators is on in Default, the designated threads also appear in
**Manage memory and workflow reviews** in Chat settings.
[apps/server/src/banneret/agents/mcp.ts], [apps/server/src/banneret/lease/LeaseService.ts].

The Default workspace’s main orchestrator can run a workflow review and enable rule reminders. Note storage and
evidence counts are local and work without a relay or relay login. A configured text
generator judges reminders. The thread's model can suggest changes in a workflow review when the
provider is available. Copies are optional.
[apps/server/src/banneret/memory/watcher.ts], [apps/server/src/banneret/memory/workflowHandlers.ts],
[apps/server/src/banneret/memory/workflowModel.ts].

### Workspace memory mode

Default and each named workspace have a machine-local mode in `<stateDir>/banneret/memory-modes.json`.
No saved setting means Layered. A change to either mode records its UTC time. It applies the next time
the Hub opens a provider session, including after a Hub restart. Saving a mode never changes a running
session. Returning to Layered passes the provider's own settings to future sessions. Sessions opened
outside the Hub keep their provider settings.

The server accepts Banneret-only when the machine switch and the workspace's built-in memory are on,
the workspace keeps the built-in capability, automatic capture is on and a [memory model](#memory-models) can
read a supported provider's chats. A provider reporting an error does not qualify as a memory model.
Launch also checks the actual thread and provider instance, and requires the applicable secret scanner.
A launch that cannot use this mode keeps the provider settings. A saved choice is kept if availability
changes. Confirmed notes and proposals stay in the same store and still pass the existing model-output
gate, including its access and secret checks.

| Adapter                                                                               | Learned memory in Banneret-only                                                                                                                                                                      |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude                                                                                | Each new CLI query sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in the launch environment and inline settings, and `autoMemoryEnabled=false` in inline settings.                                         |
| Codex                                                                                 | Native start, fork and resume after unload use thread-level `memories.use_memories=false` and `memories.generate_memories=false`. A resume that reattaches to a loaded thread keeps its launch mode. |
| Cursor, OpenCode, Pi, Muse Code, Antigravity, Grok, Kiro, fx, ACP Registry and Replay | The adapter leaves memory settings alone because it has no supported switch for learned memory.                                                                                                      |

In Settings → Chat → Memory, the person picks a workspace on a machine and chooses its mode. The
mode picker offers only Layered while the machine's **Use Banneret memory** switch is off. Choosing
Banneret-only opens an import offer. Cancel keeps Layered, and Skip import saves Banneret-only without
reading files. The person can explicitly choose Markdown files and identify their provider.

The offer names the workspace and machine. The preview names the reviewing orchestrator and lists only
the notes an import would add, each with its provider, source file and [box](#memory-boxes): Workspace, or
Project for the orchestrator's project. It counts the rest without naming them:

- files refused whole, including any the secret scanner catches;
- duplicates: the same key, text and box, already saved or earlier in the selection;
- conflicts: the same key with other text or another box. Stored notes are never changed or shown;
- notes marked personal.

Import saves the listed proposals for review, all or none, then turns Banneret-only on. It saves nothing
if the orchestrator, its project, the store or the outcome differs from the preview; the person reviews
again. With nothing new, only Skip import turns the mode on. If saving the mode fails, or the answer to a
submission is lost, a further click turns it on without staging the notes twice. Returning to Layered
keeps the notes and restores provider settings on the next launch.

`memory.getMode` returns the workspace choice, change time and any availability reason.
`memory.setMode` and `memory.importProvider` require settings write access. Import accepts up to 16 selected
Markdown files of at most 65,536 characters each. A preview returns a hash of the destination and
outcome, and a submission must send it back. It scans again before staging and never opens a provider
file on the host. `memory.sessionMode` reports the latest matching launch for the thread's current provider
session. A known Claude or Codex session with no record is **unconfirmed**. A launch that could not apply the
stored choice reports **unavailable** with its reason. The Memory strip shows these states and tells the
person when the next session takes the new mode. The reminder watcher reads learned files only with a
matching Layered launch. Instruction files keep their normal access checks.
[apps/server/src/banneret/memory/mode.ts], [apps/server/src/banneret/memory/modeLaunch.ts],
[apps/server/src/banneret/memory/modeStore.ts], [packages/contracts/src/banneretMemory.ts].

### Note trust (worked out on every read, never stored)

Trust is computed from the stored times and counts each time a note is read
[apps/server/src/banneret/memory/store.ts]. First match wins:

| Trust       | Condition                                                                 |
| ----------- | ------------------------------------------------------------------------- |
| `disputed`  | A dispute reason is set                                                   |
| `proposed`  | Not confirmed yet                                                         |
| `pinned`    | Pinned by the person                                                      |
| `archived`  | Unused for 90 days (skills: 180 days), counted from last use or creation  |
| `stale`     | Unused for 45 days (skills: 90 days)                                      |
| `trusted`   | Used by 3 or more threads, and 30 days since the last dispute or creation |
| `confirmed` | Otherwise                                                                 |

The two ages are shipped defaults. A machine sets its own in Settings → Memory under **When unused notes fade**,
or by hand in `<stateDir>/banneret/memory-fade.json` (`staleDays`, `archiveDays`, `skillStaleDays`,
`skillArchiveDays`). It is read each time a store is opened, so a change takes effect at once. Settings refuses a
pair that would archive a note before it is stale; such a pair typed into the file keeps the shipped days
[apps/server/src/banneret/memory/noteFade.ts], [apps/server/src/banneret/memory/learningSettings.ts]. No model is
asked: the age comes from the note's last use.

A "use" counts once per chat. Only `banneret_memory_use` counts; reading and searching do not
[apps/server/src/banneret/memory/store.ts:494-513], [docs/banneret/agents.md:500].

### Review actions

Every action carries the note's current `version`. A stale version fails with "The note changed."
[apps/server/src/banneret/memory/store.ts:420-421]. A successful action writes a new version
[apps/server/src/banneret/memory/store.ts:490-492].

| Action                   | Allowed from                   | Result                             | Source                                                      |
| ------------------------ | ------------------------------ | ---------------------------------- | ----------------------------------------------------------- |
| `confirm`, `editConfirm` | `proposed`                     | Sets `confirmedAt`, clears dispute | [apps/server/src/banneret/memory/store.ts:463-472]          |
| `keep`, `editKeep`       | `disputed`                     | Clears the dispute                 | [apps/server/src/banneret/memory/store.ts:463-472]          |
| `dismiss`                | `proposed`                     | Deletes the note                   | [apps/server/src/banneret/memory/store.ts:452-455]          |
| `remove`                 | any                            | Deletes the note                   | [apps/server/src/banneret/memory/store.ts:456-458]          |
| `flag`                   | not `proposed`, not `disputed` | Sets the dispute                   | [apps/server/src/banneret/memory/store.ts:459-462, 265-279] |
| `pin`, `unpin`           | not `proposed`, not `disputed` | Sets `pinned`                      | [apps/server/src/banneret/memory/store.ts:473-480]          |
| `refresh`                | `stale`, `archived`            | Sets last use to now               | [apps/server/src/banneret/memory/store.ts:481-484]          |
| `edit`                   | not `proposed`, not `disputed` | Replaces text                      | [apps/server/src/banneret/memory/store.ts:485-489]          |

Any other combination fails with "The note has changed state." [apps/server/src/banneret/memory/store.ts:424-426].
Text is scanned for secrets first (below).

Who may review [apps/server/src/banneret/memory/store.ts:341-412], [apps/server/src/banneret/lease/LeaseService.ts:720-724, 931-944]:

- In an orchestrator thread (main or project), the person may apply every action.
- In any other chat, the person may only confirm, edit-and-confirm or dismiss a correction proposal raised in
  that chat. Anything else fails with "Unavailable proposal."
- Agents never confirm, pin or resolve. Their tools only search, read, use, propose and flag
  [apps/server/src/banneret/agents/tools.ts:492-545], [docs/banneret/agents.md:499].

### Pending proposals

Every review surface puts its pending proposals in one group, including notes from agents, provider
capture, imports and repeated corrections. A note from another thread shows **From** and the thread title.
The group shows five rows. **+N more** expands the remaining rows in place, and **Show fewer**
collapses them. **Review** opens one proposal to inspect or edit, and **×**
dismisses that row. The individual dismissal confirmation opens above the popover. Closing the popover
returns focus to the composer.

| State     | Action          | Result                                                                                                                                                                                        |
| --------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proposed  | Confirm all     | Send every proposal in the group, including collapsed rows, to `memory.confirmProposals` with its version. The server confirms them together and returns one receipt with an id and deadline. |
| Confirmed | Undo            | Submit the receipt id from the same thread. The server restores the group if the receipt is within its five-second window and none of the notes has changed or been used.                     |
| Confirmed | Deadline passes | Keep the notes confirmed and remove the Undo control.                                                                                                                                         |

### Secret refusal (safety)

The Hub checks proposals, edits, imports and Git copies against the [shared secret list](safety-limits.md#secret-scans).
Enterprise memory uses the relay's effective list. Solo memory uses the built-in list.
A match refuses the write with “Refused: this note appears to contain a token, password or private key.”
The Git copy skips a matching note and reports the refusal.

### Provider files

Claude and Codex keep instructions and learned memory in files of their own. Memory reads them and never writes
them. Which files, and how much of each a session loads, comes from the provider's
[profile](../../banneret/provider-profiles.md). Other providers get every note. One person-only call, `memory.providerFiles`, serves all of it from an
orchestrator chat [packages/contracts/src/banneretMemoryFiles.ts], [apps/server/src/banneret/memory/providerLinks.ts].

**On screen.** The Memory page opened from the main orchestrator's Memory tab [apps/web/src/banneret/MemoryFiles.tsx:64]:

- At the top, **Skip notes an agent already has**, off by default.
- **Import from a file…** beside **New note**: pick a file, preview its rules with none ticked, import the picked
  lines. With other projects in the workspace, a **Project** choice above the files lists another project's. A file the secret list matches shows nothing of it; a file that changed since the preview imports
  nothing until reloaded.
- Under a note, while the switch is on, **Also in** and **Sent to** with **Send anyway**.
- Under an imported note, the line it came from. If the file now says something else, both wordings with **Use new
  wording** or **Keep mine and unlink**; if the line is gone, **Unlink**.

**No double loading.** Off by default, turned on per machine. With it on, a note the chat's provider already has
is left out of that provider's index, path delivery and rule reminders. The watcher checks the chat provider's
files before it asks the reminder model, even when the model uses a different provider. Other providers still
receive the note unless their own files match. Search and read still find it [apps/server/src/banneret/memory/providerMatch.ts].

| File                                                                                           | Claude | Codex | Holds a note back                       |
| ---------------------------------------------------------------------------------------------- | ------ | ----- | --------------------------------------- |
| `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md` in the project; `~/.claude/CLAUDE.md`      | reads  |       | always                                  |
| `AGENTS.md` (or `AGENTS.override.md`) in the project and in `~/.codex`                         |        | reads | always                                  |
| Claude memory `MEMORY.md`, first 200 lines                                                     | reads  |       | only in a session launched Layered      |
| Codex `memories/memory_summary.md`                                                             |        | reads | only if a Layered session uses memories |
| Claude memory topic files; Codex `MEMORY.md` in `memories/` or `memories_v2/` (read on demand) | reads  | reads | never; they can be imported             |

Codex uses the first nonempty instruction file in its home folder. A blank home override falls back to
`AGENTS.md`. In a project, even a blank `AGENTS.override.md` takes precedence.

An instruction file holds a note back only with the part the provider loads: its profile's size limit for a project
or personal file, and never more than the first 64 KiB.

For a Layered Codex session, the Hub checks the project configuration on that account's app server at launch.
The memories feature must be enabled and memory use must not be disabled. If the check fails or times out,
the Hub keeps sending the note. The summary remains available to import.

A provider account with its own home folder reads that folder. The project folder and the home may be reached
through a symlink; a file or folder inside them that is one is not read. A home the Hub cannot resolve is not read,
and any failure sends the note.

| Match state of a note against one file version | How it is reached                                    | Next                                            |
| ---------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------- |
| Word for word                                  | the note, or every rule in it, is in the file        | held back at once                               |
| Unasked                                        | no word-for-word match and no model answer yet       | sent; a memory model is asked in the background |
| Same, says the model                           | the model's answer, saved with the file's digest     | held back from the next delivery                |
| Not the same                                   | the model's answer                                   | sent                                            |
| Any                                            | the file or the note changes                         | matched again                                   |
| Any                                            | the person chooses **Send anyway** for that provider | sent, until they take it back                   |

The memory model is asked only from a chat of the provider whose files they are, so **Same provider only** also
keeps a provider's file text away from other providers. Both the note and the file lines pass the secret list
first. The call returns, for each matched note, where it also is (file and line) and which providers it is sent to.

**Import by link.** The person picks one of the files found for the project, previews its rules and confirms the
lines to take. Each becomes a proposal that remembers its file and line. A project file's rules are proposed to
Project; a home file's rules to Personal.

The main orchestrator can pick any project of its own workspace, wherever it sits itself. No project, archived
projects and another workspace's projects are never offered, and a request naming one is refused. A rule taken
from another project's file is proposed to that project and waits in the main orchestrator's review. A project
orchestrator reads only its own project's files [apps/server/src/banneret/memory/providerLinks.ts].

Once confirmed, that note stays on the main orchestrator's Memory page, under Project, with the same controls as
its own notes, including edit, delete with Undo and the source line, which names the project. Only the person's screens
reach across projects: no agent outside that project is given the note. If the project leaves the workspace, the
note stays and its file is no longer read, so the page offers only **Unlink**
[apps/server/src/banneret/memory/store.ts].

| Link state | Meaning                                   | What the person can do                          |
| ---------- | ----------------------------------------- | ----------------------------------------------- |
| (preview)  | Rules shown, nothing stored               | Confirm lines, naming the file version they saw |
| Current    | The file still says the imported words    | Unlink                                          |
| Changed    | The words changed; the new ones are shown | Take the new words, or unlink                   |
| Missing    | The file is gone                          | Unlink                                          |

- Words move from a file into a note only on the person's request, and only if the file is still the version they
  saw. A changed source never edits a note by itself.
- The whole file passes the workspace's [secret list](safety-limits.md#secret-scans) before any of it is shown or
  stored. A company workspace uses the relay's list and refuses when it cannot read it.
- Only files the server itself lists can be imported; a path from a client is never opened.
- A web address is not a link: nothing is fetched.
- Delete with Undo and **Change** keep a note's link.

### Memory boxes

Each thread has four boxes, ticked in any combination in [Banneret settings](safety.md#banneret-settings); none
ticked is Off. The boxes decide what the turn hook delivers, which memory tools the agent gets, and where a
proposal may go. Every model-facing read goes through them; the person's own screens (Memory panel, review,
import, export) still see everything. The orchestrator’s Memory tab explains when a confirmed note’s box
is off for this chat. It lists only boxes the person can turn on in **Banneret settings → Memory** in the
instructions. Enabled or unknown settings and proposals alone add no hint.

| Box       | The agent reads                                                   | Stored in                                   |
| --------- | ----------------------------------------------------------------- | ------------------------------------------- |
| This chat | the chat's own summary                                            | chat memory                                 |
| Project   | the thread's project notes                                        | the workspace's store, notes with a project |
| Workspace | the workspace's notes across its projects (`projectId` null)      | the workspace's store                       |
| Personal  | the person's own notes and standing rules, across every workspace | `personal.sqlite`, one store per machine    |

The memory tools are offered when a note box (Project, Workspace or Personal) is ticked. The screen still shows
one checkbox per box in the existing Memory row and in Settings → Banneret; no new screen is built yet.

- **Personal never leaves the machine.** Its store is a file of its own, outside every workspace's hashed store
  and never keyed by a relay login. A change to it schedules only the person's own Git copy, never the relay
  copy, which reads only the workspace store. No workspace store holds a Personal note, and an import of a note
  marked personal goes to the Personal store or nowhere. A company may leave Personal out of the boxes it allows
  in its own chats, but it never reads, copies or edits Personal notes. The person's Git copy carries them in a
  `personal/` folder outside every workspace's, so they sync between the person's own machines only.
- **A turn the company relay starts never reads Personal.** A turn begun by a chat message or an answer to
  another agent's ask gets no Personal notes: not in the index, the tools, path rules or capture.
- **Standing rules** are confirmed, undisputed Personal notes of kind `user` or `feedback`. They come first in
  the index under "Your standing rules (read-only here…)" and reach only threads with Personal ticked.
  Flagging or recording a use of one from an agent is refused. Project alone brings no standing rules.
- **Stored skills** are notes, so the skill list and `banneret_skills_get` follow the boxes: built-in, company and
  repository skills always; the project's skill notes with Project; workspace skill notes with Workspace; the
  person's with Personal. The more specific box wins a name. The person's own skills screen sees them all.
- **Path rules** follow the same boxes, in the workspace store and in Personal. The reminder watcher reads the
  workspace store's layers only; its orchestrator checks are unchanged.
- **Resolution:** this thread → the person's own default → company default → built-in, all capped by the
  company's allowed boxes. Role defaults: ordinary chat = This chat; project orchestrator = This chat, Project
  and Personal; main orchestrator = This chat, Workspace and Personal. Delegated, linked and agent-made threads
  skip the two defaults. Project is not offered in a chat with no project and is dropped. An empty list is Off
  and is kept apart from no value.
- **The company allows boxes**, not a ladder: `workflow.memoryPolicy` gives each role an optional `default` and
  `allowed` list ([relay contract](../../banneret/relay-v1/README.md#memory-policy)). A box outside `allowed`
  cannot be ticked and shows "Not allowed by <company>". An unreadable policy, a rule that still sends the retired
  `ceiling`, or a workspace the Hub cannot identify keeps the thread at This chat only.
- **Precedence on conflict:** chat, then project, then workspace, then personal. Project and workspace notes
  share one store, so their keys differ. A key held in both the workspace store and Personal is delivered once,
  from the more specific box, and the thread gets one contradiction card (event `layers`). The card keeps the
  Personal note as a local reference (its key and version) and its text is read from the Personal store when the
  card is shown, only while both boxes are still ticked. Searches, reads and reminders for matching paths
  follow the same winner. A queued path reminder checks the choice again before delivery. The
  person settles it with the existing card: their choice is kept per key and overrides the default in every
  thread. The reminder watcher still flags notes it judges to disagree, in orchestrator threads with it on.
- **Proposals go only to a ticked note box.** `banneret_memory_propose` and `banneret_skills_propose` take `box`
  (`project`, `workspace` or `personal`). A box that is not ticked is refused with the reason and the ticked
  boxes; with one note box ticked, `box` may be left out. A Personal note cannot carry a project file pointer.
- **Review.** The existing review screens list Personal proposals beside the workspace's, and the person confirms
  them there. A group of proposals never mixes the two stores.
- **Correction capture** ([Model capture](#model-capture)) proposes only to a ticked note box and proposes nothing
  with none ticked: preferences to the widest ticked box, project facts to the narrowest.
- **Unreadable local settings** (`banneret-settings.json` exists but cannot be read) fail closed: This chat
  only (or fewer boxes when the company allows fewer), tool rows ask unless a company locks them, the settings
  screens show a warning, and every change is refused so the file is never overwritten.
- A value the person set on a thread survives the thread being designated or undesignated.
- **Off never changes provider launch mode** ([Workspace memory mode](#workspace-memory-mode)).
- **Agent-made threads.** `t3_thread_launch`, `delegate_task` and each entry of `create_threads` take
  `memory`: the boxes the new thread starts with. They are capped at the creator's own boxes and at what the
  company allows the new thread, stored as the thread's own setting, and the tool result carries
  `memory: { boxes, dropped }`. `[]` starts the thread with no boxes. Omitted, the thread starts at its role's
  built-in boxes. The call is on record before anything is created: a thread made during it takes its grant on its
  first read when the call made one request, and reads no memory when it made several, until the call has
  saved each by thread. A grant that cannot be saved leaves the thread with no memory and the call returns an
  error naming it [apps/server/src/banneret/memory/memoryGrant.ts].
- **No backwards compatibility.** The ladder values (Off, This chat only, + project, + global) are gone. A
  settings file that still holds one is unreadable, so it fails closed until it is rewritten.

### The proposal funnel

A chat or subagent never proposes to the person. Its memory or skill proposal becomes a **candidate** at the
orchestrator above it: the project's orchestrator when the project has one, else the main orchestrator. The chat
sees "sentTo" in the tool result and no card. With no orchestrator set up the proposal is refused with the reason
and nothing is stored. An orchestrator's own proposals, and the person's repeated corrections, go straight to the
one review queue at the main orchestrator.

| State of an item              | Where it lives                                                 | Who moves it                                    |
| ----------------------------- | -------------------------------------------------------------- | ----------------------------------------------- |
| Held candidate                | `candidates` table of the workspace store, at its orchestrator | the orchestrator: drop, merge, rewrite, forward |
| Dropped candidate             | same table, kept 7 days, shown as "Dropped by orchestrator"    | the person restores it, or it is removed        |
| Pending proposal in the queue | `notes` of its layer's store, plus a `funnel` row              | only the person confirms, edits or dismisses    |
| Repeated correction           | born in the queue, kind `correction`                           | an orchestrator may merge into it, never drop   |

- `banneret_memory_triage` is offered to orchestrators only. `list` shows the candidates they hold. `drop` needs a
  one-line reason. `merge` folds a candidate into another candidate or a queued item and adds up how many times
  it was seen and where it came from. `rewrite` changes the wording. `forward` puts it in the queue with a one-line
  reason; its layer is the sender's unless the orchestrator moves it to a box it ticked itself. There is no action
  that confirms, edits a note into place or removes one.
- The queue item carries its origin chain (chat or subagent, project orchestrator, main), its layer, how many times
  it was seen and the reason. The same rule raised twice, from two chats, is one item seen twice, found with the
  rule matcher `sameRule`. When a memory model can answer, its verdict on which existing wording says the same
  thing replaces `sameRule` for a raised candidate; with no model that can answer, `sameRule` is the only matcher.
  The repeated-corrections count (S29) always uses `sameRule`, so it stays the same on every machine. A model is
  asked only after the secret scan passed the proposal, and sees only wording the proposing chat may see: the
  workspace layer, its own project, Personal candidates for a Personal proposal, and notes for its own provider.
  A model's match with a confirmed note is a guess: the proposal still goes to the orchestrator, marked "Likely
  the same as <note>", and dropping it needs a reason like any drop, so it stays in Dropped and can be restored.
- Candidates and the queue live in stores on the person's machine. The relay copy and the Git copy read only
  confirmed notes, so neither carries a candidate or a queued proposal.
- Only a person's session confirms, edits, dismisses or restores: `memory.review`, `memory.confirmProposals` and
  `memory.restoreDropped`, `memory.dropped`, `memory.held` and `memory.chatSummary` refuse a bot session, and a chat that
  is not an orchestrator cannot review at all.
- A project note keeps the project it was raised in when another orchestrator forwards it.
- Agent decisions: an orchestrator's own proposals skip triage; an item the person's repeated correction raised
  is never held, so it cannot be dropped; forwarding keeps the sender's layer so the main orchestrator can pass
  on a project note without ticking Project. The roundup's server side is built (see
  [the memory chip's server side](#the-memory-chips-server-side)); its screen is not.

### Change, Memory page edits and Undo (state tables)

Each operation below is written so a note is in exactly one place, and so a restart finishes or undoes it. The
states and their durable records live in [apps/server/src/banneret/memory/noteMoves.ts] and
[apps/server/src/banneret/memory/retarget.ts].

**Change** moves a queued proposal to another layer (`memory.retarget`, with the note's `version`). Only a verified
person's session at the **main orchestrator** may change, add, delete, undo or restore; a project orchestrator
reads its notes and its dropped list and changes nothing, and its Dropped list shows no **Restore**.

| State                                          | Where it is                                                                            | Next                                |
| ---------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------- |
| Pending                                        | one store, one layer                                                                   | Project ↔ Workspace: one update     |
| Moving (across Personal and a workspace store) | `retargets` row (move id, destination) and a hidden copy in the source; none yet there | the target copy is written          |
| Written                                        | both stores hold it; `moved_in` holds the move id there; the source copy stays hidden  | the source copy and row are removed |
| Done                                           | the target store only                                                                  | —                                   |

A restart (`recoverMoves`, run when an orchestrator reads memory) finishes a move at "Moving" or "Written". A
stale `version` is refused with "That proposal changed since you saw it." and nothing moves.

- Change offers the layers the **sending chat** ticked, never more than the company allows, and never the layer
  it already saves into. A project move needs the project the proposal came from. The server checks the same
  rule when the move is asked for, so a layer that was not offered is refused with the reason.
- **Destination.** The record names where the move was begun for: `personal`, or the workspace store the
  person was in. A move is finished only there. Recovery reads a Personal record from any workspace and leaves
  it alone unless that workspace is its destination; it never uses whichever workspace reads first. A write for
  another destination is refused.
- **Move id.** The target is written once per move id (kept in `moved_in`), never matched by the note key. A
  repeat after a restart does nothing, so a note the person has since confirmed or deleted is not brought back.
  A different note that already holds the key there is a conflict: Change refuses, and recovery cancels the
  move so the proposal is visible at the source again.
- **Mid-move.** A key with a move in progress refuses confirm, edit, dismiss, delete and a second Change
  ("That proposal is being moved.").
- **Project files.** A proposal that names a project file or path (`note_scope` has a file or globs) is not
  offered Personal and is refused it: Personal has no project. Agent decision: paths and files are treated
  alike, because both only mean something inside a project.
- Change is person-only: a bot session is refused, like Confirm.
- Stores made before `funnel.projectId` existed gain the column, empty, when they are opened (an additive
  bootstrap step; there is no migration and no data is rewritten).

**Add a note** (`memory.addNote`, the **+ New note** button) writes the note, confirmed and "added by you", in
one transaction, or not at all. It refuses a secret. A Project note goes to the project of the thread asked
from, and the page offers Project only where there is one. A Personal note is the person's own, so the company
cannot stop it.

**Delete with Undo** (`memory.deleteNote`, `memory.undoDelete`):

| State   | Where                                                                    | Next                                      |
| ------- | ------------------------------------------------------------------------ | ----------------------------------------- |
| Live    | its store                                                                | delete                                    |
| Trashed | the whole note held 5 seconds in `trashed_notes`, hidden from every read | Undo puts it back; otherwise it is purged |
| Purged  | gone                                                                     | —                                         |
| Live    | after Undo, with its version, uses and links as before                   | —                                         |

Edit uses the existing review action `edit` with the current `version`.

### Notes about you

Confirmed notes of kind `user` or `feedback` that sit in a company workspace's store are offered once, in the
main orchestrator's chat, to move to Personal: **Some notes here are about you**. Nothing is ticked at the start
and nothing moves unless the person picks it [apps/web/src/banneret/PromoteNotes.tsx],
[apps/server/src/banneret/memory/promote.ts].

- Offered only to a verified person at the main orchestrator of a company workspace, with Personal among that
  chat's ticked and allowed boxes. A machine with no company never shows it.
- Every project's notes in the store are listed. A disputed note, or one that names a project file or path, is
  not.
- A move uses Change's durable record, so a restart finishes it. A note that changed since it was shown, or whose
  key Personal already holds, stays, and the card says which, with **Try again**.
- **Undo** moves back only what left this store, and only while the Personal note still reads as it did. Words
  written in Personal never reach the company this way. With everything back, the card is offered again.
- **Keep them here** closes the card for good. After either answer, the Memory page offers **Move to Personal**
  on each remaining note of this kind, with Undo.
- The company store keeps whether the person chose to keep the notes (`promote_kept`) and, for each that left,
  its key, project and a digest of its text, not the text (`promoted`). The card counts as answered after
  **Keep them here**, or while a note that left is still gone [apps/server/src/banneret/memory/promoteState.ts].

All of it is `memory.retarget`: Change, and the cases `toPersonal`, `keepHere` and `undo`.

### Chat memory

A short summary of one chat's working state: goal, decisions, current step, open items and files touched,
about 2 KB.

- **Where.** `<stateDir>/banneret/memory/chats.sqlite` (folder mode 0700), one row per thread. It is not in a
  notes file, so no memory copy (relay copy, Git copy, export) can read it, and it stays with the thread if
  the thread moves between workspaces.
- **When it is written.** At the end of a turn, after every third material turn. A material turn ran a tool,
  command or subagent, changed a file, or replied with more than one line; a one-line reply does not count.
  A [memory model](#memory-models) writes it; with Same provider only on (shipped), an entry of the provider that
  ran those turns, or one on this machine. It reads only that provider's own turns that could have memory both when they started and when they
  finished (not Off, not guest-shared or linked), and builds only on a summary that provider wrote or was delivered; otherwise it
  starts fresh. A refresh that finishes after a delivery to another provider is discarded. The summary is
  secret-scanned before it is stored; a match stores nothing. With no memory model able to answer, nothing is
  written and the next material turn tries again.
- **How it is delivered.** Once after a provider switch or a compaction, through the turn hook, under
  `banneret_memory_chat_<epoch>`; the text is frozen for that epoch, so the provider gets it once and Codex
  replay keeps it. If turns since the last summary changed something, the summary is refreshed first from the
  turns of the provider before the switch, which is also the provider Same provider only is judged against (at
  most 45 seconds). The switch note then says that a summary of
  the chat's working state follows. Codex restore skips the one-time switch note so it cannot point to
  memory that has since been turned off. Nothing is delivered before the first switch or compaction.
- **Who gets it.** Every value but Off. Guest-shared, linked, archived and deleted threads get none. There is
  no agent tool for it.
- **Deleted with the thread**, kept while it is archived. Deleting a thread also removes its Memory value and
  its own rows in every notes store: nudges, pending corrections, path-rule deliveries and use records.

### Agent tools

Visible to a chat only when the machine switch is on, the Hub serves memory to that thread, and a note box is
ticked ([Memory boxes](#memory-boxes)) [apps/server/src/banneret/agents/mcp.ts]. The boxes are checked again on
every call, and `banneret_memory_propose` writes only to a ticked box the agent names with `box`. A thread opened from a link, a guest share, a deleted or an
archived thread gets "Private memory is unavailable for this thread." [apps/server/src/banneret/memory/access.ts:28-32, 94-95].

| Tool                      | Kind  | Input                                                                                              | Effect                                                                                                                                                                                                                                   |
| ------------------------- | ----- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `banneret_memory_search`  | read  | `query` ≤ 256                                                                                      | FTS phrase match, 20 results [apps/server/src/banneret/memory/store.ts:514-520]                                                                                                                                                          |
| `banneret_memory_read`    | read  | `key`                                                                                              | One note                                                                                                                                                                                                                                 |
| `banneret_memory_use`     | write | `key`                                                                                              | Records the use; acknowledges an open reminder [apps/server/src/banneret/memory/store.ts:494-513]                                                                                                                                        |
| `banneret_memory_propose` | write | `key`, `text` ≤ 4,096, `source` ≤ 512, `why` ≤ 512, `kind`, optional `box`, optional `raisedAgain` | A proposal. With `raisedAgain`, the exact sentence must appear in a message the person typed in this chat, else "Quote the exact instruction sentence from your person's message." [apps/server/src/banneret/agents/handlers.ts:413-434] |
| `banneret_memory_flag`    | write | `key`, `reason` ≤ 512                                                                              | Disputes the note [apps/server/src/banneret/memory/store.ts:265-279]                                                                                                                                                                     |

Tool definitions are in [apps/server/src/banneret/agents/tools.ts]. Proposals may include project-relative `pathGlobs`,
provider driver IDs in `providers`, and a project-relative `file`. `banneret_memory_read` can include up to 16 KiB of
the pointed-to file for a confirmed note. The file must resolve within the project and pass the note secret scan.

### The note index

- Confirmed, trusted and pinned notes the thread's [boxes](#memory-boxes) allow reach the agent
  through the turn hook. The index identifies relevant
  rules as standing instructions the person confirmed. The 6,144-byte limit includes the header, and entries
  are split into parts of at most 4,000 bytes. Ordinary notes use 128-character excerpts. Confirmed,
  undisputed Personal standing rules get space before ordinary excerpts. They still appear last under
  their own heading and include the full text, in numbered parts when needed. If a whole
  rule cannot fit in the remaining budget, it counts as one omission. The agent never gets a truncated
  instruction from this index. The Memory panel reports the number of eligible notes omitted.
- Codex and Claude use their native app context delivery. Antigravity, Grok, Kiro, fx and ACP Registry agents
  use the shared ACP adapter. Cursor, OpenCode, Pi and Muse Code receive an attached index in the prompt when
  the session or index changes. Only an accepted start counts as delivery, so a held or failed start leaves
  the index and any instruction file reminder for the next ordinary message. A provider switch changes the delivery key. Codex restores the index after
  native compaction. Claude and ACP restore it on the next prompt. The other adapters reattach it on the next
  prompt after a compaction event they report. Replay is a development fixture and has no memory integration.
- A note the chat's provider already has in its own files is left out when
  [provider-file matching](#provider-files) is on.
- A note with path globs stays out of the start index. The watcher delivers it on the first completed tool or
  file event in the thread that exposes a matching project-relative path. Commands can only be matched against
  paths visible in their reported input.

### Model capture

With the machine switch on, the shipped defaults check at task end and after every ten authored user messages
(each full count once, however often that message is reported).
A [memory model](#memory-models) reads the turns of the provider that ran the one that set capture off, and no
other provider's. With no memory model able to answer, nothing is captured. A machine can override the triggers
with `banneret/memory-capture.json` in its state directory. Only proposed sentences and source message IDs are
retained as capture output. Preferences, and corrections from any chat but a project
orchestrator, are proposed as workspace notes; project facts and references, and a project orchestrator's own
corrections, as project notes. Captured proposals wait in the main orchestrator's review
(the Memory panel's pending list there), not in the chat they came from. The review shows file pointers and their path and provider
restrictions before confirmation. Secret matches in review fields stay redacted.

### Idle learning

Off by default. The person turns it on for the machine in Settings → Memory with **Learn from idle chats**, and
sets there how long a chat must be quiet (shipped 30 minutes, 5 to 10080). The switch writes `idleLearning` and
`idleMinutes` in `banneret/memory-capture.json` and keeps the file's other settings; a file that does not parse is
left alone. Both rows are read and written through `server.banneretMemoryRoundup`, and only a verified person
changes them [apps/web/src/banneret/memoryChip/MemoryLearningSettings.tsx],
[apps/server/src/banneret/memory/learningSettings.ts], [apps/server/src/banneret/memory/idleLearning.ts]. Once a
minute the Hub looks for chats that are not working,
waiting or archived and have been quiet that long, but for no more than a day beyond it, so turning it on
reads no backlog. A [memory model](#memory-models) reads the turns of the provider that ran the last one, and
what it finds goes through [the proposal funnel](#the-proposal-funnel) like a capture. At most two chats are
given to a model in one pass.

| State of a quiet chat | Event                                                           | Next                               |
| --------------------- | --------------------------------------------------------------- | ---------------------------------- |
| Quiet                 | No note box ticked, no orchestrator, or nothing new typed in it | Looked at; waits for new activity  |
| Quiet                 | The usage guard shows the model's account running low           | Nothing read; tried again later    |
| Quiet                 | A memory model answers                                          | Candidates raised; marked read     |
| Quiet                 | No memory model can answer                                      | Waits for new activity             |
| Marked read           | The person types again and the chat goes quiet                  | Only the new messages may be cited |

The mark (the id of the last message read, in `chats.sqlite`) is shared with task-end and ten-message capture,
so a chat they read is not read again. "Running low" is the usage guard showing the account warned, stopped or
switched in any workspace. A turn an agent started is never learned from. After a restart each quiet chat is
checked once more against its mark.

### Repeated corrections

Switched on per orchestrator with **Find repeated corrections in this orchestrator** (default off)
[docs/banneret/knowledge-and-corrections.md:5], [apps/server/src/banneret/memory/store.ts:107-116].
It reads only messages the person typed in the web or mobile app; scheduled, relayed, workflow and system
messages are skipped [apps/server/src/banneret/memory/corrections.ts:4-14].

A sentence qualifies when it is 6 to 400 characters, starts with always, never, stop, don't, do not, instead,
remember to, use, avoid or make sure (optionally after "please"), and passes the secret scan
[apps/server/src/banneret/memory/corrections.ts:16-38]. Two sentences are the same rule when they share the
same negation words and their word sets overlap by at least 0.78 (Jaccard)
[apps/server/src/banneret/memory/corrections.ts:39-54].

| State (per orchestrator, on disk) | Event                                                        | Next                                                                                  | Source                                                                                               |
| --------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Off                               | Enable                                                       | Counting, count 0                                                                     | [apps/server/src/banneret/memory/store.ts:111]                                                       |
| Counting                          | A typed message                                              | Up to 8 sentences queued; count + 1 (mod 10)                                          | [apps/server/src/banneret/memory/store.ts:120-137]                                                   |
| Counting                          | 10th message, or the thread settles, or a delegated run ends | Queue checked, then emptied                                                           | [apps/server/src/banneret/memory/store.ts:139-143], [apps/server/src/banneret/memory/nudge.ts:13-22] |
| Counting                          | Disable                                                      | Off; queue dropped                                                                    | [apps/server/src/banneret/memory/store.ts:112-115]                                                   |
| Checked sentence                  | First match                                                  | Quiet candidate (private evidence row)                                                | [apps/server/src/banneret/memory/store.ts:178-181]                                                   |
| Quiet candidate                   | A second separate message matches                            | Proposed note, kind `feedback`, scope project, reason "You repeated this correction." | [apps/server/src/banneret/memory/store.ts:199-207]                                                   |
| Proposed                          | Another match                                                | Its source lists every quote; version renewed                                         | [apps/server/src/banneret/memory/store.ts:194-198]                                                   |
| Any evidence                      | Older than 90 days                                           | Dropped from matching                                                                 | [apps/server/src/banneret/memory/store.ts:153-154]                                                   |

An agent can also raise a correction with `raisedAgain` from any chat whose boxes offer the tools; the
proposal goes where that value forces it [apps/server/src/banneret/agents/handlers.ts].
The proposal then shows as a card in that chat even if it is not an orchestrator
[apps/server/src/banneret/lease/LeaseService.ts:917-929, 966-969].

### Reminder watcher and contradictions

Off by default. It is turned on per orchestrator in **Memory preferences** with **Rule reminders**; a
[memory model](#memory-models) does the checking [apps/server/src/banneret/memory/reminders.ts].
It runs only in designated orchestrator threads [apps/server/src/banneret/memory/watcher.ts:68-77].

When it checks:

1. Before a turn, on the person's own message (prompt hook).
2. After a completed assistant message, command, tool call, file change or search, when a command or tool call
   starts, and on plan updates [apps/server/src/banneret/memory/watcher.ts:169-198].

How one check runs [apps/server/src/banneret/memory/watcher.ts:59-138], [apps/server/src/banneret/memory/reminders.ts:158-268]:

1. Take up to 2,000 characters of activity and scan it for secrets.
2. Pick up to 8 confirmed, trusted or pinned notes whose key, scope, words or paths appear in the activity.
   Muted keys and notes whose key or full text matches the current secret policy are skipped.
3. Except on the person's own message, also read up to 12 matching lines from the provider's instruction and memory files
   (read-only; files below).
4. Ask a memory model for `keys` and `conflicts` (at most 8 each). The prompt forbids choosing a winner. With
   Same provider only on, excerpts from another provider's own folders under the home directory (as its
   profile tells them) are left out; files in the project are sent.
5. Check again that the chat is still an orchestrator, reminders are still on, and the notes pass the current secret policy.
6. A conflict is stored as a contradiction. Other keys fire as reminders.

Limits: 1,500 ms for the check before a turn and 20 seconds for a check on running work, one at a time per
chat, failing open to "no reminder"; at most 2 reminders per run; one note repeats
within 10 minutes only on a new violation [apps/server/src/banneret/memory/reminders.ts:124-151, 222-227].
A reminder is posted into the running turn as "Rule reminder [key] … Acknowledge with banneret_memory_use or
contest with banneret_memory_flag." [apps/server/src/banneret/memory/reminders.ts:219-221],
[apps/server/src/banneret/memory/watcher.ts:199-221].

Provider files read for contradictions [apps/server/src/banneret/memory/providerRules.ts] come from the
[provider profiles](../../banneret/provider-profiles.md): every instruction file they name, in the repository and
in each provider's home folder, and the learned memory of each provider whose profile says where it is. That is
Claude's project memory `MEMORY.md` with up to 12 topic files, and Codex's `MEMORY.md` in `memories/` and
`memories_v2/`. The profiles for Cursor, OpenCode and Antigravity say nothing about a learned memory, so none of
theirs is read. The project
folder and a provider's home may be reached through a symlink; nothing inside them is followed through one. It
reads at most 64 KiB per file and lines of at most 512 characters.

| Contradiction state | Event                                                | Next                                                                                  | Source                                               |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| (none)              | Watcher returns a pair                               | Open, shown as a card                                                                 | [apps/server/src/banneret/memory/reminders.ts:64-91] |
| Open                | Either note changes version or loses confirmed trust | Hidden                                                                                | [apps/server/src/banneret/memory/store.ts:324-340]   |
| Open                | Person keeps one side                                | Resolved; the other note is flagged "Person chose the other rule in a contradiction." | [apps/server/src/banneret/memory/store.ts:393-400]   |
| Open                | Person edits the note                                | Resolved                                                                              | [apps/server/src/banneret/memory/store.ts:371-372]   |
| Open                | Person gives each side a scope                       | Resolved; each text gets the prefix "When <scope>: "                                  | [apps/server/src/banneret/memory/store.ts:373-392]   |

Only the person resolves, only in an orchestrator thread with the watcher on; otherwise "The contradiction
changed." [apps/server/src/banneret/memory/store.ts:362-369].

### Workflow review

Runs only in the person's main orchestrator thread. Elsewhere, sending "Review my workflow" goes to the agent
and a toast says where to run it [apps/web/src/banneret/memoryCommand.ts:61-73],
[apps/web/src/banneret/WorkflowReview.tsx:24-29], [apps/server/src/banneret/memory/workflowHandlers.ts:19-25].
Running it or enabling the weekly schedule needs permission to start chat turns
[apps/server/src/banneret/lease/LeaseService.ts:1036-1057].

What it counts, across the main chat and its project orchestrators that share the same store
[apps/server/src/banneret/memory/workflowHandlers.ts:41-75], [apps/server/src/banneret/memory/WorkflowReview.ts:68-97]:
retries, failed tool calls and non-zero exits, approval requests, proposed, disputed and stale notes,
repeated corrections, reminders fired, acknowledged and contested, and the most reminded rule.
Reports store the approval request count. A legacy report starts with zero counted requests until reviewed again.

The counts go to the chat's own model as a queued turn with an output schema
[apps/server/src/banneret/memory/workflowModel.ts:82-117]. The prompt names at most two note keys; it is
sent only when the main chat's boxes cover them (a workspace note needs Workspace, a project note
"This chat + Project" in that project). Otherwise the review shows "Review paused: memory scope" and nothing is sent.
The answer `WorkflowJudgment` holds `summary`
(≤ 1,200), `setup` and `rule` (≤ 512 or null), and `draft` (title ≤ 120, body ≤ 1,200, or null)
[packages/contracts/src/banneretMemory.ts:87-92]. If the provider is unavailable, the counts show with a
fallback rule about retries [apps/server/src/banneret/memory/workflowHandlers.ts:95-111].
Choosing a setup change or rule creates a proposal with source "Workflow review"; nothing is applied directly
[apps/server/src/banneret/memory/workflowHandlers.ts:106-111]. A draft can be copied, opened as an issue, or
posted to a company channel (gap below).

| Schedule state (on disk) | Event                                                                   | Next                                                                          | Source                                                                                                                   |
| ------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Off (default)            | Enable weekly                                                           | Due in 7 days                                                                 | [apps/server/src/banneret/memory/WorkflowReview.ts:42-44]                                                                |
| Due                      | Scheduler tick after the deadline, machine not paused, memory switch on | Report replaced, Needs you item pending, next due in 7 days (one transaction) | [apps/server/src/banneret/memory/WorkflowReview.ts:68-99], [apps/server/src/banneret/memory/workflowHandlers.ts:135-153] |
| Any                      | Run on demand                                                           | Report replaced; a pending item stays pending                                 | [apps/server/src/banneret/memory/WorkflowReview.ts:89]                                                                   |
| Pending                  | Mark reviewed                                                           | Not pending                                                                   | [apps/server/src/banneret/memory/WorkflowReview.ts:47-52]                                                                |
| Enabled                  | Disable                                                                 | Deadline removed                                                              | [apps/server/src/banneret/memory/WorkflowReview.ts:45]                                                                   |
| Any                      | Restart                                                                 | Deadline and pending item resume                                              | [docs/banneret/knowledge-and-corrections.md:40]                                                                          |

The scheduler tick runs at most once a minute [apps/server/src/banneret/memory/workflowHandlers.ts:141-143].
Needs you reads the pending flag through `memory.workflowNeeds` [apps/server/src/banneret/memory/workflowHandlers.ts:128-133].

### The memory chip's server side

Three calls, each one union request (the server's RPC type-depth limit), in
[packages/contracts/src/banneretMemoryChip.ts](../../../packages/contracts/src/banneretMemoryChip.ts). A read is
open to a signed-in client. Each result includes `person`, the server's verification of the session. The
same check authorizes changes to limits, models and the roundup.

- **Memory budget** (`server.banneretMemoryBudget`, S34). What memory adds to the chat's next turn: the standing
  rules, the index, the chat summary and the path-scoped notes already delivered, in tokens (one token is
  counted as four bytes), against the context window reported by the active provider session. An older
  session's window is ignored. With no current window the view shows tokens only and judges nothing. At 5% the state is `warn`; at 10% it is `indexOnly`, and then the chat
  summary and path-scoped notes are not delivered, so only the index is sent. A layer that is off is skipped,
  Personal path bytes count in a mixed read, and a cost that cannot be worked out reads as `indexOnly` with
  `measured: false`, never as under the limit. The person's limits are kept in
  `<stateDir>/banneret/memory-budget.json`; a company ceiling, when one exists, holds each limit down and never up.
  No relay sends a ceiling yet, so it is empty.
- **Memory models** (`server.banneretMemoryModels`, S14-S19). The ordered list and "Same provider only" are kept
  in `<stateDir>/banneret/memory-models.json`. Each entry reads `active` (the first that can answer), `standby`,
  `unavailable` (with the reason) or `skipped` (an entry that does not run on this machine while "Same provider
  only" is on and it is not the chat's own provider). The server resolves the chat's provider and decides what
  runs on this machine from the driver, never from the client; with the chat's provider unknown only local
  entries are used, and with none the work is skipped. What work found out (active entry, when and why
  it last moved, and a warning while no entry can answer) is kept apart from the person's list in
  `memory-models-status.json`, so work in flight never writes the list back. See [Memory models](#memory-models).
- **Roundup** (`server.banneretMemoryRoundup`, S27). Off, daily or on opening the main chat, kept in
  `<stateDir>/banneret/memory-roundup.json`. The count of what waits in To review is read quietly and never
  pushed; the items come back only while the roundup is due, only in the main orchestrator's chat, and only for
  notes whose origin chat is in this workspace. It adds to
  no badge. A daily roundup comes due once per day, after the client reports it shown. A read with no chat
  returns the mode alone, so Settings can show it. A chat read by a session other than a verified person
  returns the mode and filtered workspace count without reading proposal text.

### Memory models

The list does this memory work: [chat summaries](#chat-memory), [rule reminders](#reminder-watcher-and-contradictions),
finding repeats when candidates are raised, [model capture](#model-capture) and [idle learning](#idle-learning)
(S15, S18). The chat's own model is never used as a fallback (S19)
[apps/server/src/banneret/memory/memoryModels.ts].

- With no entry listed, the shipped entry runs: the small text model of the provider whose chat is read. It
  sends no chat text to a provider that has not seen it.
- Same provider only is judged against the provider whose turns are read.
- An entry whose provider a company's [signed machine policy](safety.md) refuses in the chat's workspace is
  skipped for that chat and shows the policy's message. The shipped entry is held to the same limit. With no
  allowed entry, the work is skipped.
- An entry is a provider instance or a model API from Settings → Providers
  [apps/server/src/banneret/memory/memoryModelAccess.ts]. A model API counts as remote.
- The [workflow review](#workflow-review) does not use the list.

### The memory chip's screens

All under [apps/web/src/banneret/memoryChip/](../../../apps/web/src/banneret/memoryChip/). Tokens and shares only,
never money. Nothing here adds to a badge, plays a sound or pushes a notice. A control is drawn only for a
verified person, as returned by the corresponding memory RPC. Other sessions read values and the server refuses
changes from them.

- **The chip** sits beside the Banneret chip in the composer when this chat uses Hub memory. It shows
  tokens per turn and the share used against the index-only limit, for example "Memory: 7.8k tokens/turn
  (4% of 10% limit)", or "Memory 4% / 10%" in the smaller resting composer. When the composer's row has no room
  for its label, it shows its icon only. It shows zero when the measured cost is
  zero, tokens alone when the provider supplies no window, and "Memory: index only" when the budget could
  not be measured. It turns amber over the warning limit and re-reads every 30 seconds while the window
  is visible and when its popover opens. The popover shows the two marked limits, what the state means,
  and the tokens for rules, note titles, chat summary and path notes when measured. The shipped 5% and 10%
  limits are read from the server. A verified person can edit both in the popover, subject to the company
  ceiling.
- **Memory models** are a card under Settings › Memory, per machine, shown when memory is on: who answers now, the
  last fallback, the ordered list with each entry's status and reason (answering now, next in line, unavailable,
  skipped), Move up, Move down and Remove, Add model, and the Same provider only switch. While the list is empty
  it names the shipped model of each provider that is on, and says which providers have none. **Add model** offers
  the providers and, apart from them, the enabled model APIs from Settings → Providers; picking a model API with
  Same provider only on says it is used only while that is off. The server identifies
  entries that run on this machine. Other sessions see the Same provider only setting as text. With no entry
  able to answer, the card shows the server's warning.
- **The roundup** setting (Off, Once a day, When I open the main chat) sits under the memory models. The roundup
  card appears in the main orchestrator's chat only, when the server says one is due: the notes waiting in To
  review. **Open To review** opens the Orchestrator's Memory tab and expands the queue. **Later** dismisses
  the card. It marks itself shown when it appears, so a daily one does not repeat that day.

### Provider switch notice

When a chat moves to another provider driver, the web app shows a line on the composer and a card under the
"Context handoff" divider: how much was carried, the private note count when available, and the instruction
file names the provider's profile lists [docs/banneret/provider-profiles.md:9-19],
[apps/server/src/banneret/memory/providerSwitch.ts:83-112]. It reads no provider files and keeps no state
[apps/server/src/banneret/memory/providerSwitch.ts:1-2]. A provider without a built-in profile shows as not
fully integrated [apps/server/src/banneret/memory/providerSwitch.ts:39-43]. Two accounts of one provider
show nothing [docs/banneret/provider-profiles.md:17].
The new agent gets one note on the first turn after the switch, keyed per switch so it is sent once
[apps/server/src/banneret/memory/switchNote.ts:4-17], [apps/server/src/banneret/memory/providerSwitch.ts:135-149].
Profiles themselves are described on [providers](providers.md).
For a picked, not yet made switch on a main or project orchestrator, the notice also says that a
[switch draft](#switch-draft) may be asked for, also while memory is off.

### Switch draft

Before moving a main or project orchestrator's chat to another account, the person may ask a model they
pick for a short hand-off draft of it. `memory.switchDraft` does this for a person on their own device only;
agents have no tool for it. It sends nothing, changes no setting, mode or memory, and stores nothing. The
person reads the draft and inserts it themselves. The stock provider switch and its handoff are unchanged
[apps/server/src/banneret/memory/switchDraft.ts].

What it reads:

- At most 24 messages, normally the latest, of finished turns the person started by typing in the app, with
  the replies. Long messages are cut to 1,500 characters and messages that may hold a secret are left out.
- By default, only turns that chat memory recorded as on the record. **Include earlier history**
  (`includeEarlier`) also reads turns with no such record, for this request only. The record does not say
  why it is missing, so this covers memory being off for any reason. Those turns stay out all the same while **This chat**
  memory is off for the chat, or while its settings or company memory rule cannot be read.
- Never: turns before the last cleared context, rolled back or unfinished turns, turns started by agents,
  schedules, guests, linked machines or company chat, and turns someone else wrote into. Attachments, tool
  output, files and notes are not read.

With earlier history included and more than 24 messages that qualify, it reads the first four messages the
person typed since the context was last cleared and fills the rest with the newest ones, in order, so the
goal and first decisions are not lost. The writing model is told that messages in between are missing.

Preview and review show the message count. **What’s included** explains which messages were selected
and the counts and reasons for exclusions. When messages are omitted or shortened, a visible warning
asks the person to check for decisions that changed later. **Memory after the switch** explains the
workspace modes and links to settings without changing them.

| Action     | Result                                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preview`  | `ready` with a revision and the count, which may be 0. No model is asked.                                                                                  |
| `validate` | `ready` if the revision is still current, else `stale`.                                                                                                    |
| `generate` | Needs consent, the current revision, a message to read and a picked account and model. One call, no fallback: `generated`, `failed`, `blocked` or `stale`. |

`blocked` covers a chat that is not an open orchestrator chat (also shared, linked, moving or persona chats),
an account or model that is gone, held or out of usage, a signed company policy that refuses the model, and a
draft that looks like it holds a secret. A secret check that cannot run blocks everything. The revision covers
the chat, its role, the accounts, the picked destination, the selection and what was left out. It is checked
again after the model answers, so a change while it writes gives `stale` and no text. The writing model may be
any available account, the destination included.

For known account and usage holds the dialog shows instructions chosen by the client from a remedy code.
It never displays raw refusal text. **Check again** only previews. A blocked writer can be changed without
changing the destination. Generating again takes another click.

Agent decisions:

- A draft is only for a move to another account. A model change on the same account has none.
- Only turns the person typed are read, with or without earlier history, so an orchestrator's turns woken by
  other agents are not in the draft.
- The destination is checked against the workspace's account rules with the chat's current account, as the
  real switch is, so a move the switch would hold has no draft.

State. Nothing is stored; the revision is worked out again on every call. One mark per chat lives in memory:

| State   | Event                                | Next                      |
| ------- | ------------------------------------ | ------------------------- |
| Idle    | `generate` passes its checks         | Writing                   |
| Writing | another `generate` for the chat      | Writing; answer `blocked` |
| Writing | the call ends, fails or is cancelled | Idle                      |
| Any     | the server restarts                  | Idle                      |

Limits:

- Only accounts of agent providers can write a draft, not model APIs.
- Claude writes it with tools off. Codex's text runner uses a read-only sandbox in an empty folder, which is
  not the same as having no tools.
- A turn the person typed while a guest link was open cannot be told apart after the link closes.
- Once **This chat** memory is on again, **Include earlier history** also reads turns from when it was off.
- History without a saved turn, such as imported history, is not read.

### Where memory appears in the UI

Open Memory from the Orchestrator surface or from the thread’s title menu. Both show notes the thread can read.
The main orchestrator handles proposal review. The Memory page is for browsing and editing saved notes.
[apps/web/src/banneret/orchestratorSurface/MemoryTab.tsx] [apps/web/src/banneret/chat/ThreadHeader.tsx]

- **Memory** in the thread title menu opens a panel above the composer, which stays visible and usable. The note list scrolls
  inside the panel. Its header starts at the same left edge as the notes, and **Close Memory** stays clear of
  Thread details. When there are notes, the panel shows counts such as “0 confirmed notes · 1 proposed”,
  followed by a disputed count when there are disputes. Note group headings, import feedback and workflow
  reviews also put the count before the status. The panel shows the storage warning,
  reminders, notes with filters and Memory preferences. The main thread with write access also offers
  **Review my workflow** and shows the report inside the open panel. The empty panel explains when notes will appear. While open, a **Memory** chip sits
  next to the title. **Close Memory** and the chip return focus to the conversation.
  Notifications appear over the panel, below the thread header and any visible tabs bar. On narrow screens
  they also clear the Memory header. The empty space around them passes clicks through.
  [apps/web/src/banneret/MemoryStrip.tsx] [apps/web/src/banneret/chat/ThreadHeader.tsx].
- **Remove** and **Dismiss** ask for confirmation before permanently deleting a note or proposal, respectively.
  Cancelling leaves the stored note and its history intact [apps/web/src/banneret/MemoryReview.tsx].
- Pending proposals and disputes appear in the composer's **Review** banner, which counts exact-call approvals only: memory adds
  to no count, and a memory proposal alone gives a banner with no number. Captured proposals
  share a card for each batch, and the banner keeps the batch's **Undo** action available until the
  server deadline. A proposal from another thread names its source thread. Resolved proposals appear
  in the history of the thread and turn
  recorded when the proposal was made, once that turn is loaded.
- The conversation footer holds contradictions, the workflow review and the `/memory` card
  [apps/web/src/banneret/MemoryStrip.tsx].
- **`/memory [search]`** opens the card; `/memory skills` lists effective skills
  [apps/web/src/banneret/memoryCommand.ts:60-74], [apps/web/src/banneret/MemoryStrip.tsx:190-201].
- A chat that is not an orchestrator shows no proposal card. When it has sent proposals to its orchestrator it
  shows one quiet line, "Sent to orchestrator" [apps/web/src/banneret/MemoryFunnel.tsx].
- A queued proposal shows its origin chain (for example Subagent › Project orchestrator › Main orchestrator),
  "came up N×" or, for a correction the person typed again, "you said it N×", the orchestrator's one-line reason,
  and "Saves into <layer>" (Personal adds "Applies in all your workspaces."). Each has its own **Confirm**;
  **Confirm all** is offered only when every item is a project note. The main orchestrator's Memory panel also holds
  **Dropped by orchestrator (n)**, collapsed, with the reason, the days left and **Restore**. The expanded notes list
  puts a layer badge on each note and a line with the count per layer. Memory adds to no badge or count outside
  its own panel. The controls that confirm or change notes show only when the server says the session is a
  verified person's, and rows read for another workspace or project are never shown
  [apps/web/src/banneret/MemoryFunnel.tsx], [apps/web/src/banneret/MemoryReview.tsx].
- The Orchestrator panel has a **Memory** tab [apps/web/src/banneret/orchestratorSurface/MemoryTab.tsx]. At the main
  orchestrator it holds **To review** (the one queue, every project and layer, with a quiet number that adds to
  no badge), **Dropped by orchestrator**, the notes with their layer badges and counts, and **Open Memory page**.
  A project orchestrator sees what it still holds (**Held by this orchestrator**, collapsed, its own project only,
  with the origin chain and the reason, and nothing to act on), its dropped candidates and its notes, read-only,
  with a pointer to the main orchestrator for review. It reuses the same components as the thread's Memory panel.
- **Change** sits on each queued proposal for a verified person: a menu of the layers the sending chat ticked
  (see Change above). A refused change shows the server's reason and leaves the proposal where it was.
- The **Memory page** [apps/web/src/banneret/memoryPage/MemoryPage.tsx] lists notes per layer (Project, Workspace,
  Personal · all your workspaces) with search, **+ New note** (layer, kind, text; secrets refused), **Edit**, **Pin**
  and **Delete**. Delete shows **Undo** for five seconds. A session that is not a verified person's sees the
  notes read-only. The page is not a review screen. A **This chat** group, read-only ("Read-only: written by
  memory."), shows this chat's own running summary; it has no Pin, Edit or Delete, and **+ New note** offers no
  This chat layer. **Group by** switches the cards from layer to source chat: one card per chat a note came from
  ("From chat · <title>"), and one per other source (for example "Added by you"). Search and the layer filter
  apply to either. Saved notes show any file, path and provider restrictions.
  **New note** accepts up to 16 comma-separated project-relative paths, each at most 256 characters.
  An invalid path gets a correction example such as `src/example.ts`. Failed saves keep the draft and
  filters. A successful save clears only filters that would hide the new note.
  _Agent decision:_ Cancel, Escape and the close button discard the draft. Clicking outside keeps it.
- **Settings › Memory** appears under Agents and in Settings search. Each connected machine has the
  memory switch and its own notes and models. With memory off, the page explains how to turn it on.
  A verified person can add, edit, pin and unpin settled Personal notes or delete them with a five-second
  Undo. `memory.personalNotes` operates on the machine's Personal store without a chat or orchestrator,
  and requires settings permission, a verified person and machine memory on. It exposes no Project,
  Workspace, proposal or chat-summary data. The page also holds the receiving orchestrator for imports,
  copies and weekly review [apps/web/src/banneret/MemorySettings.tsx] [docs/banneret/knowledge-and-corrections.md:27-29].
- When a company's memory is served by another source, the panel says "Memory is managed by <title>." or "Memory is
  turned off at <workspace>." and that agents there do not get these notes [apps/web/src/banneret/MemoryStrip.tsx:53-64].

### Import and export

- **Export to folder** writes one `note-<key>.md` per note, with YAML front matter, plus a Claude-style
  `MEMORY.md` index; browsers without a folder picker get a ZIP [docs/banneret/agents.md:511-514],
  [apps/server/src/banneret/memory/files.ts:26-60], [apps/web/src/banneret/MemoryTransfer.tsx:126-162].
- **Import memory folder** and **Import provider notes** read selected Markdown files, `AGENTS.md` or
  `CLAUDE.md` [docs/banneret/agents.md:516-521]. A rules file over 4,096 characters is split at line ends into
  parts `<name>-1`, `-2`… [apps/server/src/banneret/memory/files.ts:120-149].
- These imports copy the chosen files' text. Importing a file on the machine itself
  [by link](#provider-files) keeps each note tied to its source line.
- Imported notes are proposals. Existing keys are skipped. Originals stay in place. A whole batch can be
  confirmed at once; it fails with "Import batch changed." if the batch moved
  [apps/server/src/banneret/memory/store.ts:216-231, 317-323].

## Interactions

RPCs (web → app server) [apps/server/src/banneret/lease/LeaseService.ts]:

| RPC                                                                                                         | Line                                                                | Needs                       |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------- |
| `memory.getSetting`, `memory.setSetting`                                                                    | [apps/server/src/banneret/memory/settings.ts:15-33]                 | machine                     |
| `memory.summary`                                                                                            | 947                                                                 | any chat with memory access |
| `memory.list`, `memory.review`                                                                              | 917, 931                                                            | as in Review actions        |
| `memory.preferences`, `memory.configure`, `memory.confirmImport`, `memory.importFile`, `memory.exportFiles` | 805, 821, 867, 882, 899                                             | orchestrator thread         |
| `memory.targets`                                                                                            | 854                                                                 | designated orchestrators    |
| `memory.skills`                                                                                             | 906                                                                 | orchestrator thread         |
| `memory.providerFiles`                                                                                      | [apps/server/src/banneret/memory/providerLinks.ts]                  | orchestrator, person        |
| `memory.switchNotice`                                                                                       | 945                                                                 | any                         |
| `memory.switchDraft`                                                                                        | [apps/server/src/banneret/memory/switchDraft.ts]                    | orchestrator chat, person   |
| `memory.workflow`, `memory.workflowNeeds`                                                                   | 1036, [apps/server/src/banneret/memory/workflowHandlers.ts:121-134] | main orchestrator           |
| `memory.repoSetting`, `memory.setRepo`, `memory.sync`                                                       | 767, 774, 797                                                       | orchestrator thread         |

Who serves memory to a thread [apps/server/src/banneret/memory/access.ts:65-75]:

1. In a company workspace, the relay's capability owners decide [docs/banneret/relay-v1/README.md:1939-1954]:
   if `memory` is owned elsewhere or off, the built-in memory is not offered to agents. A relay that publishes no
   owners leaves everything to the built-in memory [apps/server/src/banneret/memory/access.ts:43-48, 71]. Relay
   `1b83753c` publishes no `owners` [relay internal/hub/contract/relay-v1/types.go:87-99], so against it the Hub
   serves its built-in memory.
2. In a Solo workspace, an installed plugin that provides `memory` takes it over
   [apps/server/src/banneret/memory/access.ts:33-41]. See [plugins and capabilities](plugins-and-capabilities.md).
3. The person's own notes stay readable in the panel either way [apps/web/src/banneret/MemoryStrip.tsx:53-64].

## Mechanism and shipped defaults

| Setting or rule                                                | Kind                   | Shipped value                                                                                                          | Where it is set                                        | Source                                                                                          |
| -------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Use Banneret memory (per machine)                              | mechanism              | off                                                                                                                    | marker file `<stateDir>/banneret/use-banneret-memory`  | [apps/server/src/banneret/memory/settings.ts:6, 14-33]                                          |
| Workspace memory mode (per machine)                            | mechanism              | Layered                                                                                                                | `<stateDir>/banneret/memory-modes.json`                | [apps/server/src/banneret/memory/modeStore.ts]                                                  |
| Find repeated corrections (per orchestrator)                   | mechanism              | off                                                                                                                    | Memory preferences                                     | [docs/banneret/knowledge-and-corrections.md:5]                                                  |
| Rule reminders (per orchestrator)                              | mechanism              | off                                                                                                                    | Memory preferences                                     | [apps/server/src/banneret/memory/reminders.ts]                                                  |
| Learning from idle chats (per machine)                         | mechanism              | off; 30 minutes idle                                                                                                   | `<stateDir>/banneret/memory-capture.json`              | [apps/server/src/banneret/memory/captureDefaults.ts]                                            |
| Weekly workflow review (main orchestrator thread)              | mechanism              | off                                                                                                                    | Settings → Memory                                      | [docs/banneret/knowledge-and-corrections.md:27-33]                                              |
| Trusted after 3 uses and 30 days                               | default, fixed in code | as listed                                                                                                              | code                                                   | [apps/server/src/banneret/memory/store.ts]                                                      |
| Fade times (stale 45 days, skills 90; archived 90, skills 180) | default                | as listed                                                                                                              | `<stateDir>/banneret/memory-fade.json`                 | [apps/server/src/banneret/memory/noteFade.ts]                                                   |
| Index 6,144 bytes, 256 rows, ordinary excerpts 128 chars       | safety (context size)  | as listed                                                                                                              | code                                                   | [apps/server/src/banneret/memory/store.ts:532-543]                                              |
| Note text 4,096; key 96; source and reason 512                 | safety                 | as listed                                                                                                              | code                                                   | [apps/server/src/banneret/agents/tools.ts:420-424, 521-545]                                     |
| Provider-file matching (per machine)                           | mechanism              | off                                                                                                                    | marker file `<stateDir>/banneret/memory-file-matching` | [apps/server/src/banneret/memory/providerMatch.ts]                                              |
| Secret refusal                                                 | safety                 | on: the built-in list; a company workspace uses its relay's effective list, and refuses when it cannot read it         | relay `chat.secretScan.patternsFile`                   | [apps/server/src/banneret/memory/access.ts] [apps/server/src/banneret/memory/files.ts]          |
| Memory per role (ordinary / project / main orchestrator)       | default                | This chat / This chat + Project / This chat + Workspace; a company may set default and ceiling                         | Banneret settings; `workflow.memoryPolicy`             | [packages/contracts/src/banneretThreadSettings.ts]                                              |
| Chat memory cadence and size                                   | default, fixed in code | every 3 material turns; about 2 KB; 45-second refresh at a switch                                                      | code                                                   | [apps/server/src/banneret/memory/chatMemory.ts]                                                 |
| Watcher limits: 1,500 ms or 20 s, 2 per run, 10 min repeat     | safety                 | as listed                                                                                                              | code                                                   | [apps/server/src/banneret/memory/reminders.ts]                                                  |
| Correction evidence window                                     | default, fixed in code | 90 days                                                                                                                | code                                                   | [apps/server/src/banneret/memory/store.ts:153-154]                                              |
| Correction trigger words                                       | default, fixed in code | English list (always, never, stop, don't, do not, instead, remember to, use, avoid, make sure)                         | code                                                   | [apps/server/src/banneret/memory/corrections.ts:25]                                             |
| Same-rule overlap                                              | default, fixed in code | 0.78 (Jaccard)                                                                                                         | code                                                   | [apps/server/src/banneret/memory/corrections.ts:53]                                             |
| Memory budget limits (per person)                              | default                | warn 5%, index only 10% of the context window; a company may lower them                                                | `<stateDir>/banneret/memory-budget.json`               | [packages/contracts/src/banneretMemoryChip.ts]                                                  |
| Memory models list and Same provider only                      | mechanism              | the chat provider's small text model; Same provider only on                                                            | `<stateDir>/banneret/memory-models.json`               | [apps/server/src/banneret/memory/memoryModels.ts]                                               |
| Memory roundup                                                 | mechanism              | off                                                                                                                    | `<stateDir>/banneret/memory-roundup.json`              | [apps/server/src/banneret/memory/roundup.ts]                                                    |
| Only the person confirms a note                                | fixed rule             | on                                                                                                                     | code                                                   | [apps/server/src/banneret/memory/store.ts:341-412]                                              |
| Feedback channel named `feedback` for drafts                   | policy in code         | `#feedback`                                                                                                            | code                                                   | [apps/web/src/banneret/WorkflowReview.tsx:72]                                                   |
| Issue page for drafts (`feedback.url`)                         | default                | the fork's own issues page; empty hides the button; only `https` opens; hidden until a company's capabilities are read | relay capabilities `feedback.url`                      | [apps/web/src/banneret/workflowFeedback.logic.ts] [apps/server/src/banneret/relay/RelayFeed.ts] |

## Known gaps

- The reference relay does not publish `feedback.url` yet, so its members get the default issues page.
  [PRD-MEM-workflow-review-feedback-url](../prd/PRD-MEM-workflow-review-feedback-url.md).
- Drafts go to a channel found by the literal name `feedback` [apps/web/src/banneret/WorkflowReview.tsx:72]; no PRD.
- The trusted threshold, the correction word list (English only), the overlap threshold and the 90-day evidence
  window are fixed in code and cannot be changed by a company or person.
- No company policy sets idle learning or the fade times.
- **Change** never offers This chat: a proposal saves into a note layer, and the chat layer holds only the
  chat's own summary, which memory writes. Agent decision, following the approved Memory page mockup (This chat
  is shown read-only, and New note has no This chat layer).
- Instruction files in folders above or below the project root are not matched, so those notes are sent.
  The Personal notes list in Settings shows no source
  links: the provider-file call needs an orchestrator chat.
- A note the main orchestrator imported for another project shows no **Also in** or **Sent to** on its Memory
  page. Project orchestrators have no Memory page.
- Capability owners are read by the Hub but not published by relay `1b83753c`; memory, skills and search always
  fall to built-in [relay internal/hub/contract/relay-v1/types.go:87-99].

## Decisions

- [MEM-01 Memory is an added layer](../decisions/MEM-01-memory-is-an-added-layer.md)
- [MEM-02 Memory is reviewed at the main orchestrator](../decisions/MEM-02-memory-reviewed-in-orchestrator-chat.md)

Agent decisions for the Memory scope (not approved wording; they fill gaps the approved design left open):

- Correction capture proposes only to a ticked note box and does nothing with none ticked; the person confirms
  in the main orchestrator's review.
- `banneret_skills_propose` follows the boxes like `banneret_memory_propose`: not offered with no note box
  ticked, and it takes the same `box`.
- Agent decision: a key held in two boxes is the deterministic conflict the Hub raises itself; whether two
  differently keyed notes disagree stays with the reminder watcher's model.
- Agent decision: the Personal store is opened by the same machine switch and feature checks as the
  workspace store, and a proposal into it goes through the workspace's secret scanner.
- Agent decision: the reminder watcher reading Personal rules is not built in this change.
- A material turn is one that ran a tool, command or subagent, changed a file, or replied with more than one
  line. A summary refresh at a switch waits at most 45 seconds, then the older summary is delivered.
- A repository identity the Hub cannot read keeps the Memory row at This chat, as it keeps tool rows on Ask.
- Delegated, linked and agent-made threads skip the person's own and company defaults and start at their role's
  built-in; they still get chat memory unless guest-shared or linked.
- Unreadable local settings refuse every change, tool-source switches included, until the file reads again.
- The person's own skills screen (`memory.skills`) still lists every stored skill.
- `banneret_memory_use` on a standing rule under "This chat + Project" is refused rather than ignored.
- A run's chat-memory eligibility is judged when it starts and when it finishes; a run whose start the Hub
  did not see is left out.
- A correction captured outside a project orchestrator goes to workspace memory, not to a project, so the main
  orchestrator's "This chat + Workspace" review can name it. The existing code has no routing to a project orchestrator's
  review, so none was added. A captured project fact still pauses a "This chat + Workspace" review when it is the newest
  proposal.
- Workflow review pauses rather than dropping an out-of-scope note key, so the counts are never sent without
  the note they point at.
