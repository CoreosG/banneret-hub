import { FetchHttpClient } from "effect/http";
// Banneret Hub: machine memory on, in a throwaway profile. The main orchestrator's next turn carries
// the person's confirmed notes and standing rules through the real turn-start path, and only the
// threads whose Memory value reads notes are offered the memory tools (docs/hub/map/memory.md).
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadShell,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { ServerConfig } from "../../config.ts";
import {
  ServerEnvironment,
  ServerEnvironmentIdentity,
  layerIdentity,
} from "../../environment/ServerEnvironment.ts";
import { IssueService } from "../../issue/IssueService.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import type { McpThreadInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { McpSessionRegistry } from "../../mcp/McpSessionRegistry.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ThreadIssueService } from "../../orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { resolveBaseDir } from "../../os-jank.ts";
import * as PreviewAgentActivity from "../../preview/PreviewAgentActivity.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { layer as providerGateLayer } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AgentMcp from "../agents/mcp.ts";
import { prepareTurn } from "../chat/turnPolicy.ts";
import * as Features from "../Features.ts";
import { LeaseService, rpcHandlers } from "../lease/LeaseService.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import { saveDesignations } from "../OrchestratorState.ts";
import { BanneretEnrolment, layerWith as enrolmentLayer } from "../relay/Enrolment.ts";
import { BanneretFacts } from "../relay/Facts.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { memoryAccess } from "./access.ts";
import { agentMemoryBoxes } from "./agentAccess.ts";
import { setupMemoryMode } from "./mode.ts";
import { claudeMemoryLaunch } from "./modeLaunch.ts";
import { replayContextEntries } from "./promptHook.ts";
import { standingRulesLabel, type NoteStore, type Proposal } from "./store.ts";
import { setupWatcher } from "./watcher.ts";
import { layerMemory } from "../../persistence/Sqlite.ts";

const instanceId = ProviderInstanceId.make("claude");
const driver = ProviderDriverKind.make("claudeAgent");
const sessionId = ProviderSessionId.make("claude-session");
const thread = (id: string): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(ThreadId.make(id)),
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "claude-sonnet" },
});
const main = thread("main-orchestrator");
const ordinary = thread("ordinary-chat");
const projectLead = thread("project-orchestrator");
const shells = new Map([main, ordinary, projectLead].map((shell) => [shell.id, shell]));
const runId = RunId.make("run:mcp-test");
const providerThread = (shell: OrchestrationV2ThreadShell) =>
  ({
    id: ProviderThreadId.make(`native-${shell.id}`),
    providerSessionId: sessionId,
    providerInstanceId: instanceId,
    driver,
    status: "active",
  }) as OrchestrationV2ProviderThread;
const records = (id: ThreadId) => {
  const shell = shells.get(id)!;
  return {
    ...idleThreadProjection(shell),
    runs: [{ id: runId, providerInstanceId: instanceId, providerThreadId: `native-${id}` }],
    providerThreads: [providerThread(shell)],
  };
};
const healthy = {
  instanceId,
  driver,
  status: "ready",
  auth: { status: "authenticated" },
  enabled: true,
  installed: true,
} as ServerProvider;

const profile = (baseDir: string) => {
  const noRelay = () => {
    throw new Error("Personal memory needs no relay.");
  };
  const reads = {
    getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
    getThreadRecords: (id: ThreadId) => Effect.succeed(records(id) as never),
  };
  return Layer.mergeAll(
    layerMemory,
    Layer.mock(ThreadManagementService)(reads),
    Layer.mock(OrchestratorV2)({ ...reads, getMessagesById: () => Effect.succeed(new Map()) }),
    Layer.mock(ProjectService)({
      getShell: () =>
        Effect.succeedSome({
          id: main.projectId,
          workspaceRoot: baseDir,
          repositoryIdentity: null,
        } as OrchestrationProjectShell),
    }),
    // A real project, so a project orchestrator can resolve to "+ project".
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: baseDir,
      isScratchProject: () => Effect.succeed(false),
    }),
    Layer.mock(ProjectEnrichmentService)({ readRepositoryIdentity: () => Effect.succeed(null) }),
    Layer.mock(ScheduledTaskService)({}),
    Layer.mock(ThreadLaunchService)({}),
    Layer.mock(LeaseService)({}),
    Layer.mock(IssueService)({}),
    Layer.mock(ThreadIssueService)({}),
    Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([healthy]) }),
    // Banneret-only needs a memory model that can capture: here the shipped one, on this provider.
    Layer.mock(ProviderInstanceRegistry)({
      getInstance: () =>
        Effect.succeed({
          snapshot: { getSnapshot: Effect.succeed(healthy) },
          textGeneration: { runStructured: () => Effect.fail("No answer.") },
        } as never),
    }),
    Layer.succeed(BanneretRelayFeed, {
      ...BanneretRelayFeed.defaultValue(),
      mcpTools: noRelay,
      elsewhere: noRelay,
    }),
    PreviewAgentActivity.layer,
    ServerSettings.layerTest({}),
    Features.layer.pipe(
      Layer.provideMerge(
        enrolmentLayer({}).pipe(
          Layer.provide(Layer.mergeAll(ServerSecretStore.layer, Layer.mock(BanneretFacts)({}))),
          Layer.updateService(BanneretEnrolment, (service) => ({
            ...service,
            status: noRelay,
            relay: noRelay,
          })),
        ),
      ),
    ),
    Layer.effect(
      ServerEnvironment,
      Effect.map(ServerEnvironmentIdentity, (identity) => ({
        getEnvironmentId: identity.getEnvironmentId,
        getDescriptor: Effect.die("The memory flow needs only the environment ID."),
      })),
    ),
  ).pipe(
    Layer.provideMerge(providerGateLayer),
    Layer.provideMerge(layerIdentity),
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
  );
};
type Services = Layer.Success<ReturnType<typeof profile>>;

/** The memory tools `tools/list` offers the thread's agent over the real MCP transport. */
const memoryTools = Effect.fnUntraced(function* (shell: OrchestrationV2ThreadShell) {
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const scope: McpThreadInvocationScope = {
    environmentId,
    requestNamespace: shell.id,
    thread: { threadId: shell.id, providerSessionId: sessionId, providerInstanceId: instanceId },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  const routes = McpHttpServer.layerMcpTransport(
    AgentMcp.layer(McpHttpServer.toolkitRegistration),
  ).pipe(
    Layer.provide(Layer.mock(McpSessionRegistry)({ resolve: () => Effect.succeed(scope) })),
    Layer.provide(Layer.succeedContext(yield* Effect.context<Services>())),
  );
  const app = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
    (app) => Effect.promise(() => app.dispose()),
  );
  const headers = new Headers({
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${shell.id}`,
    "content-type": "application/json",
  });
  const post = (id: number, method: string, params: object) =>
    Effect.promise(async () => {
      const response = await app.handler(
        new Request("http://hub.test/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        }),
      );
      return { response, body: await response.text() };
    });
  const init = yield* post(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "notes-test", version: "1" },
  });
  headers.set("mcp-session-id", init.response.headers.get("mcp-session-id")!);
  headers.set("mcp-protocol-version", "2025-06-18");
  const { body } = yield* post(2, "tools/list", {});
  const json = body.startsWith("{")
    ? body
    : body
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice(6);
  const { result } = JSON.parse(json!) as { result: { tools: Array<{ name: string }> } };
  return result.tools
    .map((tool) => tool.name)
    .filter((name) => name.startsWith("banneret_memory_"));
});

/** The memory context a provider receives at the start of the thread's next turn. */
const nextTurn = Effect.fnUntraced(function* (shell: OrchestrationV2ThreadShell) {
  const appContext: Array<{ key: string; text: string; updatedAt: string }> = [];
  const messageId = MessageId.make(`ask-${shell.id}`);
  const prepared = yield* prepareTurn(
    {
      run: { threadId: shell.id, id: runId },
      message: { messageId, text: "What's next?", createdBy: "user", creationSource: "web" },
      providerSessionId: sessionId,
      providerThread: providerThread(shell),
      runtimePolicy: {},
    } as unknown as Parameters<typeof prepareTurn>[0],
    appContext,
  );
  yield* prepared.acceptContext;
  const index = appContext.filter(({ key }) => key.startsWith("banneret_memory_index_"));
  // Codex reads the same index through its replayed context.
  const replayed = yield* replayContextEntries<never>(undefined, {
    threadId: shell.id,
    runId,
    message: { messageId },
  });
  expect(replayed.map(([, entry]) => (entry as { value: string }).value)).toEqual(
    index.map(({ text }) => text),
  );
  return index.map(({ text }) => text).join("\n");
});
const has = (text: string, key: string) => text.includes(`"key":"${key}"`);

it.effect("delivers only in-scope notes after reopening a profile with machine memory on", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "main-notes-" });
    const baseDir = yield* resolveBaseDir(undefined).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    const model = vi.fn(() => {
      throw new Error("Index delivery called a model.");
    });
    yield* Effect.acquireRelease(
      Effect.sync(() => vi.spyOn(globalThis, "fetch").mockImplementation(model)),
      (fetch) => Effect.sync(() => fetch.mockRestore()),
    );
    yield* Effect.gen(function* () {
      const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
      yield* saveDesignations(PERSONAL_KEY, {
        main: main.id,
        projects: { [main.projectId as ProjectId]: projectLead.id },
      });
      yield* rpcHandlers["memory.setSetting"]({ enabled: true });
      expect(yield* rpcHandlers["memory.getSetting"]()).toBe(true);
      const seeded = yield* memoryAccess(main.id, environmentId);
      const confirm = (store: NoteStore, note: Proposal) => {
        store.propose({ ...note, source: "chat" });
        const { version } = store.list(true).find((n) => n.key === note.key)!;
        store.review(note.key, version, { kind: "confirm" });
      };
      yield* seeded.open((store) => {
        confirm(store, {
          key: "deploy",
          text: "Deploy with the staging script.",
          kind: "project",
          scope: "project",
          source: "chat",
        });
        confirm(store, {
          key: "dotfiles",
          text: "Dotfiles live in the home repo.",
          kind: "reference",
          scope: "workspace",
          source: "chat",
        });
      });
      // The person's standing rule lives in their Personal store, not in the workspace's.
      yield* seeded.openPersonal(
        (store) =>
          confirm(store, {
            key: "plain",
            text: "Answer in plain language.",
            kind: "feedback",
            scope: "personal",
            source: "chat",
          }),
        undefined,
        false,
      );
    }).pipe(Effect.scoped, Effect.provide(profile(baseDir)));

    // Reopen the same home with fresh services so an in-memory cache cannot satisfy this check.
    yield* Effect.gen(function* () {
      const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
      expect(yield* rpcHandlers["memory.getSetting"]()).toBe(true);
      yield* setupWatcher;
      yield* setupMemoryMode;

      // Each thread resolves to its role's default before anything is read.
      expect(yield* agentMemoryBoxes(main.id, environmentId)).toEqual({
        boxes: ["chat", "workspace", "personal"],
        role: "globalOrchestrator",
      });
      expect(yield* agentMemoryBoxes(ordinary.id, environmentId)).toEqual({
        boxes: ["chat"],
        role: "ordinary",
      });
      expect(yield* agentMemoryBoxes(projectLead.id, environmentId)).toEqual({
        boxes: ["chat", "project", "personal"],
        role: "projectOrchestrator",
      });

      for (const mode of ["layered", "banneret_only"] as const) {
        expect(yield* rpcHandlers["memory.setMode"]({ workspaceId: null, mode })).toMatchObject({
          mode,
          unavailable: null,
        });
        // The mode is live: Banneret-only launches Claude with its own memory off.
        const options = { env: { CLAUDE_CONFIG_DIR: home } };
        const launch = yield* claudeMemoryLaunch(
          main.id,
          { instanceId },
          { providerSessionId: sessionId },
        );
        expect(launch.options(options).env).toMatchObject(
          mode === "banneret_only" ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } : options.env,
        );
        if (mode === "layered")
          expect(launch.options(options).env).not.toHaveProperty("CLAUDE_CODE_DISABLE_AUTO_MEMORY");

        const toMain = yield* nextTurn(main);
        expect(has(toMain, "dotfiles"), `${mode}: personal note`).toBe(true);
        expect(has(toMain, "plain"), `${mode}: standing rule`).toBe(true);
        expect(has(toMain, "deploy"), `${mode}: no project note`).toBe(false);
        expect(yield* memoryTools(main)).toEqual(
          expect.arrayContaining(["banneret_memory_propose", "banneret_memory_read"]),
        );
      }

      const toOrdinary = yield* nextTurn(ordinary);
      expect(toOrdinary).toBe("");
      expect(yield* memoryTools(ordinary)).toEqual([]);

      const toProject = yield* nextTurn(projectLead);
      expect(has(toProject, "deploy")).toBe(true);
      expect(toProject).toContain(standingRulesLabel);
      expect(has(toProject, "plain")).toBe(true);
      expect(has(toProject, "dotfiles")).toBe(false);
      expect(yield* memoryTools(projectLead)).toEqual(
        expect.arrayContaining(["banneret_memory_read"]),
      );
    }).pipe(Effect.scoped, Effect.provide(profile(baseDir)));
    expect(model).not.toHaveBeenCalled();
  }).pipe(Effect.provide(NodeServices.layer)),
);
