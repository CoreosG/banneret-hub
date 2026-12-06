import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  OrchestrationV2AppThread,
  ProviderInstanceId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { CloudManagedEndpointRuntime } from "../../cloud/ManagedEndpointRuntime.ts";
import { ServerConfig } from "../../config.ts";
import * as GuestShareService from "../../guest/GuestShareService.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import { CommandOutputHub } from "../../orchestration-v2/CommandOutputHub.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import { EventSinkV2 } from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { makeEventNdjsonLogStore } from "../../provider/EventNdjsonLogger.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { laneBriefSection, laneNonce } from "../chat/LaneText.ts";

const brief = 'Private review scope: "billing".\nKeep this between us 😀.';
const marker = `[private brief: ${brief.length} chars]`;
const laneText = laneBriefSection(brief, laneNonce()) + '<<<LANE-DATA>>>\n"Check the export."';
const output = { items: [{ text: laneText }] };
const environmentId = EnvironmentId.make("brief-privacy");
const instanceId = ProviderInstanceId.make("codex");
const now = DateTime.makeUnsafe("2026-09-29T00:00:00.000Z");
const thread = Schema.decodeSync(OrchestrationV2AppThread)({
  id: "brief-privacy-thread",
  projectId: "brief-privacy-project",
  title: "Test thread",
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: {
    rootThreadId: "brief-privacy-thread",
    parentThreadId: null,
    relationshipToParent: null,
  },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const registry = ProviderAdapterRegistry.layerFromAdapters([]);
const runtime = ProviderReplayHarness.layerWithRegistry({ name: "lane-brief-privacy" }, registry, {
  runEffectWorker: false,
});
const settings = ServerSettings.layerTest({ guestSharingEnabled: true });
const threadManagement = ThreadManagementService.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(runtime, CommandReceiptStore.layer, settings)),
);
const providers = Layer.mock(ProviderRegistry.ProviderRegistry)({
  getProviders: Effect.succeed([]),
});
const agents = OrchestratorMcpService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      Layer.mock(ProjectService.ProjectService)({}),
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
      Layer.mock(RemoteDelegation.RemoteDelegation)({}),
      registry,
      providers,
    ),
  ),
);
const guests = GuestShareService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      providers,
      Layer.mock(CommandOutputHub)({}),
      DocumentText.layer,
      ServerSecretStore.layer,
      Layer.mock(AnalyticsService.AnalyticsService)({ record: () => Effect.succeed(true) }),
      Layer.mock(CloudManagedEndpointRuntime)({
        inspectConnector: Effect.succeed({
          pid: 1,
          readyConnections: 1,
          hostname: "env.t3.test",
          origin: null,
          protocol: "http2",
        }),
      }),
    ),
  ),
);
const layer = Layer.merge(agents, guests).pipe(
  Layer.provideMerge(threadManagement),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "brief-privacy-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

function expectRedacted(view: unknown) {
  const serialized = JSON.stringify(view);
  expect(serialized).toContain(marker);
  expect(serialized).toContain("Check the export.");
  expect(serialized).not.toContain("Private review scope");
  expect(serialized).not.toContain("OWNER-BRIEF");
}

it.effect(
  "only the live inbox result carries a brief, including when agents and guests read or export the same item",
  () =>
    Effect.gen(function* () {
      const eventSink = yield* EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const agent = yield* OrchestratorMcpService.OrchestratorMcpService;
      const guest = yield* GuestShareService.GuestShareService;
      const transcripts = yield* ThreadManagementService.ThreadManagementService;
      const itemId = TurnItemId.make("inbox-result");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("create-thread"),
            type: "thread.created",
            threadId: thread.id,
            occurredAt: now,
            payload: thread,
          },
          {
            id: EventId.make("inbox-complete"),
            type: "turn-item.updated",
            threadId: thread.id,
            occurredAt: now,
            payload: {
              id: itemId,
              threadId: thread.id,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              parentItemId: null,
              nativeItemRef: null,
              ordinal: 1,
              type: "dynamic_tool",
              toolName: "banneret_chat_inbox",
              status: "completed",
              title: null,
              input: {},
              output,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      expect(output.items[0]?.text).toContain(brief);
      expectRedacted(yield* orchestrator.getThreadSnapshot(thread.id));
      expectRedacted(
        yield* agent.readThread(
          {
            environmentId,
            requestNamespace: "other-agent",
            thread: {
              threadId: thread.id,
              providerSessionId: "other-agent",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          },
          { threadId: thread.id, view: "activity", itemId },
        ),
      );
      const { url } = yield* guest.create({ threadId: thread.id });
      const { token } = yield* guest.redeem({
        credential: url.slice(url.indexOf("#") + 1),
        name: "Guest",
      });
      expectRedacted((yield* guest.item(token, itemId)).item);
      expectRedacted(
        yield* transcripts.getThreadTranscript(thread.id).pipe(
          Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
      );
    }).pipe(Effect.provide(layer)),
);

it.effect.each([false, true])(
  "strips nested MCP response text from native provider logs (log privacy configured: %s)",
  (logPrivacy) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const store = yield* makeEventNdjsonLogStore(path.join(directory, "events.log"), {
        batchWindowMs: 0,
        ...(logPrivacy ? { privacy: {} } : {}),
      });
      yield* store.logger("native").write(
        {
          event: {
            result: {
              content: [{ type: "text", text: JSON.stringify({ output: JSON.stringify(output) }) }],
            },
          },
        },
        thread.id,
      );
      yield* store.close();
      const files = yield* fs.readDirectory(directory);
      expect(files).toHaveLength(1);
      expectRedacted(yield* fs.readFileString(path.join(directory, files[0]!)));
    }).pipe(Effect.provide(NodeServices.layer)),
);
