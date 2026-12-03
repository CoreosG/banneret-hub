// @effect-diagnostics nodeBuiltinImport:off -- Exercise the same IPC child and CLI as the service launcher.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { expect, it } from "vite-plus/test";
import packageJson from "../../../package.json" with { type: "json" };
import {
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
} from "../../cloud/serviceProtocol.ts";

it("removes orphaned provider logs before the managed service reports ready", async ({
  onTestFinished,
}) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "provider-log-service-"));
  const directory = NodePath.join(root, "userdata", "logs", "provider");
  let child: NodeChildProcess.ChildProcess | undefined;
  let closed: Promise<unknown> | undefined;
  onTestFinished(async () => {
    child?.kill();
    await closed;
    await NodeFSP.rm(root, { recursive: true, force: true });
  });

  await NodeFSP.mkdir(directory, { recursive: true });
  const orphan = NodePath.join(
    directory,
    "events.thread-project-12345678-1234-1234-1234-123456789abc-87654321-4321-4321-4321-0123456789abcdef.log",
  );
  const token = ["gh", "p_", "Z".repeat(30)].join("");
  const record = "[2026-12-03T00:00:00.000Z] NTIVE: " + JSON.stringify({ text: token }) + "\n";
  await NodeFSP.writeFile(orphan, record.repeat(3));

  const server = NodeChildProcess.fork(
    NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
    ["serve", "--base-dir", root, "--host", "127.0.0.1"],
    {
      execArgv: [],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: {
        ...process.env,
        [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify({
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          childVersion: packageJson.version,
        }),
      },
    },
  );
  child = server;
  closed = new Promise((resolve) => server.once("close", resolve));
  await new Promise<void>((resolve, reject) => {
    let output = "";
    server.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    server.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.includes("T3 Code server is ready.")) resolve();
    });
    server.once("error", reject);
    server.once("close", (code) => reject(new Error("Service exited (" + code + ")\n" + output)));
  });
  await expect(NodeFSP.access(orphan)).rejects.toMatchObject({ code: "ENOENT" });
});
