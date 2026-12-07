import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import { layerEventSink } from "../../orchestration-v2/runtimeLayer.ts";
import * as ProviderSessionRuntime from "../../persistence/ProviderSessionRuntime.ts";
import * as AgentSessionImporter from "../../project/AgentSessionImporter.ts";
import { AgentSessionScanner } from "../../project/AgentSessionScanner.ts";
import { makeRecipeSetupImportFilter } from "./recipeSetupImports.ts";

const privateScanner = Layer.effect(
  AgentSessionScanner,
  Effect.gen(function* () {
    const scanner = yield* AgentSessionScanner;
    const omitSetup = yield* makeRecipeSetupImportFilter;
    return AgentSessionScanner.of({
      ...scanner,
      recentThreads: (...args) => omitSetup(scanner.recentThreads(...args)),
    });
  }),
);

// The route keeps the upstream scanner's cache and imports through its private view.
export const layer = Layer.fresh(AgentSessionImporter.layer).pipe(
  Layer.provide(privateScanner),
  Layer.provide(layerEventSink),
  Layer.provide(ProviderSessionRuntime.layer),
  Layer.provide(IdAllocator.layer),
  Layer.provide(ThreadCommandExecutor.layer),
  Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
);
