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
    /** Set when the proposal names a project file or path: Personal has no project to hold it. */
    readonly pointsAtProject?: boolean | undefined;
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
    (layer) =>
      layer !== note.scope &&
      (layer !== "project" || !!note.funnel?.projectId) &&
      (layer !== "personal" || !note.pointsAtProject),
  );
});

/** What a move into the Personal store names as its destination: there is one per machine. */
const personalDestination = "personal";
const open =
  (raw: Raw, store: "workspace" | "personal") =>
  <T>(run: (s: NoteStore) => T) =>
    store === "personal" ? raw.openPersonal(run, undefined, false) : raw.open(run);

const sourceOf = Effect.fn("BanneretMemory.sourceOf")(function* (
  raw: Raw,
  key: string,
  version: string,
) {
  if (yield* raw.open((s) => s.isQueued(key) && s.hasReviewVersion(key, version)))
    return "workspace" as const;
  if (
    yield* raw.openPersonal(
      (s) => s.isQueued(key) && s.hasReviewVersion(key, version),
      undefined,
      false,
    )
  )
    return "personal" as const;
  return undefined;
});

/** Moves a queued proposal to `scope`, refusing a stale read, and never leaving it in two places. */
export const retarget = Effect.fn("BanneretMemory.retarget")(function* (
  raw: Raw,
  input: { readonly key: string; readonly version: string; readonly scope: Layer },
) {
  const source = yield* sourceOf(raw, input.key, input.version);
  if (!source) return yield* refuse("That proposal is no longer waiting for review.");
  const from = open(raw, source);
  // Project <-> Workspace stays in this store, as one update.
  if (source === "workspace" && input.scope !== "personal")
    return yield* from((s) =>
      s.retargetHere(input.key, input.version, input.scope as "project" | "workspace"),
    );
  if (source === "personal" && input.scope === "personal")
    return yield* refuse("It already saves into Personal.");
  const to = open(raw, source === "workspace" ? "personal" : "workspace");
  // The destination is fixed now and travels with the record: a move into a workspace store is only ever
  // finished in the workspace it was begun for.
  const destination = source === "workspace" ? personalDestination : raw.storeId;
  // The key must be free there, so an unrelated note is never taken for this proposal.
  if (yield* to((s) => s.hasAny(input.key)))
    return yield* refuse("A different note already has that key there.");
  const moved = yield* from((s) =>
    s.beginRetarget(input.key, input.version, input.scope, destination),
  );
  const result = yield* to((s) => s.acceptMoved(moved, destination));
  if (result === "conflict") {
    yield* from((s) => s.cancelRetarget(moved.moveId));
    return yield* refuse("A different note already has that key there.");
  }
  yield* from((s) => s.finishRetarget(moved.moveId));
});

/**
 * Finishes any move a restart interrupted between begin and finish. A record is finished only in the
 * destination it was begun for: a Personal record names a workspace, and is left alone from any other.
 */
export const recoverMoves = Effect.fn("BanneretMemory.recoverMoves")(function* (raw: Raw) {
  for (const store of ["workspace", "personal"] as const) {
    const from = open(raw, store);
    const to = open(raw, store === "personal" ? "workspace" : "personal");
    for (const moved of yield* from((s) => s.pendingRetargets())) {
      const here = store === "personal" ? raw.storeId : personalDestination;
      if (moved.destination !== here) continue;
      const result = yield* to((s) => s.acceptMoved(moved, here));
      if (result === "conflict") yield* from((s) => s.cancelRetarget(moved.moveId));
      else yield* from((s) => s.finishRetarget(moved.moveId));
    }
  }
});

/** A name can occur in both boxes. Never guess if the same revision is visible in both. */
export const holderOf = Effect.fn("BanneretMemory.holderOf")(function* (
  raw: Raw,
  key: string,
  version: string,
) {
  const shared = yield* raw.open(
    (s) => !!s.reviewable(key, raw.main) && s.hasReviewVersion(key, version),
  );
  const personal =
    raw.orchestrator &&
    (yield* raw.openPersonal(
      (s) => s.has(key) && s.hasReviewVersion(key, version),
      undefined,
      false,
    ));
  if (shared === personal) return undefined;
  return personal ? ("personal" as const) : ("workspace" as const);
});
