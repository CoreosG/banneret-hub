// Banneret Hub: the memory layers a thread reads, in precedence order (chat, project, workspace,
// personal; docs/hub/map/memory.md#memory-boxes). Project and Workspace notes share the workspace's
// store; Personal notes are a store of their own on this machine.
import { noteBoxes, type MemoryBox } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { unavailable } from "./access.ts";
import type { agentAccess } from "./agentAccess.ts";
import type { ModelNoteScope, NoteStore } from "./store.ts";

type Access = Effect.Success<ReturnType<typeof agentAccess>>;
export type NoteLayer = Extract<MemoryBox, "workspace" | "personal">;

/** Runs `run` in the store that holds the note, workspace store first. Fails when no layer has it. */
export const inNoteLayer = Effect.fn("BanneretMemory.inNoteLayer")(function* <T>(
  access: Access,
  key: string,
  run: (store: NoteStore, layer: NoteLayer) => T,
  mode?: "watcher",
) {
  if (access.notes && (yield* access.open((store) => store.has(key), mode)))
    return yield* access.open((store) => run(store, "workspace"), mode);
  if (access.personal && (yield* access.openPersonal((store) => store.has(key), mode)))
    return yield* access.openPersonal((store) => run(store, "personal"), mode);
  return yield* unavailable();
});

/** Reads every ticked note layer, workspace store first, then Personal. */
export const acrossNoteLayers = Effect.fn("BanneretMemory.acrossNoteLayers")(function* <T>(
  access: Access,
  run: (store: NoteStore, layer: NoteLayer) => T,
  mode?: "watcher",
) {
  const found: { readonly layer: NoteLayer; readonly value: T }[] = [];
  if (access.notes)
    found.push({ layer: "workspace", value: yield* access.open((s) => run(s, "workspace"), mode) });
  if (access.personal)
    found.push({
      layer: "personal",
      value: yield* access.openPersonal((s) => run(s, "personal"), mode),
    });
  return found;
});

/**
 * Which layer wins each key held in two layers: the person's choice, else the most specific layer
 * (workspace over personal). Returns the keys each layer must give up, and the sides of every clash.
 */
const clashes = Effect.fn("BanneretMemory.layerClashes")(function* (access: Access) {
  if (!access.notes || !access.personal) return [];
  const own = new Set(yield* access.openPersonal((s) => s.liveKeys(), "watcher"));
  return yield* access.open(
    (s) =>
      s
        .liveKeys()
        .filter((key) => own.has(key))
        .map((key) => ({ key, chosen: s.layerWinner(key) })),
    "watcher",
  );
});

/** The note index: workspace and project layers, then Personal, within one budget. */
export const layeredIndex = Effect.fn("BanneretMemory.layeredIndex")(function* (
  access: Access,
  context: ModelNoteScope,
  mode?: "watcher",
) {
  const budget = 6144;
  const parts: string[] = [];
  let used = 0;
  let omitted = 0;
  const clash = yield* clashes(access);
  // Both layers hold these keys; the winner delivers it and the other layer leaves it out.
  const workspaceLoses = new Set(clash.filter((c) => c.chosen === "personal").map((c) => c.key));
  const personalLoses = new Set(clash.filter((c) => c.chosen !== "personal").map((c) => c.key));
  const merge = (read: { parts: string[]; omitted: number; bytes: number }) => {
    parts.push(...read.parts);
    used += read.bytes;
    omitted += read.omitted;
  };
  if (access.notes)
    merge(yield* access.open((s) => s.index(context, budget, true, workspaceLoses), mode));
  if (access.personal)
    merge(
      yield* access.openPersonal(
        (s) => s.index(context, budget - used, !access.notes, personalLoses),
        mode,
      ),
    );
  if (clash.length && context.thread)
    yield* flagClashes(access, context.thread, clash).pipe(Effect.ignoreCause);
  return { parts, omitted };
});

/** Puts each clash on the thread's contradiction card, once. */
const flagClashes = Effect.fn("BanneretMemory.flagClashes")(function* (
  access: Access,
  thread: string,
  clash: ReadonlyArray<{ readonly key: string }>,
) {
  const personal = yield* access.openPersonal(
    (s) => clash.map(({ key }) => s.conflictSide(key)),
    "watcher",
  );
  yield* access.open((s) => {
    clash.forEach(({ key }, i) => s.raiseLayerConflict(thread, s.conflictSide(key), personal[i]!));
  }, "watcher");
});

const boxName: Record<MemoryBox, string> = {
  chat: "This chat",
  project: "Project",
  workspace: "Workspace",
  personal: "Personal",
};

/**
 * The one ticked note box a proposal goes to. The agent names it, and a box that is not ticked is
 * refused with the reason; with one note box ticked, it is used.
 */
export function chooseProposalBox(
  boxes: ReadonlyArray<MemoryBox>,
  asked: "project" | "workspace" | "personal" | undefined,
): { readonly box: "project" | "workspace" | "personal" } | { readonly refused: string } {
  const ticked = noteBoxes(boxes) as ReadonlyArray<"project" | "workspace" | "personal">;
  const list = ticked.map((box) => boxName[box]).join(", ") || "none";
  if (asked !== undefined)
    return ticked.includes(asked)
      ? { box: asked }
      : {
          refused: `Refused: ${boxName[asked]} is not ticked for this chat, so nothing was proposed there. Ticked note boxes: ${list}.`,
        };
  return ticked.length === 1
    ? { box: ticked[0]! }
    : { refused: `Name the box for this note with \`box\`. Ticked note boxes: ${list}.` };
}
