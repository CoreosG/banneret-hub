// oxlint-disable effecttsgo/node-builtin-import -- Exercise the same IPC child and CLI as the service launcher.
/* oxlint-disable t3code/no-wall-clock-in-tests -- Measure real server readiness against a baseline. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { expect, it } from "vite-plus/test";
import packageJson from "../../../package.json" with { type: "json" };
import {
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
} from "../../cloud/serviceProtocol.ts";
import { resolveThreadSegment } from "./providerLogPaths.ts";

function startService(baseDir: string, preload?: string) {
  const startedAt = performance.now();
  const server = NodeChildProcess.fork(
    NodeURL.fileURLToPath(new URL("../../bin.ts", import.meta.url)),
    ["serve", "--base-dir", baseDir, "--host", "127.0.0.1"],
    {
      // `--import` takes a URL: Windows reads the drive letter of a path as a scheme.
      execArgv: preload ? ["--import", NodeURL.pathToFileURL(preload).href] : [],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: {
        ...process.env,
        T3CODE_LOG_LEVEL: "Debug",
        NODE_COMPILE_CACHE: NodePath.join(baseDir, "compile-cache"),
        [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify({
          protocol: SERVICE_LAUNCHER_PROTOCOL,
          childVersion: packageJson.version,
        }),
      },
    },
  );
  const closed = new Promise((resolve) => server.once("close", resolve));
  let output = "";
  server.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  server.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  const waitFor = (pattern: RegExp) =>
    new Promise<RegExpExecArray>((resolve, reject) => {
      const check = () => {
        const match = pattern.exec(output);
        if (!match) return;
        server.stdout?.off("data", check);
        server.stderr?.off("data", check);
        resolve(match);
      };
      server.stdout?.on("data", check);
      server.stderr?.on("data", check);
      server.once("error", reject);
      void closed.then((code) => reject(new Error("Service exited (" + code + ")\n" + output)));
      check();
    });
  return {
    server,
    waitFor,
    output: () => output,
    stop: async () => {
      server.kill();
      await closed;
    },
    ready: async () => {
      const [, address] = await waitFor(/Connection string: (http:\/\/127\.0\.0\.1:\d+)/);
      // The public descriptor is behind the same command-readiness gate as the API.
      // oxlint-disable-next-line effecttsgo/global-fetch -- Probe the production HTTP listener from outside Effect.
      const response = await fetch(address + "/.well-known/t3/environment");
      expect(response.status).toBe(200);
      await response.json();
      return performance.now() - startedAt;
    },
  };
}

it("cleans up orphan logs before readiness and serves HTTP with hundreds of MiB queued for scrub", async ({
  onTestFinished,
}) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "provider-log-service-"));
  const directory = NodePath.join(root, "userdata", "logs", "provider");
  let service: ReturnType<typeof startService> | undefined;
  onTestFinished(async () => {
    await service?.stop();
    await NodeFSP.rm(root, { recursive: true, force: true });
  });

  await NodeFSP.mkdir(directory, { recursive: true });
  const orphan = NodePath.join(directory, "events." + resolveThreadSegment("deleted") + ".log.1");
  await NodeFSP.writeFile(orphan, "orphan\n");
  service = startService(root);
  await service.ready();
  await expect(NodeFSP.access(orphan)).rejects.toMatchObject({ code: "ENOENT" });
  await service.stop();

  const logCount = 224;
  const token = ["gh", "p_", "Z".repeat(30)].join("");
  const record =
    "[2026-12-03T00:00:00.000Z] NTIVE: " +
    JSON.stringify({ text: token + "a".repeat(12_000) }) +
    "\n";
  const contents = record.repeat(88);
  const db = new NodeSqlite.DatabaseSync(NodePath.join(root, "userdata", "statev2.sqlite"));
  try {
    const insert = db.prepare(`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, archived_at, payload_json
      ) VALUES (?, 'fixture-project', 'test', 'codex', 'full-access', 'default',
        '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z', ?)
    `);
    db.exec("BEGIN");
    for (let i = 0; i < logCount; i++) {
      const id = "fixture-" + i;
      const at = "2026-12-03T00:00:00.000Z";
      insert.run(
        id,
        JSON.stringify({
          id,
          projectId: "fixture-project",
          title: "test",
          providerInstanceId: "codex",
          modelSelection: { instanceId: "codex", model: "fixture" },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
          forkedFrom: null,
          createdAt: at,
          updatedAt: at,
          archivedAt: at,
          settledOverride: null,
          lastVisitedAt: null,
          settledAt: null,
          deletedAt: null,
        }),
      );
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  service = startService(root);
  const baselineMs = await service.ready();
  await service.stop();
  for (let i = 0; i < logCount; i++) {
    await NodeFSP.writeFile(
      NodePath.join(directory, "events." + resolveThreadSegment("fixture-" + i) + ".log"),
      contents,
    );
  }
  const preload = NodePath.join(root, "measure-delay.mjs");
  await NodeFSP.writeFile(
    preload,
    `
    import { monitorEventLoopDelay } from "node:perf_hooks";
    process.on("message", (message) => {
      if (message !== "sample-delay") return;
      const delay = monitorEventLoopDelay({ resolution: 5 });
      delay.enable();
      setTimeout(() => {
        delay.disable();
        process.send({ maxDelayMs: delay.max / 1e6 });
      }, 750).unref();
    });
  `,
  );

  service = startService(root, preload);
  const readyMs = await service.ready();
  await service.waitFor(/Provider log scrub started/);
  const maxDelayMs = await new Promise<number>((resolve) => {
    service!.server.on("message", (message) => {
      if (typeof message === "object" && message && "maxDelayMs" in message) {
        resolve(Number(message.maxDelayMs));
      }
    });
    service!.server.send("sample-delay");
  });
  expect(service.output()).not.toContain("Provider log scrub finished");
  expect(service.output()).toContain("Accepting commands");
  expect(service.output().indexOf("Provider log scrub started")).toBeGreaterThan(
    service.output().indexOf("Accepting commands"),
  );
  // oxlint-disable-next-line effecttsgo/global-console -- Print measured readiness and lag in the test report.
  console.info("Provider scrub startup", {
    baselineMs,
    readyMs,
    maxDelayMs,
    files: logCount,
    mebibytes: (logCount * contents.length) / 2 ** 20,
  });
  expect(readyMs).toBeLessThan(7_500);
  expect(readyMs - baselineMs).toBeLessThan(1_500);
  expect(maxDelayMs).toBeGreaterThan(0);
  expect(maxDelayMs).toBeLessThan(100);
});

it("starts the scrub when headless presentation fails after readiness", async ({
  onTestFinished,
}) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "provider-log-service-"));
  const preload = NodePath.join(root, "fail-presentation.mjs");
  const directory = NodePath.join(root, "userdata", "logs", "provider");
  const file = NodePath.join(directory, "events._global.log.1");
  let service: ReturnType<typeof startService> | undefined;
  onTestFinished(async () => {
    await service?.stop();
    await NodeFSP.rm(root, { recursive: true, force: true });
  });

  await NodeFSP.mkdir(directory, { recursive: true });
  const token = ["gh", "p_", "Z".repeat(30)].join("");
  const line = '[2026-12-03T00:00:00.000Z] NTIVE: {"text":"' + token + '"}\n';
  await NodeFSP.writeFile(file, line);
  await NodeFSP.writeFile(
    preload,
    `
      const log = console.log;
      console.log = (...args) => {
        if (String(args[0]).includes("T3 Code server is ready.")) {
          process.stderr.write("headless presentation failed in fixture\\n");
          throw new Error("headless presentation unavailable");
        }
        log(...args);
      };
    `,
  );

  service = startService(root, preload);
  await service.waitFor(/headless presentation failed in fixture/);
  await service.waitFor(/Provider log scrub finished/);
  const scrubSummary = service
    .output()
    .split("\n")
    .filter((line) => /Provider log scrub/.test(line));
  expect(await NodeFSP.readFile(file, "utf8"), scrubSummary.join("\n")).toBe(
    line.replace(token, "[redacted]"),
  );
});
