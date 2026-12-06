// Banneret Hub: the roundup of what waits in To review (docs/hub/prd/PRD-MEM-memory-parity.md, S27).
// Memory never interrupts the person: the count is read quietly, and a roundup is shown only when the
// person turned it on, daily or the next time they open the main chat. It adds to no badge.
import type { MemoryRoundupMode, MemoryRoundupView, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { rpcHandlers as leaseHandlers } from "../lease/LeaseService.ts";
import { memoryAccess } from "./access.ts";

const Stored = Schema.fromJsonString(
  Schema.Struct({
    mode: Schema.Literals(["off", "daily", "onOpen"]),
    shownOn: Schema.NullOr(Schema.String),
  }),
);
type StoredRoundup = typeof Stored.Type;

/** A roundup is the person's to turn on. */
const off: StoredRoundup = { mode: "off", shownOn: null };

const encodeStored = Schema.encodeEffect(Stored);

const file = Effect.gen(function* () {
  return `${(yield* ServerConfig).stateDir}/banneret/memory-roundup.json`;
});

const read = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(yield* file).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Stored)),
    Effect.catchCause(() => Effect.succeed(off)),
  );
});

const write = Effect.fn("BanneretMemory.roundup.write")(function* (value: StoredRoundup) {
  const fs = yield* FileSystem.FileSystem;
  const target = yield* file;
  yield* fs.makeDirectory(target.slice(0, target.lastIndexOf("/")), { recursive: true });
  yield* fs.writeFileString(target, yield* encodeStored(value));
});

/** The server's calendar day, so a daily roundup comes due once each day. */
export const dayOf = (ms: number) =>
  DateTime.formatIsoDate(DateTime.makeZonedUnsafe(ms, { timeZone: DateTime.zoneMakeLocal() }));

/** Whether the roundup shows now. Never with it off or with nothing waiting. */
export function roundupDue(input: {
  readonly mode: MemoryRoundupMode;
  readonly count: number;
  readonly opening: boolean;
  readonly shownOn: string | null;
  readonly today: string;
}) {
  if (input.mode === "off" || input.count === 0) return false;
  return input.mode === "onOpen" ? input.opening : input.shownOn !== input.today;
}

/** What the roundup needs to know of a waiting note to place it in a workspace. */
interface Waiting {
  readonly scope: string;
  readonly origin?: { readonly threadId: ThreadId } | undefined;
}

/**
 * Keeps the notes that belong to this workspace. A note from a chat is judged by the workspace of that chat, and
 * one whose chat cannot be placed is left out. A note with no origin belongs to the store it was read from, which
 * holds only this workspace's notes, except Personal, whose store spans every workspace.
 */
export const inWorkspace = Effect.fn("BanneretMemory.roundup.inWorkspace")(function* <
  N extends Waiting,
  E,
  R,
>(
  notes: ReadonlyArray<N>,
  home: string,
  storeIdOf: (thread: ThreadId) => Effect.Effect<string | undefined, E, R>,
) {
  const stores = new Map<ThreadId, string | undefined>();
  const kept: N[] = [];
  for (const note of notes) {
    if (!note.origin) {
      if (note.scope !== "personal") kept.push(note);
      continue;
    }
    const thread = note.origin.threadId;
    if (!stores.has(thread))
      stores.set(thread, yield* storeIdOf(thread).pipe(Effect.orElseSucceed(() => undefined)));
    if (stores.get(thread) === home) kept.push(note);
  }
  return kept;
});

export const readRoundup = Effect.fn("BanneretMemory.roundup.read")(function* (input: {
  readonly threadId?: ThreadId | undefined;
  readonly opening: boolean;
  readonly includeItems: boolean;
}) {
  const stored = yield* read;
  // Settings asks without a chat: only the mode, and nothing is due.
  if (input.threadId === undefined)
    return { mode: stored.mode, due: false, count: 0, items: [] } satisfies Omit<
      MemoryRoundupView,
      "person"
    >;
  const threadId = input.threadId;
  const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
  // To review is the main orchestrator's queue; no other chat has a roundup.
  const access = yield* memoryAccess(threadId, environment);
  const scoped = <N extends Waiting>(notes: ReadonlyArray<N>) =>
    inWorkspace(notes, access.storeId, (thread) =>
      Effect.map(memoryAccess(thread, environment), (origin) => origin.storeId),
    );
  if (!access.main) return { mode: stored.mode, due: false, count: 0, items: [] };
  if (!input.includeItems) {
    const shared = yield* access.open((store) => store.roundupOrigins());
    const personal = yield* access.openPersonal(
      (store) => store.roundupOrigins(),
      undefined,
      false,
    );
    const count = (yield* scoped([...shared, ...personal])).length;
    return { mode: stored.mode, due: false, count, items: [] };
  }
  const waiting = yield* leaseHandlers["memory.list"]({ threadId, pendingOnly: true });
  const proposals = yield* scoped(waiting.filter((note) => note.trust === "proposed"));
  const due = roundupDue({
    mode: stored.mode,
    count: proposals.length,
    opening: input.opening,
    shownOn: stored.shownOn,
    today: dayOf(yield* Clock.currentTimeMillis),
  });
  return {
    mode: stored.mode,
    due,
    count: proposals.length,
    items: due
      ? proposals.map((note) => ({
          key: note.key,
          text: note.text,
          box: note.scope,
          why: note.why,
        }))
      : [],
  } satisfies Omit<MemoryRoundupView, "person">;
});

export const setRoundupMode = Effect.fn("BanneretMemory.roundup.set")(function* (
  mode: MemoryRoundupMode,
) {
  yield* write({ ...(yield* read), mode });
});

export const markRoundupShown = Effect.fn("BanneretMemory.roundup.shown")(function* () {
  yield* write({ ...(yield* read), shownOn: dayOf(yield* Clock.currentTimeMillis) });
});

/** The mode and the quiet state, for a view that is not for one chat. */
export const roundupModeOnly = Effect.map(read, ({ mode }) => mode);
