// @effect-diagnostics nodeBuiltinImport:off -- The worker pins a Darwin directory with its process cwd.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { FileStamp, SetupFile } from "./adapters.ts";

// Darwin has no /proc/self/fd directory traversal. A child can perform relative operations
// in the verified parent without changing the server's working directory.
const worker = String.raw`
import * as fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { once } from "node:events";
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const stamp = (bytes, info) => ({
  hash: createHash("sha256").update(bytes).digest("hex"),
  mtime: String(info.mtimeNs),
  mode: Number(info.mode) & 0o7777,
});
let temp;
try {
  const [line] = await once(input, "line");
  const { parent, device, inode, name, change } = JSON.parse(line);
  const checkDirectory = () => {
    const dir = fs.statSync(".", { bigint: true });
    if (process.cwd() !== parent || String(dir.dev) !== device || String(dir.ino) !== inode) {
      throw new Error("changed");
    }
  };
  checkDirectory();
  if (!change) {
    try {
      fs.mkdirSync(name, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  } else {
    const { expected, after, restoreMode } = change;
    let next = null;
    if (after !== null) {
      const proposed = ".hub-sync-" + randomUUID();
      const fd = fs.openSync(proposed, "wx", 0o600);
      temp = proposed;
      try {
        fs.writeFileSync(fd, after);
        const mode = restoreMode ?? expected?.mode;
        if (mode !== undefined) fs.fchmodSync(fd, mode);
        fs.fsyncSync(fd);
        next = stamp(after, fs.fstatSync(fd, { bigint: true }));
      } finally {
        fs.closeSync(fd);
      }
    }
    const confirmation = Promise.race([
      once(input, "line").then(([answer]) => answer === "commit"),
      once(input, "close").then(() => false),
    ]);
    send({ staged: next });
    if (!(await confirmation)) throw new Error("changed");
    checkDirectory();
    let current = null;
    try {
      const fd = fs.openSync(name, flags);
      try {
        const first = fs.fstatSync(fd, { bigint: true });
        if (!first.isFile() || first.nlink !== 1n || first.size > 524288n)
          throw new Error("protected");
        const bytes = Buffer.alloc(524289);
        const length = fs.readSync(fd, bytes);
        const last = fs.fstatSync(fd, { bigint: true });
        const visible = fs.lstatSync(name, { bigint: true });
        if (BigInt(length) !== last.size || first.mtimeNs !== last.mtimeNs ||
            last.ino !== visible.ino || last.dev !== visible.dev)
          throw new Error("changed");
        current = stamp(bytes.subarray(0, length), last);
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error("changed");
    // Like an editor save, the final check and atomic commit have a small race window.
    if (after === null) fs.unlinkSync(name);
    else if (expected !== null) {
      fs.renameSync(temp, name);
      temp = undefined;
    } else {
      fs.linkSync(temp, name);
      fs.unlinkSync(temp);
      temp = undefined;
    }
    const dir = fs.openSync(".", flags | fs.constants.O_DIRECTORY);
    try {
      fs.fsyncSync(dir);
    } finally {
      fs.closeSync(dir);
    }
  }
  send({ done: true });
} catch (error) {
  send({
    error: ["ELOOP", "ENOTDIR"].includes(error.code) ? "protected" :
      ["ENOENT", "EEXIST"].includes(error.code) ? "changed" : error.message,
  });
} finally {
  if (temp) fs.unlinkSync(temp);
  input.close();
  process.stdin.destroy();
}
`;

export async function darwinOperation(
  path: string,
  directory: { dev: bigint; ino: bigint },
  change?: SetupFile,
  commit?: (stamp: FileStamp | null) => Promise<void>,
) {
  const parent = NodePath.dirname(path);
  const child = NodeChildProcess.spawn(process.execPath, ["--input-type=module", "-e", worker], {
    cwd: parent,
    env: { ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise((resolve) => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  child.stdin.on("error", () => {});
  const output = NodeReadline.createInterface({ input: child.stdout });
  try {
    child.stdin.write(
      JSON.stringify({
        parent,
        name: NodePath.basename(path),
        device: String(directory.dev),
        inode: String(directory.ino),
        change,
      }) + "\n",
    );
    for await (const line of output) {
      const reply = JSON.parse(line) as {
        done?: boolean;
        staged?: FileStamp | null;
        error?: string;
      };
      if (reply.staged !== undefined && commit) {
        await commit(reply.staged);
        child.stdin.write("commit\n");
      } else if (reply.done) {
        return;
      } else {
        throw new Error(
          reply.error === "changed" || reply.error === "protected" ? reply.error : "unreadable",
        );
      }
    }
    throw new Error("unreadable");
  } finally {
    child.stdin.end();
    output.close();
    await exited;
  }
}
