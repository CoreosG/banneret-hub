// Banneret Hub: a thread that moves itself moves when the calling turn ends (docs/hub/map/safety.md).
// One saved move per thread, a later one replacing it; it runs at the next start if the turn ended
// while the Hub was down, re-checks its rules through the tool handler, and is dropped once something
// else has moved the thread.
import { RunId, type ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { workspacesFilePath } from "../Workspaces.ts";
import { readScratchWorkspaceId } from "../ScratchOwnership.ts";
import { levelFor, toolkitSource } from "../plugins/levels.ts";
import { retryLockedRename } from "../retryLockedRename.ts";

export type TurnEndRun = (
  caller: ThreadId,
  args: Record<string, unknown>,
) => Effect.Effect<unknown, { readonly message: string }>;

export class TurnEndMoves extends Context.Service<
  TurnEndMoves,
  {
    /** Keeps this thread's move for the end of `turn`, replacing a move kept earlier. */
    readonly keep: (
      thread: ThreadId,
      turn: RunId,
      args: Record<string, unknown>,
    ) => Effect.Effect<void>;
    /** The move tool's handler, registered once its toolkit has started. */
    readonly register: (run: TurnEndRun) => Effect.Effect<void>;
  }
>()("t3/banneret/agents/turnEndMoves") {}

const Kept = Schema.Record(
  Schema.String,
  Schema.Struct({
    turn: Schema.String,
    args: Schema.Record(Schema.String, Schema.Unknown),
    /** Where the thread was when the move was kept: its project and, for No project, its workspace. */
    from: Schema.Struct({ projectId: Schema.String, workspace: Schema.NullOr(Schema.String) }),
  }),
);
type Kept = typeof Kept.Type;
const File = Schema.fromJsonString(Kept);
const decodeFile = Schema.decodeEffect(File);
const encodeFile = Schema.encodeEffect(File);
const ended = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);

export const layer = Layer.effect(
  TurnEndMoves,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const threads = yield* ThreadManagementService;
    const file = path.join(path.dirname(yield* workspacesFilePath), "turn-end-moves.json");
    const lock = Semaphore.makeUnsafe(1);
    const layerScope = yield* Effect.scope;
    const runner = yield* Deferred.make<TurnEndRun>();
    const read = Effect.gen(function* () {
      if (!(yield* fs.exists(file))) return {} as Kept;
      return yield* decodeFile(yield* fs.readFileString(file));
    }).pipe(Effect.orElseSucceed((): Kept => ({})));
    const write = Effect.fn("TurnEndMoves.write")(function* (kept: Kept) {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file + ".new", yield* encodeFile(kept));
      yield* retryLockedRename(fs.rename(file + ".new", file));
    });
    /** Removes the kept move when it belongs to `turn`, and returns it. */
    const take = (thread: string, turn: string) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const kept = yield* read;
          const move = kept[thread];
          if (!move || move.turn !== turn) return undefined;
          const { [thread]: _, ...rest } = kept;
          yield* write(rest);
          return move;
        }),
      );
    const services =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof readScratchWorkspaceId> | ReturnType<typeof levelFor>>
      >();
    const where = Effect.fn("TurnEndMoves.where")(function* (thread: ThreadId) {
      const shell = yield* threads.getThreadShell(thread);
      if (!shell) return undefined;
      return {
        projectId: shell.projectId as string,
        workspace:
          (yield* readScratchWorkspaceId(thread).pipe(Effect.provideContext(services))) ?? null,
      };
    });
    // A run reports its end before its checkpoint is saved, and a move is refused until it is. The
    // move stays saved while this waits, so a restart still runs it.
    const checkpointSaved = (thread: ThreadId) =>
      threads.hasUnsettledCheckpointCapture(thread).pipe(
        Effect.repeat({
          while: (saving) => saving,
          schedule: Schedule.spaced("500 millis"),
        }),
        Effect.timeoutOption("5 minutes"),
        Effect.ignore,
      );
    const run = Effect.fn("TurnEndMoves.run")(
      function* (thread: string, turn: string) {
        if ((yield* read)[thread]?.turn !== turn) return;
        yield* checkpointSaved(thread as ThreadId);
        const move = yield* take(thread, turn);
        if (!move) return;
        const now = yield* where(thread as ThreadId);
        if (now?.projectId !== move.from.projectId || now.workspace !== move.from.workspace)
          return yield* Effect.logWarning("A kept move did not run: the thread moved since");
        // The agent's tool call passed the tool-level check; the person may have switched it off since.
        if ((yield* levelFor(thread as ThreadId, toolkitSource)) !== "read_write")
          return yield* Effect.logWarning("A kept move did not run: Banneret tools are off");
        const handler = yield* Deferred.await(runner);
        yield* handler(thread as ThreadId, move.args);
      },
      Effect.catchCause((cause) => Effect.logWarning("A move kept for a turn's end failed", cause)),
    );
    const turnEnded = (thread: string, turn: string) =>
      threads.getThreadRecords(thread as ThreadId, ["runs"], { runIds: [RunId.make(turn)] }).pipe(
        Effect.map((records) => {
          const found = records.runs.find((candidate) => candidate.id === turn);
          return found !== undefined && ended.has(found.status);
        }),
        Effect.orElseSucceed(() => false),
      );
    yield* Stream.suspend(() => threads.streamDomainEvents).pipe(
      Stream.runForEach((event) =>
        event.type === "run.updated" && ended.has(event.payload.status)
          ? Effect.forkScoped(run(event.threadId, event.payload.id))
          : Effect.void,
      ),
      Effect.catchCause((cause) => Effect.logWarning("Moves kept for a turn's end stopped", cause)),
      Effect.forkScoped,
    );
    // Turns that ended while the Hub was down.
    for (const [thread, move] of Object.entries(yield* read))
      if (yield* turnEnded(thread, move.turn)) yield* Effect.forkScoped(run(thread, move.turn));
    return TurnEndMoves.of({
      keep: Effect.fn("TurnEndMoves.keep")(function* (thread, turn, args) {
        const from = yield* where(thread).pipe(Effect.orDie);
        if (!from) return;
        yield* lock
          .withPermits(1)(
            Effect.flatMap(read, (kept) => write({ ...kept, [thread]: { turn, args, from } })),
          )
          .pipe(Effect.orDie);
        // The turn may have ended before the move was saved, and then no event will run it.
        if (yield* turnEnded(thread, turn))
          yield* Effect.forkIn(run(thread, turn).pipe(Effect.provideContext(services)), layerScope);
      }),
      register: Effect.fn("TurnEndMoves.register")(function* (handler) {
        yield* Deferred.succeed(runner, handler);
      }),
    });
  }),
);
