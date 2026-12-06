// Banneret Hub: the continuation prompt of a hand-off that landed unassigned. It is not sent with the
// thread, because nobody has vouched for the sending machine; it waits here until a person assigns the
// thread and chooses Continue. One file next to the ownership file, an entry per thread.
//
//   held --assigned and Continue--> sent (entry removed)
//   held --never assigned--> held (inert; the thread stays hidden and nothing offers it)
//
// A thread that is gone leaves an inert entry: Continue on it finds no thread and removes the entry.
// @effect-diagnostics nodeBuiltinImport:off - a random id names each temp file, as the ownership file does.
import * as NodeCrypto from "node:crypto";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { workspacesFilePath } from "./Workspaces.ts";

export const HeldContinuation = Schema.Struct({
  prompt: Schema.String,
  title: Schema.String,
  /** Where the thread came from, for the person's reading; never used to route anything. */
  from: Schema.Struct({ environmentId: Schema.NullOr(Schema.String), threadId: Schema.String }),
});
export type HeldContinuation = typeof HeldContinuation.Type;
const Held = Schema.Record(ThreadId, HeldContinuation);
const json = Schema.fromJsonString(Held);

const lock = Semaphore.makeUnsafe(1);
const location = Effect.gen(function* () {
  const path = yield* Path.Path;
  const dir = path.dirname(yield* workspacesFilePath);
  return { dir, file: path.join(dir, "held-continuations.json") };
});

const read = Effect.gen(function* () {
  const { file } = yield* location;
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
  if (text.trim() === "") return {};
  // An unreadable file offers no Continue; the person sends the message by hand, as before.
  return yield* Schema.decodeEffect(json)(text).pipe(Effect.orElseSucceed(() => ({})));
});

const write = Effect.fn("Banneret.writeHeldContinuations")(function* (held: typeof Held.Type) {
  const { dir, file } = yield* location;
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dir, { recursive: true });
  const temp = `${file}.${NodeCrypto.randomUUID()}.new`;
  const text = yield* Schema.encodeEffect(json)(held);
  yield* fs.writeFileString(temp, text, { mode: 0o600 }).pipe(
    Effect.andThen(fs.rename(temp, file)),
    Effect.tapError(() => Effect.ignore(fs.remove(temp))),
  );
});

/** Keeps the prompt of a thread that landed unassigned. */
export const holdContinuation = (threadId: ThreadId, entry: HeldContinuation) =>
  lock.withPermits(1)(Effect.flatMap(read, (held) => write({ ...held, [threadId]: entry })));

/** What waits for each of these threads. */
export const heldContinuations = (threadIds: ReadonlyArray<ThreadId>) =>
  lock.withPermits(1)(
    Effect.map(read, (held) =>
      threadIds.flatMap((threadId) => {
        const entry = held[threadId];
        return entry === undefined ? [] : [{ threadId, ...entry }];
      }),
    ),
  );

/** Takes the entry out and returns it, so a prompt is sent once. */
export const takeContinuation = (threadId: ThreadId) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const held = yield* read;
      const entry = held[threadId];
      if (entry === undefined) return undefined;
      const { [threadId]: _taken, ...rest } = held;
      yield* write(rest);
      return entry;
    }),
  );

/** Puts an entry back after a send that did not happen. */
export const restoreContinuation = holdContinuation;
