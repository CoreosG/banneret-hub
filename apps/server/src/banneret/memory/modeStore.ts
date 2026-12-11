import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { MemoryMode, type MemoryMode as Mode } from "@t3tools/contracts";
import { workspacesFilePath } from "../Workspaces.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const Entry = Schema.Struct({ mode: MemoryMode, updatedAt: Schema.String });
const Modes = Schema.fromJsonString(Schema.Record(Schema.String, Entry));
const encode = Schema.encodeEffect(Modes);
const decode = Schema.decodeUnknownEffect(Modes);
const empty: typeof Entry.Type = { mode: "layered", updatedAt: "" };
const noModes: Readonly<Record<string, typeof Entry.Type>> = {};
const lock = Semaphore.makeUnsafe(1);

const file = Effect.gen(function* () {
  const path = yield* Path.Path;
  const directory = path.dirname(yield* workspacesFilePath);
  return path.join(directory, "memory-modes.json");
});

const read = Effect.fn("MemoryMode.read")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(path).pipe(
    Effect.flatMap(decode),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(noModes)),
  );
});

// JSON keys distinguish Personal (null) from every workspace id, including "personal".
const keyOf = (workspace: string | null) =>
  workspace === null ? "personal" : `workspace:${workspace}`;

export const readMemoryMode = Effect.fn("MemoryMode.get")(function* (workspace: string | null) {
  return (yield* read(yield* file))[keyOf(workspace)] ?? empty;
});

export const writeMemoryMode = Effect.fn("MemoryMode.set")(function* (
  workspace: string | null,
  mode: Mode,
) {
  return yield* lock.withPermit(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const target = yield* file;
      const modes = yield* read(target);
      const key = keyOf(workspace);
      const previous = modes[key] ?? empty;
      if (previous.mode === mode) return previous;
      const entry = { mode, updatedAt: DateTime.formatIso(yield* DateTime.now) };
      const staging = target + ".staging";
      const content = yield* encode({ ...modes, [key]: entry });
      yield* fs.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 });
      yield* fs.writeFileString(staging, content, { mode: 0o600 });
      yield* retryLockedRename(fs.rename(staging, target));
      return entry;
    }),
  );
});
