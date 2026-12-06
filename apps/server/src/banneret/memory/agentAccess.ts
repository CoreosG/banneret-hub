// Banneret Hub: memory as a thread's agent sees it, under the thread's boxes
// (docs/hub/map/memory.md#memory-boxes). Every model-facing read goes through here; the person's own
// screens use `memoryAccess` and see everything.
import {
  noteBoxes,
  type EnvironmentId,
  type MemoryBox,
  type MemoryRole,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { threadMemoryBoxes } from "../plugins/threadSettings.ts";
import { claimedBoxes } from "./memoryGrant.ts";
import { hubServes, memoryAccess, unavailable } from "./access.ts";
import type { NoteScope, NoteStore } from "./store.ts";

/** No boxes when the workspace does not serve the Hub's memory: no notes and no chat memory. */
export const agentMemoryBoxes = Effect.fn("BanneretMemory.agentBoxes")(function* (
  thread: ThreadId,
  environment: EnvironmentId,
) {
  if (!(yield* hubServes(thread, environment, "memory")))
    return { boxes: [] as ReadonlyArray<MemoryBox>, role: "ordinary" as MemoryRole };
  const resolved = yield* threadMemoryBoxes(thread, environment);
  // A creation call in flight may still owe this new thread its boxes; until then it reads nothing.
  const claimed = yield* claimedBoxes(thread, environment).pipe(Effect.orElseSucceed(() => []));
  const boxes = claimed ?? resolved.boxes;
  // A turn the company relay started (an ask, an answer, a message from someone else) never reads
  // the person's own Personal notes, whatever the thread ticks.
  return {
    boxes: (yield* relayTurn(thread)) ? boxes.filter((box) => box !== "personal") : boxes,
    role: resolved.role,
  };
});

/** Message ids the company relay starts a turn with: chat messages and answers to an ask. */
export const relayMessageId = (messageId: string | undefined) =>
  messageId !== undefined && /^(chat-|agent-ask:)/.test(messageId);

/** Whether the thread's running turn was started by the company relay. */
const relayTurn = Effect.fn("BanneretMemory.relayTurn")(
  function* (thread: ThreadId) {
    const threads = yield* ThreadManagementService;
    const active = (yield* threads.getThreadShell(thread))?.activeRunId;
    if (!active) return false;
    const run = (yield* threads.getThreadRecords(thread, ["runs"], { runIds: [active] })).runs[0];
    return relayMessageId(run?.userMessageId);
  },
  Effect.orElseSucceed(() => false),
);

/** Which layers of the workspace's store these boxes read; undefined when neither is ticked. */
export const notesFor = (boxes: ReadonlyArray<MemoryBox>): NoteScope | undefined =>
  boxes.includes("project") || boxes.includes("workspace")
    ? { project: boxes.includes("project"), workspace: boxes.includes("workspace") }
    : undefined;

/** Whether any note box is ticked: the memory tools, the index and note proposals need one. */
export const readsNotes = (boxes: ReadonlyArray<MemoryBox>) => noteBoxes(boxes).length > 0;

/**
 * `open` reads only the workspace-store layers the thread's boxes allow, and fails when it allows
 * none; `openPersonal` does the same for the Personal store.
 */
export const agentAccess = Effect.fn("BanneretMemory.agentAccess")(function* (
  thread: ThreadId,
  environment: EnvironmentId,
) {
  const access = yield* memoryAccess(thread, environment);
  const { boxes, role } = yield* agentMemoryBoxes(thread, environment);
  const notes = notesFor(boxes);
  const personal = boxes.includes("personal");
  const open = <T>(run: (store: NoteStore) => T, mode?: "watcher") =>
    notes ? access.open(run, mode, notes) : Effect.fail(unavailable());
  const openPersonal = <T>(run: (store: NoteStore) => T, mode?: "watcher") =>
    personal ? access.openPersonal(run, mode) : Effect.fail(unavailable());
  // `raw` is the person's full view, for the funnel's bookkeeping, which is not a read of notes.
  return { ...access, raw: access, boxes, role, notes, personal, open, openPersonal };
});
