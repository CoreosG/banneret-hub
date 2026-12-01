# Worktree cleanup

Banneret Hub ships worktree cleanup on, so worktrees do not fill a disk. This page covers what differs from
upstream's [storage cleanup](../user/project-settings.md#storage-cleanup).

## The rules it ships with

In **Settings → Worktrees → Cleanup**, a worktree is removed:

- when its pull request merges or closes (the thread settles, and settled worktrees are removed on the next
  run, unless their work is unmerged, as below);
- when its thread is settled;
- when it has been idle for 7 days;
- when its thread is deleted.

You, or a project, can change any of these or turn them off. They are set once. A rule you turn off stays
off. If you had already turned a cleanup rule on, your settings are left as they were. If **Keep worktrees
with local changes** was set to **Edited tracked files** with every rule off, it is reset to **Uncommitted
changes** when the rules come on.

## What is never removed automatically

No setting changes this. A worktree stays when it has:

- uncommitted changes or untracked files (ignored files, such as build output, do not count);
- commits that no remote-tracking branch holds, including commits of a squash-merged branch that was deleted
  on the remote;
- work the default branch does not hold yet, even if it is pushed. This includes a pull request closed without
  merging. After a squash or rebase merge, the work counts as merged while merging it again would change
  nothing;
- a running process with its working directory, program or an open file inside it, or any doubt about that.

## Worktrees that wait for you

An idle worktree with unsaved work appears in **Needs you**:

- **Keep**: it does not ask again until the worktree changes.
- **Archive patch**: saves the unpushed commits and uncommitted changes under
  `~/.banneret/archive/worktrees/`, then removes the worktree. The branch stays. When a remote already holds
  everything, there is no patch to save.
- **Delete**: saves the same patch, removes the worktree, and deletes its branch if the branch was never
  pushed.

Patches are kept until you delete them. The 12 characters after `-on-` in a patch's name are the commit it
applies to:

```sh
git checkout --detach <commit>
git am --keep-cr <patch>
```

`git apply <patch>` restores the files without the commits. Ignored files are not saved. If a patch cannot
hold everything (submodules, another repository inside, a merge in progress), nothing is removed.

The **Machines** dialog shows, for each of your machines, what its worktrees use and the free space on
their disk. Every removal is written to the server log.
