// oxlint-disable effecttsgo/node-builtin-import -- a bounded, read-only walk of one project folder.
// Banneret Hub: the folders below a project's root that hold a provider's own instructions file, so
// the project merge covers them too (docs/hub/map/skills-and-instructions.md#a-projects-files).
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const git = NodeUtil.promisify(NodeChildProcess.execFile);
// A large project must not make opening the settings walk all of it.
const maxEntries = 20_000;
const maxDepth = 8;
const maxFolders = 50;

/** The ones git ignores. None where there is no repository. */
async function ignored(root: string, folders: ReadonlyArray<string>) {
  if (!folders.length) return new Set<string>();
  const asking = git(
    "git",
    ["-c", "core.fsmonitor=false", "-C", root, "check-ignore", "-z", "--stdin"],
    {
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    },
  );
  // Outside a repository git can exit before it has read the list.
  asking.child.stdin?.on("error", () => {});
  asking.child.stdin?.end(
    folders
      .map((folder) => `${NodePath.relative(root, folder).replaceAll(NodePath.sep, "/")}\0`)
      .join(""),
  );
  // It fails when nothing is ignored, too.
  const { stdout } = await asking.catch(() => ({ stdout: "" }));
  return new Set(stdout.split("\0").flatMap((path) => (path ? [NodePath.join(root, path)] : [])));
}

/**
 * Folders under `root` holding a file with one of `names`, those nearest the root first. Hidden and
 * linked folders, `node_modules`, other repositories and folders git ignores are not looked into.
 */
export async function foldersBelow(root: string, names: ReadonlySet<string>) {
  const found: string[] = [];
  let left = maxEntries;
  let level = [root];
  for (let depth = 0; names.size && depth <= maxDepth && level.length && left > 0; depth++) {
    const next: string[] = [];
    for (const folder of level) {
      if (left <= 0 || found.length >= maxFolders) break;
      const entries = await NodeFSP.readdir(folder, { withFileTypes: true }).catch(() => []);
      left -= entries.length;
      if (folder !== root) {
        // Another repository's files are its own.
        if (entries.some((entry) => entry.name === ".git")) continue;
        if (entries.some((entry) => entry.isFile() && names.has(entry.name))) found.push(folder);
      }
      for (const entry of entries)
        if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules")
          next.push(NodePath.join(folder, entry.name));
    }
    const skip = await ignored(root, next);
    level = next.filter((folder) => !skip.has(folder)).sort();
  }
  return found;
}
