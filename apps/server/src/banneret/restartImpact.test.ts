import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, PeerLinkError, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import { ServiceLauncherClient } from "../cloud/serviceLauncherClient.ts";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { readLinkedRestartImpact } from "./linkedRestartImpact.ts";
import {
  makeRestartImpact,
  otherProcessSource,
  scopedOtherProcesses,
  treeOtherProcesses,
} from "./restartImpact.ts";

const row = (pid: number, ppid: number, name: string) => ({ pid, ppid, name, command: name });

it("looks for other processes only where the restart ends them", () => {
  for (const path of ["unit-restart", "launcher-swap"] as const) {
    expect(otherProcessSource("linux", true, path)).toBe("scopes");
    expect(otherProcessSource("win32", false, path)).toBe("tree");
  }
  for (const platform of ["linux", "darwin"] as const) {
    expect(otherProcessSource(platform, false, "unit-restart")).toBe("tree");
    expect(otherProcessSource(platform, false, "launcher-swap")).toBe("none");
  }
});

it("leaves out agent CLIs, terminal shells and the server's own helpers", () => {
  const server = new Set([1]);
  const processes = [
    // A CLI behind a launcher script, its binary, and what the agent started.
    { ...row(10, 1, "node"), command: "codex" },
    row(11, 10, "codex"),
    row(12, 11, "bash"),
    row(13, 12, "sleep"),
    // A terminal shell and its command, counted as a terminal command instead.
    row(20, 1, "zsh"),
    row(21, 20, "make"),
    row(30, 1, "t3-resource-monitor"),
  ];
  expect(treeOtherProcesses(processes, server).map((process) => process.pid)).toEqual([12, 13]);
  const withConsoleHost = [...processes, row(15, 11, "conhost.exe")];
  expect(treeOtherProcesses(withConsoleHost, server).map((process) => process.pid)).toEqual([
    12, 13,
  ]);
  // A scope holds one agent's processes, including a daemon that left the CLI's tree.
  const members = [...processes.slice(0, 4), row(14, 999, "tmux")];
  expect(scopedOtherProcesses(members, server).map((process) => process.pid)).toEqual([12, 13, 14]);
});

const working = { ...liveThreadShell(ThreadId.make("working")), title: "Fix header spacing" };
const idle = {
  ...liveThreadShell(ThreadId.make("with-terminal")),
  title: "Watch the build",
  activeRunId: null,
  activityRunStatus: null,
};

const machine = (monitor: "healthy" | "unavailable", terminalListTakes = 0, turnOpen = true) =>
  Layer.mergeAll(
    Layer.mock(ProviderSessionManagerV2)({ anyTurnOpen: Effect.succeed(turnOpen) }),
    Layer.mock(ThreadManagementService)({
      listActiveShellIndex: () => Effect.succeed([{ id: working.id, mayBeLive: true }] as never),
      getShellSnapshot: () => Effect.succeed({ threads: [working, idle] } as never),
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      listMetadata: Effect.succeed([
        { threadId: idle.id, status: "running", hasRunningSubprocess: true },
        { threadId: idle.id, status: "running", hasRunningSubprocess: false },
      ] as never).pipe(Effect.delay(terminalListTakes)),
    }),
    Layer.mock(ResourceTelemetry.ResourceTelemetry)({
      refresh: Effect.succeed({
        health: { native: { status: monitor } },
        processes: [row(900_001, process.pid, "claude"), row(900_002, 900_001, "bash")].map(
          ({ pid, ...entry }) => ({ ...entry, identity: { pid }, category: "server-child" }),
        ),
      } as never),
    }),
    Layer.mock(ServiceLauncherClient)({ managed: true, protocol: undefined }),
    ServerConfig.layerTest(process.cwd(), { prefix: "restart-impact-" }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

it.effect("counts turns, terminal commands and processes, per restart path", () =>
  Effect.gen(function* () {
    const { here } = yield* makeRestartImpact;
    expect(yield* here("restart")).toEqual({
      replies: 1,
      terminalCommands: 1,
      otherProcesses: 1,
      threads: 2,
      keptJobs: 0,
      threadTitles: ["Fix header spacing", "Watch the build"],
    });
    // Under the service, an update swaps the server and leaves agents' processes running on macOS.
    expect(yield* here("update")).toMatchObject({ replies: 1, otherProcesses: 0 });
  }).pipe(
    Effect.provide(machine("healthy")),
    Effect.provideService(HostProcess.Platform, "darwin"),
  ),
);

// Without agent scopes (macOS, Windows): a provider check's CLI, or a finished thread's idle
// session with its helpers, such as its own caffeinate, is not work a restart ends.
it.effect.each(["darwin", "win32"] as const)(
  "leaves out an idle session's processes when no turn is open on %s",
  (platform) =>
    Effect.gen(function* () {
      const { here } = yield* makeRestartImpact;
      // The same processes as above, and the terminal command still counts.
      expect(yield* here("restart")).toMatchObject({ terminalCommands: 1, otherProcesses: 0 });
    }).pipe(
      Effect.provide(machine("healthy", 0, false)),
      Effect.provideService(HostProcess.Platform, platform),
    ),
);

it.effect("still counts when listing background jobs uses up its own time limit", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    // A job list that never answers, so it runs to its 1 second limit.
    const { here } = yield* makeRestartImpact.pipe(
      Effect.provideService(FileSystem.FileSystem, { ...fs, exists: () => Effect.never }),
    );
    const read = yield* here("restart").pipe(Effect.forkChild);
    yield* TestClock.adjust("2 seconds");
    expect(yield* Fiber.join(read)).toMatchObject({ replies: 1, keptJobs: 0 });
  }).pipe(
    // With 1.5 s of other reads, one after the other would pass the 2 second limit.
    Effect.provide(machine("healthy", 1_500)),
    Effect.provideService(HostProcess.Platform, "darwin"),
  ),
);

it.effect("gives a caller that can wait longer than a linked machine its count", () =>
  Effect.gen(function* () {
    const { here } = yield* makeRestartImpact;
    const reasons: Array<string> = [];
    const onUnknown = (reason: string) => void reasons.push(reason);
    const short = yield* here("restart", { onUnknown }).pipe(Effect.forkChild);
    const long = yield* here("restart", { within: "7 seconds", onUnknown }).pipe(Effect.forkChild);
    yield* TestClock.adjust("3 seconds");
    expect(yield* Fiber.join(short)).toBeNull();
    expect(yield* Fiber.join(long)).toMatchObject({ replies: 1 });
    expect(reasons).toEqual(["the server did not finish counting within 2s"]);
  }).pipe(
    Effect.provide(machine("healthy", 3_000)),
    Effect.provideService(HostProcess.Platform, "darwin"),
  ),
);

it.effect("reports unknown, not zero, when processes cannot be read", () =>
  Effect.gen(function* () {
    const { here } = yield* makeRestartImpact;
    let reason: string | undefined;
    expect(yield* here("restart", { onUnknown: (why) => (reason = why) })).toBeNull();
    expect(reason).toBe("The process monitor is unavailable.");
  }).pipe(
    Effect.provide(machine("unavailable")),
    Effect.provideService(HostProcess.Platform, "darwin"),
  ),
);

it.effect("reports an unreachable or silent linked machine as unknown within 3 seconds", () =>
  Effect.gen(function* () {
    const ids = ["answers", "unreachable", "silent"].map((id) => EnvironmentId.make(id));
    const impact = { replies: 1, terminalCommands: 0, otherProcesses: 0, threads: 1, keptJobs: 2 };
    const peers = Layer.mock(PeerLinks)({
      enabled: Effect.succeed(true),
      names: Effect.succeed(ids.map((environmentId) => ({ environmentId, label: environmentId }))),
      resolve: (environmentId) => {
        if (environmentId === "unreachable") {
          return Effect.fail(
            new PeerLinkError({ reason: "unreachable", message: "No route answered." }),
          );
        }
        const url = `https://${environmentId}.example.test`;
        return Effect.succeed({
          link: {
            environmentId,
            label: environmentId,
            urls: [url],
            access: "full-access",
            linkedAt: DateTime.makeUnsafe(0),
            expiresAt: DateTime.makeUnsafe(60_000),
            lastReachedAt: null,
            lastError: null,
          },
          url,
          token: "test-link-bearer",
          capabilities: { repositoryIdentity: false },
        });
      },
    });
    const http = HttpClient.make((request, url) =>
      url.hostname.startsWith("silent")
        ? Effect.never
        : Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ impact }))),
    );
    const read = yield* Effect.flatMap(PeerLinks, (links) =>
      readLinkedRestartImpact(links, http, "update"),
    ).pipe(Effect.provide(peers), Effect.forkChild);
    yield* TestClock.adjust("3 seconds");
    expect((yield* Fiber.join(read)).map((linked) => [linked.label, linked.impact])).toEqual([
      ["answers", impact],
      ["unreachable", null],
      ["silent", null],
    ]);
  }),
);
