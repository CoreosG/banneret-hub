// @effect-diagnostics nodeBuiltinImport:off -- Directory-relative operations pin the destination in the worker.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";
import type { FileStamp, SetupFile } from "./adapters.ts";
import { journalRecord, type JournalRequest } from "./journalRecords.ts";
import { sameStamp } from "./model.ts";

const flags = NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK;

function stamp(bytes: string | Buffer, info: NodeFS.BigIntStats): FileStamp {
  return {
    hash: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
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

export async function runDarwinSetupWorker() {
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
    if (!name || name === "." || name === ".." || name.includes("/")) throw new Error("protected");
    const checkDirectory = () => {
      const dir = NodeFS.statSync(".", { bigint: true });
      if (
        NodeFS.realpathSync.native(".") !== parent ||
        String(dir.dev) !== device ||
        String(dir.ino) !== inode
      )
        throw new Error("changed");
    };
    checkDirectory();
    if (journal) {
      send({ done: true, record: journalRecord(".", journal) });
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
      checkDirectory();
      const current = readStamp(name);
      if (!sameStamp(current, expected)) throw new Error("changed");
      // Like an editor save, the final check and atomic commit have a small race window.
      if (after === null) NodeFS.unlinkSync(name);
      else if (expected !== null) {
        NodeFS.renameSync(temporary!, name);
        temporary = undefined;
      } else {
        NodeFS.linkSync(temporary!, name);
        NodeFS.unlinkSync(temporary!);
        temporary = undefined;
      }
      const dir = NodeFS.openSync(".", flags | NodeFS.constants.O_DIRECTORY);
      try {
        NodeFS.fsyncSync(dir);
      } finally {
        NodeFS.closeSync(dir);
      }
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
