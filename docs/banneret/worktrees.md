# Worktree cleanup

Banneret Hub ships worktree cleanup on, so worktrees do not fill a disk. This page covers what differs from
upstream's [storage cleanup](../user/project-settings.md#storage-cleanup).

## The rules it ships with

In **Settings → Worktrees → Cleanup**, a worktree is removed:

- when its pull request merges or closes (the thread settles, and settled worktrees are removed on the next
  run);
- when its thread is settled;
- when it has been idle for 7 days;
- when its thread is deleted.

You, or a project, can change any of these or turn them off. They are set once. A rule you turn off stays
off. If you had already turned a cleanup rule on, your settings are left as they were. If **Keep worktrees
with local changes** was set to **Edited tracked files** with every rule off, it is reset to **Uncommitted
changes** when the rules come on.

## What is never removed automatically

No setting changes this. A worktree stays when it has:

- uncommitted changes, or untracked files that Git does not ignore;
- commits that no remote-tracking branch holds, including commits of a squash-merged branch that was deleted
  on the remote;
- on Linux and macOS, a running process with its working directory, program or an open file inside it, or any
  doubt about that.

Ignored files, such as build output or a copied `.env`, are removed with the worktree and are not saved.

Pushed work that is not merged does not keep a worktree. This includes a pull request closed without merging.
The cleanup rules never delete the branch, so the commits stay on it and on the remote.

On Windows, running programs are not looked for. A running thread, an open terminal or an open agent session
still keeps the worktree.

A thread without a project has a plain folder. Cleanup keeps it while it holds anything other than
`node_modules`, whatever **Keep worktrees with local changes** says.

## Worktrees that wait for you

An idle worktree with unsaved work appears in **Needs you**:

- **Keep**: it does not ask again until the worktree changes.
- **Archive patch**: saves the unpushed commits and uncommitted changes under
  `~/.banneret/archive/worktrees/`, then removes the worktree. The branch stays. Ignored files are not saved.
- **Delete**: saves the same patch, removes the worktree, and deletes its branch if the branch was never
  pushed.

Patches are kept until you delete them. If the filename includes `-on-` followed by a 12-character commit
ID, start a clean branch at that commit in the original repository. Otherwise the patch includes the
initial commit. Start in a new empty Git repository in that case.

To restore the commits, including empty commits and files with Windows line endings, run the following
with the saved patch path.

```sh
git am --keep-cr --empty=keep "<patch>"
```

To restore just the files, use `git apply --allow-empty "<patch>"`. If a patch cannot hold everything (submodules,
another repository inside, a merge in progress), nothing is removed.

While either action runs, the worktree is at its path plus `.banneret-removing`, so a program that opens it by
its path cannot change it halfway. If the action fails, the worktree is moved back. If the server stops during
the action, it is moved back at the next start. When something else is at the path by then, both folders stay
and the server log names them.

**Settings → Worktrees → Disk use** shows, for each connected machine, what its worktrees use and the free space
on their disk. Linked machines without a direct connection show a note asking you to connect. Searching Settings for "disk" or "storage" finds it. The **Machines** dialog (workspace switcher →
Machines…, for a company workspace) shows the same line for each of your machines. Worktrees with unsaved work
are listed in **Needs you** (sidebar, for a company workspace; or `/needs`). They appear only once a worktree is
kept, so the page has none until then. Every removal is written to the server log.
