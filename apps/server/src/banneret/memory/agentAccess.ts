// Banneret Hub: memory as a thread's agent sees it, under the thread's Memory value
// (docs/hub/map/memory.md#memory-scope). Every model-facing read goes through here; the person's own
// screens use `memoryAccess` and see everything.
import type { EnvironmentId, MemoryRole, MemoryScope, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { threadMemoryScope } from "../plugins/threadSettings.ts";
import { hubServes, memoryAccess, unavailable } from "./access.ts";
import type { NoteScope, NoteStore } from "./store.ts";

/** Off when the workspace does not serve the Hub's memory: no notes and no chat memory. */
export const agentMemoryScope = Effect.fn("BanneretMemory.agentScope")(function* (
  thread: ThreadId,
  environment: EnvironmentId,
) {
  if (!(yield* hubServes(thread, environment, "memory")))
    return { value: "off" as MemoryScope, role: "ordinary" as MemoryRole };
  return yield* threadMemoryScope(thread, environment);
});

export const notesFor = (value: MemoryScope): NoteScope | undefined =>
  value === "project" || value === "global" ? value : undefined;

/** `open` reads only the notes the thread's Memory value allows, and fails when it allows none. */
export const agentAccess = Effect.fn("BanneretMemory.agentAccess")(function* (
  thread: ThreadId,
  environment: EnvironmentId,
) {
  const access = yield* memoryAccess(thread, environment);
  const { value, role } = yield* agentMemoryScope(thread, environment);
  const notes = notesFor(value);
  const open = <T>(run: (store: NoteStore) => T, mode?: "watcher") =>
    notes ? access.open(run, mode, notes) : Effect.fail(unavailable());
  return { ...access, scope: value, role, notes, open };
});
