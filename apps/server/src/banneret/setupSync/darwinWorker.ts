// oxlint-disable effecttsgo/node-builtin-import -- Directory-relative operations pin the destination in the worker.
// macOS and Windows write through this process. Its working directory is the destination folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { FileStamp, SetupFile } from "./adapters.ts";
import {
  journalRecord,
  retryLocked,
  syncDirectory,
  type JournalRequest,
} from "./journalRecords.ts";
import { fingerprint, sameStamp } from "./model.ts";

const flags = NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK;

function stamp(bytes: string | Buffer, info: NodeFS.BigIntStats): FileStamp {
  return {
    hash: fingerprint(bytes),
    mtime: String(info.mtimeNs),
    mode: Number(info.mode) & 0o7777,
    uid: Number(info.uid),
    gid: Number(info.gid),
  };
}

function readStamp(name: string) {
  try {
    const fd = NodeFS.openSync(name, flags);
    try {
      const first = NodeFS.fstatSync(fd, { bigint: true });
      if (!first.isFile() || first.nlink !== 1n || first.size > 524288n)
        throw new Error("protected");
      const bytes = Buffer.alloc(524289);
      const length = NodeFS.readSync(fd, bytes);
      const last = NodeFS.fstatSync(fd, { bigint: true });
      const visible = NodeFS.lstatSync(name, { bigint: true });
      if (
        BigInt(length) !== last.size ||
        first.mtimeNs !== last.mtimeNs ||
        last.ino !== visible.ino ||
        last.dev !== visible.dev
      )
        throw new Error("changed");
      return stamp(bytes.subarray(0, length), last);
    } finally {
      NodeFS.closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Compares file identity, so another spelling of the same Windows path (case, 8.3) still matches. */
function reachedWithoutLinks(path: string, directory: NodeFS.BigIntStats) {
  for (let at = path; at !== NodePath.dirname(at); at = NodePath.dirname(at)) {
    if (NodeFS.lstatSync(at).isSymbolicLink()) return false;
  }
  const visible = NodeFS.lstatSync(path, { bigint: true });
  return visible.dev === directory.dev && visible.ino === directory.ino;
}

export async function runDarwinSetupWorker() {
  const windows = HostProcess.Platform.defaultValue() === "win32";
  const input = NodeReadline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + "\n");
  let temporary: string | undefined;
  try {
    const first = await lines.next();
    if (first.done) return;
    const { parent, device, inode, name, change, journal } = JSON.parse(first.value) as {
      parent: string;
      device: string;
      inode: string;
      name: string;
      change?: SetupFile;
      journal?: JournalRequest;
    };
    // A colon would name an NTFS alternate data stream.
    if (!name || name === "." || name === ".." || (windows ? /[\\/:]/ : /\//).test(name))
      throw new Error("protected");
    const checkDirectory = () => {
      const dir = NodeFS.statSync(".", { bigint: true });
      if (
        !(windows
          ? reachedWithoutLinks(parent, dir)
          : NodeFS.realpathSync.native(".") === parent) ||
        String(dir.dev) !== device ||
        String(dir.ino) !== inode
      )
        throw new Error("changed");
    };
    checkDirectory();
    if (journal) {
      send({ done: true, record: await journalRecord(".", journal) });
      return;
    }
    if (!change) {
      try {
        NodeFS.mkdirSync(name, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    } else {
      const { expected, after, restore } = change;
      // Windows refuses to replace a read-only file, and the person set that on purpose.
      if (windows && expected && !(expected.mode & 0o200)) throw new Error("protected");
      let next = null;
      if (after !== null) {
        const proposed = ".hub-sync-" + NodeCrypto.randomUUID();
        const fd = NodeFS.openSync(proposed, "wx", 0o600);
        temporary = proposed;
        try {
          NodeFS.writeFileSync(fd, after);
          const attributes = restore ?? expected;
          if (attributes) {
            const staged = NodeFS.fstatSync(fd);
            if (staged.uid !== attributes.uid || staged.gid !== attributes.gid) {
              try {
                NodeFS.fchownSync(fd, attributes.uid, attributes.gid);
              } catch {
                throw new Error("ownership");
              }
            }
            NodeFS.fchmodSync(fd, attributes.mode);
          }
          NodeFS.fsyncSync(fd);
          next = stamp(after, NodeFS.fstatSync(fd, { bigint: true }));
          if (attributes && (next.uid !== attributes.uid || next.gid !== attributes.gid))
            throw new Error("ownership");
        } finally {
          NodeFS.closeSync(fd);
        }
      }
      send({ staged: next });
      const confirmation = await lines.next();
      if (confirmation.done || confirmation.value !== "commit") throw new Error("changed");
      // Each retry of a locked file checks the destination again before it commits.
      await retryLocked(() => {
        checkDirectory();
        if (!sameStamp(readStamp(name), expected)) throw new Error("changed");
        // Like an editor save, the final check and atomic commit have a small race window.
        if (after === null) NodeFS.unlinkSync(name);
        else if (expected !== null) NodeFS.renameSync(temporary!, name);
        else NodeFS.linkSync(temporary!, name);
      });
      if (after !== null && expected === null)
        await retryLocked(() => NodeFS.unlinkSync(temporary!));
      temporary = undefined;
      syncDirectory(".");
    }
    send({ done: true });
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    send({
      error:
        code === "ELOOP" || code === "ENOTDIR"
          ? "protected"
          : code === "ENOENT" || code === "EEXIST"
            ? "changed"
            : message,
    });
  } finally {
    if (temporary) NodeFS.unlinkSync(temporary);
    input.close();
    process.stdin.destroy();
  }
}
