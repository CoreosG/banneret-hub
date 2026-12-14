# PRD-MACH-worktree-janitor: worktrees never fill a machine's disk

## Status

Approved PRD · 2026-12-01. Partly built.

## Current behaviour

- R1 to R5 are in the code ([map/machines-and-environments.md](../map/machines-and-environments.md),
  "Worktrees").
- On Windows, Janitor.test.ts reads free space and totals the default, current and previous folders.
  disk.test.ts checks hard links and junctions without Developer Mode. WorktreeNeeds.browser.test.tsx
  checks the Machines line with simulated readings. A Windows Chromium run with a local Hub, release
  version metadata and a test relay showed 0 B on an empty machine and 16.0 MiB with a 16 MiB file.
  That run covered one local machine. It did not exercise a packaged desktop or remote peers.
- On macOS the cleanup, janitor and disk tests run on a real Mac in the **Banneret macOS tests** workflow, which
  runs on demand only [.github/workflows/banneret-macos-tests.yml].
- macOS deletes a file that is open, so the running-process check (`lsof`, with no off switch) is what keeps a
  worktree in use, from automatic cleanup and from **Archive patch** and **Delete**
  [apps/server/src/banneret/worktrees/openFiles.macos.test.ts]
  [apps/server/src/banneret/worktrees/processes.test.ts].
- Windows has a running-process check that is off unless the server's environment has
  `BANNERET_WINDOWS_PROCESS_CHECK=1` [apps/server/src/banneret/worktrees/windowsProcesses.ts]. With it on, a test
  on Windows keeps a worktree a real program works in. It does not see open files.
- A file a program holds open on Windows can stop automatic cleanup partway. Cleanup then puts the tracked files
  back and removes the worktree on a later run; **Archive patch** and **Delete** remove nothing
  [apps/server/src/banneret/worktrees/openFiles.windows.test.ts]. This test runs only through the manual
  **Windows Tests** workflow.
- The same holds for each checkout of a multi-repository task folder
  [apps/server/src/banneret/worktrees/taskFolderPutBack.test.ts]. A checkout already removed from inside another
  stays removed.
- A worktree with submodules is removed with `--force`, which skips Git's own check, so the Hub looks for unsaved
  work in the worktree and each submodule again right before [apps/server/src/banneret/worktrees/guard.ts].
- Agent decision, pending review: the settings schema keeps "off" as each rule's own default, and the shipped
  values are written once at first start. Settings are stored only where they differ from the schema, so changing
  the schema would turn cleanup back on for everyone who had turned it off.

## Requirements

- **R1 (safety).** The fork ships worktree cleanup on, so worktrees cannot fill a disk. It is set at the
  environment level, with these values: remove on PR merge or close; remove when the thread is settled
  (`worktreeSettledAfterDays: 0`); remove clean worktrees idle for 7 days (`worktreeAfterDays: 7`); remove with
  deleted threads.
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

## Settled points

- The archived patch is stored in `~/.banneret/archive/worktrees/` and kept until the person deletes it.
- Criterion 6 stands: pushed work that is not merged does not keep a worktree. Automatic cleanup never deletes a
  branch, so the commits stay on the remote and on the local branch.
- R2's "untracked files" are the untracked files Git does not ignore. Ignored files (build output, `.env` copies)
  are removed with the worktree, as Git treats them as disposable. **Archive patch** and **Delete** say that ignored
  files are not saved.
- Criterion 5: a file with CRLF line endings needs `git am --keep-cr`, because plain `git am` strips them.
- **Delete** saves the same patch before it removes the worktree, and removes without `--force`.

## Open points

- Agent decision, pending review: the Windows process check ships off, because it reads other processes' memory,
  which antivirus or anti-cheat software may object to.
- Agent decision, pending review: on Windows "inside" means working directory, executable or command line; open
  files are not checked.
- Agent decision, pending review: after a removal that stops partway, cleanup puts back the tracked files rather
  than first moving the folder to see whether Windows allows it. Ignored files already deleted are not recovered.
- Agent decision, pending review: after **Archive patch** or **Delete** stops partway, the worktree is left at its
  last commit; the saved changes stay in the patch and are not applied again.
- Agent decision, pending review: the macOS job is manual-only (Actions minutes); Linux CI covers the lsof decoding
  through the escaped-output test.
- A squash-merged pull request whose remote branch was deleted leaves branch commits that no remote-tracking ref
  holds, so R2 keeps that worktree and R3 asks about it. Whether R5 may treat a merged pull request's commits as
  pushed is open.

## Folds into

[map/machines-and-environments.md](../map/machines-and-environments.md), section Worktrees.

## Sources

storageCleanup.ts; settings.ts; project-settings.md:33-45; banneretResources.ts.
