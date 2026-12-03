import type { RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { modelOutput } from "./modelOutput.ts";
import { inlineIndexDrivers, type PromptHook } from "./promptHook.ts";

export const setupIndexHook = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const index = Effect.fn("BanneretMemory.turnIndex")(
    function* (thread: ThreadId, run: RunId) {
      const result = yield* modelOutput(thread, environment, (access) =>
        Effect.gen(function* () {
          const { runs, providerThreads, turnItems } = yield* threads.getThreadRecords(
            thread,
            ["runs", "providerThreads", "turnItems"],
            { runIds: [run], turnItemTypes: ["handoff", "compaction"] },
          );
          const instance =
            runs.find(({ id }) => id === run)?.providerInstanceId ?? access.providerInstanceId;
          if (instance !== access.providerInstanceId) return [];
          const driver = providerThreads.find(
            (provider) => provider.providerInstanceId === instance,
          )?.driver;
          const epoch =
            turnItems.findLast(
              (item) =>
                item.status === "completed" &&
                (item.type === "handoff" ||
                  (item.type === "compaction" && inlineIndexDrivers.has(driver ?? ""))),
            )?.ordinal ?? 0;
          const { parts } = yield* access.open(
            (store) => store.index({ thread, driver }),
            "watcher",
          );
          const updatedAt = DateTime.formatIso(yield* DateTime.now);
          return parts.map((text, i) => ({
            key: `banneret_memory_index_${epoch}_${i}`,
            text,
            updatedAt,
          }));
        }),
      );
      return result.value;
    },
    Effect.catchCause(() => Effect.succeed([])),
  );
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof index>>>();
  const hook: PromptHook = (thread, run) => index(thread, run).pipe(Effect.provideContext(context));
  return hook;
});
