// Banneret Hub: on macOS the desktop app keeps saved connections in a mode 0600 file, never in safeStorage.
// Ad hoc signed builds are a new app to the keychain after each update, which asks for the login password.
// Nothing here reads the old keychain item. Other platforms keep upstream's store (`main.ts` uses this layer).
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

const CATALOG_FILE_MODE = 0o600;

// Upstream's file has `encryptedCatalog` instead of `catalog`. It does not decode here, so it reads as "no
// catalog" and the next save replaces it. Its keychain key is never asked for.
const FileCatalogDocument = Schema.Struct({
  version: Schema.Literal(1),
  catalog: Schema.String,
});
const decodeFileCatalogDocumentJson = Schema.decodeEffect(fromLenientJson(FileCatalogDocument));
const encodeFileCatalogDocumentJson = Schema.encodeEffect(fromLenientJson(FileCatalogDocument));

const makeFileCatalogStore = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const catalogPath = environment.path.join(environment.stateDir, "connection-catalog.json");

  return DesktopConnectionCatalogStore.DesktopConnectionCatalogStore.of({
    get: Effect.gen(function* () {
      const raw = yield* fileSystem.readFileString(catalogPath).pipe(
        Effect.asSome,
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(Option.none<string>())
            : Effect.fail(
                new DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreReadError({
                  catalogPath,
                  cause: error,
                }),
              ),
        ),
      );
      if (Option.isNone(raw)) {
        return Option.none<string>();
      }
      return yield* decodeFileCatalogDocumentJson(raw.value).pipe(
        Effect.map((document) => Option.some(document.catalog)),
        // Log the error kind only: a parse or schema error can quote part of the file, which holds tokens.
        Effect.catch((error) =>
          Effect.logWarning("Ignored a connection catalog this build cannot read.", {
            catalogPath,
            errorTag: error._tag,
          }).pipe(Effect.as(Option.none<string>())),
        ),
      );
    }).pipe(Effect.withSpan("desktop.connectionCatalogFile.get")),

    set: Effect.fn("desktop.connectionCatalogFile.set")(function* (catalog) {
      const writeError =
        (operation: "encode-document" | "replace-catalog-file") => (cause: unknown) =>
          new DesktopConnectionCatalogStore.DesktopConnectionCatalogStoreWriteError({
            operation,
            path: catalogPath,
            cause,
          });
      const encoded = yield* encodeFileCatalogDocumentJson({ version: 1, catalog }).pipe(
        Effect.mapError(writeError("encode-document")),
      );
      // The atomic write keeps the mode of the file it replaces, so narrow an older file first.
      // A symlink at this path can only be planted by the same user inside the 0700 state folder.
      yield* fileSystem.chmod(catalogPath, CATALOG_FILE_MODE).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.void,
        ),
        Effect.mapError(writeError("replace-catalog-file")),
      );
      yield* writeFileStringAtomically({ filePath: catalogPath, contents: `${encoded}\n` }).pipe(
        Effect.provide(services),
        Effect.mapError(writeError("replace-catalog-file")),
      );
      return true;
    }),
  });
});

const fileLayer = Layer.effect(
  DesktopConnectionCatalogStore.DesktopConnectionCatalogStore,
  makeFileCatalogStore,
);

/** macOS keeps the catalog in a file; every other platform keeps upstream's store, which `main.ts` supplies with its saved environments. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return environment.platform === "darwin" ? fileLayer : DesktopConnectionCatalogStore.layer;
  }),
);
