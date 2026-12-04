# Memory copies and knowledge search

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Two things that sit next to the [memory](memory.md) store.

- **Git copy:** a person may copy their notes to a private Git repository they own, and back. It is opt-in per
  store, unencrypted, and uses that machine's own Git login.
- **Knowledge search:** an orchestrator can point its store at Markdown folders on the machine. Agents then
  search them with `banneret_kb_search`.
  The relay also has its own read-only knowledge browser for staff, fed from a knowledge repository.

## Parts

| Part                            | Where          | Source                                                                                                                                                   |
| ------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git copy sync                   | app server     | [apps/server/src/banneret/memory/gitCopy.ts:126-299], [apps/server/src/banneret/memory/repoSync.ts:1-57], [apps/server/src/banneret/memory/syncState.ts] |
| Git copy settings               | web            | [apps/web/src/banneret/MemoryRepo.tsx]                                                                                                                   |
| Local knowledge index           | app server     | [apps/server/src/banneret/memory/KbIndex.ts:1-103]                                                                                                       |
| `banneret_kb_search` tool       | app server MCP | [apps/server/src/banneret/agents/tools.ts:484-491], [apps/server/src/banneret/agents/handlers.ts:385-404]                                                |
| Relay knowledge cache and pages | relay          | [relay internal/hub/knowledge/cache.go:9-65], [relay internal/hub/knowledge/index.go:17-35], [relay internal/hub/web/web.go:151-153]                     |
| Relay knowledge refresh         | relay          | [relay cmd/hub/knowledge_publish.go:17-31], [relay cmd/hub/main.go:267-272]                                                                              |

## Behaviour

### Git copy

Setting it up [docs/banneret/agents.md:523-530], [apps/server/src/banneret/memory/repoSync.ts:47-55]:

1. In an orchestrator thread's memory settings, the person saves the HTTPS URL of a repository.
2. The Hub checks the URL is `https://github.com/<owner>/<name>` and that the repository is private and owned
   by the signed-in login. A URL of another form fails with "Enter the HTTPS URL of a private GitHub repository
   you own." [apps/server/src/banneret/memory/gitCopy.ts:108-110]. A repository that is not private, or not owned
   by the login, fails with "Git copy requires a private repository you own."
   [apps/server/src/banneret/memory/gitCopy.ts:111-113].
3. In a company workspace, the relay must allow it: the copy is allowed when the signed capabilities read
   succeeds and either has no `memory` key or has `memory.personalRepo` absent or `true`. Any read failure refuses
   the copy [apps/server/src/banneret/memory/gitCopy.ts:52-62], [apps/server/src/banneret/memory/access.ts:124-137].
4. Clearing the URL stops future copies. Existing history stays in the repository [docs/banneret/agents.md:529-530].

What is copied [apps/server/src/banneret/memory/gitCopy.ts:166-276]:

- Personal notes go to `<storeHash>/personal/note-<key>.md`.
- Project notes go to `<storeHash>/project/<projectHash>/note-<key>.md`. In a company workspace they are
  copied only when the person ticks project notes.
- Each folder gets a `MEMORY.md` index of links.
- The commit is "memory: update notes" by "Banneret Hub <memory@localhost>", pushed to the default branch.
- Git runs with hooks off, redirects refused, no prompts, a 60 s timeout, in a temporary bare clone
  [apps/server/src/banneret/memory/gitCopy.ts:12-50, 137-157].

| Per-note sync state                      | Condition                                    | Action                                                                                                                          | Source                                               |
| ---------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Same                                     | Local and remote hashes equal                | Remember both                                                                                                                   | [apps/server/src/banneret/memory/gitCopy.ts:207-212] |
| Local ahead                              | Remote equals the last remote; local changed | Push local (or delete remote)                                                                                                   | [apps/server/src/banneret/memory/gitCopy.ts:213-216] |
| Remote ahead                             | Remote changed; local unchanged              | Local note replaced by a proposal "Copied from your private repository." with its stored fields restored                        | [apps/server/src/banneret/memory/gitCopy.ts:217-240] |
| Both changed                             | Remote and local both changed                | Proposal "Both copies changed. Choose the text to keep." with the remote text as the alternative; the key is held as a conflict | [apps/server/src/banneret/memory/gitCopy.ts:221-238] |
| Deleted on one side, edited on the other | none                                         | Proposal "Git conflict. One copy was deleted. …"                                                                                | [apps/server/src/banneret/memory/gitCopy.ts:230-234] |
| Conflict held                            | Person confirms the proposal                 | Conflict cleared; next sync pushes                                                                                              | [apps/server/src/banneret/memory/syncState.ts:9]     |

When it runs: 1,200 ms after a note change in that store, on **Sync now**, and on save
[apps/server/src/banneret/memory/access.ts:116-121], [apps/server/src/banneret/memory/repoSync.ts:29-43].
Syncs of one store are serialised. The last status message is stored and shown [apps/server/src/banneret/memory/repoSync.ts:17-28].
A remote note with a bad name, key or scope stops the sync with an error [apps/server/src/banneret/memory/gitCopy.ts:176-177, 219-220].

### Relay copy contract

The [relay copy contract](../../banneret/relay-v1/memory-copies.md) defines signed capabilities,
a list and note resource scoped to the authenticated person ID, and a versioned ciphertext envelope. The fake relay implements
the contract for conformance. The Hub's signed relay client can address the resource.

### Knowledge search (local)

- An orchestrator's Memory preferences hold a list of absolute folder paths. Clearing the list turns search
  off [docs/banneret/knowledge-and-corrections.md:3], [apps/server/src/banneret/lease/LeaseService.ts:821-852].
- The tool is offered only when the Hub serves `search` and the store has at least one folder
  [apps/server/src/banneret/agents/mcp.ts:122-129].
- Index: every `.md` file up to 1 MiB, skipping dot folders and `node_modules`, split into sections by heading,
  in an in-memory FTS5 table. At most 4 folder indexes are kept; a changed file list or Git head rebuilds one
  [apps/server/src/banneret/memory/KbIndex.ts:16-79].
- A query matches all its words. Results: up to 12, each with folder, path, heading, a quote of at most 1,500
  characters and the checkout's commit date, labelled as data [apps/server/src/banneret/memory/KbIndex.ts:13-14, 79-103].

| Index state | Event                     | Next                       |
| ----------- | ------------------------- | -------------------------- |
| None        | First search of a folder  | Built in memory            |
| Built       | Files or Git head changed | Rebuilt on the next search |
| Built       | Fifth folder indexed      | Oldest dropped             |
| Any         | Restart                   | Gone; rebuilt on demand    |

### Relay knowledge browser

- The relay keeps one in-memory index of a knowledge repository's Markdown: decisions, ADRs, PRDs and their links
  and supersede lines [relay internal/hub/knowledge/index.go:146-170, 276-440].
- Limits: 4,096 documents, 16 MiB total, 4 MiB per document, 60,000 links [relay internal/hub/knowledge/index.go:17-23].
- Every 4 minutes the relay reads the repository's head; if it moved, it downloads the archive once and swaps
  in a complete new index. A failed rebuild keeps the last good one. A failed head read marks it not verified
  [relay cmd/hub/main.go:267-272], [relay cmd/hub/knowledge_publish.go:17-31], [relay internal/hub/knowledge/cache.go:40-65].
- Staff read it at `/admin/hub/knowledge` and `/admin/hub/kb/<document>` in the relay's own web pages
  [relay internal/hub/web/web.go:23, 151-153].
- It is not part of the `/relay/v1` contract that the Hub reads. The contract only names a knowledge adapter
  role and a stage plan file read through it [docs/banneret/relay-v1/README.md:904, 708-711].

## Interactions

- `memory.repoSetting`, `memory.setRepo`, `memory.sync` RPCs [apps/server/src/banneret/lease/LeaseService.ts:767-804].
- `memory.preferences` / `memory.configure` carry the folder list [apps/server/src/banneret/lease/LeaseService.ts:805-852].
- Relay `GET /relay/v1/capabilities` may carry `memory.personalRepo` [apps/server/src/banneret/memory/gitCopy.ts:52-62].

## Mechanism and shipped defaults

| Setting or rule                                    | Kind           | Shipped value                                                 | Where it is set              | Source                                                                                    |
| -------------------------------------------------- | -------------- | ------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------- |
| Git copy                                           | mechanism      | off (no URL)                                                  | orchestrator memory settings | [apps/server/src/banneret/memory/gitCopy.ts:129]                                          |
| Repository must be private and owned by the person | safety         | on                                                            | code                         | [apps/server/src/banneret/memory/gitCopy.ts:107-114]                                      |
| Company copy permission `memory.personalRepo`      | mechanism      | allowed when absent; refused when the capabilities read fails | relay capabilities           | [apps/server/src/banneret/memory/gitCopy.ts:52-62]                                        |
| Project notes in a company copy                    | mechanism      | off                                                           | person's tick                | [apps/server/src/banneret/memory/gitCopy.ts:167]                                          |
| Copy is unencrypted                                | none           | disclosed                                                     | UI                           | [docs/banneret/agents.md:525]                                                             |
| Knowledge folders                                  | mechanism      | none                                                          | Memory preferences           | [docs/banneret/knowledge-and-corrections.md:3]                                            |
| Relay knowledge repository                         | policy in code | fixed repository name; organisation fixed in link parsing     | code                         | [relay internal/hub/github/kb_archive.go:34], [relay internal/hub/knowledge/index.go:252] |

## Known gaps

- The Git copy accepts only GitHub. Other remotes need a privacy check. See
  [PRD-MEM-memory-copies](../prd/PRD-MEM-memory-copies.md).
- Relay copy setup and sync are pending. See [PRD-MEM-memory-copies](../prd/PRD-MEM-memory-copies.md) and
  [Encrypt memory copies with a recovery phrase](../prd/PRD-MEM-encrypted-memory-copies.md).
- The relay knowledge browser downloads a fixed repository name from the configured organisation
  [relay internal/hub/github/kb_archive.go:34], and its link parser and head read use a fixed organisation and
  repository [relay internal/hub/knowledge/index.go:252],
  [relay cmd/hub/knowledge_publish.go:19]. Covered by PRD-PLUG-neutral-1-provider-seams ([providers](providers.md)).
- The copy debounce lives in memory only; a restart inside the 1.2 s window drops a scheduled copy until the
  next change or **Sync now** [apps/server/src/banneret/memory/repoSync.ts:4-43].

## Decisions

- [MEM-01 Memory is an added layer](../decisions/MEM-01-memory-is-an-added-layer.md)
