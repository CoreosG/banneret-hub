import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Command } from "effect/cli";
import * as TestConsole from "effect/testing/TestConsole";
import { expect } from "vite-plus/test";

import { resolveCliAuthConfig } from "../cli/config.ts";
import * as ServerConfig from "../config.ts";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import {
  ThreadManagementService,
  type ThreadManagementSendResult,
} from "../orchestration-v2/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { makeAgentWorkspaceThreads } from "./agentWorkspaceThreads.ts";
import { readGrants, registerLocalCliSession } from "./crossWorkspace.ts";
import { crossWorkspaceCommand } from "./crossWorkspaceCli.ts";
import { recordScratchOwner } from "./ScratchOwnership.ts";
import { put } from "./Workspaces.ts";

const company = {
  id: "company",
  name: "Company",
  kind: "solo" as const,
  projectKeys: [],
  updatedAt: "2026-01-01T00:00:00Z",
};
const scratch = ProjectId.make("scratch");
const environmentId = EnvironmentId.make("local");
const personalThread = ThreadId.make("personal");
const companyThread = ThreadId.make("company");
const orchestrator = ThreadId.make("orchestrator");

const testLayer = ServerConfig.layerTest(process.cwd(), { prefix: "cross-workspace-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: (id) => Effect.succeed(id === scratch),
    }),
  ),
);

const caller = (over: Partial<McpInvocationScope>): McpInvocationScope => ({
  environmentId,
  capabilities: new Set(["orchestration"] as const),
  issuedAt: 0,
  requestNamespace: "test",
  thread: undefined,
  client: undefined,
  ...over,
});
const cli = caller({
  client: { sessionId: "cli-session", label: "t3 thread cli", access: "full-access" },
});
const outsideAgent = caller({
  client: { sessionId: "oauth-session", label: "t3 thread cli", access: "full-access" },
});
const orchestratorCaller = caller({
  thread: {
    threadId: orchestrator,
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
});

/** What a caller reaches of the company thread: listing, reading, sending and waiting. */
const setup = Effect.gen(function* () {
  yield* put({ workspaces: [company] });
  yield* recordScratchOwner(companyThread, company.id);
  const shells = [personalThread, companyThread, orchestrator].map((id) => ({
    ...liveThreadShell(id),
    projectId: scratch,
  }));
  const mocks = yield* Layer.build(
    Layer.mergeAll(
      Layer.mock(ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed(shells.find((shell) => shell.id === id) ?? null),
        listProjectThreads: () => Effect.succeed(shells),
        sendToThread: () => Effect.succeed({ delivery: "queued" } as ThreadManagementSendResult),
        waitForThread: ({ threadId }) => Effect.succeed({ threadId, run: null, timedOut: false }),
      }),
      Layer.mock(OrchestratorV2)({}),
    ),
  );
  const [threads] = yield* makeAgentWorkspaceThreads(
    Context.get(mocks, ThreadManagementService),
    Context.get(mocks, OrchestratorV2),
    { listShells: () => Effect.succeed([]) },
  );
  const target = { threadId: companyThread, projectId: scratch };
  return (scope: McpInvocationScope) =>
    Effect.gen(function* () {
      const listed = (yield* threads.listProjectThreads({ includeSubagents: false })).map(
        (thread) => thread.id,
      );
      const read = (yield* threads.getThreadShell(companyThread)) !== null;
      const send = yield* threads
        .sendToThread({
          ...target,
          commandId: CommandId.make("send"),
          messageId: MessageId.make("hello"),
          text: "Hello",
          attachments: [],
          mode: "auto",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.isSuccess);
      const wait = yield* threads.waitForThread({ ...target, timeoutMs: 1 }).pipe(Effect.isSuccess);
      return { company: listed.includes(companyThread), read, send, wait };
    }).pipe(Effect.provideService(McpInvocationContext, scope));
});

const none = { company: false, read: false, send: false, wait: false };
const all = { company: true, read: true, send: true, wait: true };

const grantsFile = Effect.gen(function* () {
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  return path.join(stateDir, "banneret", "cross-workspace-grants.json");
});
const writeRaw = (text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = yield* grantsFile;
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, text);
  });

it.effect("lets the machine's own thread CLI reach every workspace while its session lasts", () =>
  Effect.gen(function* () {
    const reach = yield* setup;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const expiresAt = DateTime.add(yield* DateTime.now, { hours: 1 });
    expect(yield* reach(cli)).toEqual(none);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* registerLocalCliSession(stateDir, { sessionId: "cli-session", expiresAt });
        expect(yield* reach(cli)).toEqual(all);
        // Another full-access client on this machine is not the CLI.
        expect(yield* reach(outsideAgent)).toEqual(none);
        // A peer link never counts as the local CLI, even with a matching session id.
        const linked = { ...cli.client!, linked: true, access: "approval-required" as const };
        expect((yield* reach({ ...cli, client: linked })).company).toBe(false);
      }),
    );
    expect(yield* reach(cli)).toEqual(none);
  }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.live("drops expired CLI session markers when a new session registers", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const dir = path.join(stateDir, "banneret", "local-cli-sessions");
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "stale"), "2020-01-01T00:00:00.000Z");
    const expiresAt = DateTime.add(yield* DateTime.now, { hours: 1 });
    yield* Effect.scoped(registerLocalCliSession(stateDir, { sessionId: "fresh", expiresAt }));
    expect(yield* fs.readDirectory(dir)).toEqual([]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("reaches other workspaces from an orchestrator thread only while it is granted", () =>
  Effect.gen(function* () {
    const reach = yield* setup;
    expect(yield* reach(orchestratorCaller)).toEqual(none);
    yield* writeRaw(JSON.stringify({ threads: [orchestrator] }));
    expect(yield* reach(orchestratorCaller)).toEqual(all);
    // The grant belongs to the thread, not to agents it starts or other callers.
    const child = { ...orchestratorCaller.thread!, threadId: personalThread };
    expect(yield* reach({ ...orchestratorCaller, thread: child })).toEqual(none);
    expect(yield* reach(outsideAgent)).toEqual(none);
    yield* writeRaw(JSON.stringify({ threads: [] }));
    expect(yield* reach(orchestratorCaller)).toEqual(none);
  }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect("grants nothing when the grant state cannot be read", () =>
  Effect.gen(function* () {
    const reach = yield* setup;
    yield* writeRaw("{broken");
    expect(yield* reach(orchestratorCaller)).toEqual(none);
    // The caller keeps its own workspace.
    const own = yield* reach({
      ...orchestratorCaller,
      thread: { ...orchestratorCaller.thread!, threadId: companyThread },
    });
    expect(own).toEqual(all);
  }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect("keeps linked clients below Full access to their own link's work", () =>
  Effect.gen(function* () {
    const reach = yield* setup;
    yield* writeRaw(JSON.stringify({ threads: [orchestrator] }));
    const linked = caller({
      client: { sessionId: "peer", label: "Peer", linked: true, access: "approval-required" },
    });
    expect(yield* reach(linked)).toEqual(none);
  }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect("grants, lists and revokes through the CLI", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "cross-workspace-cli-" });
    const run = (...args: string[]) =>
      Command.runWith(crossWorkspaceCommand, { version: "0.0.0" })([
        ...args,
        "--base-dir",
        home,
      ]).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
    const { stateDir } = yield* resolveCliAuthConfig({ baseDir: Option.some(home) }, Option.none());
    yield* run("grant", orchestrator);
    yield* run("grant", orchestrator);
    expect(yield* readGrants(stateDir)).toEqual([orchestrator]);
    yield* run("list");
    expect(yield* TestConsole.logLines).toContain(orchestrator);
    yield* run("revoke", orchestrator);
    expect(yield* readGrants(stateDir)).toEqual([]);
    const file = `${stateDir}/banneret/cross-workspace-grants.json`;
    yield* fs.writeFileString(file, "{broken");
    expect((yield* Effect.flip(run("grant", orchestrator)))._tag).toBe("CrossWorkspaceError");
    expect(yield* fs.readFileString(file)).toBe("{broken");
  }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer, TestConsole.layer)),
    Effect.scoped,
  ),
);
