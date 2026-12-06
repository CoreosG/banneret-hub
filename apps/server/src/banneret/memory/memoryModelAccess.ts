// Banneret Hub: connects the memory-model list to the provider instances (S14-S19). Installed with the
// memory watcher; the list itself, its placement and its fallback are in `memoryModels.ts`.
import { type MemoryModelInput, TaskLeaseError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { installRepeatJudge } from "./funnel.ts";
import { mayCaptureWithProvider } from "./captureSettings.ts";
import {
  installMemoryModelAccess,
  judgeSameRules,
  type EntryInfo,
  type MemoryModelAccess,
} from "./memoryModels.ts";

/**
 * Drivers whose models run on this machine, so no chat text leaves it. A fixed list in the server: a client's word
 * that an entry is local is never taken, and a driver not named here counts as remote.
 */
const localDrivers: ReadonlySet<string> = new Set(["ollama"]);

export const setupMemoryModels = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry;
  const gate = yield* ProviderInstallationGate;
  const threads = yield* ThreadManagementService;
  const { stateDir } = yield* ServerConfig;
  const info = Effect.fn("BanneretMemory.models.info")(
    function* (entry: MemoryModelInput): Effect.fn.Return<EntryInfo> {
      const instance = yield* registry.getInstance(entry.instanceId);
      if (!instance)
        return {
          driver: undefined,
          local: false,
          unavailable: "That provider is no longer set up.",
        };
      const provider = yield* instance.snapshot.getSnapshot;
      if (!instance.textGeneration.runStructured || !mayCaptureWithProvider(provider))
        return {
          driver: provider.driver,
          local: localDrivers.has(provider.driver),
          unavailable: "That provider is off, signed out or cannot write text now.",
        };
      return {
        driver: provider.driver,
        local: localDrivers.has(provider.driver),
        unavailable: null,
      };
    },
    Effect.orElseSucceed((): EntryInfo => ({
      driver: undefined,
      local: false,
      unavailable: "That provider could not be reached.",
    })),
  );
  const own: MemoryModelAccess["own"] = (thread: ThreadId) =>
    threads.getThreadRecords(thread, ["providerThreads"]).pipe(
      Effect.map(({ thread: row, providerThreads }) => {
        const provider = providerThreads.find(
          (p) => p.providerInstanceId === row.providerInstanceId,
        );
        return provider
          ? { instanceId: String(provider.providerInstanceId), driver: provider.driver }
          : undefined;
      }),
      Effect.orElseSucceed(() => undefined),
    );
  const refused = () =>
    new TaskLeaseError({ reason: "unavailable", detail: "That memory model did not answer." });
  const ask = Effect.fn("BanneretMemory.models.ask")(function* <A>(
    entry: MemoryModelInput,
    request: { readonly prompt: string; readonly schema: Schema.Codec<A> },
  ) {
    const instance = yield* registry.getInstance(entry.instanceId);
    const runner = instance?.textGeneration.runStructured;
    if (!instance || !runner) return yield* refused();
    return yield* gate.execute(
      instance.instanceId,
      runner({
        operation: "generateThreadTitle",
        cwd: stateDir,
        modelSelection: { instanceId: instance.instanceId, model: entry.model },
        outputSchema: request.schema,
        prompt: request.prompt,
      }),
    );
  }, Effect.mapError(refused));
  yield* installMemoryModelAccess({ info, own, ask });
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof judgeSameRules>>>();
  yield* installRepeatJudge({
    driverOf: (thread) => Effect.map(own(thread), (found) => found?.driver),
    judge: (thread, text, existing) =>
      judgeSameRules(thread, text, existing).pipe(
        Effect.provideContext(context),
        Effect.orElseSucceed(() => undefined),
      ),
  });
});
