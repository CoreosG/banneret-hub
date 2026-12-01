# PRD-MEM: AGENTS.md as the one instructions source, with a per-machine opt-in

## Status

Pending approval. Not built.

## Current behaviour

- The Hub writes no instruction file and changes no provider setting [docs/banneret/provider-profiles.md:7].
- No code creates shims, backups, or a per-machine opt-in state (none under `apps/server/src/banneret`).
- The switch notice lists file names from profiles but does not check which exist
  [docs/banneret/provider-profiles.md:17]. There is no "What this chat follows" view.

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
  the person confirms. In a repository there is no merge offer; differing files only raise a notice.
- R7. **Edits are never overwritten.** An edited shim raises a card (move to `AGENTS.md`, keep for this
  provider, discard). "Keep in step automatically" may rewrite only a shim or a Hub-marked block.
- R8. **Checks (read-only, any machine).** Provider-only text in `AGENTS.md`; a chain over the provider's size
  limit; files a provider will not load from where it started; both `CLAUDE.md` and `AGENTS.md` differing.
- R9. **What this chat follows.** One resolver lists, per thread and provider, the instruction files loaded,
  their order, size and state, and which memory sources are on. It feeds a group in the Memory strip, the
  switch notice and an Instructions section in Settings → Memory. No new page.
- R10. Every provider is described by its profile. Nothing names Claude or Codex in the logic. A provider
  whose profile lacks a fact gets less, shown plainly.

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

## Open points

- A machine may want `CLAUDE.md` as its source instead (copy kept in a marked block for providers that cannot
  import). Proposed in the design but not part of the standard in
  [MEM-04](../decisions/MEM-04-one-instructions-source.md); agent decision, pending approval: leave out until asked.
- The opt-in state table (off, previewed, applied, undone; 30-day backup retention), the shim state table and the
  drift table in the design are agent design, not approved separately (agent decision, pending approval to adopt them as the
  starting design).
- Codex facts marked unknown in its profile (size-cap semantics, imports) need measuring.

## Folds into

[map/skills-and-instructions.md](../map/skills-and-instructions.md).
