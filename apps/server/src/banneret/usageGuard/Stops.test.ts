import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { makePauseStore } from "../PauseStore.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { UsageGuard, type UsageGuardService } from "./Guard.ts";

const guardHolding = (held: string): UsageGuardService => ({
  status: Effect.succeed({ accounts: [], events: [] }),
  watch: Stream.empty,
  set: () => Effect.void,
  resume: () => Effect.void,
  evaluate: Effect.void,
  blocked: (_project, instanceId) =>
    Effect.succeed(instanceId === held ? "Claude is stopped by the usage guard." : undefined),
});

it.effect("holds scheduled runs on a stopped provider and starts the others", () =>
  Effect.gen(function* () {
    const pause = yield* makePauseStore;
    const projectId = ProjectId.make("project");
    const run = (instance: string, trigger = "scheduled") =>
      pause.scheduledRun(
        trigger,
        Effect.succeed("started" as const),
        { projectId, modelSelection: { instanceId: ProviderInstanceId.make(instance) } },
        undefined,
      );
    assert.strictEqual(yield* run("codex"), "started");
    const held = yield* run("claude");
    assert.deepStrictEqual(held, {
      task: { projectId, modelSelection: { instanceId: ProviderInstanceId.make("claude") } },
      threadId: null,
      dispatchFailed: false,
    });
    // A manual run is the person's own act and ignores holds.
    assert.strictEqual(yield* run("claude", "manual"), "started");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        SqlitePersistence.layerMemory,
        Layer.succeed(BanneretEnrolment, BanneretEnrolment.defaultValue()),
        Layer.succeed(UsageGuard, guardHolding("claude")),
        NodeServices.layer,
      ),
    ),
    Effect.scoped,
  ),
);
