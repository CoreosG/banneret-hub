// T3's automatic settlement leaves a designated orchestrator alone. This runs the real sweep with
// only what it reads mocked, so the upstream settlement test file stays as T3 has it.
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ThreadId,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as GitManager from "../git/GitManager.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadSettlementService from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PendingSettleScripts from "../orchestration-v2/PendingSettleScripts.ts";
import { noPendingSettleScripts } from "./worktrees/janitor.testkit.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { DesignationsSource } from "./OrchestratorState.ts";

const NOW = "2026-08-28T12:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1_000;
const project = ProjectId.make("settlement-project");
const idle = (name: string) => ({
  ...liveThreadShell(ThreadId.make(name)),
  projectId: project,
  activeRunId: null,
  status: "idle" as const,
  createdAt: DateTime.makeUnsafe(Date.parse(NOW) - 60 * DAY_MS),
  updatedAt: DateTime.makeUnsafe(Date.parse(NOW) - 30 * DAY_MS),
  latestUserMessageAt: DateTime.makeUnsafe(Date.parse(NOW) - 30 * DAY_MS),
  latestResumingMessageAt: DateTime.makeUnsafe(Date.parse(NOW) - 30 * DAY_MS),
});

/** The threads the sweep settles when `held` hold an orchestrator role. */
const sweep = (held: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(NOW));
    const threads = [idle("held"), idle("other")];
    const settled = yield* Ref.make<ReadonlyArray<string>>([]);
    const reads = yield* Queue.unbounded<number>();
    const settings = { ...DEFAULT_SERVER_SETTINGS, sidebarAutoSettleAfterDays: 7 };
    const dependencies = Layer.mergeAll(
      Layer.mock(ProjectStore.ProjectStoreV2)({ listShells: () => Effect.succeed([]) }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadsWithPullRequests: () => Effect.succeed([]),
        getSettlementCandidates: () => Queue.offer(reads, 1).pipe(Effect.as(threads as never)),
      }),
      Layer.mock(Orchestrator.OrchestratorV2)({
        streamDomainEvents: Stream.empty,
        dispatch: ((command: OrchestrationV2Command) =>
          Ref.update(settled, (ids) => [
            ...ids,
            String((command as { threadId: string }).threadId),
          ]).pipe(Effect.as({ sequence: 1, storedEvents: [] }))) as never,
      }),
      Layer.mock(TerminalManager.TerminalManager)({
        hasActiveSubprocess: () => Effect.succeed(false),
      }),
      Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
      Layer.succeed(PendingSettleScripts.PendingSettleScripts, noPendingSettleScripts),
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
        resolve: () => Effect.succeed(null),
      }),
      Layer.mock(GitManager.GitManager)({}),
      Layer.mock(PullRequestService.PullRequestService)({
        subscribeMerges: Effect.succeed(Stream.empty),
        subscribeRefreshes: Stream.empty,
      }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        start: Effect.void,
        ready: Effect.void,
        getSettings: Effect.succeed(settings),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.succeed(Stream.empty),
      }),
      Layer.succeed(ServerActivation.ServerActivation, Effect.void),
      Layer.succeed(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size).fill(1)),
      ),
      FileSystem.layerNoop({}),
      Path.layer,
      Layer.succeed(
        DesignationsSource,
        Effect.succeed(new Set(held.map((name) => ThreadId.make(name)))),
      ),
    );
    return yield* Effect.gen(function* () {
      const service = yield* ThreadSettlementService.ThreadSettlementServiceV2;
      yield* service.start();
      yield* Queue.take(reads);
      yield* service.drain;
      return yield* Ref.get(settled);
    }).pipe(
      Effect.provide(
        Layer.effect(
          ThreadSettlementService.ThreadSettlementServiceV2,
          ThreadSettlementService.make,
        ).pipe(Layer.provide(dependencies)),
      ),
    );
  });

it.effect("never auto-settles a thread that holds an orchestrator role", () =>
  Effect.gen(function* () {
    assert.deepEqual(yield* sweep([]), ["held", "other"]);
    assert.deepEqual(yield* sweep(["held"]), ["other"]);
  }),
);
