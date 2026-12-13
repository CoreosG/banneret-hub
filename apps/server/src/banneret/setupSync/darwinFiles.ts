// oxlint-disable effecttsgo/node-builtin-import -- The worker pins a Darwin directory with its process cwd.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import { selfInvocationArgs, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type { FileStamp, SetupFile } from "./adapters.ts";
import type { JournalRequest } from "./journalRecords.ts";

// macOS and Windows have no /proc/self/fd directory traversal. A child performs relative
// operations in the verified parent without changing the server's working directory. Windows
// also refuses to rename or delete that folder, or any folder above it, while the child runs.
export async function darwinOperation(
  invocation: SelfInvocation,
  path: string,
  directory: { dev: bigint; ino: bigint },
  change?: SetupFile,
  commit?: (stamp: FileStamp | null) => Promise<void>,
  journal?: JournalRequest,
) {
  const parent = NodePath.dirname(path);
  const args = selfInvocationArgs(invocation, ["__setup-sync-worker"]);
  const child = NodeChildProcess.spawn(invocation.command, args, {
    cwd: parent,
    env: { ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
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
        journal,
      }) + "\n",
    );
    for await (const line of output) {
      const reply = JSON.parse(line) as {
        done?: boolean;
        staged?: FileStamp | null;
        error?: string;
        record?: string | string[] | null;
      };
      if (reply.staged !== undefined && commit) {
        await commit(reply.staged);
        child.stdin.write("commit\n");
      } else if (reply.done) {
        return reply.record ?? null;
      } else {
        throw new Error(
          reply.error === "changed" || reply.error === "protected" || reply.error === "ownership"
            ? reply.error
            : "unreadable",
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
