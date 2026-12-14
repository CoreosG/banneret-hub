// Banneret Hub: the memory layers a thread reads, in precedence order (chat, project, workspace,
// personal; docs/hub/map/memory.md#memory-boxes). Project and Workspace notes share the workspace's
// store; Personal notes are a store of their own on this machine.
import { noteBoxes, resolveClash, type MemoryBox } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { unavailable } from "./access.ts";
import type { agentAccess } from "./agentAccess.ts";
import { heldByProvider } from "./providerMatch.ts";
import { indexHeader, type ModelNoteScope, type NoteStore } from "./store.ts";

type Access = Effect.Success<ReturnType<typeof agentAccess>>;
export type NoteLayer = Extract<MemoryBox, "workspace" | "personal">;

/**
 * Runs `run` in the store that holds the note. A key held in both stores is read from the box that
 * wins it: the person's choice, otherwise the more specific (project or workspace before personal).
 * Fails when no ticked layer has it.
 */
export const inNoteLayer = Effect.fn("BanneretMemory.inNoteLayer")(function* <T>(
  access: Access,
  key: string,
  run: (store: NoteStore, layer: NoteLayer) => T,
  mode?: "watcher",
) {
  const here = access.notes
    ? yield* access.open((store) => ({ has: store.has(key), chosen: store.layerWinner(key) }), mode)
    : undefined;
  const mine = access.personal
    ? yield* access.openPersonal((store) => store.has(key), mode)
    : false;
  if (here?.has && mine) {
    // Both hold it: the winner is the person's choice, else the workspace store's more specific box.
    const winner = resolveClash(["workspace", "personal"], here.chosen as MemoryBox | undefined);
    return winner === "personal"
      ? yield* access.openPersonal((store) => run(store, "personal"), mode)
      : yield* access.open((store) => run(store, "workspace"), mode);
  }
  if (here?.has) return yield* access.open((store) => run(store, "workspace"), mode);
  if (mine) return yield* access.openPersonal((store) => run(store, "personal"), mode);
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

/** One key held in the workspace store and in Personal, and which of them is delivered. */
interface Clash {
  readonly key: string;
  readonly layers: readonly MemoryBox[];
  readonly winner: MemoryBox;
}

/**
 * Keys held in more than one box, and the box that wins each. Seam: notes with different keys that
 * disagree are the memory models' judgement (docs/hub/map/memory.md#memory-boxes), which this does not make.
 */
const clashes = Effect.fn("BanneretMemory.layerClashes")(function* (
  access: Access,
  onlyKey?: string,
) {
  if (!access.notes || !access.personal) return [] as Clash[];
  const own = new Map(
    (yield* access.openPersonal((s) => s.liveKeys(onlyKey), "watcher")).map((n) => [
      n.key,
      n.layer,
    ]),
  );
  if (!own.size) return [];
  return yield* access.open(
    (s) =>
      s
        .liveKeys(onlyKey)
        .filter(({ key }) => own.has(key))
        .map(({ key, layer }) => {
          const layers = [layer, own.get(key)!] as MemoryBox[];
          return {
            key,
            layers,
            winner: resolveClash(layers, s.layerWinner(key) as MemoryBox | undefined),
          };
        }),
    "watcher",
  );
});

const losingLayer = ({ winner }: Clash): NoteLayer =>
  winner === "personal" ? "workspace" : "personal";

/** A path reminder may wait in the queue while the person resolves a conflict. */
export const losesClash = Effect.fn("BanneretMemory.losesClash")(function* (
  access: Access,
  key: string,
  layer: NoteLayer,
) {
  const [clash] = yield* clashes(access, key);
  return !!clash && losingLayer(clash) === layer;
});

const indexBudget = 6144;

/** A preview uses exact and cached matches without asking a model or raising a contradiction. */
export const indexExclusions = Effect.fn("BanneretMemory.indexExclusions")(function* (
  access: Access,
  context: ModelNoteScope,
  purpose: "preview" | "delivery",
) {
  const clash = yield* clashes(access);
  const held = yield* heldByProvider(access, context.thread, context.driver, purpose);
  const workspace = new Set(held.workspace);
  const personal = new Set(held.personal);
  const excluded = { workspace, personal, clash };
  for (const item of clash) excluded[losingLayer(item)].add(item.key);
  return excluded;
});

/**
 * The note index: workspace and project layers, then Personal, within one budget. `personal: false`
 * leaves Personal out, as for a turn the company relay started. A note the chat's provider already has
 * in its own files is left out too.
 */
export const layeredIndex = Effect.fn("BanneretMemory.layeredIndex")(function* (
  access: Access,
  context: ModelNoteScope,
  readMode?: "watcher" | "preview",
  options: { readonly personal?: boolean } = {},
) {
  const mode = readMode === "preview" ? "watcher" : readMode;
  const reads = {
    workspace: !!access.notes,
    personal: access.personal && options.personal !== false,
  };
  const excluded = yield* indexExclusions(
    { ...access, personal: reads.personal },
    context,
    readMode === "preview" ? "preview" : "delivery",
  );
  // Reserve complete instructions before spending the remaining bytes on excerpts.
  // Render rules last so the standing-rules heading never applies to ordinary notes.
  const rules = reads.personal
    ? yield* access.openPersonal(
        (s) =>
          s.index(
            context,
            indexBudget - Buffer.byteLength(indexHeader),
            false,
            excluded.personal,
            "rules",
          ),
        mode,
      )
    : undefined;
  const room = indexBudget - (rules?.bytes ?? 0);
  const shared = reads.workspace
    ? yield* access.open((s) => s.index(context, room, true, excluded.workspace), mode)
    : undefined;
  const own = reads.personal
    ? yield* access.openPersonal(
        (s) => s.index(context, room - (shared?.bytes ?? 0), !shared, excluded.personal, "notes"),
        mode,
      )
    : undefined;
  const sections = [shared, own, rules];
  if (readMode !== "preview" && excluded.clash.length && context.thread)
    yield* flagClashes(access, context.thread, excluded.clash).pipe(Effect.ignoreCause);
  return {
    parts: sections.flatMap((section) => section?.parts ?? []),
    omitted: sections.reduce((sum, section) => sum + (section?.omitted ?? 0), 0),
    workspace: { keys: shared?.keys ?? [], skip: excluded.workspace },
    personal: { keys: [...(own?.keys ?? []), ...(rules?.keys ?? [])], skip: excluded.personal },
  };
});

/**
 * Puts each clash on the thread's contradiction card, once. The Personal side is kept as a local
 * reference only (its key and version): its text stays in the Personal store and is read from there
 * when the person looks at the card, so it is never copied into the workspace's store.
 */
const flagClashes = Effect.fn("BanneretMemory.flagClashes")(function* (
  access: Access,
  thread: string,
  clash: ReadonlyArray<Clash>,
) {
  const personal = yield* access.openPersonal(
    (s) => clash.map(({ key }) => s.conflictSide(key)),
    "watcher",
  );
  yield* access.open((s) => {
    clash.forEach(({ key }, i) => {
      const { key: ref, version, layer } = personal[i]!;
      s.raiseLayerConflict(thread, s.conflictSide(key), {
        key: ref,
        version,
        layer,
        text: "",
        source: "",
      });
    });
  }, "watcher");
});

/** Search across the ticked layers; a key found in two is listed once, from the box that wins it. */
export const searchLayers = Effect.fn("BanneretMemory.searchLayers")(function* (
  access: Access,
  query: string,
  scope: ModelNoteScope,
) {
  const found = yield* acrossNoteLayers(access, (store) => store.search(query, scope));
  const [shared, own] = [
    found.find((f) => f.layer === "workspace"),
    found.find((f) => f.layer === "personal"),
  ];
  const chosen = new Map<string, string | undefined>();
  if (shared && own)
    for (const note of shared.value)
      chosen.set(String(note.key), yield* access.open((s) => s.layerWinner(String(note.key))));
  const personalWins = (key: string) =>
    chosen.has(key) &&
    resolveClash(["workspace", "personal"], chosen.get(key) as MemoryBox | undefined) ===
      "personal";
  const kept = new Set<string>();
  return [
    ...(shared?.value ?? []).map((n) => ({ n, layer: "workspace" })),
    ...(own?.value ?? []).map((n) => ({ n, layer: "personal" })),
  ]
    .filter(({ n, layer }) => {
      const key = String(n.key);
      const twice = chosen.has(key);
      if (twice && (layer === "personal") !== personalWins(key)) return false;
      if (kept.has(key)) return false;
      kept.add(key);
      return true;
    })
    .map(({ n }) => n)
    .slice(0, 20);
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
