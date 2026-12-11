// A main orchestrator designated in Personal gets Banneret's memory like a company's does: the
// memory strip's counts, the reminder watcher and the review cards all ask `memoryAccess`.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { pauseRelayOrigin } from "../agents/pause.ts";
import { saveDesignations } from "../OrchestratorState.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { put } from "../Workspaces.ts";
import { memoryAccess } from "./access.ts";
import { memorySettingsHandlers } from "./settings.ts";

const environmentId = EnvironmentId.make("personal-memory-test");
const main = ThreadId.make("personal-main");
const other = ThreadId.make("personal-other");
const shell = (id: ThreadId) => liveThreadShell(id);
const layers = Layer.mergeAll(
  Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
  Layer.mock(ThreadManagementService)({
    getThreadShell: (id) => Effect.succeed(shell(id)),
    getThreadRecords: (id) =>
      Effect.succeed(idleThreadProjection(shell(id)) as OrchestrationV2ThreadProjection),
  }),
  Layer.mock(ProjectService)({
    getShell: () =>
      Effect.succeedSome({
        workspaceRoot: "/project",
        repositoryIdentity: null,
      } as OrchestrationProjectShell),
  }),
  Layer.succeed(BanneretEnrolment, BanneretEnrolment.defaultValue()),
  Layer.mock(BanneretRelayFeed)({}),
  ServerConfig.layerTest(process.cwd(), { prefix: "personal-memory-" }),
).pipe(Layer.provideMerge(NodeServices.layer), Layer.provideMerge(NodeCrypto.layer));

it.effect(
  "a Personal main orchestrator is a memory orchestrator; other Personal threads are not",
  () =>
    Effect.gen(function* () {
      yield* put({ workspaces: [] });
      // The workspace has memory on; this computer's own switch is what is off, and it says so.
      expect(yield* Effect.flip(memoryAccess(main, environmentId))).toMatchObject({
        code: "feature_unavailable",
        message:
          'Memory is off on this computer. Turn on "Use Banneret memory" in Settings → Memory.',
      });
      yield* memorySettingsHandlers["memory.setSetting"]({ enabled: true });
      expect(yield* memoryAccess(main, environmentId)).toMatchObject({
        orchestrator: false,
        main: false,
      });
      yield* saveDesignations("personal", { main, projects: {} });
      expect(yield* memoryAccess(main, environmentId)).toMatchObject({
        orchestrator: true,
        main: true,
      });
      expect(yield* memoryAccess(other, environmentId)).toMatchObject({
        orchestrator: false,
        main: false,
      });
      // Pausing is a company control: the Personal orchestrator does not get it.
      expect(yield* pauseRelayOrigin(main, environmentId)).toBeUndefined();
    }).pipe(Effect.provide(layers)),
);
