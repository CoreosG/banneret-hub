import { TextGenerationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import { scratchFolderRoot } from "../project/ManagedProjectFolders.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { scratchFolderName } from "./scratchFolderCleanup.ts";

/**
 * A No project thread's folder is named after its first message (date, words, id). A title CLI
 * that runs there sees that name as its cwd and copies it into the title, so the title runs in an
 * empty folder instead, as Claude's title runs always do.
 */
export const scratchTitleCwd = Layer.effect(
  TextGeneration.TextGeneration,
  Effect.gen(function* () {
    const generation = yield* TextGeneration.TextGeneration;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = scratchFolderRoot((yield* ServerConfig).baseDir, path);
    const realPath = (target: string) =>
      fs.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));
    const isNoProjectFolder = Effect.fnUntraced(function* (cwd: string) {
      if (!scratchFolderName.test(path.basename(cwd))) return false;
      return (yield* realPath(path.dirname(cwd))) === (yield* realPath(root));
    });
    return TextGeneration.TextGeneration.of({
      ...generation,
      generateThreadTitle: Effect.fn("Banneret.generateNoProjectThreadTitle")(function* (input) {
        if (!(yield* isNoProjectFolder(input.cwd)))
          return yield* generation.generateThreadTitle(input);
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-title-" }).pipe(
          Effect.mapError(
            (cause) =>
              new TextGenerationError({
                operation: "generateThreadTitle",
                detail: "Failed to create title directory",
                cause,
              }),
          ),
        );
        return yield* generation.generateThreadTitle({ ...input, cwd });
      }, Effect.scoped),
    });
  }),
);

export const layer = scratchTitleCwd.pipe(Layer.provide(TextGeneration.layer));
