// Banneret Hub: moves notes about the person out of a company workspace's store, and back again on
// Undo (docs/hub/map/memory.md#notes-about-you). Nothing moves unless the person picked it.
import * as Effect from "effect/Effect";
import type { memoryAccess } from "./access.ts";
import type { NoteStore } from "./store.ts";

type Raw = Effect.Success<ReturnType<typeof memoryAccess>>;
const personal = "personal";
const own = <T>(raw: Raw, run: (s: NoteStore) => T) => raw.openPersonal(run, undefined, false);

/** Moves the picked notes to Personal and returns the keys that stayed. */
export const moveToPersonal = Effect.fn("BanneretMemory.moveToPersonal")(function* (
  raw: Raw,
  picked: ReadonlyArray<{ readonly key: string; readonly version: string }>,
) {
  const failed: string[] = [];
  for (const { key, version } of picked) {
    // The key must be free there, so an unrelated note is never taken for this one.
    const taken = yield* own(raw, (s) => s.hasAny(key));
    const moved = taken
      ? undefined
      : yield* raw.open((s) => s.promote.leave(key, version, personal));
    if (!moved) {
      failed.push(key);
      continue;
    }
    if ((yield* own(raw, (s) => s.acceptMoved(moved, personal))) === "conflict") {
      yield* raw.open((s) => {
        s.cancelRetarget(moved.moveId);
        s.promote.forget(key);
      });
      failed.push(key);
    } else yield* raw.open((s) => s.finishRetarget(moved.moveId));
  }
  return failed;
});

/** Undo: moves back only what left this store, and returns the keys that stay in Personal. */
export const moveBack = Effect.fn("BanneretMemory.moveBack")(function* (
  raw: Raw,
  keys: ReadonlyArray<string>,
) {
  const failed: string[] = [];
  for (const key of keys) {
    const left = yield* raw.open((s) => (s.hasAny(key) ? undefined : s.promote.left(key)));
    const back = left
      ? yield* own(raw, (s) => s.promote.giveBack(key, left, raw.storeId))
      : undefined;
    if (!back) {
      failed.push(key);
      continue;
    }
    if ((yield* raw.open((s) => s.acceptMoved(back, raw.storeId))) === "conflict") {
      yield* own(raw, (s) => s.cancelRetarget(back.moveId));
      failed.push(key);
    } else {
      yield* own(raw, (s) => s.finishRetarget(back.moveId));
      yield* raw.open((s) => s.promote.forget(key));
    }
  }
  return failed;
});
