// @effect-diagnostics nodeBuiltinImport:off -- Synchronous record operations run against a pinned parent.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export type JournalRequest =
  | { kind: "list" }
  | { kind: "read" | "remove"; name: string }
  | { kind: "save"; name: string; text: string };

export const backupPattern = /^backup-[a-f0-9-]+\.json$/;
const flags = NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK;
const maxBytes = 16 * 1024 * 1024;

export function journalRecord(parent: string, operation: JournalRequest) {
  if (operation.kind === "list")
    return NodeFS.readdirSync(parent).filter((name) => backupPattern.test(name));
  const { name } = operation;
  if (name !== "scope.json" && !backupPattern.test(name)) throw new Error("protected");
  const path = NodePath.join(parent, name);
  const existing = NodeFS.lstatSync(path, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error("protected");
  if (operation.kind === "read") {
    if (!existing) return null;
    const fd = NodeFS.openSync(path, flags);
    try {
      const current = NodeFS.fstatSync(fd);
      if (
        !current.isFile() ||
        current.nlink !== 1 ||
        current.size > maxBytes ||
        current.ino !== existing.ino ||
        current.dev !== existing.dev
      )
        throw new Error("protected");
      const bytes = Buffer.alloc(current.size + 1);
      const length = NodeFS.readSync(fd, bytes);
      if (length !== current.size || NodeFS.fstatSync(fd).mtimeMs !== current.mtimeMs)
        throw new Error("changed");
      return bytes.toString("utf8", 0, length);
    } finally {
      NodeFS.closeSync(fd);
    }
  }

  if (operation.kind === "remove") {
    if (existing) NodeFS.unlinkSync(path);
  } else if (operation.kind === "save") {
    if (Buffer.byteLength(operation.text) > maxBytes) throw new Error("protected");
    const temporary = NodePath.join(parent, ".record-" + NodeCrypto.randomUUID());
    const fd = NodeFS.openSync(temporary, "wx", 0o600);
    try {
      NodeFS.writeFileSync(fd, operation.text);
      NodeFS.fsyncSync(fd);
      const visible = NodeFS.lstatSync(path, { throwIfNoEntry: false });
      if (
        visible?.ino !== existing?.ino ||
        visible?.dev !== existing?.dev ||
        (visible && (!visible.isFile() || visible.nlink !== 1))
      )
        throw new Error("changed");
      NodeFS.renameSync(temporary, path);
    } finally {
      NodeFS.closeSync(fd);
      NodeFS.rmSync(temporary, { force: true });
    }
  }
  const dir = NodeFS.openSync(parent, NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY);
  try {
    NodeFS.fsyncSync(dir);
  } finally {
    NodeFS.closeSync(dir);
  }
  return null;
}
