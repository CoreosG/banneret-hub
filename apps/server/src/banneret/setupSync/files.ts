import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { safeText, type SetupFile, type SetupReader } from "./adapters.ts";

const git = NodeUtil.promisify(NodeChildProcess.execFile);
const maxFileBytes = 512 * 1024;
const managed = /(?:banneret|relay)[- _](?:managed|generated)|canonical[- _]instructions/i;
const flags =
  NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK;

function code(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

async function validate(path: string) {
  const parent = NodePath.dirname(path);
  if (parent !== path) await validate(parent);
  const info = await NodeFSP.lstat(path);
  if (info.isSymbolicLink()) throw new Error("protected");
  return info;
}

async function untracked(root: string | null, path: string) {
  if (!root) return;
  await validate(root);
  // A non-Git project has no index. Other Git failures leave the destination protected.
  const inside = await git("git", ["-C", root, "rev-parse", "--show-toplevel"]).catch(
    (error: unknown) => {
      const stderr = (error as { stderr?: string }).stderr;
      if (stderr?.includes("not a git repository")) return null;
      throw new Error("protected");
    },
  );
  if (!inside) return;
  const gitRoot = inside.stdout.trim();
  const relative = NodePath.relative(gitRoot, path);
  if (relative.startsWith("..") || NodePath.isAbsolute(relative)) throw new Error("protected");
  const { stdout } = await git("git", [
    "--literal-pathspecs",
    "-C",
    gitRoot,
    "ls-files",
    "-z",
    "--",
    relative,
  ]);
  if (stdout) throw new Error("protected");
}

export interface SetupFiles extends SetupReader {
  replace(change: SetupFile): Promise<void>;
}

export function nativeFiles(root: string | null, platform: NodeJS.Platform): SetupFiles {
  async function read(path: string) {
    await untracked(root, path);
    try {
      const info = await validate(path);
      if (!info.isFile() || info.nlink !== 1 || info.size > maxFileBytes)
        throw new Error("protected");
      const file = await NodeFSP.open(path, flags);
      try {
        const opened = await file.stat();
        const current = await validate(path);
        if (
          opened.ino !== current.ino ||
          opened.dev !== current.dev ||
          opened.nlink !== 1 ||
          opened.ino !== info.ino ||
          opened.dev !== info.dev ||
          opened.size > maxFileBytes
        ) {
          throw new Error("protected");
        }
        const buffer = Buffer.alloc(maxFileBytes + 1);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead > maxFileBytes) throw new Error("protected");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, bytesRead),
        );
        if (managed.test(text)) throw new Error("protected");
        return text;
      } finally {
        await file.close();
      }
    } catch (error) {
      if (code(error) === "ENOENT") return null;
      throw error;
    }
  }

  return {
    read,
    async list(path) {
      try {
        const directory = await validate(path);
        if (!directory.isDirectory()) throw new Error("protected");
        return (await NodeFSP.readdir(path)).sort();
      } catch (error) {
        if (code(error) === "ENOENT") return [];
        throw error;
      }
    },
    async replace({ path, before, after }) {
      if ((await read(path)) !== before) throw new Error("changed");
      // A regular rename has no expected-version precondition.
      if (before !== null || after === null || platform !== "linux") {
        throw new Error("unguarded");
      }
      if (!safeText(after)) throw new Error("unsafe");
      const parent = NodePath.dirname(path);
      const segments = parent.slice(1).split(NodePath.sep);
      let directory = await NodeFSP.open("/", flags | NodeFSP.constants.O_DIRECTORY);
      try {
        for (const segment of segments) {
          const child = `/proc/self/fd/${directory.fd}/${segment}`;
          await NodeFSP.mkdir(child, { mode: 0o700 }).catch((error: unknown) => {
            if (code(error) !== "EEXIST") throw error;
          });
          const next = await NodeFSP.open(child, flags | NodeFSP.constants.O_DIRECTORY);
          await directory.close();
          directory = next;
        }
        const anchored = `/proc/self/fd/${directory.fd}`;
        if ((await NodeFSP.readlink(anchored)) !== parent) throw new Error("changed");
        const temporary = `${anchored}/.hub-sync-${NodeCrypto.randomUUID()}`;
        const file = await NodeFSP.open(temporary, "wx", 0o600);
        try {
          await file.writeFile(after);
          await file.sync();
          await untracked(root, path);
          if ((await NodeFSP.readlink(anchored)) !== parent) throw new Error("changed");
          // link fails if an editor created the destination after preview.
          await NodeFSP.link(temporary, `${anchored}/${NodePath.basename(path)}`).catch(
            (error: unknown) => {
              if (code(error) === "EEXIST") throw new Error("changed");
              throw error;
            },
          );
          await directory.sync();
        } finally {
          await file.close();
          await NodeFSP.unlink(temporary);
        }
      } finally {
        await directory.close();
      }
    },
  };
}
