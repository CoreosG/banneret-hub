import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { AcpRegistryRuntimeCoordinator } from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import { importedMessageEvents } from "../orchestration-v2/importedHistory.ts";
import * as Legacy from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Projection from "../orchestration-v2/ProjectionStore.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { AgentSessionImporter } from "../project/AgentSessionImporter.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as Acp from "../provider/AcpRegistrySessions.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";

it("keeps an imported user transcript entry without granting person provenance", () => {
  const [message, item] = importedMessageEvents({
    prefix: "import",
    threadId: ThreadId.make("imported"),
    index: 0,
    message: { role: "user", text: "A historical prompt", createdAt: "2026-01-01T00:00:00Z" },
  });
  expect(message).toMatchObject({
    type: "message.updated",
    payload: { createdBy: "agent", creationSource: "server", role: "user", runId: null },
  });
  expect(item).toMatchObject({
    type: "turn-item.updated",
    payload: { createdBy: "agent", creationSource: "server", type: "user_message" },
  });
});

it.effect("V1 transcript hydration preserves the historical role with agent provenance", () => {
  const stores = Layer.merge(
    EventStore.layer,
    Projection.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  );
  const services = Legacy.layer.pipe(
    Layer.provideMerge(EventSink.layer.pipe(Layer.provideMerge(stores))),
    Layer.provideMerge(Sqlite.layerMemory),
  );
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("legacy-thread");
    const now = "2026-01-01T00:00:00.000Z";
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES ('legacy-project', 'Project', '/project', '[]', ${now}, ${now})`;
    yield* sql`INSERT INTO projection_threads (thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode, created_at, updated_at)
      VALUES (${threadId}, 'legacy-project', 'V1 thread', '{"instanceId":"codex","model":"test"}', 'full-access', 'default', ${now}, ${now})`;
    yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('legacy-message', ${threadId}, 'user', 'Historical prompt', 0, ${now}, ${now})`;
    const legacy = yield* Legacy.LegacyV1ThreadImporter;
    yield* legacy.reconcileShells;
    yield* legacy.ensureTranscript(threadId);
    const projection = yield* (yield* Projection.ProjectionStoreV2).getThreadProjection(threadId);
    expect(projection.messages).toMatchObject([
      { role: "user", createdBy: "agent", creationSource: "server" },
    ]);
    expect(projection.messages[0]).not.toHaveProperty("personVerified");
    expect(projection.turnItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "user_message", createdBy: "agent" }),
      ]),
    );
  }).pipe(Effect.provide(services));
});

it.effect("a new ACP session import launches an agent-authored thread", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("import-project");
    const threadId = ThreadId.make("imported-session");
    let author: string | undefined;
    const services = Layer.mergeAll(
      Layer.mock(ProjectService)({
        getById: () => Effect.succeedSome({ workspaceRoot: "/project" } as never),
      }),
      Layer.mock(ProviderInstanceRegistry)({
        getInstance: () =>
          Effect.succeed({
            driverKind: "acp-registry",
            acpSessionManagement: {},
            snapshot: { getSnapshot: Effect.succeed({ nativeSessions: { canLoad: true } }) },
          } as never),
      }),
      Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      Layer.mock(AcpRegistryRuntimeCoordinator)({ withSessionMutation: (effect) => effect }),
      Layer.mock(ThreadManagementService)({ getThreadShell: () => Effect.succeed(null) }),
      Layer.mock(ThreadLaunchService)({
        launch: (input) =>
          Effect.sync(() => {
            author = input.createdBy;
            return { threadId } as never;
          }),
      }),
      Layer.mock(ServerRuntimeStartup)({ enqueueCommand: (effect) => effect }),
      Layer.mock(AgentSessionImporter)({ importNativeHistory: () => Effect.succeed({} as never) }),
      NodeCrypto.layer,
      Sqlite.layerMemory,
    );
    const result = yield* Acp.AcpRegistrySessions.use((sessions) =>
      sessions.importSession({
        projectId,
        instanceId: ProviderInstanceId.make("acp"),
        sessionId: "native-acp",
      }),
    ).pipe(Effect.provide(Acp.layer.pipe(Layer.provide(services))));
    expect(result).toEqual({ threadId, imported: true });
    expect(author).toBe("agent");
  }),
);
