// Banneret Hub: agent progress, inside the relay's limits (state table: README, "Progress limits").
// A working edit opens a 2 s window for its message; later ones in it replace one held edit, sent to
// the message id when it ends, so a closed message refuses it. A final state drops that and goes at once.
// Windows live in memory: a restart loses a held edit, and reconciliation stops dead progress.
import {
  CHAT_PROGRESS_STEPS_MAX_BYTES,
  type ChatProgress,
  type ChatWriteProgress,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

type Steps = ChatProgress["steps"];
type Update = Pick<ChatWriteProgress, "text" | "state"> & {
  readonly steps?: Steps | undefined;
};

const MAX_STEPS = 12;

const bytes = (steps: Steps) => new TextEncoder().encode(JSON.stringify(steps)).length;

const cut = (text: string, length: number) => {
  const points = Array.from(text);
  return points.length <= length ? text : points.slice(0, Math.max(0, length - 1)).join("") + "…";
};

/** The steps as given when they fit, else with the longest titles and states cut to one length. */
export function fitProgressSteps(steps: Steps): Steps {
  // The relay's encoder spends six bytes on each of these two line breaks, and JavaScript three.
  const plain = steps.slice(0, MAX_STEPS).map(({ title, state }) => ({
    title: title.replace(/[\u2028\u2029]/g, " "),
    state: state.replace(/[\u2028\u2029]/g, " "),
  }));
  if (bytes(plain) <= CHAT_PROGRESS_STEPS_MAX_BYTES) return plain;
  const at = (length: number) =>
    plain.map(({ title, state }) => ({ title: cut(title, length), state: cut(state, length) }));
  let low = 0;
  let high = CHAT_PROGRESS_STEPS_MAX_BYTES;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (bytes(at(middle)) <= CHAT_PROGRESS_STEPS_MAX_BYTES) low = middle;
    else high = middle - 1;
  }
  return at(low);
}

type Send<E> = (target: string, update: Update) => Effect.Effect<{ readonly id: string }, E>;

interface Window<E> {
  readonly names: ReadonlyArray<string>;
  readonly messageId: string;
  held: { readonly update: Update; readonly send: Send<E> } | undefined;
}

export const makeProgressWriter = Effect.fn("BanneretChat.makeProgressWriter")(function* <E>() {
  const scope = yield* Effect.scope;
  const windows = new Map<string, Window<E>>();
  const locks = new Map<string, Semaphore.Semaphore>();
  const lockFor = (writer: string) => {
    const lock = locks.get(writer) ?? Semaphore.makeUnsafe(1);
    locks.set(writer, lock);
    return lock;
  };
  const close = (window: Window<E>) => {
    for (const name of window.names) if (windows.get(name) === window) windows.delete(name);
  };
  const isOpen = (window: Window<E>) => window.names.some((n) => windows.get(n) === window);

  const run = (lock: Semaphore.Semaphore, window: Window<E>): Effect.Effect<void> =>
    Effect.sleep("2 seconds").pipe(
      Effect.andThen(
        lock.withPermits(1)(
          Effect.suspend(() => {
            const held = window.held;
            window.held = undefined;
            if (!isOpen(window)) return Effect.succeed(false);
            if (!held) {
              close(window);
              return Effect.succeed(false);
            }
            return held.send(window.messageId, held.update).pipe(
              Effect.as(true),
              Effect.catchCause((cause) => {
                close(window);
                return Effect.logWarning("Could not send held agent progress", cause).pipe(
                  Effect.as(false),
                );
              }),
            );
          }),
        ),
      ),
      Effect.flatMap((again) => (again ? run(lock, window) : Effect.void)),
    );

  /** Writes one update, now or when its window ends. Answers with the progress message's id. */
  return (writer: string, target: string, input: Update, send: Send<E>) => {
    const lock = lockFor(writer);
    const update = input.steps ? { ...input, steps: fitProgressSteps(input.steps) } : input;
    const name = (id: string) => writer + " " + id;
    return lock.withPermits(1)(
      Effect.gen(function* () {
        const window = windows.get(name(target));
        if (window && update.state === "working") {
          window.held = { update, send };
          return window.messageId;
        }
        if (window) close(window);
        const { id } = yield* send(target, update);
        if (update.state === "working") {
          const opened: Window<E> = {
            names: [name(target), name(id)],
            messageId: id,
            held: undefined,
          };
          for (const alias of opened.names) windows.set(alias, opened);
          yield* run(lock, opened).pipe(Effect.forkIn(scope));
        }
        return id;
      }),
    );
  };
});
