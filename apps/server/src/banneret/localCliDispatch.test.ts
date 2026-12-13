import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  GuestShareId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as ServerConfig from "../config.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import { LegacyV1ThreadImporter } from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import { makeAgentWorkspaceThreads } from "./agentWorkspaceThreads.ts";
import { bindLocalThreadCli, LocalThreadCliCall, threadWorkspaceFlag } from "./localThreadCli.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("A refused CLI send starts no provider"),
} satisfies ProviderAdapter.ProviderAdapterV2["Service"];
const database = Sqlite.layerMemory;
const layer = Layer.mergeAll(
  database,
  CommandReceiptStore.layer.pipe(Layer.provide(database)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "local-cli-dispatch" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: database, runEffectWorker: false },
  ),
  ServerSettings.layerTest(),
  ServerConfig.layerTest(process.cwd(), { prefix: "cli-send-refusal-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
  Layer.mock(ManagedProjectFolders)({
    namedProjectsRoot: "/projects",
    isScratchProject: () => Effect.succeed(true),
  }),
);

it.effect(
  "the local CLI cannot commit a send when a guest share opens during worktree restore",
  () =>
    Effect.gen(function* () {
      const engine = yield* OrchestratorV2;
      const threadId = ThreadId.make("thread:cli-dispatch");
      const projectId = ProjectId.make("project:cli-dispatch");
      const messageId = MessageId.make("message:cli-dispatch");
      const sessionId = AuthSessionId.make("local-cli");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-cli-dispatch"),
        threadId,
        projectId,
        title: "Test conversation",
        modelSelection: { instanceId, model: "test-model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const restore = Effect.gen(function* () {
        yield* engine.dispatch({
          type: "thread.guest-share.open",
          commandId: CommandId.make("share-during-restore"),
          threadId,
          shareId: GuestShareId.make("test-share"),
          host: "guest.example",
          expiresAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 })),
        });
      }).pipe(Effect.orDie);
      const [threads] = yield* Effect.gen(function* () {
        return yield* makeAgentWorkspaceThreads(yield* Threads.ThreadManagementService, engine, {
          listShells: () => Effect.succeed([]),
        });
      }).pipe(
        Effect.provide(
          // The replay runtime already built this layer with a no-op restore.
          Layer.fresh(Threads.layerWithLegacyImporter).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(ThreadWorktreeRestore)({ restore: () => restore }),
                Layer.mock(LegacyV1ThreadImporter)({
                  ensureTranscript: () =>
                    Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
                }),
              ),
            ),
          ),
        ),
      );
      yield* bindLocalThreadCli(sessionId).pipe(
        Effect.provideService(threadWorkspaceFlag, Option.none()),
      );
      const failure = yield* threads
        .sendToThread({
          threadId,
          projectId,
          messageId,
          commandId: CommandId.make("send-after-share"),
          text: "The CLI must not send this message",
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(
          Effect.provideService(LocalThreadCliCall, {
            target: threadId,
            outsideWorkspace: yield* Ref.make(false),
            lookupFailed: yield* Ref.make(false),
          }),
          Effect.provideService(McpInvocationContext, {
            environmentId: EnvironmentId.make("local"),
            thread: undefined,
            client: { sessionId, label: "CLI", access: "full-access" },
            capabilities: new Set(["orchestration"] as const),
            issuedAt: 0,
            requestNamespace: "cli-test",
          }),
          Effect.flip,
        );
      expect(failure).toMatchObject({
        _tag: "OrchestratorDispatchError",
        cause: { message: "The thread is no longer available to the local CLI." },
      });
      const records = yield* engine.getThreadRecords(threadId, ["messages"]);
      expect(records.thread.guestShare?.id).toBe("test-share");
      expect(records.messages).toEqual([]);
    }).pipe(Effect.provide(layer), Effect.scoped),
);
