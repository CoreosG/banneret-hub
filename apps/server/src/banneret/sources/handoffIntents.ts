import { TaskLeaseTakeInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { workspacesFilePath } from "../Workspaces.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

const intentJson = Schema.fromJsonString(
  Schema.Struct({
    claim: Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/)),
    sourceId: Schema.String,
    sourceUrl: Schema.String,
    personId: Schema.String,
    machineId: Schema.String,
    providerTaskId: Schema.String,
    input: TaskLeaseTakeInput,
    author: Schema.optionalKey(Schema.Literals(["user", "agent"])),
    url: Schema.String,
    title: Schema.String,
    note: Schema.NullOr(Schema.String),
  }),
);
export type HandoffIntent = typeof intentJson.Type;
const encode = Schema.encodeEffect(intentJson);
const decode = Schema.decodeEffect(intentJson);

const location = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(path.dirname(yield* workspacesFilePath), "plugin-handoffs");
  return { fs, dir, file: (claim: string) => path.join(dir, claim + ".json") };
});

export const saveIntent = Effect.fn("PluginHandoff.save")(function* (intent: HandoffIntent) {
  const { fs, dir, file } = yield* location;
  const target = file(intent.claim);
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(target + ".new", yield* encode(intent), { mode: 0o600 });
  yield* retryLockedRename(fs.rename(target + ".new", target));
}, Effect.uninterruptible);

export const hasIntent = Effect.fn("PluginHandoff.has")(function* (claim: string) {
  const { fs, file } = yield* location;
  return yield* fs.exists(file(claim));
});

export const removeIntent = Effect.fn("PluginHandoff.remove")(function* (claim: string) {
  const { fs, file } = yield* location;
  yield* fs.remove(file(claim), { force: true });
});

export const readIntents = Effect.fn("PluginHandoff.read")(function* () {
  const { fs, dir, file } = yield* location;
  if (!(yield* fs.exists(dir))) return [];
  const files = (yield* fs.readDirectory(dir)).filter((name) => /^[a-f0-9-]{36}\.json$/.test(name));
  const intents = yield* Effect.forEach(files, (name) =>
    fs.readFileString(file(name.slice(0, -5))).pipe(
      Effect.flatMap(decode),
      Effect.filterOrFail(
        (intent) => intent.claim + ".json" === name,
        () => new Error("Handoff filename does not match the stored claim."),
      ),
      Effect.catch((error) =>
        Effect.logWarning("Could not read plugin handoff", error).pipe(Effect.as(undefined)),
      ),
    ),
  );
  return intents.filter((intent) => intent !== undefined);
});
