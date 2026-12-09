import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";

const SessionDocument = Schema.fromJsonString(
  Schema.Struct({ environmentId: Schema.NonEmptyString, bearerToken: Schema.NonEmptyString }),
);
const decodeSession = Schema.decodeUnknownOption(SessionDocument);
const encodeSession = Schema.encodeEffect(SessionDocument);

export const makeDesktopAttachSessionFile = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const file = path.join(environment.stateDir, "desktop-attach-session");
  const windows = environment.platform === "win32";
  const safeStorage = windows
    ? yield* Effect.serviceOption(ElectronSafeStorage.ElectronSafeStorage)
    : Option.none();

  const contents = fs.readFileString(file);
  const read = (
    windows
      ? contents.pipe(
          Effect.flatMap((data) =>
            Option.isSome(safeStorage)
              ? safeStorage.value.decryptString(Buffer.from(data, "base64"))
              : Effect.succeed(""),
          ),
        )
      : contents
  ).pipe(
    Effect.map(decodeSession),
    Effect.orElseSucceed(() => Option.none()),
  );

  const write = Effect.fnUntraced(
    function* (session: typeof SessionDocument.Type) {
      let contents = yield* encodeSession(session);
      // macOS ad hoc signed builds must not trigger a keychain prompt after each update.
      if (windows) {
        if (Option.isNone(safeStorage) || !(yield* safeStorage.value.isEncryptionAvailable)) return;
        const encrypted = yield* safeStorage.value.encryptString(contents);
        contents = Buffer.from(encrypted).toString("base64");
      } else {
        yield* fs.chmod(file, 0o600).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.void,
          ),
        );
      }
      yield* writeFileStringAtomically({ filePath: file, contents }).pipe(Effect.provide(context));
    },
    Effect.catch(() => Effect.logWarning("Could not save this app's local sign-in.")),
  );

  return { read, write };
});
