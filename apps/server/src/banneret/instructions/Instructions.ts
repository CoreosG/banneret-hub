// Banneret Hub: the "one instructions file" settings of this machine. Nothing here runs by itself:
// files are read when the person opens the settings, and written only when they ask.
import {
  InstructionsError,
  type InstructionsInput,
  instructionsMethod,
  type InstructionsView,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../../config.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { instanceHomeFolder } from "../memory/providerMatch.ts";
import { nativeFiles } from "../setupSync/files.ts";
import { writableOn } from "../setupSync/model.ts";
import { makeInstructions } from "./shim.ts";
import { type Target, targetFor, type Unsupported } from "./targets.ts";

class Instructions extends Context.Reference<{
  readonly run: (input: InstructionsInput) => Effect.Effect<InstructionsView, InstructionsError>;
}>("t3/banneret/instructions/Instructions", {
  defaultValue: () => ({
    run: () => Effect.fail(new InstructionsError({ reason: "failed" })),
  }),
}) {}

const isInstructionsError = Schema.is(InstructionsError);

export const layer = Layer.effect(
  Instructions,
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig;
    const home = yield* HostProcess.HomeDirectory;
    const platform = yield* HostProcess.Platform;
    const invocation = platform === "linux" ? undefined : yield* resolveSelfInvocation();
    const registry = yield* ProviderInstanceRegistry;
    const run = Effect.runPromiseWith(
      yield* Effect.context<ServerSettingsService | FileSystem.FileSystem | Path.Path>(),
    );
    const lock = Semaphore.makeUnsafe(1);

    /** One per instructions file among the providers installed here. */
    const targets = Effect.gen(function* () {
      const found = new Map<string, Target | Unsupported>();
      for (const instance of yield* registry.listInstances) {
        const snapshot = yield* instance.snapshot.getSnapshot;
        if (!snapshot.installed) continue;
        const providerHome = yield* instanceHomeFolder(snapshot.driver, instance.instanceId);
        const target = targetFor(snapshot.driver, home, providerHome);
        if (target) found.set("file" in target ? target.file : target.agent, target);
      }
      return [...found.values()];
    });

    const engine = makeInstructions({
      stateDir,
      home,
      files: nativeFiles(home, platform, invocation),
      supported: writableOn(platform),
      targets: () => run(targets),
    });

    const act = (input: InstructionsInput, now: number) => {
      switch (input.kind) {
        case "status":
          return engine.status(now);
        case "preview":
          return engine.preview(now);
        case "apply":
          return engine.apply(input.previewId, now);
        case "undo":
          return engine.undo(now);
        case "resolve":
          return engine.resolve(input.path, input.choice, now);
        case "backup":
          return engine.original(input.path, now);
      }
    };

    return {
      run: Effect.fn("Instructions.run")(function* (input: InstructionsInput) {
        const now = yield* Clock.currentTimeMillis;
        return yield* lock.withPermits(1)(
          Effect.tryPromise({
            try: () => act(input, now),
            catch: (cause) =>
              isInstructionsError(cause) ? cause : new InstructionsError({ reason: "failed" }),
          }),
        );
      }),
    };
  }),
);

/** All of it is the person's own: the answers hold their files' text, and an agent never gets it. */
export const rpcHandlers = (person: Effect.Effect<boolean>) => ({
  [instructionsMethod]: Effect.fn("Instructions.rpc")(function* (input: InstructionsInput) {
    if (!(yield* person)) return yield* new InstructionsError({ reason: "refused" });
    return yield* (yield* Instructions).run(input);
  }),
});
