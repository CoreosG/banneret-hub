import {
  CommandId,
  type CompanyPauseInput,
  PauseError,
  type OrchestratorMcpFailure,
  type PauseAction,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import { STOP_GRACE_MS } from "../orchestration-v2/ProviderTurnControlService.ts";
import {
  ACTIVE_RUN_STATUSES,
  ThreadManagementService,
} from "../orchestration-v2/ThreadManagementService.ts";
import { featureEnabled } from "./Features.ts";
import { makeThreadRelayResolvers } from "./agents/AgentRelays.ts";
import { admission, makePauseStore } from "./PauseStore.ts";
import { changeRelayPause, type PauseRelay } from "./RelayPause.ts";
import type { RelayCallError } from "./relay/RelayClient.ts";

const relayError = (error: RelayCallError) =>
  new PauseError({ message: error.message, code: error.code, status: error.status });

// Stop -> armed per run | resume -> dropped | 30 s, still paused and the turn not ended -> force
// stopped, even if a newer run has started since.
// Held in memory: a server restart drops a pending force stop.
type PausedRun = { threadId: ThreadId; runId: RunId; title: string };
// Each client session and agent call builds its own service, so they share this by database.
const forceStopsByDatabase = new WeakMap<
  SqlClient.SqlClient,
  { armed: Map<RunId, symbol>; stopped: Map<RunId, PausedRun> }
>();

type ThreadRelay = (
  threadId: ThreadId,
) => Effect.Effect<string | null | undefined, OrchestratorMcpFailure>;

export class PauseThreadRelay extends Context.Reference<ThreadRelay | undefined>(
  "t3/banneret/Pause/ThreadRelay",
  { defaultValue: () => undefined },
) {}

export const layer = Layer.effect(
  PauseThreadRelay,
  Effect.map(makeThreadRelayResolvers, (relay) => relay.workspaceRelay),
);

export const makePause = Effect.fn("BanneretPause.make")(function* (threadRelay?: ThreadRelay) {
  const store = yield* makePauseStore;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  const forceStops = forceStopsByDatabase.get(sql) ?? { armed: new Map(), stopped: new Map() };
  forceStopsByDatabase.set(sql, forceStops);
  const cancelForceStops = Effect.sync(() => {
    forceStops.armed.clear();
    forceStops.stopped.clear();
  });
  // Include side chats and quiet provider runs that the sidebar omits.
  const running = sql<{ threadId: ThreadId; runId: RunId; projectId: ProjectId; title: string }>`
      SELECT r.thread_id AS threadId, r.run_id AS runId, t.project_id AS projectId, t.title
      FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t ON r.thread_id=t.thread_id
      WHERE r.status IN ${sql.in(ACTIVE_RUN_STATUSES)} ORDER BY r.thread_id,r.ordinal
    `.pipe(Effect.orDie);
  const select = Effect.fn("BanneretPause.select")(function* (origin: string | undefined) {
    if (origin === undefined) return undefined;
    const target = (yield* store.joined).find((relay) => relay.origin === origin);
    if (target === undefined)
      return yield* new PauseError({
        code: "not_configured",
        message: "This machine has not joined that company.",
      });
    return target;
  });

  const status = Effect.fn("BanneretPause.status")(function* (origin?: string) {
    const target = yield* select(origin);
    const selected = target && (yield* store.read(target));
    const admission = target && (yield* store.admissionState(target, selected));
    const waiting = admission?.kind === "waiting" ? admission.reason : selected?.waiting;
    const localPaused = yield* store.paused;
    const paused = localPaused || selected?.state?.agentsPaused === true;
    return {
      paused,
      localPaused,
      held: yield* store.held,
      discarded: yield* store.discarded,
      running: paused || waiting ? yield* running : [],
      ...(forceStops.stopped.size > 0 && { forceStopped: [...forceStops.stopped.values()] }),
      targets: (selected ? [selected] : []).map(({ relayOrigin, name, state, waiting }) => ({
        relayOrigin,
        name,
        ...(state && { paused: state.agentsPaused, supported: state.supported }),
        ...(waiting && { waiting }),
      })),
      ...(waiting && { waiting }),
      ...(selected?.state &&
        (selected.state.supported || selected.canChange) && {
          company: {
            relayOrigin: selected.relayOrigin,
            name: selected.name,
            paused: selected.state.companyPaused,
            canChange: selected.canChange,
            ...(!selected.state.supported && { supported: false as const }),
          },
        }),
    };
  });

  const forceStopAfterGrace = Effect.fn("BanneretPause.forceStopAfterGrace")(function* (
    { threadId, runId, title }: PausedRun,
    relay: PauseRelay | null,
    token: symbol,
  ) {
    yield* Effect.sleep(STOP_GRACE_MS);
    // A resume from another of the person's machines shows only in the pause state.
    const stillPaused = yield* store.whenRunning(
      Effect.succeed(false),
      Effect.succeed(true),
      relay,
    );
    if (forceStops.armed.get(runId) !== token) return;
    forceStops.armed.delete(runId);
    if (!stillPaused) return;
    const active = (yield* running).some((run) => run.runId === runId);
    if (!active && !(yield* threads.isRunTurnOpen({ threadId, runId }))) return;
    const { outcome } = yield* threads.forceStopThread({ threadId, runId }, { endStuckTurn: true });
    forceStops.stopped.set(runId, { threadId, runId, title });
    yield* Effect.logWarning("banneret.pause.force-stopped", { threadId, runId, outcome });
  });

  const interrupt = Effect.fn("BanneretPause.interrupt")(function* (
    action: Extract<PauseAction, { kind: "stop" }> | { readonly kind: "stopAll" },
    relay: PauseRelay | null,
  ) {
    const targets = (yield* running).filter(
      (run) =>
        action.kind === "stopAll" ||
        (run.threadId === action.threadId && run.runId === action.runId),
    );
    const outcomes = yield* Effect.forEach(targets, (run) =>
      threads
        .interruptThread({ ...run, commandId: CommandId.make("pause-stop-" + run.runId) })
        .pipe(Effect.result),
    );
    // A failed interrupt leaves its run going too. A repeated Stop keeps the first deadline.
    for (const run of targets) {
      if (forceStops.armed.has(run.runId)) continue;
      const token = Symbol();
      forceStops.armed.set(run.runId, token);
      yield* forceStopAfterGrace(run, relay, token).pipe(
        Effect.ignoreCause({ log: true }),
        Effect.forkDetach,
      );
    }
    if (outcomes.some(Result.isFailure))
      return yield* new PauseError({
        code: "interrupt_failed",
        message: "Could not stop every selected turn.",
      });
  });

  const drain = store.drain(threads, threadRelay).pipe(
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
        new PauseError({
          code: "held_delivery_failed",
          message: "Could not send held messages.",
        }),
    ),
  );

  const change = Effect.fn("BanneretPause.change")(function* (
    action: PauseAction | (CompanyPauseInput & { readonly kind: "company" }),
  ) {
    if (
      action.kind === "resumeLocal" ||
      (action.kind === "resume" && action.relayOrigin === undefined)
    ) {
      const wasPaused = yield* store.paused;
      yield* store.set(false).pipe(
        Effect.andThen(drain),
        Effect.onError(() => store.set(wasPaused)),
      );
      yield* cancelForceStops;
      return yield* status();
    }
    if (
      (action.kind === "pause" || action.kind === "stop" || action.kind === "stopAll") &&
      !(yield* featureEnabled("pause", action.relayOrigin))
    ) {
      return yield* new PauseError({
        code: "feature_unavailable",
        message: "Pause is off in this workspace.",
      });
    }
    const stopping = action.kind === "stop" || action.kind === "stopAll";
    const selection = yield* Effect.result(select(action.relayOrigin));
    if (Result.isFailure(selection) && !stopping) return yield* selection.failure;
    const target = Result.isSuccess(selection) ? selection.success : undefined;
    if (action.kind === "company") {
      if (target === undefined)
        return yield* new PauseError({
          code: "not_configured",
          message: "This machine has not joined that company.",
        });
      yield* changeRelayPause(target, "company", action.paused).pipe(Effect.mapError(relayError));
      if (!action.paused) yield* drain;
      return yield* status(action.relayOrigin);
    }
    const update = Result.isFailure(selection)
      ? Effect.fail(selection.failure)
      : store.setPersonal(action.kind !== "resume", target).pipe(Effect.mapError(relayError));
    if (action.kind === "stop" || action.kind === "stopAll") {
      const interrupted = yield* Effect.result(
        interrupt(action.kind === "stop" ? action : { kind: "stopAll" }, target ?? null),
      );
      const saved = yield* Effect.result(update);
      if (Result.isFailure(saved)) yield* store.set(true);
      return {
        ...(yield* status(Result.isSuccess(selection) ? action.relayOrigin : undefined)),
        stop: {
          ...(Result.isFailure(interrupted) && { interruptionError: interrupted.failure.message }),
          ...(Result.isFailure(saved) && { pauseError: saved.failure.message }),
        },
      };
    }
    yield* update;
    if (action.kind === "resume") {
      yield* cancelForceStops;
      yield* drain;
    }
    return yield* status(action.relayOrigin);
  }, admission);
  return { status, change };
});

export const pauseRpcHandlers = Effect.gen(function* () {
  const service = yield* makePause(yield* PauseThreadRelay);
  return {
    "banneretPause.status": ({ relayOrigin }: { readonly relayOrigin?: string }) =>
      service.status(relayOrigin),
    "banneretPause.change": (action: PauseAction) => service.change(action),
    "server.banneretCompanyPause": (input: CompanyPauseInput) =>
      service.change({ kind: "company", ...input }),
  };
});
