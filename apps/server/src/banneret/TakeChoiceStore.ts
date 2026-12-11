// Banneret Hub: what a person chose the last time they took a task, per workspace, and the choice made on a
// hand-off until the take it belongs to has run. Both stay on this device, beside the other local state.
// Nothing here goes to the relay.
import { TakeChoice } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { workspacesFilePath } from "./Workspaces.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

const lock = Semaphore.makeUnsafe(1);
const fileSchema = Schema.fromJsonString(Schema.Record(Schema.String, TakeChoice));
const decode = Schema.decodeEffect(fileSchema);
const encode = Schema.encodeEffect(fileSchema);

const fileOf = Effect.fn("TakeChoiceStore.fileOf")(function* (name: string) {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), name);
});

const read = Effect.fn("TakeChoiceStore.read")(function* (name: string) {
  const file = yield* fileOf(name);
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.exists(file))
    ? yield* fs.readFileString(file).pipe(
        Effect.flatMap(decode),
        // A file that cannot be read is the same as no memory: the dialog opens on its default.
        Effect.orElseSucceed(() => ({}) as Record<string, TakeChoice>),
      )
    : ({} as Record<string, TakeChoice>);
});

const write = Effect.fn("TakeChoiceStore.write")(function* (
  name: string,
  next: Record<string, TakeChoice>,
) {
  const file = yield* fileOf(name);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file + ".new", yield* encode(next));
  yield* retryLockedRename(fs.rename(file + ".new", file));
}, Effect.uninterruptible);

const change = (name: string, update: (all: Record<string, TakeChoice>) => void) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const all = { ...(yield* read(name)) };
      update(all);
      yield* write(name, all);
    }),
  );

const LAST = "take-choices.json";
const HANDOFFS = "handoff-choices.json";

/** The last choice made in a workspace, or null. `workspaceKey` is the workspace's id. */
export const lastTakeChoice = (workspaceKey: string) =>
  Effect.map(read(LAST), (all) => all[workspaceKey] ?? null);

export const rememberTakeChoice = (workspaceKey: string, choice: TakeChoice) =>
  change(LAST, (all) => {
    all[workspaceKey] = choice;
  });

/** The choice made when a hand-off was accepted: the take that follows runs it, on this machine. */
export const holdHandoffChoice = (handoffId: string, choice: TakeChoice) =>
  change(HANDOFFS, (all) => {
    all[handoffId] = choice;
  });

export const heldHandoffChoice = (handoffId: string) =>
  Effect.map(read(HANDOFFS), (all) => all[handoffId] ?? null);

export const dropHandoffChoice = (handoffId: string) =>
  change(HANDOFFS, (all) => {
    delete all[handoffId];
  });
