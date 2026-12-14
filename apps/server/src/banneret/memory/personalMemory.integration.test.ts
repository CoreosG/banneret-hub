import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  type OrchestrationV2ProviderThread,
  ProviderDriverKind,
  type ServerProvider,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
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
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadIssueService } from "../../orchestration-v2/ThreadIssueService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { resolveBaseDir } from "../../os-jank.ts";
import * as PreviewAgentActivity from "../../preview/PreviewAgentActivity.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { layer as providerGateLayer } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AgentMcp from "../agents/mcp.ts";
import * as Features from "../Features.ts";
import { LeaseService, rpcHandlers } from "../lease/LeaseService.ts";
import { saveThreadMemory } from "../plugins/threadSettings.ts";
import { memoryAccess } from "./access.ts";
import { triage } from "./funnel.ts";
import { approvalMachine } from "../plugins/approvals.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import { saveDesignations } from "../OrchestratorState.ts";
import { BanneretEnrolment, layerWith as enrolmentLayer } from "../relay/Enrolment.ts";
import { BanneretFacts, projectPathKey } from "../relay/Facts.ts";
import { withNotes } from "./store.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { promptReminders } from "./promptHook.ts";
import { setupWatcher } from "./watcher.ts";
import { setupCapture } from "./capture.ts";
import { setupIdleLearning } from "./idleLearning.ts";
import { setupMemoryModels } from "./memoryModelAccess.ts";
import { UsageGuard } from "../usageGuard/Guard.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import { verifiedWorkDatabase } from "../workAuthority.testkit.ts";
import { modelOutput } from "./modelOutput.ts";
import { setupMemoryMode } from "./mode.ts";
import { agentAccess } from "./agentAccess.ts";
import { layeredIndex } from "./layers.ts";
import { installMemoryModelAccess, memoryModelsView, setMemoryModels } from "./memoryModels.ts";
import { digestOf } from "./providerFiles.ts";
import { filesFor, judgeFileMatches, loadedFiles, setupProviderMatching } from "./providerMatch.ts";
import { claudeMemoryLaunch, observedMemoryMode } from "./modeLaunch.ts";
import { put } from "../Workspaces.ts";

import { WorkspacePolicySource } from "../workspacePolicy.ts";
import { everyToolAsks } from "../safeguards.testkit.ts";

const withCompanyPolicy = Effect.provideService(WorkspacePolicySource, () => ({
  approvals: everyToolAsks,
  deviceConfirmation: true,
}));

const threadId = ThreadId.make("personal-main");
const shell = liveThreadShell(threadId);
const key = "release-checklist";
const noteText = "Use a numbered release checklist.";
const editedNoteText = "Use a numbered checklist for each release.";
const message: OrchestrationV2ConversationMessage = {
  id: MessageId.make("release-request"),
  threadId,
  runId: shell.activeRunId,
  nodeId: null,
  role: "user",
  text: "Write the release checklist.",
  createdBy: "user",
  creationSource: "web",
  personVerified: true,
  attachments: [],
  streaming: false,
  createdAt: shell.createdAt,
  updatedAt: shell.updatedAt,
};
/** A second chat a test can make the orchestrator in place of the first. */
const replacementId = ThreadId.make("personal-next");
const reads = {
  getThreadShell: (id: ThreadId) =>
    Effect.succeed(id === threadId || id === replacementId ? shell : null),
  getThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
};

/** The run that `message` belongs to, on the provider the chat runs on. */
const messageRun = {
  id: shell.activeRunId!,
  ordinal: 1,
  status: "completed",
  providerInstanceId: shell.providerInstanceId,
} as OrchestrationV2ThreadProjection["runs"][number];

const localModel = { instanceId: ProviderInstanceId.make("local"), model: "small" };

/**
 * Memory models where only the model API in the settings can answer. `chatDriver` names the provider
 * the chat runs on; without it no provider is installed.
 */
const withModelApi = <A, E, R>(work: Layer.Layer<A, E, R>, chatDriver?: string) =>
  TextGenerators.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        work,
        Layer.mock(ProviderInstanceRegistry)({
          getInstance: (id) =>
            Effect.succeed(
              chatDriver && id === shell.providerInstanceId
                ? ({ snapshot: { getSnapshot: Effect.succeed({ driver: chatDriver }) } } as never)
                : undefined,
            ),
        }),
        providerGateLayer,
      ),
    ),
  );

const useModelApi = Effect.andThen(
  setupMemoryModels,
  setMemoryModels({ entries: [localModel], sameProviderOnly: false }),
);

const openProfile = (
  baseDir: string,
  relayLookup: () => never,
  messages: readonly OrchestrationV2ConversationMessage[] = [],
  onThreadRead: (records: ReadonlyArray<string>) => void = () => {},
  providers: ReadonlyArray<ServerProvider> = [],
  providerThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [],
  /** What idle learning reads beyond a capture: the chats and their runs. */
  idle: {
    readonly shells?: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly runs?: OrchestrationV2ThreadProjection["runs"];
  } = {},
) => {
  const enrolment = enrolmentLayer({}).pipe(
    Layer.provide(Layer.mergeAll(ServerSecretStore.layer, Layer.mock(BanneretFacts)({}))),
    Layer.updateService(BanneretEnrolment, (service) => ({
      ...service,
      status: relayLookup,
      relay: relayLookup,
    })),
  );
  return Layer.mergeAll(
    verifiedWorkDatabase(threadId, shell.activeRunId!),
    Layer.mock(ThreadManagementService)({
      ...reads,
      getThreadRecords: (_thread, records) =>
        Effect.sync(() => {
          onThreadRead(records);
          return {
            ...idleThreadProjection(shell),
            messages,
            providerThreads,
            runs: idle.runs ?? [],
          };
        }),
      getShellSnapshot: () =>
        Effect.succeed({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: [...(idle.shells ?? [])],
          archivedThreads: [],
        }),
    }),
    Layer.mock(OrchestratorV2)({
      ...reads,
      getMessagesById: () => Effect.succeed(new Map([[message.id, message]])),
    }),
    Layer.mock(ProjectService)({
      getShell: () =>
        Effect.succeedSome({
          id: shell.projectId,
          workspaceRoot: baseDir,
          repositoryIdentity: null,
        } as OrchestrationProjectShell),
      listShells: () => Effect.succeed([]),
    }),
    Layer.mock(ProjectEnrichmentService)({
      readRepositoryIdentity: () => Effect.succeed(null),
    }),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: baseDir,
      isScratchProject: () => Effect.succeed(true),
    }),
    Layer.mock(ScheduledTaskService)({}),
    Layer.mock(ThreadLaunchService)({}),
    Layer.mock(LeaseService)({}),
    Layer.mock(IssueService)({}),
    Layer.mock(ThreadIssueService)({}),
    Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(providers) }),
    Layer.succeed(BanneretRelayFeed, {
      ...BanneretRelayFeed.defaultValue(),
      mcpTools: relayLookup,
      elsewhere: relayLookup,
    }),
    PreviewAgentActivity.layer,
    ServerSettings.layerTest({
      textGenerators: {
        [ProviderInstanceId.make("local")]: {
          kind: "openaiCompatible",
          baseUrl: "https://model.test/v1",
          apiKey: "",
          enabled: true,
        },
      },
    }),
    Features.layer.pipe(Layer.provideMerge(enrolment)),
    Layer.effect(
      ServerEnvironment,
      Effect.map(ServerEnvironmentIdentity, (identity) => ({
        getEnvironmentId: identity.getEnvironmentId,
        getDescriptor: Effect.die("The memory flow needs only the environment ID."),
      })),
    ),
  ).pipe(
    Layer.provideMerge(layerIdentity),
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
  );
};

const connectMcp = Effect.fnUntraced(function* () {
  const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
  const scope: McpThreadInvocationScope = {
    environmentId,
    requestNamespace: "personal",
    thread: {
      threadId,
      providerSessionId: "personal",
      providerInstanceId: shell.providerInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  const services = yield* Effect.context<Layer.Success<ReturnType<typeof openProfile>>>();
  const routes = McpHttpServer.layerMcpTransport(
    AgentMcp.layer(McpHttpServer.toolkitRegistration),
  ).pipe(
    Layer.provide(Layer.mock(McpSessionRegistry)({ resolve: () => Effect.succeed(scope) })),
    Layer.provide(Layer.succeedContext(services)),
  );
  const app = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
    (app) => Effect.promise(() => app.dispose()),
  );
  const headers = new Headers({
    accept: "application/json, text/event-stream",
    authorization: "Bearer personal",
    "content-type": "application/json",
  });
  let requestId = 0;
  const post = (method: string, params: object) =>
    Effect.promise(() =>
      app.handler(
        new Request("http://hub.test/mcp", {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
        }),
      ),
    );
  const init = yield* post("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "memory-test", version: "1" },
  });
  expect(init.status).toBe(200);
  yield* Effect.promise(() => init.text());
  headers.set("mcp-session-id", init.headers.get("mcp-session-id")!);
  headers.set("mcp-protocol-version", "2025-06-18");
  return Effect.fnUntraced(function* (method: string, params: object = {}) {
    const response = yield* post(method, params);
    const body = yield* Effect.promise(() => response.text());
    const json = body.startsWith("{")
      ? body
      : body
          .split("\n")
          .find((line) => line.startsWith("data: "))
          ?.slice(6);
    expect(json).toBeDefined();
    const reply = JSON.parse(json!);
    expect(reply.error).toBeUndefined();
    return reply.result as unknown;
  });
});

it.effect("uses Personal memory from an unenrolled Hub and reopens it after restart", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "personal-memory-" });
    const baseDir = yield* resolveBaseDir(undefined).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    const relayLookup = vi.fn(() => {
      throw new Error("Personal memory requested a relay.");
    });
    const model = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe("https://model.test/v1/chat/completions");
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify({ keys: [key], conflicts: [] }) },
          },
        ],
      });
    });
    yield* Effect.acquireRelease(
      Effect.sync(() => vi.spyOn(globalThis, "fetch").mockImplementation(model)),
      (fetch) => Effect.sync(() => fetch.mockRestore()),
    );
    const input = { threadId };
    const list = rpcHandlers["memory.list"]({ ...input, pendingOnly: false });
    const summary = rpcHandlers["memory.summary"](input);
    const workflow = (action: "run" | "read") =>
      rpcHandlers["memory.workflow"]({ ...input, action });
    const profile = openProfile(
      baseDir,
      relayLookup,
      [],
      undefined,
      [],
      [
        {
          id: ProviderThreadId.make("reminder-session"),
          providerSessionId: ProviderSessionId.make("codex-test"),
          providerInstanceId: shell.providerInstanceId,
          driver: ProviderDriverKind.make("codex"),
        } as OrchestrationV2ProviderThread,
      ],
      { runs: [messageRun] },
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        expect(yield* (yield* BanneretEnrolment).list).toEqual([]);
        yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
        expect(yield* rpcHandlers["memory.getSetting"]()).toBe(false);
        yield* rpcHandlers["memory.setSetting"]({ enabled: true });
        const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
        const stopTurn = yield* activity.begin(threadId);
        yield* Effect.addFinalizer(() => stopTurn);
        const mcp = yield* connectMcp();
        const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
        const approvals = yield* approvalMachine(environmentId);
        const write = Effect.fnUntraced(function* (name: string, args: object) {
          const pending = yield* mcp("tools/call", { name, arguments: args }).pipe(
            Effect.forkScoped,
          );
          const approve = approvals.updates.pipe(
            Stream.mapEffect(() => approvals.list(threadId)),
            Stream.map((calls) =>
              calls.find((call) => call.name === name && call.state === "pending"),
            ),
            Stream.filter((call) => call !== undefined),
            Stream.runHead,
            Effect.flatMap((call) =>
              approvals.decide(Option.getOrThrow(call).id, "once", "Owner", ""),
            ),
          );
          const result = Fiber.join(pending);
          return yield* Effect.raceFirst(result, Effect.andThen(approve, result));
        });
        expect(yield* mcp("tools/list")).toMatchObject({
          tools: expect.arrayContaining([
            expect.objectContaining({ name: "banneret_memory_propose" }),
          ]),
        });
        expect(
          yield* write("banneret_memory_propose", {
            key,
            text: noteText,
            source: "chat",
            why: "Keep release steps readable.",
            box: "workspace",
            kind: "feedback",
          }),
        ).toMatchObject({ structuredContent: { data: expect.stringContaining(key) } });
        const notes = yield* list;
        expect(notes).toMatchObject([
          {
            key,
            text: noteText,
            trust: "proposed",
            origin: { threadId, title: shell.title, turn: shell.activeRunId },
          },
        ]);
        expect(yield* summary).toMatchObject({ main: true, total: 1, proposed: 1, disputed: 0 });
        yield* rpcHandlers["memory.review"]({
          ...input,
          key,
          version: notes[0]!.version,
          action: { kind: "confirm" },
        });
        yield* rpcHandlers["memory.review"]({
          ...input,
          key,
          version: (yield* list)[0]!.version,
          action: { kind: "pin" },
        });
        yield* rpcHandlers["skills.setSetting"]({ enabled: false });
        expect(yield* mcp("resources/list")).toMatchObject({ resources: [] });
        yield* rpcHandlers["memory.configure"]({
          ...input,
          folders: [],
          nudges: false,
          watcher: { enabled: true, muted: [] },
        });
        // Reminders run on the memory models list; the model API is the person's entry in it.
        yield* setMemoryModels({
          entries: [{ instanceId: ProviderInstanceId.make("local"), model: "test" }],
          sameProviderOnly: false,
        });
        yield* setupWatcher.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.undefined }),
              providerGateLayer,
            ),
          ),
        );
        // A rule already supplied at session start should not return as a reminder either.
        const instructions = path.join(baseDir, "AGENTS.md");
        yield* fs.writeFileString(instructions, "- " + noteText + "\n");
        yield* rpcHandlers["memory.providerFiles"]({
          kind: "setMatching",
          threadId,
          enabled: true,
        });
        const matched = yield* promptReminders(threadId, shell.activeRunId!, message.id);
        expect(matched.map((entry) => entry.text).join("\n")).not.toContain(noteText);
        expect(model).not.toHaveBeenCalled();
        yield* fs.remove(instructions);
        expect(yield* promptReminders(threadId, shell.activeRunId!, message.id)).toMatchObject([
          { key: "banneret_memory_index_0_0", text: expect.stringContaining(noteText) },
          { key: "banneret_memory_rule_" + key, text: expect.stringContaining(noteText) },
        ]);
        expect(yield* write("banneret_memory_use", { key })).toMatchObject({
          structuredContent: { data: expect.stringContaining(key) },
        });
        expect(yield* summary).toMatchObject({
          reminders: { fired: 1, acknowledged: 1, contested: 0 },
        });
        expect(yield* workflow("run")).toMatchObject({
          report: { fired: 1, acknowledged: 1, topRule: key },
        });
        yield* rpcHandlers["memory.setSetting"]({ enabled: false });
        expect(yield* promptReminders(threadId, shell.activeRunId!, message.id)).toEqual([]);
        expect(yield* Effect.flip(workflow("run"))).toMatchObject({
          reason: "feature_unavailable",
        });
        yield* rpcHandlers["memory.setSetting"]({ enabled: true });
        yield* rpcHandlers["memory.review"]({
          ...input,
          key,
          version: (yield* list)[0]!.version,
          action: { kind: "edit", text: editedNoteText },
        });
        expect(yield* rpcHandlers["memory.targets"]()).toEqual([threadId]);
        yield* (yield* Features.Features).set({
          workspaceId: null,
          feature: "orchestrators",
          enabled: false,
        });
        expect(yield* rpcHandlers["memory.targets"]()).toEqual([]);
        yield* (yield* Features.Features).set({
          workspaceId: null,
          feature: "orchestrators",
          enabled: true,
        });
        yield* (yield* Features.Features).set({
          workspaceId: null,
          feature: "memory",
          enabled: false,
        });
        expect(yield* Effect.flip(list)).toMatchObject({ reason: "feature_unavailable" });
        const tools = yield* mcp("tools/list");
        expect(JSON.stringify(tools)).not.toContain("banneret_memory_search");
        expect(yield* promptReminders(threadId, shell.activeRunId!, message.id)).toEqual([]);
      }).pipe(Effect.provide(profile)),
    );

    yield* Effect.scoped(
      Effect.gen(function* () {
        expect(yield* (yield* BanneretEnrolment).list).toEqual([]);
        expect(yield* rpcHandlers["memory.getSetting"]()).toBe(true);
        expect(yield* Effect.flip(list)).toMatchObject({ reason: "feature_unavailable" });
        yield* (yield* Features.Features).set({
          workspaceId: null,
          feature: "memory",
          enabled: true,
        });
        const persisted = yield* list;
        expect(persisted).toMatchObject([{ key, text: editedNoteText, trust: "pinned" }]);
        expect(yield* summary).toMatchObject({ main: true, total: 1, proposed: 0, disputed: 0 });
        expect(yield* workflow("read")).toMatchObject({ report: { fired: 1, acknowledged: 1 } });
        yield* rpcHandlers["memory.review"]({
          ...input,
          key,
          version: persisted[0]!.version,
          action: { kind: "remove" },
        });
        expect(yield* list).toEqual([]);
      }).pipe(Effect.provide(openProfile(baseDir, relayLookup))),
    );

    // The workspace's store, and the Personal store beside it.
    expect(
      (yield* fs.readDirectory(
        path.join(home, ".banneret", "userdata", "banneret", "memory"),
      )).toSorted(),
    ).toEqual([expect.stringMatching(/^[a-f0-9]{64}\.sqlite$/), "personal.sqlite"]);
    expect(yield* fs.exists(path.join(home, ".t3"))).toBe(false);
    expect(relayLookup).not.toHaveBeenCalled();
    expect(model).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("captures a builder's task in the background and waits for confirmation", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "capture-memory-" });
    const base = yield* resolveBaseDir(undefined).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    const text = "Check packaging with the focused release tests.";
    const model = vi.fn(async () =>
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                notes: [
                  { kind: "feedback", text, source: message.id },
                  {
                    kind: "project",
                    text: "The assistant inferred this.",
                    source: "not-a-user-message",
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
    const onThreadRead = vi.fn();
    const work = openProfile(
      base,
      () => {
        throw new Error("Private capture requested a relay.");
      },
      [message],
      onThreadRead,
      [],
      [],
      { runs: [messageRun] },
    );
    yield* Effect.gen(function* () {
      yield* useModelApi;
      const capture = yield* setupCapture;
      const event = {
        type: "thread.settled",
        id: EventId.make("settled"),
        threadId,
        occurredAt: shell.updatedAt,
        payload: idleThreadProjection(shell).thread,
      } as const;
      const input = { threadId, pendingOnly: true };
      const mainLead = ThreadId.make("main-lead");
      const lead = { threadId: mainLead, pendingOnly: true };
      yield* capture(event);
      expect(model).not.toHaveBeenCalled();
      expect(yield* Effect.flip(rpcHandlers["memory.list"](input))).toMatchObject({
        reason: "feature_unavailable",
      });
      expect(
        yield* Effect.flip(
          rpcHandlers["memory.confirmProposals"]({
            threadId,
            notes: [{ key: "missing", version: "missing" }],
          }),
        ),
      ).toMatchObject({ reason: "feature_unavailable" });
      expect(onThreadRead).not.toHaveBeenCalled();
      yield* rpcHandlers["memory.setSetting"]({ enabled: true });
      const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
      const privateValue = "-----BEGIN PRIVATE KEY-----";
      expect(
        yield* Effect.flip(
          modelOutput(threadId, environment, () =>
            Effect.succeed({ note: { pointer: { content: privateValue } } }),
          ),
        ),
      ).toMatchObject({ code: "capability_denied" });
      // Capture proposes only to a ticked note box, so an ordinary chat with none ticked captures nothing.
      yield* capture(event);
      expect(model).not.toHaveBeenCalled();
      // Capture needs an orchestrator to send to: with none, nothing is kept.
      yield* saveThreadMemory(threadId, ["chat", "workspace"]);
      yield* capture(event);
      expect(model).toHaveBeenCalledOnce();
      expect(yield* rpcHandlers["memory.list"]({ threadId: mainLead, pendingOnly: true })).toEqual(
        [],
      );
      yield* saveDesignations(PERSONAL_KEY, { main: mainLead, projects: {} });
      yield* capture(event);
      expect(model).toHaveBeenCalledTimes(2);
      // An ordinary chat's capture becomes a candidate at its orchestrator: no card in the chat, and
      // nothing for the person until the orchestrator forwards it.
      expect(yield* rpcHandlers["memory.list"](input)).toEqual([]);
      expect(yield* rpcHandlers["memory.list"](lead)).toEqual([]);
      expect(yield* rpcHandlers["memory.summary"](input)).toMatchObject({
        cardsOnly: true,
        sent: 1,
      });
      const access = yield* memoryAccess(mainLead, environment);
      const [held] = yield* access.open((s) => s.heldCandidates("main"));
      expect(held).toMatchObject({ text, chain: [{ role: "chat", threadId }] });
      yield* triage(
        access,
        { orchestrator: true, main: true, boxes: ["chat", "workspace"] } as never,
        { thread: mainLead, title: "Main", holder: "main" },
        { action: "forward", key: held!.key, reason: "Repeats a release lesson." },
      );
      const notes = yield* rpcHandlers["memory.list"](lead);
      expect(notes).toMatchObject([
        {
          text,
          trust: "proposed",
          source: message.id,
          origin: { threadId, title: shell.title, turn: message.runId },
          funnel: {
            kind: "candidate",
            seen: 1,
            reason: "Repeats a release lesson.",
            chain: [
              { role: "chat", threadId },
              { role: "main", threadId: mainLead },
            ],
          },
        },
      ]);
      // The chat that raised it still shows no card.
      expect(yield* rpcHandlers["memory.list"](input)).toEqual([]);
      const confirmation = yield* rpcHandlers["memory.confirmProposals"]({
        threadId: mainLead,
        notes: [notes[0]!],
      });
      expect(confirmation).toMatchObject({ id: expect.any(String), expiresAt: expect.any(Number) });
      expect(yield* rpcHandlers["memory.list"](lead)).toEqual([]);
      yield* rpcHandlers["memory.confirmProposals"]({
        threadId: mainLead,
        confirmationId: confirmation!.id,
      });
      expect(yield* rpcHandlers["memory.list"](lead)).toMatchObject([{ text, trust: "proposed" }]);
      // A chat cannot confirm, whatever it holds.
      expect(
        yield* Effect.flip(
          rpcHandlers["memory.confirmProposals"]({ threadId, notes: [notes[0]!] }),
        ),
      ).toBeDefined();
    }).pipe(
      Effect.provide(withModelApi(work)),
      Effect.provideService(FetchHttpClient.Fetch, model),
    );
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

/** A model API that answers a capture with one rule citing `source`. */
const captureModel = (source: string) =>
  vi.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              notes: [{ kind: "feedback", text: "Run the focused tests first.", source }],
            }),
          },
        },
      ],
    }),
  );

it.effect("captures after every tenth message the person typed, once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "ten-memory-" });
    const base = yield* resolveBaseDir(undefined).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    const typed = (n: number): OrchestrationV2ConversationMessage => ({
      ...message,
      id: MessageId.make(`typed-${n}`),
      text: `Step ${n}.`,
    });
    const messages = Array.from({ length: 9 }, (_, i) => typed(i + 1));
    const model = captureModel("typed-10");
    const work = openProfile(
      base,
      () => {
        throw new Error("Private capture requested a relay.");
      },
      messages,
      undefined,
      [],
      [],
      { runs: [messageRun] },
    );
    yield* Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig;
      const config = path.join(stateDir, "banneret", "memory-capture.json");
      yield* fs.makeDirectory(path.dirname(config), { recursive: true });
      yield* useModelApi;
      yield* rpcHandlers["memory.setSetting"]({ enabled: true });
      yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
      const capture = yield* setupCapture;
      const arrived = (payload: OrchestrationV2ConversationMessage) =>
        capture({
          type: "message.updated",
          id: EventId.make(`arrived-${payload.id}`),
          threadId,
          occurredAt: shell.updatedAt,
          payload,
        });
      yield* arrived(messages.at(-1)!);
      expect(model).not.toHaveBeenCalled();
      // A message an agent sent is not one the person typed, so it does not make ten.
      const fromAgent = { ...typed(99), createdBy: "agent" as const };
      messages.push(fromAgent);
      yield* arrived(fromAgent);
      expect(model).not.toHaveBeenCalled();
      messages.push(typed(10));
      yield* arrived(typed(10));
      expect(model).toHaveBeenCalledTimes(1);
      expect(yield* rpcHandlers["memory.list"]({ threadId, pendingOnly: true })).toMatchObject([
        { text: "Run the focused tests first.", source: "typed-10" },
      ]);
      // The same message reported again, as when it is steered in, is not read twice.
      yield* arrived(typed(10));
      expect(model).toHaveBeenCalledTimes(1);
      // The count is a setting. A model named in an older file is ignored.
      yield* fs.writeFileString(
        config,
        '{"userMessages":4,"modelSelection":{"instanceId":"gone","model":"old"}}',
      );
      messages.push(typed(11));
      yield* arrived(typed(11));
      expect(model).toHaveBeenCalledTimes(1);
      messages.push(typed(12));
      yield* arrived(typed(12));
      expect(model).toHaveBeenCalledTimes(2);
    }).pipe(
      Effect.provide(withModelApi(work)),
      Effect.provideService(FetchHttpClient.Fetch, model),
    );
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("captures on the memory models, from the turns of one provider only", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "listed-memory-" });
    const base = yield* resolveBaseDir(undefined).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    const earlier: OrchestrationV2ConversationMessage = {
      ...message,
      id: MessageId.make("before-the-switch"),
      runId: RunId.make("run:other-provider"),
      text: "Said while another provider ran the chat.",
    };
    const model = captureModel(message.id);
    const work = openProfile(
      base,
      () => {
        throw new Error("Private capture requested a relay.");
      },
      [earlier, message],
      undefined,
      [],
      [],
      {
        runs: [
          { ...messageRun, id: earlier.runId!, providerInstanceId: ProviderInstanceId.make("old") },
          messageRun,
        ],
      },
    );
    yield* Effect.gen(function* () {
      yield* rpcHandlers["memory.setSetting"]({ enabled: true });
      yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
      yield* saveThreadMemory(threadId, ["chat", "workspace"]);
      yield* setupMemoryModels;
      const capture = yield* setupCapture;
      const settled = capture({
        type: "thread.settled",
        id: EventId.make("settled"),
        threadId,
        occurredAt: shell.updatedAt,
        payload: idleThreadProjection(shell).thread,
      });
      const gone = { instanceId: ProviderInstanceId.make("gone"), model: "small" };
      // No entry can answer: nothing is sent, and the person is told.
      yield* setMemoryModels({ entries: [gone], sameProviderOnly: false });
      yield* settled;
      expect(model).not.toHaveBeenCalled();
      expect((yield* memoryModelsView(undefined)).warning).not.toBeNull();
      // Same provider only: another provider's model is not given the chat.
      yield* setMemoryModels({ entries: [localModel], sameProviderOnly: true });
      yield* settled;
      expect(model).not.toHaveBeenCalled();
      expect((yield* memoryModelsView(threadId)).entries[0]).toMatchObject({
        status: "skipped",
        reason: expect.stringContaining("Another provider than this chat's"),
      });
      // The first entry cannot answer, so the next one does.
      yield* setMemoryModels({ entries: [gone, localModel], sameProviderOnly: false });
      yield* settled;
      expect(model).toHaveBeenCalledOnce();
      const body = model.mock.calls[0]![1]!.body;
      const sent = yield* Effect.promise(() => new Response(body).text());
      expect(sent).toContain(message.text);
      expect(sent).not.toContain(earlier.text);
    }).pipe(
      Effect.provide(withModelApi(work, "claudeAgent")),
      Effect.provideService(FetchHttpClient.Fetch, model),
    );
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("learns from an idle chat once, and reads nothing while the allowance is low", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "idle-memory-" });
    const base = yield* resolveBaseDir(undefined).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    const model = captureModel(message.id);
    const onThreadRead = vi.fn();
    const idleShell: OrchestrationV2ThreadShell = {
      ...shell,
      activeRunId: null,
      latestRunId: shell.activeRunId,
      latestRunCompletedAt: DateTime.makeUnsafe(1_000),
    };
    const run = {
      id: shell.activeRunId!,
      ordinal: 1,
      status: "completed",
      providerInstanceId: shell.providerInstanceId,
    } as OrchestrationV2ThreadProjection["runs"][number];
    const work = openProfile(
      base,
      () => {
        throw new Error("Idle learning requested a relay.");
      },
      [message],
      onThreadRead,
      [{ instanceId: "local", driver: "openaiCompatible", auth: {} } as unknown as ServerProvider],
      [],
      { shells: [idleShell], runs: [run] },
    );
    let state = "warned";
    const guard = {
      status: Effect.sync(() => ({ accounts: [{ accountKey: "local", workspaces: [{ state }] }] })),
    };
    yield* Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig;
      const config = path.join(stateDir, "banneret", "memory-capture.json");
      yield* fs.makeDirectory(path.dirname(config), { recursive: true });
      yield* rpcHandlers["memory.setSetting"]({ enabled: true });
      yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
      yield* setupMemoryModels;
      yield* setMemoryModels({
        entries: [{ instanceId: ProviderInstanceId.make("local"), model: "small" }],
        sameProviderOnly: false,
      });
      const pass = yield* setupIdleLearning;
      yield* TestClock.adjust("31 minutes");
      // Off unless the person turns it on.
      yield* pass;
      expect(onThreadRead).not.toHaveBeenCalled();
      yield* fs.writeFileString(config, '{"idleLearning":true}');
      // The usage guard says the allowance is low: no message is read and nothing is raised.
      const messagesRead = expect.arrayContaining(["messages"]);
      yield* pass;
      expect(onThreadRead).not.toHaveBeenCalledWith(messagesRead);
      expect(model).not.toHaveBeenCalled();
      state = "normal";
      yield* pass;
      expect(onThreadRead).toHaveBeenCalledWith(messagesRead);
      expect(model).toHaveBeenCalledTimes(1);
      expect(yield* rpcHandlers["memory.list"]({ threadId, pendingOnly: true })).toMatchObject([
        { text: "Run the focused tests first." },
      ]);
      yield* pass;
      expect(model).toHaveBeenCalledTimes(1);
      // After a restart the chat is looked at again, and what was read is not read twice.
      yield* yield* setupIdleLearning;
      expect(model).toHaveBeenCalledTimes(1);
    }).pipe(
      Effect.provide(
        TextGenerators.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              work,
              Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.undefined }),
              providerGateLayer,
            ),
          ),
        ),
      ),
      Effect.provideService(UsageGuard, guard as never),
      Effect.provideService(FetchHttpClient.Fetch, model),
      Effect.scoped,
    );
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

const memoryModeProfile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "memory-mode-" });
  const instanceId = shell.providerInstanceId;
  const sessionId = ProviderSessionId.make("claude-test");
  const healthy = {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    status: "ready",
    auth: { status: "authenticated" },
    enabled: true,
    installed: true,
  } as ServerProvider;
  const providers = [healthy];
  const work = openProfile(
    home,
    () => {
      throw new Error("Personal and Solo need no relay.");
    },
    [],
    undefined,
    providers,
    [
      {
        id: ProviderThreadId.make("native"),
        providerSessionId: sessionId,
        providerInstanceId: instanceId,
        driver: healthy.driver,
        status: "active",
      } as OrchestrationV2ProviderThread,
    ],
  );
  // Banneret-only needs a memory model that can capture: here the shipped one, on this provider.
  const profile = Layer.effectDiscard(setupMemoryModels).pipe(
    Layer.provide(TextGenerators.layer),
    Layer.provide(
      Layer.mock(ProviderInstanceRegistry)({
        getInstance: () =>
          Effect.succeed({
            snapshot: { getSnapshot: Effect.sync(() => providers[0]!) },
            textGeneration: { runStructured: () => Effect.fail("No answer.") },
          } as never),
      }),
    ),
    Layer.provide(providerGateLayer),
    Layer.provideMerge(work),
  );
  const launch = () =>
    claudeMemoryLaunch(threadId, { instanceId }, { providerSessionId: sessionId });
  return {
    profile,
    launch,
    instanceId,
    providers,
    healthy,
    root: home,
    options: { env: { CLAUDE_CONFIG_DIR: home } },
  };
});

it.effect(
  "links imported rules to their file and leaves them out for the provider that has them",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { profile, root } = yield* memoryModeProfile;
      const claudeFile = path.join(root, "CLAUDE.md");
      const content =
        "# Rules\n\n- Use a numbered release checklist.\n- Keep pull requests small.\n";
      const rewritten = content.replace(noteText, editedNoteText);
      yield* fs.writeFileString(claudeFile, content);
      const files = rpcHandlers["memory.providerFiles"];
      yield* Effect.gen(function* () {
        yield* enableMemory;
        yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
        yield* saveThreadMemory(threadId, ["project", "workspace", "personal"]);
        yield* setupProviderMatching;
        const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
        const sent = Effect.fnUntraced(function* (driver: string) {
          const access = yield* agentAccess(threadId, environment);
          const index = yield* layeredIndex(access, { thread: threadId, driver });
          return index.parts.join("\n");
        });
        const notes = rpcHandlers["memory.list"]({ threadId, pendingOnly: false });

        const before = yield* files({ kind: "read", threadId });
        expect(before).toMatchObject({
          matching: false,
          links: [],
          sources: [{ provider: "Claude", file: "CLAUDE.md", personal: false }],
        });
        const source = before.sources[0]!.id;
        const { preview } = yield* files({ kind: "preview", threadId, source });
        expect(preview!.entries).toEqual([
          { line: 3, text: noteText, linked: false },
          { line: 4, text: "Keep pull requests small.", linked: false },
        ]);
        expect(yield* notes).toEqual([]);
        const confirm = { kind: "import", threadId, source, lines: [3, 4] } as const;
        yield* fs.writeFileString(claudeFile, rewritten);
        expect(yield* Effect.flip(files({ ...confirm, digest: preview!.digest }))).toMatchObject({
          detail: expect.stringContaining("changed since you saw it"),
        });
        expect(yield* notes).toEqual([]);
        yield* fs.writeFileString(claudeFile, content);
        expect((yield* files({ ...confirm, digest: preview!.digest })).imported).toEqual({
          proposed: 2,
          skipped: 0,
        });
        for (const note of yield* notes)
          yield* rpcHandlers["memory.review"]({
            threadId,
            key: note.key,
            version: note.version,
            action: { kind: "confirm" },
          });

        // What this chat follows: the provider's files, then the confirmed rules.
        const report = rpcHandlers["memory.chatFollows"]({ threadId });
        const follows = yield* report;
        expect(follows).toMatchObject({
          startFolder: root,
          memory: { boxes: ["project", "workspace", "personal"] },
          company: null,
        });
        expect(follows.memory.rules.map(({ text }) => text)).toContain(noteText);

        // Off by default: every provider gets every note.
        expect(yield* sent("claudeAgent")).toContain(noteText);
        const on = yield* files({ kind: "setMatching", threadId, enabled: true });
        const match = on.matches.find(({ alsoIn }) => alsoIn[0]!.line === 3)!;
        expect(match).toMatchObject({
          alsoIn: [{ provider: "Claude", file: "CLAUDE.md", line: 3, sendAnyway: false }],
          sentTo: ["Codex"],
        });
        expect(yield* sent("claudeAgent")).not.toContain(noteText);
        expect(yield* sent("codex")).toContain(noteText);
        expect((yield* report).memory.rules.map(({ text }) => text)).not.toContain(noteText);

        const note = { threadId, layer: match.layer, key: match.key } as const;
        const anyway = { ...note, kind: "sendAnyway", provider: "Claude" } as const;
        yield* files({ ...anyway, on: true });
        expect((yield* report).memory.rules.map(({ text }) => text)).toContain(noteText);
        expect(yield* sent("claudeAgent")).toContain(noteText);
        yield* files({ ...anyway, on: false });

        // The file changes: the note is sent again, and keeps its words until the person takes the new ones.
        yield* fs.writeFileString(claudeFile, rewritten);
        expect(yield* sent("claudeAgent")).toContain(noteText);
        expect((yield* report).memory.rules.map(({ text }) => text)).toContain(noteText);
        const link = (yield* files({ kind: "read", threadId })).links.find(
          ({ key }) => key === note.key,
        )!;
        expect(link).toMatchObject({ state: "changed", change: { line: 3, text: editedNoteText } });
        expect((yield* notes).map(({ text }) => text)).toContain(noteText);
        const updated = yield* files({
          ...note,
          kind: "update",
          version: link.version,
          digest: link.change!.digest,
          line: link.change!.line,
        });
        expect(updated.links.find(({ key }) => key === note.key)).toMatchObject({
          state: "current",
        });
        expect((yield* notes).map(({ text }) => text)).toContain(editedNoteText);
        expect((yield* files({ ...note, kind: "unlink" })).links).toHaveLength(1);
        expect(yield* fs.readFileString(claudeFile)).toBe(rewritten);

        // A reworded rule is held back once a memory model says it is the same.
        const reworded = "- Keep every pull request small.\n";
        yield* fs.writeFileString(claudeFile, reworded);
        let requests = 0;
        yield* installMemoryModelAccess({
          info: () => Effect.succeed({ driver: "claudeAgent", local: false, unavailable: null }),
          own: () => Effect.succeed({ instanceId: "claude", driver: "claudeAgent" }),
          ask: (_entry, { schema }) => {
            requests++;
            return Schema.decodeUnknownEffect(schema)({ same: [0] }).pipe(Effect.orDie);
          },
        });
        yield* setMemoryModels({
          entries: [{ instanceId: ProviderInstanceId.make("claude"), model: "small" }],
          sameProviderOnly: true,
        });
        // Inspecting the rule or the omitted count must not start a model comparison.
        const reported = report.pipe(
          Effect.map(({ memory }) => memory.rules.map(({ text }) => text)),
        );
        expect(yield* reported).toContain("Keep pull requests small.");
        yield* rpcHandlers["memory.summary"]({ threadId });
        expect(requests).toBe(0);
        const access = yield* agentAccess(threadId, environment);
        const claudeFiles = yield* filesFor("claudeAgent", "claudeAgent", root);
        const loaded = yield* Effect.promise(() => loadedFiles(claudeFiles, true));
        expect(loaded.map(({ digest }) => digest)).toEqual([digestOf(reworded)]);
        yield* judgeFileMatches(access, threadId, loaded, [
          {
            key: (yield* notes).find(({ text }) => text.includes("small"))!.key,
            layer: "workspace",
            text: "Keep pull requests small.",
          },
        ]);
        expect(requests).toBe(1);
        expect(yield* reported).not.toContain("Keep pull requests small.");
        expect(yield* sent("claudeAgent")).not.toContain("Keep pull requests small.");

        yield* fs.writeFileString(claudeFile, "- Use npm test.\n\n-----BEGIN PRIVATE KEY-----\n");
        expect(yield* Effect.flip(files({ kind: "preview", threadId, source }))).toMatchObject({
          detail: expect.stringContaining("Refused"),
        });
      }).pipe(
        Effect.scoped,
        // A real project, so the Project box is offered.
        Effect.provide(
          Layer.merge(
            profile,
            Layer.mock(ManagedProjectFolders)({
              namedProjectsRoot: root,
              isScratchProject: () => Effect.succeed(false),
            }),
          ),
        ),
        Effect.provideService(HostProcess.HomeDirectory, path.join(root, "home")),
        Effect.provideService(HostProcess.Environment, {}),
      );
    }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("imports another project's files from a main orchestrator under No project", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { profile, root } = yield* memoryModeProfile;
    const alpha = ProjectId.make("alpha");
    const claimed = ProjectId.make("claimed");
    const oldScratch = ProjectId.make("old-scratch");
    const archived = ProjectId.make("archived");
    const project = (id: ProjectId, title: string) =>
      ({
        id,
        title,
        workspaceRoot: path.join(root, id),
        repositoryIdentity: null,
        legacyScratch: id === oldScratch,
        archivedAt: id === archived ? "1970-01-01T00:00:00.000Z" : null,
      }) as OrchestrationProjectShell;
    const shells = [
      project(shell.projectId, "No project"),
      project(alpha, "Alpha"),
      project(claimed, "Claimed"),
      project(oldScratch, "Old scratch"),
      project(archived, "Archived"),
    ];
    const content = "- Use a numbered release checklist.\n";
    const file = path.join(root, alpha, "CLAUDE.md");
    yield* fs.makeDirectory(path.join(root, alpha));
    yield* fs.writeFileString(file, content);
    const files = rpcHandlers["memory.providerFiles"];
    yield* Effect.gen(function* () {
      yield* enableMemory;
      yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
      const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
      const claim = (day: number, ids: ReadonlyArray<ProjectId>) =>
        put({
          workspaces: [
            {
              id: "sandbox",
              name: "Sandbox",
              kind: "solo",
              projectKeys: ids.map((id) => projectPathKey(environment, path.join(root, id))),
              updatedAt: `1970-01-0${day}T00:00:00.000Z`,
            },
          ],
        });
      yield* claim(1, [claimed]);

      // Only the open projects of this workspace are offered, and No project is not one.
      expect(yield* files({ kind: "read", threadId })).toMatchObject({
        sources: [],
        projects: [{ id: alpha, title: "Alpha", current: false }],
      });
      for (const projectId of [claimed, oldScratch, archived])
        expect(yield* Effect.flip(files({ kind: "read", threadId, projectId }))).toMatchObject({
          detail: "That project is not in this workspace.",
        });

      const read = yield* files({ kind: "read", threadId, projectId: alpha });
      expect(read).toMatchObject({
        sources: [{ file: "CLAUDE.md", personal: false }],
        projects: [{ id: alpha, current: true }],
      });
      const source = read.sources[0]!.id;
      const target = { threadId, source, projectId: alpha } as const;
      const { preview } = yield* files({ ...target, kind: "preview" });
      expect(
        (yield* files({ ...target, kind: "import", digest: preview!.digest, lines: [1] })).imported,
      ).toEqual({ proposed: 1, skipped: 0 });

      // It waits in this orchestrator's review, although it belongs to the other project.
      const [note] = yield* rpcHandlers["memory.list"]({ threadId, pendingOnly: true });
      expect(note).toMatchObject({ text: noteText, scope: "project", trust: "proposed" });
      yield* rpcHandlers["memory.review"]({
        threadId,
        key: note!.key,
        version: note!.version,
        action: { kind: "confirm" },
      });
      const { storeId } = yield* memoryAccess(threadId, environment);
      const { stateDir } = yield* ServerConfig;
      const store = path.join(stateDir, "banneret", "memory", `${storeId}.sqlite`);
      const notesOf = (projectId: ProjectId) =>
        withNotes(store, projectId, 0, (notes) => notes.list(false).map(({ key }) => key));
      expect(notesOf(alpha)).toEqual([note!.key]);
      expect(notesOf(shell.projectId)).toEqual([]);
      expect(yield* fs.readFileString(file)).toBe(content);

      // Confirmed, it stays on the Memory page, with the line it came from.
      const page = rpcHandlers["memory.list"]({ threadId, pendingOnly: false });
      const links = Effect.map(files({ kind: "read", threadId }), (view) => view.links);
      expect(yield* page).toMatchObject([{ key: note!.key, scope: "project" }]);
      expect(yield* links).toMatchObject([
        { key: note!.key, file: "Alpha · CLAUDE.md", line: 1, state: "current" },
      ]);

      // Every control on it works from here, although it belongs to the other project.
      const linked = { threadId, layer: "workspace", key: note!.key } as const;
      yield* fs.writeFileString(file, `- ${editedNoteText}\n`);
      const [changed] = yield* links;
      expect(changed).toMatchObject({ state: "changed", change: { text: editedNoteText } });
      const takeNewWording = {
        ...linked,
        kind: "update",
        version: changed!.version,
        digest: changed!.change!.digest,
        line: 1,
      } as const;
      yield* files(takeNewWording);
      expect(yield* page).toMatchObject([{ text: editedNoteText }]);
      const [updated] = yield* page;
      yield* rpcHandlers["memory.review"]({
        threadId,
        key: note!.key,
        version: updated!.version,
        action: { kind: "pin" },
      });
      const [pinned] = yield* page;
      expect(pinned).toMatchObject({ trust: "pinned" });
      const { undoId } = yield* rpcHandlers["memory.deleteNote"]({
        threadId,
        key: note!.key,
        version: pinned!.version,
      });
      expect(yield* page).toEqual([]);
      yield* rpcHandlers["memory.undoDelete"]({ threadId, undoId });
      expect(yield* page).toMatchObject([{ key: note!.key, trust: "pinned" }]);
      expect(yield* links).toHaveLength(1);

      // Only the person's page reaches across projects: no agent here is given the rule.
      const index = yield* layeredIndex(yield* agentAccess(threadId, environment), {
        thread: threadId,
        driver: "claudeAgent",
      });
      expect(index.parts.join("\n")).not.toContain(editedNoteText);

      // Once the project leaves the workspace, its file is not read again.
      yield* claim(2, [claimed, alpha]);
      expect(yield* links).toMatchObject([{ file: "CLAUDE.md", state: "missing", change: null }]);
      expect(yield* Effect.flip(files(takeNewWording))).toMatchObject({
        detail: "That project is not in this workspace.",
      });
      yield* files({ ...linked, kind: "unlink" });
      expect(yield* links).toEqual([]);
      yield* claim(3, [claimed]);

      // A project orchestrator keeps to its own project.
      yield* saveDesignations(PERSONAL_KEY, {
        main: null,
        projects: { [shell.projectId]: threadId },
      });
      expect(yield* page).toEqual([]);
      expect((yield* files({ kind: "read", threadId })).projects).toBeUndefined();
      expect(yield* Effect.flip(files({ kind: "read", threadId, projectId: alpha }))).toMatchObject(
        { detail: "Only the main orchestrator imports another project's files." },
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          profile,
          Layer.mock(ProjectService)({
            getShell: (id) =>
              Effect.succeed(Option.fromNullishOr(shells.find((each) => each.id === id))),
            listShells: () => Effect.succeed(shells),
          }),
          Layer.mock(ManagedProjectFolders)({
            namedProjectsRoot: root,
            isScratchProject: (id) => Effect.succeed(id === shell.projectId),
          }),
        ),
      ),
      Effect.provideService(HostProcess.HomeDirectory, path.join(root, "home")),
      Effect.provideService(HostProcess.Environment, {}),
    );
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("persists modes by workspace and falls back when automatic built-in memory is off", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { profile } = yield* memoryModeProfile;
    const personal = { workspaceId: null } as const;
    const solo = { workspaceId: "sandbox" } as const;
    const get = rpcHandlers["memory.getMode"];
    const set = rpcHandlers["memory.setMode"];
    yield* Effect.gen(function* () {
      yield* put({
        workspaces: [
          {
            id: solo.workspaceId,
            name: "Sandbox",
            kind: "solo",
            projectKeys: [],
            updatedAt: "1970-01-01T00:00:00.000Z",
          },
        ],
      });
      expect(yield* get(personal)).toMatchObject({ mode: "layered", updatedAt: null });
      expect(yield* Effect.flip(set({ ...personal, mode: "banneret_only" }))).toMatchObject({
        detail: expect.stringContaining("off or unavailable"),
      });
      yield* rpcHandlers["memory.setSetting"]({ enabled: true });
      const { stateDir } = yield* ServerConfig;
      const config = path.join(stateDir, "banneret", "memory-capture.json");
      yield* fs.writeFileString(config, '{"enabled":false}');
      expect(yield* Effect.flip(set({ ...personal, mode: "banneret_only" }))).toMatchObject({
        detail: expect.stringContaining("capture is off"),
      });
      yield* fs.remove(config);
      const saved = yield* set({ ...personal, mode: "banneret_only" });
      expect(saved).toMatchObject({
        mode: "banneret_only",
        unavailable: null,
        updatedAt: expect.any(String),
      });
      expect(yield* get(solo)).toMatchObject({ mode: "layered", updatedAt: null });

      yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
      const incoming = {
        workspaceId: null,
        provider: "Claude",
        files: [
          { name: "testing.md", content: "Use npm test." },
          { name: "private.md", content: "-----BEGIN PRIVATE KEY-----" },
        ],
      } as const;
      const imported = rpcHandlers["memory.importProvider"];
      const list = rpcHandlers["memory.list"]({ threadId, pendingOnly: true });
      const preview = yield* imported({ ...incoming, batch: "provider-import", review: null });
      expect(preview).toMatchObject({
        proposals: [
          {
            provider: "Claude",
            file: "testing.md",
            key: "testing",
            text: "Use npm test.",
            scope: "project",
          },
        ],
        staged: 0,
        rejected: 1,
      });
      expect(yield* list).toEqual([]);
      const submit = { ...incoming, batch: "provider-import", review: preview.review };
      expect(yield* imported(submit)).toMatchObject({
        proposals: [],
        staged: 1,
        rejected: 1,
        changed: false,
      });
      expect(yield* list).toMatchObject([
        { text: "Use npm test.", source: "Claude · testing.md", trust: "proposed" },
      ]);
      yield* rpcHandlers["memory.setSetting"]({ enabled: false });
      expect(yield* Effect.flip(imported(submit))).toMatchObject({
        detail: expect.stringContaining("Built-in memory is unavailable"),
      });
      expect(yield* get(personal)).toMatchObject({
        mode: "banneret_only",
        unavailable: expect.stringContaining("off or unavailable"),
      });
    }).pipe(Effect.scoped, Effect.provide(profile));

    yield* Effect.gen(function* () {
      expect(yield* get(personal)).toMatchObject({
        mode: "banneret_only",
        updatedAt: expect.any(String),
      });
      expect(yield* set({ ...personal, mode: "layered" })).toMatchObject({ mode: "layered" });
      expect(yield* get(solo)).toMatchObject({ mode: "layered", updatedAt: null });
    }).pipe(Effect.provide(profile));
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("stages only the provider notes a person reviewed, for the destination they saw", () =>
  Effect.gen(function* () {
    const { profile, root } = yield* memoryModeProfile;
    const imported = rpcHandlers["memory.importProvider"];
    const list = rpcHandlers["memory.list"]({ threadId, pendingOnly: true }).pipe(
      Effect.map((notes) =>
        notes
          .map(({ key, text }) => [key, text] as const)
          .toSorted(([a], [b]) => a.localeCompare(b)),
      ),
    );
    const request = (batch: string, ...files: ReadonlyArray<readonly [string, string]>) => ({
      workspaceId: null,
      provider: "Claude" as const,
      files: files.map(([name, content]) => ({ name, content })),
      batch,
      review: null,
    });
    /** Previews, then returns the submission of exactly what that preview showed. */
    const reviewed = Effect.fnUntraced(function* (input: ReturnType<typeof request>) {
      const preview = yield* imported(input);
      return { preview, submit: { ...input, review: preview.review } };
    });
    yield* Effect.gen(function* () {
      yield* enableMemory;
      yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });

      const first = yield* reviewed(request("first", ["qa.md", "Use npm test."]));
      expect(first.preview.destination).toEqual({
        orchestrator: shell.title,
        main: true,
        project: "Release app",
      });
      expect(yield* imported(first.submit)).toMatchObject({ staged: 1, changed: false });
      // A repeat of a submission whose answer was lost writes nothing and is recognised.
      expect(yield* imported(first.submit)).toMatchObject({ staged: 0, changed: true });
      expect(yield* imported({ ...first.submit, review: null })).toMatchObject({
        proposals: [],
        saved: 1,
        duplicates: 0,
      });

      // The same key with new text, on its own, offers nothing and overwrites nothing.
      const conflict = yield* reviewed(request("again", ["qa.md", "Use pnpm test."]));
      expect(conflict.preview).toMatchObject({ proposals: [], conflicts: 1, duplicates: 0 });
      expect(yield* imported(conflict.submit)).toMatchObject({ staged: 0, changed: false });
      expect(yield* list).toEqual([["qa", "Use npm test."]]);

      const tag = "---\nname: tag\nscope: workspace\n---\nTag releases.";
      const mixed = yield* reviewed(
        request(
          "mixed",
          ["qa.md", "Use pnpm test."],
          ["same.md", "---\nname: qa\n---\nUse npm test."],
          ["tag.md", tag],
          ["tag-copy.md", tag],
          ["tag-project.md", "---\nname: tag\n---\nTag releases."],
          ["mine.md", "---\nscope: personal\n---\nA personal habit."],
          ["private.md", "-----BEGIN PRIVATE KEY-----"],
          ["outside.md", "---\nfile: ../outside\n---\nA path outside the project."],
          ["broken.md", "---\nkind: skill\n---\nNot a skill document."],
        ),
      );
      expect(mixed.preview).toMatchObject({
        proposals: [{ file: "tag.md", key: "tag", scope: "workspace" }],
        duplicates: 2,
        conflicts: 2,
        personal: 1,
        rejected: 3,
        saved: 0,
        staged: 0,
      });
      expect(JSON.stringify(mixed.preview)).not.toMatch(/npm test|private\.md|outside|broken/);
      expect(yield* list).toEqual([["qa", "Use npm test."]]);

      // Another import takes the key first: the reviewed submission is now stale.
      const other = yield* reviewed(request("other", ["tag.md", "Tag every build."]));
      yield* imported(other.submit);
      expect(yield* imported(mixed.submit)).toMatchObject({ staged: 0, changed: true });
      const kept = [
        ["qa", "Use npm test."],
        ["tag", "Tag every build."],
      ];
      expect(yield* list).toEqual(kept);

      // The same files for another orchestrator need a new review.
      const moved = yield* reviewed(request("moved", ["ship.md", "Ship on Friday."]));
      yield* saveDesignations(PERSONAL_KEY, { main: replacementId, projects: {} });
      expect(yield* imported(moved.submit)).toMatchObject({ staged: 0, changed: true });
      yield* saveDesignations(PERSONAL_KEY, { main: threadId, projects: {} });
      expect(yield* list).toEqual(kept);
      expect(yield* imported(moved.submit)).toMatchObject({ staged: 1, changed: false });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          profile,
          Layer.mock(ProjectService)({
            getShell: () =>
              Effect.succeedSome({
                id: shell.projectId,
                title: "Release app",
                workspaceRoot: root,
                repositoryIdentity: null,
              } as OrchestrationProjectShell),
            listShells: () => Effect.succeed([]),
          }),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

const enableMemory = rpcHandlers["memory.setSetting"]({ enabled: true });
const selectBanneretOnly = rpcHandlers["memory.setMode"]({
  workspaceId: null,
  mode: "banneret_only",
});

it.effect("rejects a capture provider with a known error at selection and launch", () =>
  Effect.gen(function* () {
    const { profile, launch, instanceId, options, providers, healthy } = yield* memoryModeProfile;
    yield* Effect.gen(function* () {
      yield* enableMemory;
      const unhealthy = { ...healthy, status: "error", auth: { status: "unknown" } } as const;
      providers[0] = unhealthy;
      expect(yield* Effect.flip(selectBanneretOnly)).toMatchObject({
        detail: expect.stringContaining("Automatic memory capture has no available model"),
      });
      providers[0] = healthy;
      yield* selectBanneretOnly;
      yield* setupMemoryMode;
      expect((yield* launch()).options(options)).toMatchObject({
        env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
      });
      providers[0] = unhealthy;
      const afterError = yield* launch();
      expect(afterError.options(options)).toBe(options);
      yield* afterError.record;
      expect(observedMemoryMode(threadId, instanceId)).toMatchObject({
        mode: "unavailable",
        reason: expect.stringContaining("Automatic memory capture"),
      });
    }).pipe(Effect.scoped, Effect.provide(profile));
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("records an unavailable launch when built-in memory is switched off after saving", () =>
  Effect.gen(function* () {
    const { profile, launch, instanceId, options } = yield* memoryModeProfile;
    yield* Effect.gen(function* () {
      yield* enableMemory;
      yield* selectBanneretOnly;
      yield* setupMemoryMode;
      yield* rpcHandlers["memory.setSetting"]({ enabled: false });
      const disabled = yield* launch();
      expect(disabled.options(options)).toBe(options);
      yield* disabled.record;
      expect(observedMemoryMode(threadId, instanceId)).toMatchObject({
        mode: "unavailable",
        reason: expect.stringContaining("Built-in memory is off"),
      });
    }).pipe(Effect.scoped, Effect.provide(profile));
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);

it.effect("reports an active Claude session without a launch record as unconfirmed", () =>
  Effect.gen(function* () {
    const { profile } = yield* memoryModeProfile;
    const state = yield* rpcHandlers["memory.sessionMode"]({ threadId }).pipe(
      Effect.provide(profile),
    );
    expect(state).toMatchObject({ driver: "claudeAgent", session: "unconfirmed" });
  }).pipe(Effect.provide(NodeServices.layer), withCompanyPolicy),
);
