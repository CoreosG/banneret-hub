// oxlint-disable effecttsgo/node-builtin-import -- statfs and a byte walk work the same on Linux, macOS and Windows.
// Banneret Hub: free space where worktrees live and what all of them use. Walking every worktree
// takes a while, so one walk runs at a time in the background and its total is reused.
//
// | state             | next call                     | walk ends                |
// | never measured    | starts a walk, total null     | stores total or failure   |
// | walking           | answers the last total        | stores total or failure   |
// | finished, fresh   | answers it                    |                          |
// | finished, stale   | starts a walk, answers it     | replaces it              |
// Nothing is saved: a restart is "never measured".
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { WorktreeDiskUsage } from "@t3tools/contracts";

const FRESH_MS = 10 * 60_000;
const ENTRY_LIMIT = 5_000_000;

/** Bytes on disk under the folders. Links are not followed and a hard-linked file counts once. */
export async function folderBytes(folders: ReadonlyArray<string>): Promise<number> {
  const counted = new Set<string>();
  const roots = new Set<string>();
  for (const folder of folders) {
    const real = await NodeFSP.realpath(folder).catch(() => null);
    if (real !== null) roots.add(real);
  }
  // A worktree folder inside another one is already part of it.
  const pending = [...roots].filter(
    (root) => ![...roots].some((other) => root.startsWith(`${other}${NodePath.sep}`)),
  );
  let bytes = 0;
  let seen = 0;
  while (pending.length > 0) {
    const batch = pending.splice(-16);
    await Promise.all(
      batch.map(async (target) => {
        const stat = await NodeFSP.lstat(target).catch(() => null);
        if (stat === null || stat.isSymbolicLink()) return;
        if (stat.isDirectory()) {
          const names = await NodeFSP.readdir(target).catch(() => []);
          seen += names.length;
          for (const name of names) pending.push(NodePath.join(target, name));
          return;
        }
        if (stat.nlink > 1) {
          const key = `${stat.dev}:${stat.ino}`;
          if (counted.has(key)) return;
          counted.add(key);
        }
        // Windows reports no block count.
        bytes += stat.blocks === undefined || stat.blocks === 0 ? stat.size : stat.blocks * 512;
      }),
    );
    if (seen > ENTRY_LIMIT) throw new Error("too many files to measure");
  }
  return bytes;
}

async function freeBytes(folder: string): Promise<number | null> {
  // The folder may not exist yet; its nearest existing parent is on the same disk.
  for (let target = folder; ; target = NodePath.dirname(target)) {
    const stats = await NodeFSP.statfs(target).catch(() => null);
    if (stats !== null) return stats.bavail * stats.bsize;
    if (NodePath.dirname(target) === target) return null;
  }
}

export function createDiskReader(now: () => number, measure = folderBytes) {
  let last: { bytes: number | null; at: number } | null = null;
  let measuredFolders = "";
  let walking: Promise<void> | null = null;
  const read = async (current: string, all: ReadonlyArray<string>): Promise<WorktreeDiskUsage> => {
    const key = all.join("\0");
    if (key !== measuredFolders) {
      last = null;
      measuredFolders = key;
    }
    if (walking === null && (last === null || now() - last.at >= FRESH_MS))
      walking = Promise.resolve()
        .then(() => measure(all))
        .catch(() => null)
        .then((bytes) => {
          if (key === measuredFolders) {
            last = { bytes, at: now() };
          }
          walking = null;
        });
    const free = await freeBytes(current);
    if (key !== measuredFolders) {
      return { freeBytes: free, worktreesBytes: null, measuring: true };
    }
    const measuring = walking !== null || last === null;
    if (!measuring && last?.bytes === null) throw new Error("Worktree measurement failed");
    return { freeBytes: free, worktreesBytes: last?.bytes ?? null, measuring };
  };
  return { read, settled: () => walking ?? Promise.resolve() };
}
