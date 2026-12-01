# PRD-MACH-worktree-janitor: worktrees never fill a machine's disk

## Status

Pending approval. Partly built.

## Current behaviour

- Upstream T3's storage cleanup already removes worktrees by rule: inactive N days, N days after settling, PR
  merged, thread deleted, settled with no new commits [packages/contracts/src/settings.ts:1372-1387;
  docs/user/project-settings.md:36-45]. It runs at start, on change and hourly [apps/server/src/storageCleanup.ts:2298].
- It keeps active sessions, shared worktrees, worktrees with local changes (default "Uncommitted changes"), paused
  rebases, and detached heads with commits found nowhere else [project-settings.md:41; storageCleanup.ts:771-800].
- Removal keeps the branch [storageCleanup.ts:774]. A worktree whose branch has commits not on any remote can
  still be removed by the inactive or settled rule; only submodules are checked for commits not on a remote
  [storageCleanup.ts:1021-1039].
- **Keep worktrees with local changes** also offers `tracked-changes`, under which a worktree holding only
  untracked files can be removed [packages/contracts/src/settings.ts:1182-1186; apps/server/src/storageCleanup.ts:1052, 1253-1254].
- Every rule ships **off**; the fork sets no default [settings.ts:1376-1382; nothing under apps/server/src/banneret
  sets `storageCleanup`].
- Kept worktrees appear only in the manual **Delete now** report. Nothing reaches Needs you.
- Machine resources show disk use for the viewer's own Linux machine only; macOS and Windows read "not measured",
  and no reading counts worktrees [packages/contracts/src/banneretResources.ts:10, 18-23].

## Requirements

- **R1 (safety).** The fork ships worktree cleanup on, so worktrees cannot fill a disk. It is set at the
  environment level, with these values: remove on PR merge or close; remove when the thread is settled
  (`worktreeSettledAfterDays: 0`); remove clean worktrees idle for 7 days (`worktreeAfterDays: 7`); remove with
  deleted threads. Agent decision, pending approval: 7 days.
- **R2 (safety).** A worktree is never removed automatically when it has uncommitted changes, untracked files, or
  commits on its branch that no remote-tracking ref holds, whatever **Keep worktrees with local changes** says.
  This adds the branch check to the existing rules.
- **R3 (mechanism).** Each worktree kept by R2 for longer than the idle rule shows one Needs-you item for its owner
  on that machine, with three actions:
  - **Keep:** do not ask again until it changes;
  - **Archive patch:** save its uncommitted changes and unpushed commits as a patch file under the home, then remove
    the worktree;
  - **Delete:** remove the worktree and its local-only branch after a confirm.
- **R4 (mechanism).** The Machines dialog shows one disk line per own machine: free space on the disk that holds
  the worktree folder, and the total size of that machine's worktrees. It works on Linux, macOS and Windows.
- **R5 (mechanism).** An agent's worktree is removed when its pull request merges or closes, subject to R2, using
  the work-tracker seam (GitHub is the shipped adapter), not only a GitHub squash-merge check.

## Acceptance criteria

1. On a fresh install, **Settings → Worktrees → Cleanup** shows cleanup on with the R1 values.
2. A clean worktree whose branch is fully pushed and idle 8 days is removed on the next hourly run.
3. A worktree with one local-only commit and no edits is never removed automatically, whatever its age.
4. After the idle period, that worktree shows a Needs-you item with Keep, Archive patch and Delete.
5. Archive patch leaves a patch file that `git apply` / `git am` restores, then the worktree is gone.
6. Closing a PR without merging removes the clean worktree of its thread on the next run.
7. The Machines dialog shows free disk and worktree total for each own machine on all three OSes.

## Mechanism vs default

R3–R5 are mechanisms available to every company. R1 is a safety limit: it ships on with these values, and a
person or project may change a value or set a removal rule off. R2 is a fixed rule, not a safety limit; no setting
changes it: dirty or unpushed work is never removed automatically.

## Out of scope

- Triage of worktrees that already exist on a machine (an operations job).
- Agent instructions to remove one's own worktree (company skills, MEM).

## Open points

- A squash-merged pull request whose remote branch was deleted leaves branch commits that no remote-tracking ref
  holds, so R2 keeps that worktree and R3 asks about it. Whether R5 may treat a merged pull request's commits as
  pushed is open.
- Where the archived patch is stored and for how long. Agent decision, pending approval: `~/.banneret/archive/worktrees/`, kept
  until the person deletes it.

## Folds into

[map/machines-and-environments.md](../map/machines-and-environments.md), section Worktrees.

## Sources

storageCleanup.ts; settings.ts; project-settings.md:33-45; banneretResources.ts.
