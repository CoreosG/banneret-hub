// Banneret Hub: what the worktree janitor remembers across restarts.
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const JanitorState = Schema.Struct({
  /** The shipped cleanup rules were handled once; a person's later choice is theirs. */
  rulesSeeded: Schema.Boolean,
  /** Worktree path to the fingerprint its owner chose to keep. */
  kept: Schema.Record(Schema.String, Schema.String),
});
type JanitorState = typeof JanitorState.Type;
const Json = Schema.fromJsonString(JanitorState);
const decode = Schema.decodeEffect(Json);
const encode = Schema.encodeEffect(Json);

export const makeJanitorState = Effect.fn("BanneretWorktrees.state")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(stateDir, "banneret", "worktree-janitor.json");
  const lock = yield* Semaphore.make(1);
  const read = fs.readFileString(file).pipe(
    Effect.flatMap(decode),
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed<JanitorState>({ rulesSeeded: false, kept: {} }),
    ),
    // An unreadable file must not switch cleanup back on for someone who switched it off.
    Effect.catch((cause) =>
      Effect.logWarning("worktree janitor state could not be read", { file, cause }).pipe(
        Effect.as<JanitorState>({ rulesSeeded: true, kept: {} }),
      ),
    ),
  );
  const update = (change: (state: JanitorState) => JanitorState) =>
    lock.withPermit(
      read.pipe(
        Effect.flatMap((state) => encode(change(state))),
        Effect.flatMap((contents) =>
          writeFileStringAtomically({ filePath: file, contents: `${contents}\n` }),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    );
  return { read, update };
});
