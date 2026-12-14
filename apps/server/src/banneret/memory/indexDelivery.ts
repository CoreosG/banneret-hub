import type { MessageId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import type { setupChatMemory } from "./chatSummary.ts";
import { readsNotes, relayMessageId } from "./agentAccess.ts";
import { layeredIndex } from "./layers.ts";
import { pastIndexOnlyLimit } from "./memoryBudget.ts";
import { modelOutput } from "./modelOutput.ts";
import { inlineIndexDrivers, type PromptHook } from "./promptHook.ts";

type ChatMemory = Pick<Effect.Success<typeof setupChatMemory>, "deliver">;

/**
 * The turn's memory context, by the thread's boxes: the note index when a note box is ticked, and
 * the chat's own summary once after a switch or compaction when This chat is ticked.
 */
export const setupIndexHook = Effect.fn("BanneretMemory.setupIndexHook")(function* (
  chat: ChatMemory,
) {
  const threads = yield* ThreadManagementService;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  const epochs = Effect.fn("BanneretMemory.epochs")(function* (thread: ThreadId, run: RunId) {
    const { runs, providerThreads, turnItems } = yield* threads.getThreadRecords(
      thread,
      ["runs", "providerThreads", "turnItems"],
      { runIds: [run], turnItemTypes: ["handoff", "compaction"] },
    );
    const instance = runs.find(({ id }) => id === run)?.providerInstanceId;
    const driver = providerThreads.find(
      (provider) => provider.providerInstanceId === instance,
    )?.driver;
    const done = turnItems.filter((item) => item.status === "completed");
    return {
      instance,
      driver,
      relay: relayMessageId(runs.find(({ id }) => id === run)?.userMessageId),
      index:
        done.findLast(
          (item) =>
            item.type === "handoff" ||
            (item.type === "compaction" && inlineIndexDrivers.has(driver ?? "")),
        )?.ordinal ?? 0,
      chat: done.at(-1)?.ordinal ?? 0,
    };
  });
  const index = Effect.fn("BanneretMemory.turnIndex")(
    function* (thread: ThreadId, run: RunId, message: MessageId) {
      const epoch = yield* epochs(thread, run);
      const result = yield* modelOutput(thread, environment, (access) =>
        Effect.gen(function* () {
          if (
            !readsNotes(access.boxes) ||
            (epoch.instance ?? access.providerInstanceId) !== access.providerInstanceId
          )
            return [];
          const { parts } = yield* layeredIndex(
            access,
            { thread, driver: epoch.driver },
            "watcher",
            // A turn the company relay started never receives Personal notes.
            { personal: !epoch.relay && !relayMessageId(message) },
          );
          const updatedAt = DateTime.formatIso(yield* DateTime.now);
          return parts.map((text, i) => ({
            key: `banneret_memory_index_${epoch.index}_${i}`,
            text,
            updatedAt,
          }));
        }),
      ).pipe(
        Effect.map(({ value }) => value),
        Effect.catchCause(() => Effect.succeed([])),
      );
      // Past the budget's index-only limit only the index is sent, so the chat summary waits (S34).
      if (yield* pastIndexOnlyLimit(thread)) return result;
      return [...result, ...(yield* chat.deliver(thread, run, epoch.chat))];
    },
    Effect.catchCause(() => Effect.succeed([])),
  );
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof index>>>();
  const hook: PromptHook = (thread, run, message) =>
    index(thread, run, message).pipe(Effect.provideContext(context));
  return hook;
});
