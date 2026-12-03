import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "../config.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { isLegacyDataDirectory } from "./legacyScratch.ts";

export const layer = Layer.effect(
  ManagedProjectFolders.ManagedProjectFolders,
  Effect.gen(function* () {
    const { baseDir } = yield* ServerConfig;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    if (!(yield* isLegacyDataDirectory(baseDir))) return folders;

    return ManagedProjectFolders.ManagedProjectFolders.of({
      ...folders,
      scratchRoot: Effect.succeedNone,
      isScratchProject: Effect.fn("Banneret.ManagedScratch.isScratchProject")(() =>
        Effect.succeed(false),
      ),
      folderForThread: Effect.fn("Banneret.ManagedScratch.folderForThread")(
        () => Effect.succeedNone,
      ),
      ensureScratchProject: Effect.fail(
        new ManagedProjectFolders.ScratchUnavailableError({ baseDir }),
      ),
    });
  }),
).pipe(Layer.provide(ManagedProjectFolders.layer));
