import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PeerLinks } from "../../peer/PeerLinks.ts";
import { PeerMcpClient } from "../../peer/PeerMcpClient.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadIssueService } from "../../orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { WorkflowAgents } from "../../workflows/WorkflowAgents.ts";
import * as WorkflowAgentThreads from "../../workflows/WorkflowAgentThreads.ts";
import { WorkflowForge } from "../../workflows/WorkflowForge.ts";
import { UsageGuard } from "./Guard.ts";

const projectId = ProjectId.make("project");
const shell = (instance: string) => ({
  projectId,
  deletedAt: null,
  modelSelection: { instanceId: ProviderInstanceId.make(instance), model: "model" },
});

const layerFor = (instance: string, sent: string[]) =>
  WorkflowAgentThreads.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService)({
          getThreadShell: () => Effect.succeed(shell(instance) as never),
          sendToThread: (input) =>
            Effect.sync(() => {
              sent.push(String(input.threadId));
              return { run: { id: "run" } } as never;
            }),
        }),
        Layer.mock(ThreadLaunchService)({}),
        Layer.mock(ThreadIssueService)({}),
        Layer.mock(PeerLinks)({}),
        Layer.mock(PeerMcpClient)({}),
        Layer.mock(ProviderRegistry)({}),
        Layer.mock(ProjectService)({}),
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
        }),
        Layer.succeed(WorkflowForge, { issues: {}, pullRequests: {} } as never),
        NodeCrypto.layer,
        ServerSettings.layerTest(),
      ),
    ),
  );

const turn = (thread: string) => ({
  key: "step",
  origin: { runId: "run", workflow: "flow", step: "step" },
  title: "Step",
  prompt: "Go on.",
  outputSchema: undefined,
  model: undefined,
  project: undefined,
  environment: undefined,
  thread,
});

it.effect("continues an existing thread only when the usage guard lets its provider through", () =>
  Effect.gen(function* () {
    const sent: string[] = [];
    const guard = (held: string) => ({
      ...UsageGuard.defaultValue(),
      holds: (_project: string, selection: { readonly instanceId: string }) =>
        Effect.succeed(selection.instanceId === held ? "Stopped by the usage guard." : undefined),
    });
    const start = (instance: string, held: string) =>
      Effect.gen(function* () {
        return yield* (yield* WorkflowAgents).start(turn(ThreadId.make("thread")));
      }).pipe(
        Effect.provide(layerFor(instance, sent)),
        Effect.provideService(UsageGuard, guard(held)),
      );
    const refused = yield* Effect.flip(start("claude", "claude"));
    assert.strictEqual("reason" in refused && refused.reason, "Stopped by the usage guard.");
    assert.deepStrictEqual(sent, []);
    yield* start("codex", "claude");
    assert.deepStrictEqual(sent, ["thread"]);
  }),
);
