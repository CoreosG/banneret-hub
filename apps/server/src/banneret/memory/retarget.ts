// Banneret Hub: "Change", the layer a queued proposal saves into (docs/hub/map/memory.md). The person
// may move it to a layer the chat that sent it ticked and the company allows. States are in
// noteMoves.ts: between Project and Workspace it is one update; to or from Personal it is begin, write
// in the other store, finish, and a restart finishes a move that was begun.
import {
  noteBoxes,
  OrchestratorMcpFailure,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { threadMemoryBoxes } from "../plugins/threadSettings.ts";
import type { memoryAccess } from "./access.ts";
import type { NoteStore } from "./store.ts";

type Raw = Effect.Success<ReturnType<typeof memoryAccess>>;
type Layer = "project" | "workspace" | "personal";
const refuse = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message }));

/**
 * The layers Change offers for a queued proposal: the ones its sender ticked (already within what the
 * company allows), other than where it saves now. A project move also needs the project it came from.
 */
export const changeTargets = Effect.fn("BanneretMemory.changeTargets")(function* (
  note: {
    readonly scope: string;
    readonly funnel?:
      | {
          readonly chain: readonly { readonly threadId: string }[];
          readonly projectId?: string | null | undefined;
        }
      | undefined;
  },
  environment: EnvironmentId,
) {
  const origin = note.funnel?.chain[0]?.threadId;
  if (!origin) return [] as Layer[];
  const { boxes } = yield* threadMemoryBoxes(origin as ThreadId, environment);
  return (noteBoxes(boxes) as Layer[]).filter(
    (layer) => layer !== note.scope && (layer !== "project" || !!note.funnel?.projectId),
  );
});

const sourceOf = Effect.fn("BanneretMemory.sourceOf")(function* (raw: Raw, key: string) {
  if (yield* raw.open((s) => s.isQueued(key))) return "workspace" as const;
  if (yield* raw.openPersonal((s) => s.isQueued(key), undefined, false)) return "personal" as const;
  return undefined;
});

/** Moves a queued proposal to `scope`, refusing a stale read, and never leaving it in two places. */
export const retarget = Effect.fn("BanneretMemory.retarget")(function* (
  raw: Raw,
  input: { readonly key: string; readonly version: string; readonly scope: Layer },
) {
  const source = yield* sourceOf(raw, input.key);
  if (!source) return yield* refuse("That proposal is no longer waiting for review.");
  const open =
    (store: "workspace" | "personal") =>
    <T>(run: (s: NoteStore) => T) =>
      store === "personal" ? raw.openPersonal(run, undefined, false) : raw.open(run);
  const from = open(source);
  // Project <-> Workspace stays in this store, as one update.
  if (source === "workspace" && input.scope !== "personal")
    return yield* from((s) =>
      s.retargetHere(input.key, input.version, input.scope as "project" | "workspace"),
    );
  const to = open(source === "workspace" ? "personal" : "workspace");
  if (source === "personal" && input.scope === "personal")
    return yield* refuse("It already saves into Personal.");
  const moved = yield* from((s) => s.beginRetarget(input.key, input.version, input.scope));
  yield* to((s) => s.acceptMoved(moved));
  yield* from((s) => s.finishRetarget(input.key));
});

/** Finishes any move a restart interrupted between begin and finish. */
export const recoverMoves = Effect.fn("BanneretMemory.recoverMoves")(function* (raw: Raw) {
  for (const store of ["workspace", "personal"] as const) {
    const from = <T>(run: (s: NoteStore) => T) =>
      store === "personal" ? raw.openPersonal(run, undefined, false) : raw.open(run);
    const to = <T>(run: (s: NoteStore) => T) =>
      store === "personal" ? raw.open(run) : raw.openPersonal(run, undefined, false);
    for (const moved of yield* from((s) => s.pendingRetargets())) {
      // A move into the same store (an update) never has a record; a record means the other store.
      yield* to((s) => s.acceptMoved(moved));
      yield* from((s) => s.finishRetarget(moved.key));
    }
  }
});

/** Which store holds a confirmed or pending note, for deleting it. */
export const holderOf = Effect.fn("BanneretMemory.holderOf")(function* (raw: Raw, key: string) {
  if (yield* raw.open((s) => s.has(key))) return "workspace" as const;
  if (yield* raw.openPersonal((s) => s.has(key), undefined, false)) return "personal" as const;
  return undefined;
});
