# PRD-MEM: AGENTS.md as the one instructions source, with a per-machine opt-in

## Status

Approved PRD · 2026-12-01. Built on 2026-12-10: the server read behind R8 to R10. Built on 2026-12-11: the
personal level (R1 to R4, R6, R7, R11) with its screen
([map](../map/skills-and-instructions.md#one-instructions-file)), **Keep in step automatically**, the drift check
when a turn ends, a [merge of a project's own files](#project-files), in its root folder and the folders below,
**What this chat follows** in the chat's Memory panel, and R5's
[ways of reaching a provider](../map/skills-and-instructions.md#reaching-a-provider-that-does-not-read-agentsmd):
its own setting, for app sessions and
[saved in its settings](../map/skills-and-instructions.md#saving-the-setting-for-your-own-sessions) when the person
asks, a session hook where the setting cannot reach, and a Hub note. Not built: R9's list in the switch notice and in
Settings → Memory.

## Current behaviour

- On a computer that opted in, the Hub writes the personal instruction files in the [shim spec](#shim-spec)
  [apps/server/src/banneret/instructions/shim.ts]. It changes no provider settings file. In a project it writes
  only files git does not track, and only when the person applies a preview of [that project](#project-files).
- On every computer, a session the app server starts is brought to the project's `AGENTS.md` with a session setting,
  a session hook or a note, and no file changes
  ([map](../map/skills-and-instructions.md#reaching-a-provider-that-does-not-read-agentsmd)).
- The switch notice lists file names from profiles but does not check which exist
  [docs/banneret/provider-profiles.md:17].
- One server read, `memory.chatFollows`, lists what a chat follows, with the R8 checks
  [apps/server/src/banneret/memory/chatFollows.ts]. The chat's Memory panel shows it
  [apps/web/src/banneret/ChatFollows.tsx]; the switch notice and Settings → Memory do not. See
  [the map](../map/skills-and-instructions.md#what-this-chat-follows).

## Requirements

- R1. **Per-machine opt-in.** Every write described below is off on every machine until its person switches it
  on for that machine. Opting in on one machine changes no other. Only the person can opt in, apply or undo;
  these are never agent tools.
- R2. **Safe apply.** Before the first write the Hub shows every file it would create or change, with the
  differences. It keeps a backup of every original in the Hub's state folder. **Undo** restores the originals.
- R3. **Reference-only mark.** A machine can be marked reference only. Preview and Apply are then disabled.
- R4. **Personal level.** `AGENTS.md` is the personal source. A provider that can import gets a three-line shim
  in its personal file that imports `AGENTS.md`; the shim's visible line says to edit `AGENTS.md`. Provider-only
  text goes in that provider's own rules file, never in the shim.
- R5. **Project and folder level.** The Hub writes nothing a repository tracks. A provider that does not read
  `AGENTS.md` gets it, in order: its own setting (set for Hub sessions, and in its settings if the person
  ticks it), the text at session start through the hook adapter, a Hub note.
- R6. **Existing personal content.** On an opted-in machine, the Hub offers once to merge the provider's
  personal file into `AGENTS.md`, sorted into shared, provider-only and duplicate parts. Nothing changes until
  the person confirms. In a repository the Hub never offers the merge unasked; the person may preview it from the
  project card.
- R7. **Edits are never overwritten.** An edited shim raises a card (move to `AGENTS.md`, keep for this
  provider, discard). "Keep in step automatically" may rewrite only a shim or a Hub-marked block.
- R8. **Checks (read-only, any machine).** Provider-only text in `AGENTS.md`; a chain over the provider's size
  limit; files a provider will not load from where it started; both `CLAUDE.md` and `AGENTS.md` differing.
- R9. **What this chat follows.** One resolver lists, per thread and provider, the instruction files loaded,
  their order, size and state, and which memory sources are on. It feeds a group in the Memory strip, the
  switch notice and an Instructions section in Settings → Memory. No new page.
- R10. Every provider is described by its profile. Nothing names Claude or Codex in the logic. A provider
  whose profile lacks a fact gets less, shown plainly.
- R11. **Opt-in states and backups.** A machine's opt-in has four states: off, previewed, applied and undone.
  The Hub keeps the backups of originals for 30 days.

## Acceptance criteria

1. On a machine that never opted in, no file under the home folder or any repository changes, whatever the
   person does elsewhere in the Hub.
2. Opt-in on machine A writes nothing on machine B.
3. Apply on a machine with a personal `CLAUDE.md` holding text shows the merge preview; after Confirm, the
   personal `AGENTS.md` holds the shared text, the personal `CLAUDE.md` is the shim, and Undo restores both
   originals byte for byte.
4. Editing the shim by hand produces a card and no rewrite.
5. In a repository with only `AGENTS.md`, a Hub-started Claude session follows it and `git status` is clean.
6. A machine marked reference only refuses Preview and Apply.
7. "What this chat follows" shows the same file list the provider reports loading for that session.

## Mechanism vs default

All writes are off by default (safety). `AGENTS.md` as the source is the shipped default. The ladder order in
R5 is a default.

## Out of scope

The hook adapter itself ([providers](../map/providers.md)); memory modes.

## Settled points

- `CLAUDE.md` as a machine's source (a copy kept in a marked block for providers that cannot import) is left out
  until someone asks for it. It is not part of the standard in
  [MEM-04](../decisions/MEM-04-one-instructions-source.md).

## What Codex does

Measured on 2026-12-10 with Codex 0.175.0 (`codex debug prompt-input`, a throwaway `CODEX_HOME`) and read in its
source at tag `rust-v0.175.0` (`core/src/agents_md.rs`, `codex-home/src/instructions/mod.rs`).

| Question                  | Answer                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Personal file             | `$CODEX_HOME/AGENTS.override.md`, else `AGENTS.md`: the first with text                                                |
| Project files             | From the project root down to the start folder, one per folder: `AGENTS.override.md`, `AGENTS.md`, then fallback names |
| An empty project override | Still picked, so it hides that folder's `AGENTS.md`. An empty personal override does not                               |
| Size cap                  | `project_doc_max_bytes`, 32,768 by default, one budget for all project files; 0 turns them off                         |
| Over the cap              | The file that crosses it is cut; later files are left out                                                              |
| Cap on the personal file  | None (a 100,000 byte file was read whole). It does not use the project budget                                          |
| Imports or includes       | None. An `@file` line reaches the model as text, in `AGENTS.md` and in `AGENTS.override.md`                            |

## What OpenCode does

Checked on 2026-12-10 with OpenCode 2.5.1 and 1.19.6, each run in a throwaway home against a local stand-in for the
model, and read in their source at tags `v2.5.1` (`core/src/config/plugin/instruction.ts`,
`core/src/session/instructions.ts`) and `v1.19.6` (`opencode/src/session/instruction.ts`). The profile follows 2.x.
**Measured** means it was seen in the prompt a run sent; **from docs** means the documentation or the source says it.

| Question            | 2.x                                                                                                                 | 1.x                                                                                  | Known by            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------- |
| Personal file       | `~/.config/opencode/AGENTS.md`, else `~/.claude/CLAUDE.md`. An empty first file still counts                        | The same                                                                             | Measured            |
| Moving the folder   | `OPENCODE_CONFIG_DIR`                                                                                               | The same                                                                             | Measured            |
|                     | `XDG_CONFIG_HOME` moves it too                                                                                      | The same                                                                             | From docs (source)  |
| Organization file   | None; its config file can name files in `instructions`                                                              | The same                                                                             | From docs (source)  |
| Project files       | In each folder, `AGENTS.md`, else `CLAUDE.md`. An empty `AGENTS.md` hides the `CLAUDE.md` beside it                 | Every `AGENTS.md`; `CLAUDE.md` files only when no folder has one (then `CONTEXT.md`) | Measured            |
| How far up          | To the home folder, past the repository. Outside home, to the repository root, or the start folder only without one | To the repository root; without one, to the filesystem root                          | Measured            |
| Order               | Personal file, then project files nearest folder first, then `instructions` files                                   | The same                                                                             | Measured            |
| `instructions`      | Paths, globs and URLs in `opencode.json`                                                                            | The same                                                                             | Measured (one path) |
| Folders below       | A folder's file is added when the agent reads a file there                                                          | The same                                                                             | Measured            |
| Size cap            | 524,288 bytes per file. A larger file is left out whole, and the next name is read in its place                     | None (600,000 bytes were read)                                                       | Measured            |
| Imports or includes | None. An `@file` line reaches the model as text                                                                     | The same                                                                             | Measured            |
| Rules folder        | None                                                                                                                | None                                                                                 | From docs (source)  |

## What Cursor does

This is Cursor as the Hub runs it: `@cursor/sdk` 1.5.5, not the Cursor app or CLI. Measured on 2026-12-10 by running
the SDK in a throwaway home against a local stand-in for Cursor's backend and reading the rules it sends. The
documentation is [Rules](https://docs.grok.com/build/agents-window/rules), where cursor.com now redirects.

| Question                     | Answer                                                                                                            | Known by  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------- |
| When it reads any file       | Only with the SDK's `project` setting source ([who gets it](#cursors-project-source))                             | Measured  |
| Personal file                | None. `~/.cursor/rules` is read only when the home folder is above the chat's folder                              | Measured  |
| User Rules and Team Rules    | Set in the app and in the dashboard, not in files                                                                 | From docs |
| Project files                | `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `.cursor/rules/**/*.mdc`, all of them, in each folder             | Measured  |
| How far up                   | To the filesystem root, with or without a repository                                                              | Measured  |
| Also read                    | The repository root's `.cursorrules` (the start folder's without one); a repository's `.claude/CLAUDE.md` files   | Measured  |
| A plain `.md` in the rules   | Ignored                                                                                                           | Measured  |
| A rule without `alwaysApply` | Sent as a rule for matching paths, one the agent asks for by description, or one named by hand                    | Measured  |
| Folders below                | In a repository, every instruction file in it is sent at the start. Without one, nothing below is read            | Measured  |
|                              | A nested `AGENTS.md` applies when the agent works with files in its folder                                        | From docs |
| Order                        | Nearest folder first without a repository; in one, the root and above come before the folders inside it           | Measured  |
|                              | Team rules win over project rules, and project rules over user rules                                              | From docs |
| Size cap                     | 102,400 bytes for each `AGENTS.md`, `CLAUDE.md` and `CLAUDE.local.md`: the rest is cut. Rule files have none seen | Measured  |
|                              | No limit is named                                                                                                 | From docs |
| Imports or includes          | None. An `@file` line reaches the model as text                                                                   | Measured  |

### Cursor's project source

The SDK has one switch for a repository's own configuration, `project`, and no option to take only the instruction
files from it. Measured on 2026-12-10 in a throwaway home, with a repository holding one of each:

| With `project`                                                    | Without it       | Known by          |
| ----------------------------------------------------------------- | ---------------- | ----------------- |
| Runs the hooks in `.cursor/hooks.json`                            | No hook runs     | Measured          |
| Starts the servers in `.cursor/mcp.json`, asking nobody           | No server starts | Measured          |
| Reads `.claude/settings.json` and `settings.local.json` for hooks | Not opened       | Measured (opened) |
| Loads the repository's skills and subagents                       | Not opened       | Measured (opened) |
| Reads `AGENTS.md`, `CLAUDE.md` and `.cursor/rules`                | Not opened       | Measured          |
| `.cursor/sandbox.json` is read                                    | Read as well     | Measured          |

So who gets it stays as it was:

| Chat                                    | `project` | Instruction files                                          |
| --------------------------------------- | --------- | ---------------------------------------------------------- |
| Personal workspace, full access         | Yes       | All of the above, by the SDK                               |
| Personal workspace, without full access | No        | None. Upstream T3 does the same (its pull request 37826)   |
| Company workspace, any access           | No        | The Hub sends `AGENTS.md` and `CLAUDE.md`, each to 100 KiB |

## Shim spec

It covers the personal level; [project files](#project-files) says what differs in a project.

The personal source is `~/AGENTS.md`, the file setup sync's **Compare instructions** already compares against.

### What each provider gets

Decided from its profile, never from its name (R10).

| The profile says                       | Shim        | Written to                     | What is written                                  |
| -------------------------------------- | ----------- | ------------------------------ | ------------------------------------------------ |
| It imports files                       | Import shim | Its personal file              | The three lines below                            |
| It cannot import (Codex, OpenCode)     | Copy block  | `AGENTS.md` in its home folder | The source's text between two marker lines       |
| It reads no personal file (Cursor)     | None        | Nothing                        | The screen says there is no file to write        |
| Imports or the home folder are unknown | None        | Nothing                        | The screen says the profile does not know enough |

```markdown
<!-- banneret:shim -->

Edit ~/AGENTS.md, not this file.
@~/AGENTS.md
```

The marker line is a comment the model does not need; the other two are the shim of R4. A copy block starts with
`<!-- banneret:copy sha256=<source hash> -->` and ends with `<!-- banneret:copy end -->`. Text outside the block is
that provider's own and is never touched. The Hub never writes an override file.

### The machine's opt-in

Stored on the machine, off until its person turns it on (R1, R11).

| State     | Event                                       | Next      | What happens                                                      |
| --------- | ------------------------------------------- | --------- | ----------------------------------------------------------------- |
| off       | **Preview**                                 | previewed | Lists each file with its text before and after. Writes nothing    |
| previewed | **Apply**, naming the preview               | applied   | Backs up every original, then writes                              |
| previewed | A listed file or the source changes         | off       | Apply is refused: preview again                                   |
| previewed | Cancel, or the Hub restarts                 | off       | Nothing was written                                               |
| previewed | A write fails during Apply                  | previewed | Files already written are put back                                |
| applied   | **Preview** again (a new provider, a merge) | applied   | The new files wait for their own Apply                            |
| applied   | **Undo**                                    | undone    | Originals restored byte for byte; files Apply created are removed |
| undone    | **Preview**                                 | previewed |                                                                   |

On a [reference-only](../map/skills-and-instructions.md#agent-setup-sync) machine Preview and Apply are refused (R3).
Preview, Apply and Undo are the person's alone and are never agent tools.

### Backups

- Under `<stateDir>/banneret/instructions-backups/<apply>/`: each original's bytes, and a list holding its path,
  whether it existed, its hash before and the hash the Hub wrote.
- Written and synced before the first provider file changes.
- Kept 30 days (R11). After that Undo is no longer offered; the files stay as they are.
- Undo leaves a file that was edited since Apply, names it, and keeps its backup for the rest of the 30 days.
- A linked file, a file a repository tracks and a managed file are never written, so they have no backup.

### Drift

Read when the state is asked for and when a turn ends. No timer and no file watcher: an open settings page reads
it again when a turn ends.

| Found on disk                                   | File state     | The Hub                                           | The person can                                            |
| ----------------------------------------------- | -------------- | ------------------------------------------------- | --------------------------------------------------------- |
| What the Hub wrote, source unchanged            | in step        | does nothing                                      | Undo                                                      |
| Copy block untouched, source changed            | behind         | rewrites it only with **Keep in step** on         | Update                                                    |
| Shim or block edited, or its markers removed    | edited         | shows a card and never rewrites                   | Move to `AGENTS.md`, keep for this provider, discard (R7) |
| Text added outside a copy block                 | in step        | leaves it                                         |                                                           |
| The file deleted                                | missing        | shows a card and recreates nothing                | Apply again, or leave it                                  |
| The source missing or empty                     | source missing | writes nothing                                    | Restore the source, or Undo                               |
| An override file beside it holds text           | hidden         | shows a card: the provider does not read the shim | Remove the override themselves                            |
| Now linked, tracked by a repository, or managed | protected      | never writes it                                   |                                                           |

### Keep in step automatically

A switch on the applied state, off until the person turns it on, kept for each computer. While it is on, an ended
turn, opening the settings and turning it on give every untouched copy block the source's latest text. Nothing
else is written: not an edited or deleted file, not on a reference-only machine, and not from a source that looks
like it holds a secret. Pointers need no update. **Undo** turns it off.

## Project files

**Settings → Memory → Project instructions**: the person picks a project and previews the same merge for its root
folder and for each folder below it that holds a provider's own file. Each folder is merged by itself, with its own
`AGENTS.md`, pointers and rules file.

| In a folder of the project               | What the merge does                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `AGENTS.md`                              | The source. Created when only the other files hold instructions        |
| `CLAUDE.md`, `.claude/CLAUDE.md`         | Text moves to the source; the file becomes a pointer with `@AGENTS.md` |
| A line only for that provider            | Moves to `.claude/rules/banneret-only.md`                              |
| `CLAUDE.local.md`                        | Left alone: it is one person's own                                     |
| A provider that reads `AGENTS.md`        | Nothing to write                                                       |
| A linked, managed or secret-looking file | Left alone and named                                                   |

Who writes depends on whether git tracks a file the merge would change
([MEM-04](../decisions/MEM-04-one-instructions-source.md): the Hub never writes a tracked file).

| The merge would change        | The person can                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| Only files git does not track | **Apply**, with the same cards, backups and undo as the personal files               |
| Any file git tracks           | **Copy merged text**, or **Ask an agent to apply**. The Hub writes none of the merge |

- **Ask an agent to apply** opens a new thread in the project's own folder with each file's path and new text as the
  prompt. The person sends it, and the agent edits under that thread's permission mode.
- A file committed after an apply is no longer written: **Undo** is not offered, and an edit to it is reported
  without a choice that would write it.
- A provider file that does not exist is not created.
- A folder with nothing to share, such as a file holding only that provider's own lines and no `AGENTS.md`, is
  left as it is.
- Which names count in a folder below the root comes from the provider's profile. Claude Code 2.1.337 reads such a
  folder's `CLAUDE.md`, and its `.claude/rules`, when it works on a file there (measured on 2026-12-11).
- Not looked into: folders git ignores, hidden and linked folders, `node_modules`, and another repository inside
  the project. The search stops 8 folders deep, after 20,000 entries, or at 50 folders to merge.
- Folders above the project's folder are left alone.
- A project whose folder is the home folder offers nothing: those files are the personal ones.
- Each project folder has its own state and backups, under `<stateDir>/banneret/instructions-projects/`.
- Line endings alone (a Git checkout) do not count as an edit.

Open question for the owner: should the Hub write tracked instruction files when the person clicks **Apply**?
MEM-04 says never.

## Decisions made while building

- Agent decision, pending review: **Keep in step** is set per computer and checked when a turn ends and when the
  settings open, with no file watcher.
- Agent decision, pending review: a merge that would change any tracked file is handed over whole, because writing
  only its untracked files could leave a pointer to text that is not there.
- Agent decision, pending review: **Ask an agent to apply** fills in a new thread and leaves sending it to the
  person, who picks the model and permission mode first.
- Agent decision, pending review: the project merge creates no provider file and never moves a `.local.` file.
- Agent decision, pending review: a folder below the root is merged into its own `AGENTS.md`, and the whole project
  is one preview, one apply and one undo. One tracked file in any folder hands all of it over.
- Agent decision, pending review: the search for folders to merge skips what git ignores, hidden folders,
  `node_modules` and other repositories, and is bounded.
- Agent decision, pending review: no card choice writes anything while the source is missing or empty.
- Agent decision, pending review: a line moves to a provider's own rules when it, or a heading above it, names the
  provider, its home folder or a term in its profile's `ownTerms` (Claude: "plan mode"). An `@` import stays with
  its provider.
- Agent decision, pending review: only the text of a provider that imports is merged into `AGENTS.md`. A provider
  that cannot keeps its own text outside the copy block.
- Agent decision, pending review: a file that looks like it holds a secret is left alone, and its text is not sent
  to the app.
- Agent decision, pending review: every Instructions request is the person's own, reading the state included.
- Agent decision, pending review: a preview skips an edited shim; its card is the only way to change it.
- Agent decision, pending review: after **Keep for this provider** on a copy, the line sits outside the block, and
  Undo leaves that file as it is.
- Agent decision, pending review: the personal source is `~/AGENTS.md`.
- Agent decision, pending review: a provider that cannot import gets a copy of the source in a marked block of its
  personal file; [MEM-04](../decisions/MEM-04-one-instructions-source.md) only names the import shim.
- Agent decision, pending review: "What this chat follows" is a person-only read that returns paths, sizes and
  states, never file contents.
- Agent decision, pending review: it is a closed group in the chat's Memory panel, so it shows only where that
  panel does, and it reads the files when opened and again when a turn ends.
- Agent decision, pending review: the switch notice and Settings → Memory do not show the list yet, because it
  answers for one chat and Settings has no chat selected.
- Agent decision, pending review: it does not search folders below the chat's folder, and shows each provider's
  default size limit without reading the provider's settings.
- Agent decision, pending review: "provider-only text" in `AGENTS.md` means an `@` import line or a mention of a
  provider's own folder.
- Agent decision, pending review: two files "differ" when a provider's main file says something else than the
  `AGENTS.md` beside it and does not import it.
- Agent decision, pending review: memory rules are every confirmed note the chat is sent except facts
  (`reference`) and skills.
- Agent decision, pending review: company rules are the relay's tool and memory policy, plus whether a loaded file
  sends the agent to the join page.
- Agent decision, pending review: under **Same provider only**, a provider's own folders are its home folder and
  the folders holding its personal agent and MCP files.
- Agent decision, pending review: Memory matches notes against at most the first 64 KiB of an instruction file,
  also where the provider's profile sets no limit.
- Agent decision, pending review: OpenCode's profile follows 2.x; where 1.x differs, its notes say so and the list
  can be wrong on 1.x.
- Agent decision, pending review: "What this chat follows" lists the files `instructions` names from the project's
  config files only. It never reads their text, so they are left out of the join page check and the
  "provider-only text" check. A web address becomes a `remote` note.
- Agent decision, pending review: the search for listed files stops after 100 entries or 5,000 folder entries,
  does not let `**` walk into linked or hidden folders, and skips network share paths.
- Agent decision, pending review: Cursor's profile describes the SDK the Hub runs, not the Cursor app or CLI.
- Agent decision, pending review: in a chat without full access, the list shows every file as not read for a
  provider that reads none then (Cursor).
- Agent decision, pending review: Cursor's files below the chat's folder count as on demand, as its documentation
  says, although the SDK sends them all at the start.
- Agent decision, pending review: a provider with no personal file (Cursor) gets no shim, and the switch notice
  names no personal file for it.
- Agent decision, pending review: a personal Cursor chat without full access keeps reading no instruction file,
  because upstream T3 does the same.
- Agent decision, pending review: a company Cursor chat, whatever its access, gets `AGENTS.md` and `CLAUDE.md` from
  the Hub; not `CLAUDE.local.md` or rule files, and not files in folders below the chat's folder.
- Agent decision, pending review: the Hub does not send a file that links outside its repository, or outside its own
  folder when it is not in one.

- Agent decision, pending review: a Hub session gets the provider's `AGENTS.md` setting on every computer, opted in
  or not, because no file changes. The session's own value wins.
- Agent decision, pending review: R5's Hub note goes only to a provider without a profile, since nothing says
  whether it reads `AGENTS.md`. It names the files and never carries their text.
- Agent decision, pending review: the note is added to the person's message, because those providers ignore other
  added notes. It is not repeated when the provider shortens its context.

- Agent decision, pending review: the setting is saved through setup sync, as a change of its own with a preview,
  backup and undo. It works with sync off, and sync never copies it.
- Agent decision, pending review: it is never applied by itself, removal has its own preview and takes out only what
  was saved from there, and it is offered for personal settings only.
- Agent decision, pending review: a settings file that already says which instruction files to read, or looks like
  it holds a secret, is left alone.
- Agent decision, pending review: R5's hook step runs with the session's first message, because a session-start
  hook added by the app does not run. It is used only where the setting cannot reach, and past the hook's size
  limit it names the files.

## Folds into

[map/skills-and-instructions.md](../map/skills-and-instructions.md).
