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
import {
  ACTIVE_RUN_STATUSES,
  ThreadManagementService,
} from "../orchestration-v2/ThreadManagementService.ts";
import { makeThreadRelay } from "./agents/AgentRelays.ts";
import { admission, makePauseStore } from "./PauseStore.ts";
import { changeCompanyPause, readRelayPause } from "./RelayPause.ts";
import { BanneretEnrolment } from "./relay/Enrolment.ts";
import type { RelayCallError } from "./relay/RelayClient.ts";

const relayError = (error: RelayCallError) =>
  new PauseError({ message: error.message, code: error.code, status: error.status });

type ThreadRelay = (
  threadId: ThreadId,
) => Effect.Effect<{ relayOrigin: string } | null, OrchestratorMcpFailure>;

export class PauseThreadRelay extends Context.Reference<ThreadRelay | undefined>(
  "t3/banneret/Pause/ThreadRelay",
  { defaultValue: () => undefined },
) {}

export const layer = Layer.effect(PauseThreadRelay, makeThreadRelay);

export const makePause = Effect.fn("BanneretPause.make")(function* (threadRelay?: ThreadRelay) {
  const store = yield* makePauseStore;
  const enrolment = yield* BanneretEnrolment;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService;
  // Include side chats and quiet provider runs that the sidebar omits.
  const running = sql<{ threadId: ThreadId; runId: RunId; projectId: ProjectId; title: string }>`
      SELECT r.thread_id AS threadId, r.run_id AS runId, t.project_id AS projectId, t.title
      FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t ON r.thread_id=t.thread_id
      WHERE r.status IN ${sql.in(ACTIVE_RUN_STATUSES)} ORDER BY r.thread_id,r.ordinal
    `.pipe(Effect.orDie);
  const resolve =
    threadRelay === undefined
      ? undefined
      : Effect.fn("BanneretPause.heldRelay")(function* (threadId: ThreadId) {
          const company = yield* threadRelay(threadId);
          return company === null ? undefined : yield* enrolment.relay(company.relayOrigin);
        });

  const select = Effect.fn("BanneretPause.select")(function* (origin: string | undefined) {
    const relays = yield* store.joined;
    if (origin === undefined)
      return { relays, target: relays.length === 1 ? relays[0] : undefined };
    const target = relays.find((relay) => relay.origin === origin);
    if (target === undefined)
      return yield* new PauseError({
        code: "not_configured",
        message: "This machine has not joined that company.",
      });
    return { relays, target };
  });

  const status = Effect.fn("BanneretPause.status")(function* (origin?: string) {
    const { relays, target } = yield* select(origin);
    const views = yield* Effect.forEach(
      target === undefined ? relays : [target],
      (relay) => readRelayPause(relay).pipe(Effect.mapError(relayError)),
      { concurrency: 2 },
    );
    const paused = (yield* store.paused) || views.some((view) => view.agentsPaused);
    const companyPaused = target === undefined ? undefined : views[0]?.companyPaused;
    const view =
      target === undefined || companyPaused === undefined ? undefined : yield* target.status;
    return {
      paused,
      held: yield* store.held,
      running: paused ? yield* running : [],
      ...(view !== undefined &&
        companyPaused !== undefined && {
          company: {
            relayOrigin: view.relayOrigin,
            name: view.displayName ?? view.relayOrigin,
            paused: companyPaused,
            canChange:
              view.me?.admission === "member" && view.me.permissions.includes("relay.admin"),
          },
        }),
    };
  });

  const interrupt = Effect.fn("BanneretPause.interrupt")(function* (
    action: Extract<PauseAction, { kind: "stop" }> | { readonly kind: "stopAll" },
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
    if (outcomes.some(Result.isFailure))
      return yield* new PauseError({
        code: "interrupt_failed",
        message: "Could not stop every selected turn.",
      });
  });

  const drain = store.drain(threads, resolve).pipe(
    Effect.mapError(
      () =>
        new PauseError({
          code: "held_delivery_failed",
          message: "Could not send held messages.",
        }),
    ),
  );

  const change = Effect.fn("BanneretPause.change")(function* (
    action: PauseAction | (CompanyPauseInput & { readonly kind: "company" }),
  ) {
    const { target, relays } = yield* select(action.relayOrigin);
    if (action.kind === "company") {
      if (target === undefined)
        return yield* new PauseError({
          code: "not_configured",
          message: "This machine has not joined that company.",
        });
      yield* changeCompanyPause(target, action.paused).pipe(Effect.mapError(relayError));
      if (!action.paused) yield* drain;
      return yield* status(action.relayOrigin);
    }
    const update =
      target === undefined && relays.length > 1
        ? Effect.fail(
            new PauseError({
              code: "company_required",
              message: "Choose which company's agents to pause or resume.",
            }),
          )
        : store.setPersonal(action.kind !== "resume", target).pipe(Effect.mapError(relayError));
    if (action.kind === "stop" || action.kind === "stopAll") {
      const saved = yield* Effect.result(update);
      yield* interrupt(action.kind === "stop" ? action : { kind: "stopAll" });
      if (Result.isFailure(saved)) return yield* saved.failure;
    } else {
      yield* update;
    }
    if (action.kind === "resume")
      yield* drain.pipe(
        Effect.onError(() => (target === undefined ? store.set(true) : Effect.void)),
      );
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
