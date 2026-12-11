// Banneret Hub: Proactive mode. The watcher calls no model: it reads cheap sources each interval and
// sends the orchestrator one short note when a chosen check finds a change. Reactive (the default)
// runs nothing. Per-orchestrator settings and bookkeeping live in one JSON file in the state dir.
import {
  CommandId,
  DEFAULT_ORCHESTRATOR_WATCH_SETTINGS,
  MessageId,
  ORCHESTRATOR_WATCH_METHOD,
  OrchestratorWatchError,
  OrchestratorWatchSettings,
  type OrchestratorWatchPatch,
  OrchestratorWatchTrigger,
  orchestratorWatchSettingsProblem,
  type OrchestratorWatchStatus,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { ThreadManagementServiceShape } from "../orchestration-v2/ThreadManagementService.ts";
import { readDesignations } from "./OrchestratorState.ts";
import { loadScopes } from "./OrchestratorScope.ts";
import {
  makeLiveSources,
  WatchSources,
  type WatchItem,
  type WatchSourcesShape,
} from "./OrchestratorWatchSources.ts";
import { makePauseStore } from "./PauseStore.ts";
import { workspacesFilePath } from "./Workspaces.ts";
import { retryLockedRename } from "./retryLockedRename.ts";

const HOUR = 3_600_000;
const MINUTE = 60_000;
/** Pending changes beyond this are dropped, oldest first. */
const MAX_PENDING = 50;
/** How often the loop looks for a check that is due or a wake that can now go. */
const TICK = "15 seconds";

const Waiting = Schema.Literals(["quiet_hours", "hourly_limit", "paused"]);
const Pending = Schema.Struct({
  trigger: OrchestratorWatchTrigger,
  id: Schema.String,
  /** A fixed description: never text another person wrote. */
  label: Schema.String,
  /** A reference to look the item up by (an id), never free text. */
  ref: Schema.optional(Schema.String),
  wakes: Schema.Boolean,
  /** The change went away again before it was sent. It stays in the batch, so the batch is complete. */
  recovered: Schema.optional(Schema.Boolean),
});
type Pending = typeof Pending.Type;
const State = Schema.Struct({
  /** Per check, the ids seen at the last check. Absent means that check has no baseline yet. */
  seen: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  pending: Schema.Array(Pending),
  lastCheckAt: Schema.NullOr(Schema.Finite),
  nextCheckAt: Schema.NullOr(Schema.Finite),
  lastWakeAt: Schema.NullOr(Schema.Finite),
  lastWakeReason: Schema.NullOr(Schema.String),
  /** When the wakes of the last hour went out. */
  wakes: Schema.Array(Schema.Finite),
  /** When this run of Proactive began: a reset must not reuse an earlier run's command ids. */
  epoch: Schema.Finite,
  wakeSeq: Schema.Int,
  waiting: Schema.NullOr(Waiting),
  unavailable: Schema.Array(OrchestratorWatchTrigger),
});
export type WatchState = typeof State.Type;
const Entry = Schema.Struct({ settings: OrchestratorWatchSettings, state: State });
type Entry = typeof Entry.Type;
/** Workspace key, then thread id. */
const FileSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Entry)),
);
type WatchFile = typeof FileSchema.Type;
const isWatchError = Schema.is(OrchestratorWatchError);
const decodeFile = Schema.decodeEffect(FileSchema);
const encodeFile = Schema.encodeEffect(FileSchema);

export const freshState: WatchState = {
  seen: {},
  pending: [],
  lastCheckAt: null,
  nextCheckAt: null,
  lastWakeAt: null,
  lastWakeReason: null,
  wakes: [],
  epoch: 0,
  wakeSeq: 0,
  waiting: null,
  unavailable: [],
};

/** Minutes since local midnight, on the machine's own clock. */
const localMinutes = (ms: number) => {
  const parts = DateTime.toParts(
    DateTime.makeZonedUnsafe(ms, { timeZone: DateTime.zoneMakeLocal() }),
  );
  return parts.hour * 60 + parts.minute;
};
const clockMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Whether `ms` falls in quiet hours. An end before the start wraps past midnight. */
export const inQuietHours = (ms: number, quiet: OrchestratorWatchSettings["quietHours"]) => {
  if (quiet === null) return false;
  const now = localMinutes(ms);
  const start = clockMinutes(quiet.start);
  const end = clockMinutes(quiet.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
};

/** Structural equality of plain saved values. */
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const key = (item: { readonly trigger: string; readonly id: string }) =>
  item.trigger + "\0" + item.id;

/**
 * One check. A check read for the first time sets its baseline and wakes nothing. A check that cannot be
 * read keeps its baseline and its pending changes, so a relay hiccup never clears and then re-announces.
 * A pending change that has since gone away stays in the batch, marked recovered.
 */
export const applyCheck = (
  state: WatchState,
  settings: OrchestratorWatchSettings,
  reads: ReadonlyMap<OrchestratorWatchTrigger, ReadonlyArray<WatchItem> | undefined>,
  now: number,
): WatchState => {
  const seen: Record<string, ReadonlyArray<string>> = {};
  const present = new Set<string>();
  const fresh: Pending[] = [];
  const unavailable: OrchestratorWatchTrigger[] = [];
  for (const trigger of settings.triggers) {
    const items = reads.get(trigger);
    const before = state.seen[trigger];
    if (items === undefined) {
      unavailable.push(trigger);
      if (before !== undefined) seen[trigger] = before;
      continue;
    }
    seen[trigger] = items.map((item) => item.id);
    for (const item of items) {
      present.add(key({ trigger, id: item.id }));
      if (before !== undefined && !before.includes(item.id))
        fresh.push({
          trigger,
          id: item.id,
          label: item.label,
          ...(item.ref === undefined ? {} : { ref: item.ref }),
          wakes: item.wakes,
        });
    }
  }
  const kept = state.pending
    .filter((item) => settings.triggers.includes(item.trigger))
    .map((item): Pending => {
      const back = unavailable.includes(item.trigger) || present.has(key(item));
      const { recovered: _recovered, ...rest } = item;
      return back ? rest : { ...rest, recovered: true };
    });
  const known = new Set(kept.map(key));
  const pending = [...kept, ...fresh.filter((item) => !known.has(key(item)))].slice(-MAX_PENDING);
  return {
    ...state,
    seen,
    pending,
    unavailable,
    lastCheckAt: now,
    nextCheckAt: now + settings.intervalMinutes * MINUTE,
  };
};

const NAMES = {
  mentions: ["mention", "mentions"],
  asks: ["ask", "asks"],
  failingChecks: ["failing check", "failing checks"],
  stuckTasks: ["stuck task", "stuck tasks"],
  approvals: ["approval", "approvals"],
  machineState: ["machine offline", "machines offline"],
} as const satisfies Record<OrchestratorWatchTrigger, readonly [string, string]>;

const grouped = (pending: ReadonlyArray<Pending>) =>
  (Object.keys(NAMES) as OrchestratorWatchTrigger[]).flatMap((trigger) => {
    const items = pending.filter((item) => item.trigger === trigger);
    return items.length === 0 ? [] : [{ trigger, items }];
  });

/** The short reason shown as "last wake": `2 approvals, 1 failing check`. */
export const wakeReason = (pending: ReadonlyArray<Pending>) =>
  grouped(pending)
    .map(({ trigger, items }) => `${items.length} ${NAMES[trigger][items.length === 1 ? 0 : 1]}`)
    .join(", ");

/**
 * The note the orchestrator receives: fixed descriptions and references only, never text another
 * person wrote, so a collaborator cannot put instructions in it. It adds no permission: the
 * orchestrator acts as it does for any message.
 */
export const wakeNote = (pending: ReadonlyArray<Pending>, settings: OrchestratorWatchSettings) => {
  const lines = grouped(pending).flatMap(({ trigger, items }) => [
    `${NAMES[trigger][1]} (${items.length}):`,
    ...items
      .slice(0, 5)
      .map(
        (item) =>
          `- ${item.label}${item.ref === undefined ? "" : ` [${item.ref}]`}${item.wakes ? "" : " (information)"}${item.recovered === true ? " (since recovered)" : ""}`,
      ),
    ...(items.length > 5 ? [`- and ${items.length - 5} more`] : []),
  ]);
  return [
    `Proactive check: ${wakeReason(pending)} changed since the last wake.`,
    ...lines,
    "Review these and act within your access mode. Do the work you are allowed to do on your own. For anything else, post an open item or a message" +
      (settings.notify ? " and ping your person." : " without pinging your person."),
  ].join("\n");
};

const watchLock = Semaphore.makeUnsafe(1);
const fileLocation = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(path.dirname(yield* workspacesFilePath), "orchestrator-watch.json");
});

/**
 * This process is the only writer, so the parsed file is kept in memory per path: a tick reads nothing
 * from disk, and a change is written once. An unreadable file reads as empty, so every orchestrator is
 * Reactive, the safe default.
 */
const cache = new Map<string, WatchFile>();
const readWatchFile = Effect.gen(function* () {
  const file = yield* fileLocation;
  const cached = cache.get(file);
  if (cached !== undefined) return cached;
  const fs = yield* FileSystem.FileSystem;
  const loaded = (yield* fs.exists(file))
    ? yield* fs.readFileString(file).pipe(
        Effect.flatMap(decodeFile),
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("Orchestrator watch file unreadable", error),
            {} as WatchFile,
          ),
        ),
      )
    : ({} as WatchFile);
  cache.set(file, loaded);
  return loaded;
});

const writeWatchFile = Effect.fn("BanneretWatch.write")(function* (next: WatchFile) {
  const file = yield* fileLocation;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file + ".new", yield* encodeFile(next));
  yield* retryLockedRename(fs.rename(file + ".new", file));
  cache.set(file, next);
});

/** The file with one entry set, or removed when `after` is undefined. */
const withEntry = (
  all: WatchFile,
  scope: string,
  threadId: string,
  after: Entry | undefined,
): WatchFile => {
  const { [threadId]: _dropped, ...rest } = all[scope] ?? {};
  const scoped = after === undefined ? rest : { ...rest, [threadId]: after };
  const { [scope]: _scope, ...others } = all;
  return Object.keys(scoped).length === 0 ? others : { ...others, [scope]: scoped };
};

/** Changes one entry under the lock; `change` returns undefined to remove it. */
const updateEntry = (
  scope: string,
  threadId: string,
  change: (before: Entry | undefined) => Entry | undefined,
) =>
  watchLock.withPermits(1)(
    Effect.gen(function* () {
      const all = yield* readWatchFile;
      yield* writeWatchFile(withEntry(all, scope, threadId, change(all[scope]?.[threadId])));
    }),
  );

export const statusOf = (entry: Entry | undefined, now: number): OrchestratorWatchStatus => {
  const iso = (ms: number | null) =>
    ms === null ? null : DateTime.formatIso(DateTime.makeUnsafe(ms));
  const state = entry?.state ?? freshState;
  return {
    settings: entry?.settings ?? DEFAULT_ORCHESTRATOR_WATCH_SETTINGS,
    lastCheckAt: iso(state.lastCheckAt),
    nextCheckAt: entry?.settings.mode === "proactive" ? iso(state.nextCheckAt) : null,
    lastWakeAt: iso(state.lastWakeAt),
    lastWakeReason: state.lastWakeReason,
    wakesThisHour: state.wakes.filter((at) => at > now - HOUR).length,
    waiting: state.waiting,
    pendingChanges: state.pending.length,
    unavailable: state.unavailable,
  };
};

/** What saving new settings does to the bookkeeping: Reactive forgets everything; a new baseline starts fresh. */
export const withSettings = (
  before: Entry | undefined,
  settings: OrchestratorWatchSettings,
  now: number,
): Entry => {
  // Reactive runs nothing, but the last hour's wakes stay counted: switching away and back never
  // starts the hourly cap over.
  const wakeMemory = {
    wakes: before?.state.wakes ?? [],
    lastWakeAt: before?.state.lastWakeAt ?? null,
    lastWakeReason: before?.state.lastWakeReason ?? null,
  };
  if (settings.mode === "reactive") return { settings, state: { ...freshState, ...wakeMemory } };
  if (before === undefined || before.settings.mode === "reactive")
    return { settings, state: { ...freshState, ...wakeMemory, epoch: now } };
  const kept = (trigger: OrchestratorWatchTrigger) => settings.triggers.includes(trigger);
  const before_ = before.settings;
  const rescheduled =
    before_.intervalMinutes !== settings.intervalMinutes ||
    before_.triggers.length !== settings.triggers.length ||
    !before_.triggers.every(kept);
  return {
    settings,
    state: {
      ...before.state,
      seen: Object.fromEntries(
        Object.entries(before.state.seen).filter(([trigger]) =>
          kept(trigger as OrchestratorWatchTrigger),
        ),
      ),
      pending: before.state.pending.filter((item) => kept(item.trigger)),
      nextCheckAt: rescheduled ? null : before.state.nextCheckAt,
    },
  };
};

export interface DesignatedOrchestrator {
  readonly scopeKey: string;
  readonly relayOrigin: string | undefined;
  readonly threadId: ThreadId;
}

export interface WatcherDeps {
  /**
   * `targets`: the roles the watcher can act on now (their workspace resolves). `holders`: every
   * `scope + "\0" + thread` that holds a role, resolved or not. Undefined when that could not be read.
   */
  readonly orchestrators: Effect.Effect<
    | {
        readonly targets: ReadonlyArray<DesignatedOrchestrator>;
        readonly holders: ReadonlySet<string>;
      }
    | undefined
  >;
  readonly sources: WatchSourcesShape;
  /** Only these three calls: nothing here can start a model turn except by sending a message. */
  readonly threads: Pick<
    ThreadManagementServiceShape,
    "getThreadShell" | "sendToThread" | "hasReceipt"
  >;
  /** Runs `work` only while automatic work is running for `scope` (null for Personal); else `skipped`. */
  readonly admit: <A>(
    work: Effect.Effect<A>,
    skipped: Effect.Effect<A>,
    scope: string | null,
  ) => Effect.Effect<A>;
}

export const makeWatcher = (deps: WatcherDeps) => {
  const send = Effect.fn("BanneretWatch.send")(
    function* (
      target: DesignatedOrchestrator,
      state: WatchState,
      settings: OrchestratorWatchSettings,
    ) {
      const shell = yield* deps.threads.getThreadShell(target.threadId);
      if (!shell || shell.deletedAt || shell.archivedAt) return false;
      // One id per batch: a restart between the send and the save finds the receipt and sends nothing.
      const commandId = CommandId.make(
        `orch-watch-${target.scopeKey}-${target.threadId}-${state.epoch}-${state.wakeSeq + 1}`,
      );
      if (yield* deps.threads.hasReceipt(commandId)) return true;
      yield* deps.threads.sendToThread({
        threadId: target.threadId,
        projectId: shell.projectId,
        commandId,
        messageId: MessageId.make(commandId),
        text: wakeNote(state.pending, settings),
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      });
      return true;
    },
    Effect.catch((error) =>
      Effect.as(Effect.logWarning("Orchestrator watcher could not wake a thread", error), false),
    ),
  );

  type Outcome =
    | { readonly kind: "keep"; readonly state: WatchState }
    | { readonly kind: "wake"; readonly state: WatchState };

  /** The check, and what to do with its result. Nothing here sends or writes. */
  const process = Effect.fn("BanneretWatch.process")(function* (
    target: DesignatedOrchestrator,
    entry: Entry,
    now: number,
  ): Effect.fn.Return<Outcome> {
    const { settings } = entry;
    const scope = target.relayOrigin ?? null;
    let state: WatchState = {
      ...entry.state,
      // A check that is off keeps nothing waiting.
      pending: entry.state.pending.filter((item) => settings.triggers.includes(item.trigger)),
      wakes: entry.state.wakes.filter((at) => at > now - HOUR),
    };
    const due = state.nextCheckAt === null || now >= state.nextCheckAt;
    let running = true;
    if (due) {
      running = yield* deps.admit(Effect.succeed(true), Effect.succeed(false), scope);
      if (running) {
        const reads = yield* deps.sources
          .read(
            { key: target.scopeKey, relayOrigin: target.relayOrigin, threadId: target.threadId },
            settings.triggers,
          )
          .pipe(Effect.orElseSucceed(() => new Map<OrchestratorWatchTrigger, undefined>()));
        state = applyCheck(state, settings, reads, now);
      } else {
        // Paused: no check runs and nothing is lost; the first check after resume finds it all.
        state = { ...state, nextCheckAt: now + settings.intervalMinutes * MINUTE };
      }
    }
    // A mention from another owner never starts a wake alone: only a change that wakes does.
    if (!running) return { kind: "keep", state: { ...state, waiting: "paused" } };
    if (!state.pending.some((item) => item.wakes))
      return { kind: "keep", state: due ? { ...state, waiting: null } : state };
    if (inQuietHours(now, settings.quietHours))
      return { kind: "keep", state: { ...state, waiting: "quiet_hours" } };
    if (state.wakes.length >= settings.maxWakesPerHour)
      return { kind: "keep", state: { ...state, waiting: "hourly_limit" } };
    return { kind: "wake", state };
  });

  /**
   * Saves a pass's result and, when it asks for one, sends the wake, all under the file lock and after
   * looking again: a person who switched to Reactive or demoted the thread while a source was being
   * read gets no wake, and the stale result is not saved over their change.
   */
  const commit = (target: DesignatedOrchestrator, entry: Entry, outcome: Outcome, now: number) =>
    watchLock.withPermits(1)(
      Effect.gen(function* () {
        const all = yield* readWatchFile;
        const current = all[target.scopeKey]?.[target.threadId];
        if (
          current === undefined ||
          current.state.epoch !== entry.state.epoch ||
          !sameValue(current.settings, entry.settings)
        )
          return;
        let { state } = outcome;
        if (outcome.kind === "wake") {
          const live = yield* deps.orchestrators;
          const holds = live?.holders.has(target.scopeKey + "\0" + target.threadId) === true;
          const sent =
            holds &&
            (yield* deps.admit(
              send(target, state, entry.settings),
              Effect.succeed(false),
              target.relayOrigin ?? null,
            ));
          state = sent
            ? {
                ...state,
                waiting: null,
                pending: [],
                wakes: [...state.wakes, now],
                lastWakeAt: now,
                lastWakeReason: wakeReason(state.pending),
                wakeSeq: state.wakeSeq + 1,
              }
            : { ...state, waiting: holds ? "paused" : state.waiting };
        }
        if (sameValue(state, current.state)) return;
        yield* writeWatchFile(
          withEntry(all, target.scopeKey, target.threadId, { settings: current.settings, state }),
        );
      }),
    );

  /** One look at every Proactive orchestrator on this machine. */
  const pass = Effect.fn("BanneretWatch.pass")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const live = yield* deps.orchestrators;
    const before = yield* readWatchFile;
    if (live !== undefined) {
      // A thread that no longer holds a role keeps no settings: a replacement starts Reactive. A role
      // whose workspace cannot be resolved this moment (a company mid re-join) still holds it.
      const gone = Object.entries(before).flatMap(([scope, threads]) =>
        Object.keys(threads)
          .filter((threadId) => !live.holders.has(scope + "\0" + threadId))
          .map((threadId) => [scope, threadId] as const),
      );
      if (gone.length > 0)
        yield* watchLock.withPermits(1)(
          Effect.gen(function* () {
            let all = yield* readWatchFile;
            for (const [scope, threadId] of gone) all = withEntry(all, scope, threadId, undefined);
            yield* writeWatchFile(all);
          }),
        );
    }
    for (const target of live?.targets ?? []) {
      const entry = before[target.scopeKey]?.[target.threadId];
      if (entry === undefined || entry.settings.mode !== "proactive") continue;
      yield* commit(target, entry, yield* process(target, entry, now), now);
    }
  });

  return { pass };
};

const designated = Effect.gen(function* () {
  const all = yield* readDesignations;
  const scopes = yield* loadScopes();
  const rolesOf = (key: string) => {
    const state = all[key];
    const ids = new Set<ThreadId>(state === undefined || state.main === null ? [] : [state.main]);
    for (const id of Object.values(state?.projects ?? {})) ids.add(id);
    return ids;
  };
  return {
    holders: new Set(
      Object.keys(all).flatMap((key) => [...rolesOf(key)].map((id) => key + "\0" + id)),
    ),
    targets: scopes.flatMap((scope) =>
      [...rolesOf(scope.key)].map((threadId): DesignatedOrchestrator => ({
        scopeKey: scope.key,
        relayOrigin: scope.relayOrigin,
        threadId,
      })),
    ),
  };
}).pipe(Effect.orElseSucceed(() => undefined));

/** Runs the watcher on this machine. It needs no model service: a wake is one message to a thread. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    const pause = yield* makePauseStore;
    const sources = yield* makeLiveSources;
    const context = yield* Effect.context<
      Effect.Services<typeof designated> | Effect.Services<typeof readWatchFile>
    >();
    const watcher = makeWatcher({
      orchestrators: Effect.provideContext(designated, context),
      sources,
      threads,
      admit: (work, skipped, scope) => pause.whenRunning(work, skipped, scope),
    });
    yield* Effect.forever(
      watcher
        .pass()
        .pipe(
          Effect.provideContext(context),
          Effect.ignoreCause({ log: true }),
          Effect.andThen(Effect.sleep(TICK)),
        ),
    ).pipe(Effect.forkScoped);
  }),
);

export { WatchSources };

/** Reads, or with `settings` saves, one orchestrator's mode. Saving takes a person's session. */
export const rpcHandlers = (isPerson: Effect.Effect<boolean>) => ({
  [ORCHESTRATOR_WATCH_METHOD]: Effect.fn("BanneretWatch.rpc")(
    function* (input: {
      readonly scope: string;
      readonly threadId: ThreadId;
      readonly patch?: OrchestratorWatchPatch;
    }) {
      const state = (yield* readDesignations)[input.scope];
      const holds =
        state !== undefined &&
        (state.main === input.threadId || Object.values(state.projects).includes(input.threadId));
      if (!holds)
        return yield* new OrchestratorWatchError({
          code: "not_orchestrator",
          message: "That thread is not an orchestrator in this workspace.",
        });
      const now = yield* Clock.currentTimeMillis;
      if (input.patch === undefined)
        return statusOf((yield* readWatchFile)[input.scope]?.[input.threadId], now);
      if (!(yield* isPerson))
        return yield* new OrchestratorWatchError({
          code: "not_a_person",
          message: "Only a person can change an orchestrator's mode.",
        });
      // Merged onto what is held under the file lock, so another screen's change is never overwritten.
      const patch = input.patch;
      let problem: string | undefined;
      yield* updateEntry(input.scope, input.threadId, (before) => {
        const merged = { ...(before?.settings ?? DEFAULT_ORCHESTRATOR_WATCH_SETTINGS), ...patch };
        problem = orchestratorWatchSettingsProblem(merged);
        return problem === undefined ? withSettings(before, merged, now) : before;
      });
      if (problem !== undefined)
        return yield* new OrchestratorWatchError({ code: "invalid_settings", message: problem });
      return statusOf((yield* readWatchFile)[input.scope]?.[input.threadId], now);
    },
    Effect.mapError((error) =>
      isWatchError(error)
        ? error
        : new OrchestratorWatchError({
            code: "unavailable",
            message: "The orchestrator's mode could not be read or saved.",
          }),
    ),
  ),
});
