// Banneret Hub: the continuation prompt of a hand-off that landed unassigned. It is not sent with the
// thread, because nobody has vouched for the sending machine; it waits here until a person assigns the
// thread, reads the message and chooses Continue. One file next to the ownership file, an entry per thread.
//
//   held --Continue, digest of what was shown matches--> sending (durable) --sent--> removed
//   sending --a crash, or a send that failed--> sending (the next read or Continue finishes it; the
//                                               command id is fixed, so the thread takes it once)
//   held --never assigned--> held (inert; the thread stays hidden and nothing offers it)
//
// A thread that is gone has its entry removed when Continue or a read finds it missing.
// oxlint-disable effecttsgo/node-builtin-import -- a random id names each temp file, as the ownership file does; a hash digests the text.
import * as NodeCrypto from "node:crypto";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { workspacesFilePath } from "./Workspaces.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

export const HeldContinuation = Schema.Struct({
  prompt: Schema.String,
  title: Schema.String,
  /** Where the thread came from; it is the sender the sent message is attributed to. */
  from: Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }),
  /** `sending` once the person released it; `released` is the digest they saw. */
  state: Schema.Literals(["held", "sending"]),
  released: Schema.optionalKey(Schema.String),
});
export type HeldContinuation = typeof HeldContinuation.Type;
const Held = Schema.Record(ThreadId, HeldContinuation);
const json = Schema.fromJsonString(Held);

/** The digest of a held message: SHA-256 of its UTF-8, in hex. The Hub's screens compute the same one. */
export const continuationDigest = (prompt: string) =>
  NodeCrypto.createHash("sha256").update(prompt, "utf8").digest("hex");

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
    Effect.andThen(retryLockedRename(fs.rename(temp, file))),
    Effect.tapError(() => Effect.ignore(fs.remove(temp))),
  );
});

const update = (change: (held: typeof Held.Type) => typeof Held.Type | undefined) =>
  lock.withPermits(1)(
    Effect.gen(function* () {
      const held = yield* read;
      const next = change(held);
      if (next !== undefined) yield* write(next);
    }),
  );

/** Keeps the prompt of a thread that landed unassigned. */
export const holdContinuation = (
  threadId: ThreadId,
  entry: Omit<HeldContinuation, "state" | "released">,
) => update((held) => ({ ...held, [threadId]: { ...entry, state: "held" } }));

/** The entry waiting for this thread, whatever its state. */
export const peekContinuation = (threadId: ThreadId) =>
  lock.withPermits(1)(Effect.map(read, (held) => held[threadId]));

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

/** Records, durably, that the person released this message after reading the one with `digest`. */
export const markSending = (threadId: ThreadId, digest: string) =>
  update((held) => {
    const entry = held[threadId];
    return entry === undefined
      ? undefined
      : { ...held, [threadId]: { ...entry, state: "sending", released: digest } };
  });

/** Takes the entry out once its message has been taken by the thread. */
export const removeContinuation = (threadId: ThreadId) =>
  update((held) => {
    if (held[threadId] === undefined) return undefined;
    const { [threadId]: _gone, ...rest } = held;
    return rest;
  });
