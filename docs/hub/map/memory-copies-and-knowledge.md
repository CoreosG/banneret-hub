# Memory copies and knowledge search

**Status:** Approved · 2026-12-01

> Reflects fork `dc78f29f` (0.1.1307) and relay `1b83753c`. Map = shipped and approved.

## What it is

Three things that sit next to the [memory](memory.md) store.

- **Relay copy:** a person may keep an encrypted copy of their workspace notes on their company relay, when the
  relay offers it. It is opt-in per store and encrypted on the Hub with a key derived from a recovery phrase that
  the Hub never keeps.
- **Git copy:** a person may copy their notes to a private Git repository, and back. It is opt-in per store and
  uses that machine's own Git login. It is unencrypted unless the person gives it a recovery phrase.
- **Knowledge search:** an orchestrator can point its store at Markdown folders on the machine. Agents then
  search them with `banneret_kb_search`.
  The relay also has its own read-only knowledge browser for staff, fed from a knowledge repository.

## Parts

| Part                            | Where          | Source                                                                                                                                                     |
| ------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Relay copy encryption           | app server     | [apps/server/src/banneret/memory/copyCrypto.ts]                                                                                                            |
| Relay copy sync and restore     | app server     | [apps/server/src/banneret/memory/relayCopy.ts], [apps/server/src/banneret/memory/relayCopyService.ts], [apps/server/src/banneret/memory/relayCopyState.ts] |
| Memory copy settings            | web            | [apps/web/src/banneret/MemoryCopies.tsx]                                                                                                                   |
| Git copy sync                   | app server     | [apps/server/src/banneret/memory/gitCopy.ts:209-510], [apps/server/src/banneret/memory/repoSync.ts:75-214], [apps/server/src/banneret/memory/syncState.ts] |
| Git copy encryption             | app server     | [apps/server/src/banneret/memory/gitCopyCrypto.ts], [apps/server/src/banneret/memory/repoSync.ts:108-200]                                                  |
| Git copy settings               | web            | [apps/web/src/banneret/MemoryRepo.tsx]                                                                                                                     |
| Local knowledge index           | app server     | [apps/server/src/banneret/memory/KbIndex.ts:1-103]                                                                                                         |
| `banneret_kb_search` tool       | app server MCP | [apps/server/src/banneret/agents/tools.ts:484-491], [apps/server/src/banneret/agents/handlers.ts:385-404]                                                  |
| Relay knowledge cache and pages | relay          | [relay internal/hub/knowledge/cache.go:9-65], [relay internal/hub/knowledge/index.go:17-35], [relay internal/hub/web/web.go:151-153]                       |
| Relay knowledge refresh         | relay          | [relay cmd/hub/knowledge_publish.go:17-31], [relay cmd/hub/main.go:267-272]                                                                                |

## Behaviour

### Git copy

Setting it up [docs/banneret/agents.md:547-556], [apps/server/src/banneret/memory/repoSync.ts:201-212]:

1. In an orchestrator thread's memory settings, the person saves the HTTPS or SSH address of a repository, and
   the copy syncs at once. Other
   Git transports, local paths and addresses with a password are refused [apps/server/src/banneret/memory/gitCopy.ts:134-155].
2. A `github.com` repository must use the HTTPS form, be private and be owned by the signed-in login, checked
   through the GitHub API [apps/server/src/banneret/memory/gitCopy.ts:125-132]. A confirmation never skips this check.
3. For any other host, a company's repository access plugin that offers `repoaccess_is_private` is asked on
   every save and sync [apps/server/src/banneret/sources/repoPrivacy.ts]. "Private" needs no confirmation, and
   "not private" refuses the address. With no answer, a dialog asks "Is this repository private?", naming the
   address, before it is saved. The confirmation is kept for that exact address and asked again for another one.
   Without either nothing is cloned or pushed [apps/server/src/banneret/memory/gitCopy.ts:152-171],
   [apps/web/src/banneret/MemoryGitCopy.tsx:125].
4. In a company workspace, the relay must allow it: the copy is allowed when the signed capabilities read
   succeeds and either has no `memory` key or has `memory.personalRepo` absent or `true`. Any read failure refuses
   the copy [apps/server/src/banneret/memory/gitCopy.ts:71-80], [apps/server/src/banneret/memory/access.ts:195-209].
5. Clearing the address stops future copies. Existing history stays in the repository.

What is copied [apps/server/src/banneret/memory/gitCopy.ts:376-493]:

- Workspace notes go to `<storeHash>/workspace/note-<key>.md`.
- Project notes go to `<storeHash>/project/<projectHash>/note-<key>.md`. In a company workspace they are
  copied only when the person ticks project notes.
- Confirmed Personal notes go to the person's own Git copy under `personal/`, outside the workspace folders.
  They never go to the relay or a workspace store ([Memory boxes](memory.md#memory-boxes)).
- Pending proposals stay local. Sync leaves an existing copy of the same note alone until review.
- Each folder of an unencrypted copy gets a `MEMORY.md` index of links.
- The commit is "memory: update notes" by "Banneret Hub <memory@localhost>", pushed to the default branch.
- Git runs with hooks off, redirects refused, no prompts, a 60 s timeout, in a temporary bare clone
  [apps/server/src/banneret/memory/gitCopy.ts:31-69, 209-278].

| Per-note sync state                      | Condition                                    | Action                                                                                                                          | Source                                               |
| ---------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Same                                     | Local and remote hashes equal                | Remember both                                                                                                                   | [apps/server/src/banneret/memory/gitCopy.ts:423-426] |
| Local ahead                              | Remote equals the last remote; local changed | Push local (or delete remote)                                                                                                   | [apps/server/src/banneret/memory/gitCopy.ts:427-430] |
| Remote ahead                             | Remote changed; local unchanged              | Local note replaced by a proposal "Copied from your private repository." with its stored fields restored                        | [apps/server/src/banneret/memory/gitCopy.ts:431-462] |
| Both changed                             | Remote and local both changed                | Proposal "Both copies changed. Choose the text to keep." with the remote text as the alternative; the key is held as a conflict | [apps/server/src/banneret/memory/gitCopy.ts:435-458] |
| Deleted on one side, edited on the other | none                                         | Proposal "Git conflict. One copy was deleted. …"                                                                                | [apps/server/src/banneret/memory/gitCopy.ts:444-448] |
| Conflict held                            | Person confirms the proposal                 | Conflict cleared; next sync pushes                                                                                              | [apps/server/src/banneret/memory/syncState.ts:11]    |

When it runs: 1,200 ms after a note change in that store, on **Sync now**, and on save
[apps/server/src/banneret/memory/access.ts:224], [apps/server/src/banneret/memory/repoSync.ts:93-107].
A change waiting out those 1,200 ms is also marked in the store, per project. If the Hub stops first, the copy is
made 1,200 ms after that project next opens memory [apps/server/src/banneret/memory/repoSync.ts],
[apps/server/src/banneret/memory/syncState.ts]. A copy that fails clears the mark, and its message stays.
Syncs of one store are serialised. The last status message is stored and shown [apps/server/src/banneret/memory/repoSync.ts:80-92].
A remote note with a bad name, key or scope stops the sync with an error [apps/server/src/banneret/memory/gitCopy.ts:292-293, 433-434].

#### Encrypted Git copy

The **Private Git repository** row in **Memory copies** offers **Encrypt…** and shows where the copy stands;
`memory.gitCopyKey` sets it up, unlocks it and changes its key [apps/web/src/banneret/MemoryGitCopy.tsx:61].
An unencrypted copy stays a choice, labelled _Unencrypted_.

| Row shows               | When                                                    | Action on the row                          |
| ----------------------- | ------------------------------------------------------- | ------------------------------------------ |
| No state                | No address is saved                                     | none                                       |
| Unencrypted             | An address, never encrypted                             | **Encrypt…**                               |
| Encrypted               | This machine holds the key                              | **Sync now**, **Change phrase…**           |
| Locked on this computer | The repository is encrypted and this machine has no key | **Unlock…**                                |
| Stopped, not encrypted  | The repository lost its encryption                      | **Set up again…**                          |
| Stopped, file changed   | A note file was changed outside the app                 | **Try again**                              |
| Stopped, newer version  | A newer Hub encrypted it                                | **Update Banneret Hub** (Settings → About) |

The state is the saved address plus what `memory.gitCopyKey` reports: the key this machine holds and, from the
last sync, why copying stopped [apps/web/src/banneret/gitCopyView.ts:7],
[apps/server/src/banneret/memory/repoSync.ts:48]. Any other failed sync shows its message under the row.

- **One key per repository.** `banneret-encryption.json` at the root marks the repository as encrypted. It holds
  an envelope v1 with the salt and no note, used to check a phrase [apps/server/src/banneret/memory/gitCopyCrypto.ts:9-39].
- **Files.** Each note is `<folder>/note-<id>.sealed`, an envelope v1 as in the relay copy. The ID is an HMAC of
  folder and note key under a key derived from the copy key, so file names say nothing and one note has one file.
  There is no `MEMORY.md`. Folder names, the number of notes, their sizes and commit times stay visible
  [apps/server/src/banneret/memory/gitCopyCrypto.ts:41-76].
- **Setup.** A new recovery phrase is shown once and changes nothing until the person says they saved it.
  Then one commit encrypts every note file the repository holds and removes the indexes. Earlier commits keep
  the plaintext they already had [apps/server/src/banneret/memory/gitCopy.ts:305-349].
- **Change the key.** The same steps with a new phrase, from a machine that holds the current key. The machine
  forgets the old key. The old phrase still opens earlier commits.
- **Unlock.** Another machine, or one that has not seen the new key, enters the phrase. A wrong phrase changes
  nothing.
- **Never plaintext.** A machine that cannot open the marker writes nothing. So does a machine that saw the
  repository encrypted and no longer finds the marker. Turning the Git copy off (clearing the address) is what
  ends the requirement [apps/server/src/banneret/memory/gitCopy.ts:361-375].

| Repository         | This store                 | Sync does                                       |
| ------------------ | -------------------------- | ----------------------------------------------- |
| No marker          | Never saw it encrypted     | Plaintext copy                                  |
| No marker          | Requires encryption        | Writes nothing; asks to set up encryption again |
| Marker             | Holds the key for its salt | Encrypted copy                                  |
| Marker             | No key, or another salt    | Writes nothing; asks for the recovery phrase    |
| Marker, newer form | Any                        | Writes nothing; asks to update Banneret Hub     |
| Altered note file  | Holds the key              | Writes nothing and imports nothing              |

### Relay copy

The [relay copy contract](../../banneret/relay-v1/memory-copies.md) defines signed capabilities,
a list and note resource scoped to the authenticated person ID, and a versioned ciphertext envelope. The fake relay implements
the contract for conformance.

Settings → Memory → **Memory copies** lists the copy destinations: **Company relay**,
[**Private Git repository**](#encrypted-git-copy), and **Recovery** while the relay copy is off. The section shows before an orchestrator
is chosen, with no actions until one is. The relay copy can be set up only when the relay's signed capabilities
have `memory.relayCopy` true and envelope version 1; otherwise its row says it is not offered.

- **Setup.** If the relay already holds notes for this person, setup refuses and points to **Restore copy**.
  Otherwise the Hub generates a recovery phrase (30 symbols from a 32-symbol alphabet, 150 bits, in six groups),
  a fresh salt, and the Argon2id key. It returns the phrase once and holds only the key in memory for 15 minutes.
  After the person ticks "I saved the phrase somewhere private", the key goes to the Hub's secret store and the
  first sync runs.
- **The phrase.** Never stored (file, database, log or secret store) and never sent to the relay. It crosses only
  the Hub's own RPC, typed as a redacted value. The secret store holds the 32-byte derived key, named by a hash of
  the store, relay and salt.
- **What is copied.** Confirmed workspace notes, each sealed with envelope v1 under a note ID assigned once. The
  plaintext is the same Markdown-with-frontmatter as the Git copy. Proposals and project notes stay local.
- **Restore.** The person types the phrase; the Hub reads the salt from a relay note, derives the key and
  previews: notes to restore, already here, differing (to memory review), only here (to upload), unreadable.
  **Restore notes** imports. A local note is never replaced: a differing one becomes a review proposal with the
  relay text as the alternative. A wrong phrase opens nothing and changes nothing.
- **Turn off** pauses sync and keeps the copy and key. **Remove relay copy** is separate: a conditional delete of
  every relay note, then the Hub forgets the key and baseline. Local notes stay on every machine: a note missing from the relay (read back as 404) becomes a memory review proposal, never a delete; relay backups may still hold
  encrypted copies.

| Per-note sync state                      | Condition                                       | Action                                                                                        |
| ---------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Same                                     | Relay revision and local content match baseline | Nothing                                                                                       |
| Local ahead                              | Relay revision unchanged; local content changed | Conditional PUT (or DELETE)                                                                   |
| Relay ahead                              | Relay revision changed; local unchanged         | Local note replaced with the relay's, stored fields restored ("Copied from your relay copy.") |
| Both changed                             | Relay and local both changed                    | Proposal "This note changed on two machines." with the relay text as the alternative          |
| Edited on one side, deleted on the other | none                                            | Proposal "One machine edited this note and another deleted it. …"                             |
| Unreadable                               | Relay note fails authentication                 | Skipped and counted; never imported, deleted or overwritten                                   |
| Answer lost or 412                       | A write's answer is lost or the revision moved  | Baseline kept; the next sync reads the note and reconciles                                    |

Content equality ignores use counts and timestamps. Relay conflicts share the Git copy's conflict hold, so a key
under review syncs to neither. Sync runs 1,200 ms after a note change, on **Sync now**, and after setup, restore
or turning on. Syncs of one store are serialised.

**A full copy.** The relay caps each person's copy
([contract](../../banneret/relay-v1/memory-copies.md#capacity)). When it refuses a note with 409 `capacity`, that
sync sends no further note, and the row reads "Your private memory copy is full. Remove notes or ask an admin,
then sync again." A note change starts no sync while it reads so; **Sync now** tries again, deletes first
[apps/server/src/banneret/memory/relayCopyService.ts].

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

- `memory.relayCopy` RPC: read, setup, confirm, cancel, unlock, restore, sync, pause, resume, remove.
- Relay `/relay/v1/memory/notes` through the signed device client (`signedMemoryCopy`).
- `memory.repoSetting`, `memory.setRepo`, `memory.gitCopyKey` (read, setup, rotate, confirm, cancel, unlock) and
  `memory.sync` RPCs [apps/server/src/banneret/lease/LeaseService.ts:1562-1603].
- `memory.preferences` / `memory.configure` carry the folder list [apps/server/src/banneret/lease/LeaseService.ts:805-852].
- Relay `GET /relay/v1/capabilities` may carry `memory.personalRepo` [apps/server/src/banneret/memory/gitCopy.ts:71-80].

## Mechanism and shipped defaults

| Setting or rule                                | Kind           | Shipped value                                                 | Where it is set              | Source                                                                                    |
| ---------------------------------------------- | -------------- | ------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------- |
| Relay copy                                     | mechanism      | off; offered only when the relay advertises it                | Memory copies settings       | [apps/server/src/banneret/memory/relayCopyService.ts]                                     |
| Relay copy is encrypted; phrase never kept     | safety         | on                                                            | code                         | [apps/server/src/banneret/memory/copyCrypto.ts]                                           |
| Git copy                                       | mechanism      | off (no URL)                                                  | orchestrator memory settings | [apps/server/src/banneret/memory/gitCopy.ts:358]                                          |
| A GitHub repository must be private and theirs | safety         | on                                                            | code                         | [apps/server/src/banneret/memory/gitCopy.ts:125-132]                                      |
| Other hosts: a plugin check or a confirmation  | safety         | on                                                            | plugin, or confirm on save   | [apps/server/src/banneret/memory/gitCopy.ts:152-171]                                      |
| Company copy permission `memory.personalRepo`  | mechanism      | allowed when absent; refused when the capabilities read fails | relay capabilities           | [apps/server/src/banneret/memory/gitCopy.ts:71-80]                                        |
| Project notes in a company copy                | mechanism      | off                                                           | person's tick                | [apps/server/src/banneret/memory/gitCopy.ts:384]                                          |
| Git copy encryption                            | mechanism      | off; the unencrypted state is disclosed                       | `memory.gitCopyKey`          | [apps/server/src/banneret/memory/gitCopyCrypto.ts]                                        |
| Knowledge folders                              | mechanism      | none                                                          | Memory preferences           | [docs/banneret/knowledge-and-corrections.md:3]                                            |
| Relay knowledge repository                     | policy in code | fixed repository name; organisation fixed in link parsing     | code                         | [relay internal/hub/github/kb_archive.go:34], [relay internal/hub/knowledge/index.go:252] |

## Known gaps

- Encrypting a Git copy does not rewrite its plaintext history, and a Hub older than this feature can still add
  plaintext in a folder the repository did not have. Changing the relay copy's key or phrase is not built. See
  [Encrypt memory copies with a recovery phrase](../prd/PRD-MEM-encrypted-memory-copies.md).
- The derived key sits in the Hub's own secret store (a private folder), not an operating system keychain.
- The relay copy holds workspace notes only. Agent decision: project notes belong to the project's own copies.
- The relay knowledge browser downloads a fixed repository name from the configured organisation
  [relay internal/hub/github/kb_archive.go:34], and its link parser and head read use a fixed organisation and
  repository [relay internal/hub/knowledge/index.go:252],
  [relay cmd/hub/knowledge_publish.go:19]. Covered by PRD-PLUG-neutral-1-provider-seams ([providers](providers.md)).
- A Git copy interrupted by a restart waits for that project to open memory again; nothing resumes it at server
  start. The relay copy's wait is still held in memory only, so a restart inside its 1.2 s drops it until the next
  change or **Sync now** [apps/server/src/banneret/memory/relayCopyService.ts].

## Decisions

- [MEM-01 Memory is an added layer](../decisions/MEM-01-memory-is-an-added-layer.md)
