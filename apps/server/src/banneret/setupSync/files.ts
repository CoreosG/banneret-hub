// @effect-diagnostics nodeBuiltinImport:off -- Exclusive publication and no-follow descriptor reads require native file handles.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import { safeText, type FileStamp, type SetupFile, type SetupReader } from "./adapters.ts";
import { darwinOperation } from "./darwinFiles.ts";
import { fingerprint, sameStamp, writableOn } from "./model.ts";

const git = NodeUtil.promisify(NodeChildProcess.execFile);
const maxFileBytes = 512 * 1024;
const managed = /(?:banneret|relay)[- _](?:managed|generated)|canonical[- _]instructions/i;
// Windows has neither O_NOFOLLOW nor O_NONBLOCK; `validate` and the identity checks reject links there.
const flags =
  NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK;

function code(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export async function validate(path: string) {
  const parent = NodePath.dirname(path);
  if (parent !== path) await validate(parent);
  const info = await NodeFSP.lstat(path, { bigint: true });
  if (info.isSymbolicLink()) throw new Error("protected");
  return info;
}

export async function openDirectory(path: string, create = false) {
  const segments = path.slice(1).split(NodePath.sep).filter(Boolean);
  let directory = await NodeFSP.open("/", flags | NodeFSP.constants.O_DIRECTORY);
  try {
    for (const segment of segments) {
      const child = `/proc/self/fd/${directory.fd}/${segment}`;
      if (create) {
        await NodeFSP.mkdir(child, { mode: 0o700 }).catch((error: unknown) => {
          if (code(error) !== "EEXIST") throw error;
        });
      }
      const next = await NodeFSP.open(child, flags | NodeFSP.constants.O_DIRECTORY);
      await directory.close();
      directory = next;
    }
    const anchored = `/proc/self/fd/${directory.fd}`;
    if ((await NodeFSP.readlink(anchored)) !== path) throw new Error("changed");
    return { directory, anchored };
  } catch (error) {
    await directory.close();
    if (code(error) === "ELOOP" || code(error) === "ENOTDIR") {
      throw new Error("protected", { cause: error });
    }
    throw error;
  }
}

async function untracked(path: string) {
  let directory = NodePath.dirname(path);
  while (true) {
    try {
      if (!(await validate(directory)).isDirectory()) throw new Error("protected");
      break;
    } catch (error) {
      if (code(error) !== "ENOENT") throw error;
      directory = NodePath.dirname(directory);
    }
  }
  const opts = ["-c", "core.fsmonitor=false", "-C", directory];
  try {
    const { stdout } = await git(
      "git",
      [...opts, "--literal-pathspecs", "ls-files", "-z", "--", NodePath.relative(directory, path)],
      { windowsHide: true },
    );
    if (stdout) throw new Error("protected");
  } catch (error) {
    if (!(error as { stderr?: string }).stderr?.includes("not a git repository"))
      throw new Error("protected", { cause: error });
  }
}

export interface SetupFiles extends SetupReader {
  replace(change: SetupFile, journal: (stamp: FileStamp | null) => Promise<void>): Promise<void>;
}

export function nativeFiles(
  root: string | null,
  platform: NodeJS.Platform,
  invocation?: SelfInvocation,
  /** Writes files a repository tracks too. Only for a change its person previewed and asked for. */
  { writeTracked = false } = {},
): SetupFiles {
  const guardTracked = (path: string) => (writeTracked ? Promise.resolve() : untracked(path));

  async function read(path: string, { allowTracked = writeTracked } = {}) {
    if (root && !allowTracked) await untracked(path);
    try {
      const info = await validate(path);
      if (!info.isFile() || info.nlink !== 1n || info.size > maxFileBytes)
        throw new Error("protected");
      const parent = platform === "linux" ? await openDirectory(NodePath.dirname(path)) : null;
      const anchored = parent ? `${parent.anchored}/${NodePath.basename(path)}` : path;
      const file = await NodeFSP.open(anchored, flags).finally(() => parent?.directory.close());
      try {
        const opened = await file.stat({ bigint: true });
        const current = await validate(path);
        if (
          opened.ino !== current.ino ||
          opened.dev !== current.dev ||
          opened.nlink !== 1n ||
          opened.ino !== info.ino ||
          opened.dev !== info.dev ||
          opened.size > maxFileBytes
        ) {
          throw new Error("protected");
        }
        const buffer = Buffer.alloc(maxFileBytes + 1);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead > maxFileBytes) throw new Error("protected");
        const bytes = buffer.subarray(0, bytesRead);
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        if (managed.test(text)) throw new Error("protected");
        const version = await file.stat({ bigint: true });
        if (opened.mtimeNs !== version.mtimeNs || opened.size !== BigInt(bytesRead)) {
          throw new Error("changed");
        }
        return { text, stamp: stamp(bytes, version) };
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
        if (platform !== "linux") return (await NodeFSP.readdir(path)).sort();
        const { directory: handle, anchored } = await openDirectory(path);
        try {
          return (await NodeFSP.readdir(anchored)).sort();
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (code(error) === "ENOENT") return [];
        throw error;
      }
    },
    async replace({ path, expected, after, restore }, journal) {
      if (!writableOn(platform)) throw new Error("unguarded");
      if (after !== null && !safeText(after)) throw new Error("unsafe");
      await guardTracked(path);
      const parent = NodePath.dirname(path);
      if (platform !== "linux") {
        if (!invocation) throw new Error("unguarded");
        if (expected === null && after !== null) await createDirectories(parent, invocation);
        const directory = await validate(parent);
        await darwinOperation(
          invocation,
          path,
          directory,
          {
            path,
            expected,
            after,
            before: null,
            ...(restore === undefined ? {} : { restore }),
          },
          async (next) => {
            await journal(next);
            await guardTracked(path);
            const current = await read(path);
            if (!sameStamp(current?.stamp ?? null, expected)) throw new Error("changed");
            const visible = await validate(parent);
            if (visible.dev !== directory.dev || visible.ino !== directory.ino)
              throw new Error("changed");
          },
        );
        return;
      }
      const { directory, anchored } = await openDirectory(
        parent,
        expected === null && after !== null,
      );
      const target = NodePath.join(anchored, NodePath.basename(path));
      const temporary = NodePath.join(anchored, `.hub-sync-${NodeCrypto.randomUUID()}`);
      let staged = false;
      try {
        let next = null;
        if (after !== null) {
          const file = await NodeFSP.open(temporary, "wx", 0o600);
          staged = true;
          try {
            await file.writeFile(after);
            const attributes = restore ?? expected;
            if (attributes) {
              const staged = await file.stat();
              if (staged.uid !== attributes.uid || staged.gid !== attributes.gid) {
                try {
                  await file.chown(attributes.uid, attributes.gid);
                } catch {
                  throw new Error("ownership");
                }
              }
              await file.chmod(attributes.mode);
            }
            await file.sync();
            next = stamp(after, await file.stat({ bigint: true }));
            if (attributes && (next.uid !== attributes.uid || next.gid !== attributes.gid))
              throw new Error("ownership");
          } finally {
            await file.close();
          }
        }
        await journal(next);
        await guardTracked(path);
        const current = await read(path);
        if (!sameStamp(current?.stamp ?? null, expected)) throw new Error("changed");
        const visible = await validate(parent);
        const opened = await directory.stat({ bigint: true });
        if (visible.dev !== opened.dev || visible.ino !== opened.ino) throw new Error("changed");
        if ((await NodeFSP.readlink(anchored)) !== parent) throw new Error("changed");
        // Like an editor save, the final check and atomic commit have a small race window.
        if (after === null) await NodeFSP.unlink(target);
        else if (expected !== null) {
          await NodeFSP.rename(temporary, target);
          staged = false;
        } else {
          await NodeFSP.link(temporary, target);
          await NodeFSP.unlink(temporary);
          staged = false;
        }
        await directory.sync();
      } catch (error) {
        if (code(error) === "EEXIST" || code(error) === "ENOENT")
          throw new Error("changed", { cause: error });
        throw error;
      } finally {
        try {
          if (staged) await NodeFSP.unlink(temporary);
        } finally {
          await directory.close();
        }
      }
    },
  };
}

export async function createDirectories(path: string, invocation: SelfInvocation): Promise<void> {
  try {
    if (!(await validate(path)).isDirectory()) throw new Error("protected");
  } catch (error) {
    if (code(error) !== "ENOENT") throw error;
    const parent = NodePath.dirname(path);
    await createDirectories(parent, invocation);
    await darwinOperation(invocation, path, await validate(parent));
    await validate(path);
  }
}

function stamp(bytes: string | Buffer, info: import("node:fs").BigIntStats): FileStamp {
  return {
    hash: fingerprint(bytes),
    mtime: String(info.mtimeNs),
    mode: Number(info.mode) & 0o7777,
    uid: Number(info.uid),
    gid: Number(info.gid),
  };
}
