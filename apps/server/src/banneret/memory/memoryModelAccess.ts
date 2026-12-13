import { WorkspaceAccounts } from "../accounts/Gate.ts";
// Banneret Hub: connects the memory-model list to the provider instances (S14-S19). Installed with the
// memory watcher; the list itself, its placement and its fallback are in `memoryModels.ts`.
import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  type MemoryModelInput,
  type ProviderInstanceId,
  TaskLeaseError,
  textGeneratorForSelection,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProviderInstallationGate } from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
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
  const accounts = yield* WorkspaceAccounts;
  const gate = yield* ProviderInstallationGate;
  const threads = yield* ThreadManagementService;
  const generators = yield* TextGenerators.TextGenerators;
  const settings = yield* ServerSettingsService;
  const { stateDir } = yield* ServerConfig;
  const info = Effect.fn("BanneretMemory.models.info")(
    function* (entry: MemoryModelInput): Effect.fn.Return<EntryInfo> {
      const instance = yield* registry.getInstance(entry.instanceId);
      if (!instance) {
        // A model API from Settings → Providers. It counts as remote: its address can point anywhere.
        const generator = yield* settings.getSettings.pipe(
          Effect.map((all) => textGeneratorForSelection(all, entry.instanceId)),
          Effect.orElseSucceed(() => undefined),
        );
        if (!generator)
          return {
            driver: undefined,
            local: false,
            unavailable: "That provider is no longer set up.",
          };
        return {
          driver: generator.kind,
          local: false,
          unavailable: generator.enabled ? null : "That text generator is off.",
        };
      }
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
  const own: MemoryModelAccess["own"] = Effect.fn("BanneretMemory.models.own")(
    function* (thread: ThreadId, source?: ProviderInstanceId) {
      const instanceId = source ?? (yield* threads.getThreadShell(thread))?.providerInstanceId;
      const instance = instanceId ? yield* registry.getInstance(instanceId) : undefined;
      if (!instanceId || !instance) return undefined;
      const { driver } = yield* instance.snapshot.getSnapshot;
      return {
        instanceId: String(instanceId),
        driver: String(driver),
        model: DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[driver],
      };
    },
    Effect.orElseSucceed(() => undefined),
  );
  const refused = () =>
    new TaskLeaseError({ reason: "unavailable", detail: "That memory model did not answer." });
  const ask = Effect.fn("BanneretMemory.models.ask")(function* <A>(
    entry: MemoryModelInput,
    request: { readonly prompt: string; readonly schema: Schema.Codec<A> },
    threadId?: ThreadId,
  ) {
    if (accounts) {
      const thread = threadId ? yield* threads.getThreadShell(threadId) : null;
      const decision = yield* accounts.resolve({
        projectId: thread?.projectId,
        threadId,
        instanceId: entry.instanceId,
        model: entry.model,
      });
      if ("hold" in decision) return yield* refused();
    }
    const instance = yield* registry.getInstance(entry.instanceId);
    const generator = instance ? undefined : yield* generators.runner(entry.instanceId);
    const runner = generator ?? instance?.textGeneration.runStructured;
    if (!runner) return yield* refused();
    const generate = runner({
      operation: "generateThreadTitle",
      cwd: stateDir,
      modelSelection: { instanceId: entry.instanceId, model: entry.model },
      outputSchema: request.schema,
      prompt: request.prompt,
    });
    // The install gate holds work while a provider's CLI is being updated; a model API has none.
    return yield* generator ? generate : gate.execute(entry.instanceId, generate);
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
