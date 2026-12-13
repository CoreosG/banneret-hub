import { WorkspaceAccounts } from "./accounts/Gate.ts";
import { remedies } from "./accounts/selection.ts";
import { featureEnabled } from "./Features.ts";
import {
  ChatDelivery,
  CommandId,
  MessageId,
  type OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { WorkflowInputError, type Workflows } from "../workflows/Workflows.ts";
import { BanneretEnrolment, type RelayEnrolment } from "./relay/Enrolment.ts";
import { changeRelayPause, readRelayPause, type PauseRelay } from "./RelayPause.ts";
import { PauseWorkspace } from "./PauseWorkspace.ts";
import { UsageGuard } from "./usageGuard/Guard.ts";
import type { ThreadManagementServiceShape } from "../orchestration-v2/ThreadManagementService.ts";

// Saved switch | pause / Stop all -> paused | resume -> running | restart -> saved value.
// FIFO in SQLite | paused delivery -> append | running + receipt -> remove head.
// A process-local lock orders changes. Stable command ids cover a crash before dequeue.
// Starts may proceed together. A switch change waits for all admitted starts to finish dispatch.
const permits = 1024;
const gate = Semaphore.makeUnsafe(permits);
export const admission = gate.withPermits(permits);
const dispatch = gate.withPermits(1);
export const chatDeliveryKey = (origin: string, handle: string, id: string, dm: boolean) =>
  (dm ? "chat-dm:" : "chat-") + [origin, handle, id].map(encodeURIComponent).join(":");

const HeldDelivery = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    handle: Schema.String,
    reason: ChatDelivery.fields.reason,
    feature: Schema.Literals(["teamChat", "asks", "reviewRequests"]),
    expiresAt: Schema.Finite,
  }),
);
type HeldDelivery = typeof HeldDelivery.Type;
const encodeDelivery = Schema.encodeSync(HeldDelivery);
const decodeDelivery = Schema.decodeUnknownOption(HeldDelivery);

type Admission = { kind: "running" } | { kind: "paused" } | { kind: "waiting"; reason: string };

class WorkflowPauseHold extends Schema.TaggedError<
  WorkflowPauseHold,
  { readonly brand: unique symbol }
>()("WorkflowPauseHold", { message: Schema.String }) {}

export const makePauseStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const enrolment = yield* BanneretEnrolment;
  const projectScope = yield* PauseWorkspace;
  const guard = yield* UsageGuard;
  const accounts = yield* WorkspaceAccounts;
  const blocked = Effect.fn("Pause.accountHold")(function* (
    projectId: string,
    instanceId: string,
    model: string,
    threadId?: ThreadId | null,
  ) {
    if (accounts) {
      const result = yield* accounts.resolve({
        projectId,
        instanceId,
        model,
        threadId: threadId ?? undefined,
      });
      if ("hold" in result) return remedies[result.hold];
      if (result.workspace !== undefined) return undefined;
    }
    return yield* guard.blocked(projectId, instanceId, model);
  });
  yield* sql`CREATE TABLE IF NOT EXISTS banneret_pause (singleton INTEGER PRIMARY KEY)`.pipe(
    Effect.orDie,
  );
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`CREATE TABLE IF NOT EXISTS banneret_held (
      id TEXT NOT NULL UNIQUE, thread TEXT NOT NULL, project TEXT NOT NULL,
      body TEXT NOT NULL, owner INTEGER NOT NULL, origin TEXT, discarded INTEGER NOT NULL DEFAULT 0, delivery TEXT
    )`;
        const columns = yield* sql<{ name: string }>`PRAGMA table_info(banneret_held)`;
        // A row saved before origin tracking has no safe destination.
        if (!columns.some(({ name }) => name === "origin")) {
          yield* sql`ALTER TABLE banneret_held ADD COLUMN origin TEXT`;
          yield* sql`ALTER TABLE banneret_held ADD COLUMN discarded INTEGER NOT NULL DEFAULT 0`;
        }
        if (!columns.some(({ name }) => name === "delivery")) {
          yield* sql`ALTER TABLE banneret_held ADD COLUMN delivery TEXT`;
          yield* sql`UPDATE banneret_held SET discarded=1, body='' WHERE delivery IS NULL`;
        }
      }),
    )
    .pipe(Effect.orDie);
  const paused = sql`SELECT 1 FROM banneret_pause LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orDie,
  );
  const joined = Effect.gen(function* () {
    const relays: RelayEnrolment[] = [];
    for (const view of yield* enrolment.list) {
      if (view.state !== "configured") continue;
      const relay = yield* enrolment.relay(view.relayOrigin);
      if (relay !== undefined) relays.push(relay);
    }
    return relays;
  });
  const recovery = Effect.map(enrolment.unreadableWorkspaces, (workspaces) =>
    workspaces.length
      ? "A saved company join could not be read. Repair the join in Workspaces to resume automatic work."
      : undefined,
  );
  const read = Effect.fn("BanneretPause.read")(function* (relay: PauseRelay) {
    const view = yield* relay.status;
    const name = view.displayName ?? relay.origin;
    const result = yield* Effect.result(readRelayPause(relay));
    return {
      relayOrigin: relay.origin,
      name,
      state: Result.isSuccess(result) ? result.success : undefined,
      waiting: Result.isFailure(result)
        ? `Waiting for ${name} to report its pause state.`
        : undefined,
      canChange: view.me?.admission === "member" && view.me.permissions.includes("relay.admin"),
    };
  });

  const admissionState = Effect.fn("BanneretPause.admissionState")(function* (
    scope: PauseRelay | string | null | undefined,
    selected?: Effect.Success<ReturnType<typeof read>>,
  ): Effect.fn.Return<Admission> {
    if (yield* paused) return { kind: "paused" };
    if (scope === null) return { kind: "running" };
    const delivery = typeof scope === "object" ? scope : undefined;
    const origin = typeof scope === "string" ? scope : delivery?.origin;
    const recoveryBefore = yield* recovery;
    if (recoveryBefore) return { kind: "waiting", reason: recoveryBefore };
    const relays: PauseRelay[] = yield* joined;
    // A configured join may enter repair while the relay list is being read.
    const recoveryAfter = yield* recovery;
    if (recoveryAfter) return { kind: "waiting", reason: recoveryAfter };
    if (origin !== undefined && !relays.some((relay) => relay.origin === origin)) {
      if (delivery === undefined)
        return { kind: "waiting", reason: `Waiting for ${origin} to report its pause state.` };
      relays.push(delivery);
    }
    for (const relay of relays) {
      const { state, waiting } =
        selected?.relayOrigin === relay.origin ? selected : yield* read(relay);
      if (waiting) return { kind: "waiting", reason: waiting };
      if (state?.agentsPaused || (relay.origin === origin && state?.companyPaused))
        return { kind: "paused" };
    }
    return { kind: "running" };
  });
  const held = sql<{
    count: number;
  }>`SELECT count(*) AS count FROM banneret_held WHERE discarded=0`.pipe(
    Effect.map((r) => Number(r[0]?.count ?? 0)),
    Effect.orDie,
  );
  const discarded = sql<{
    count: number;
  }>`SELECT count(*) AS count FROM banneret_held WHERE discarded=1`.pipe(
    Effect.map((r) => Number(r[0]?.count ?? 0)),
    Effect.orDie,
  );
  const set = (value: boolean) =>
    (value
      ? sql`INSERT OR IGNORE INTO banneret_pause VALUES (1)`
      : sql`DELETE FROM banneret_pause`
    ).pipe(Effect.asVoid, Effect.orDie);
  const setPersonal = Effect.fn("BanneretPause.setPersonal")(function* (
    value: boolean,
    relay?: RelayEnrolment,
  ) {
    if (relay !== undefined) {
      yield* changeRelayPause(relay, "personal", value);
      if (value) return;
    }
    yield* set(value);
  });
  const hold = (
    id: string,
    thread: string,
    project: string,
    body: string,
    owner: boolean,
    origin: string,
    delivery: HeldDelivery,
  ) =>
    sql`INSERT OR IGNORE INTO banneret_held (id, thread, project, body, owner, origin, delivery)
        VALUES (${id},${thread},${project},${body},${Number(owner)},${origin},${encodeDelivery(delivery)})`.pipe(
      Effect.asVoid,
      Effect.orDie,
    );
  const drain = Effect.fn("BanneretPause.drain")(function* (
    threads: Pick<ThreadManagementServiceShape, "getThreadShell" | "sendToThread" | "hasReceipt">,
    destination?: (
      threadId: ThreadId,
    ) => Effect.Effect<string | null | undefined, OrchestratorMcpFailure>,
  ) {
    const rows = yield* sql<{
      id: string;
      thread: string;
      project: string;
      body: string;
      owner: number;
      origin: string | null;
      delivery: string | null;
    }>`SELECT * FROM banneret_held WHERE discarded=0 ORDER BY rowid`.pipe(Effect.orDie);
    const deferred = new Set<string>();
    for (const row of rows) {
      const delivery = decodeDelivery(row.delivery);
      const discard = sql`UPDATE banneret_held SET discarded=1, body='' WHERE id=${row.id}`.pipe(
        Effect.orDie,
      );
      const origin = row.origin;
      if (
        origin === null ||
        delivery._tag === "None" ||
        row.id !==
          chatDeliveryKey(
            origin,
            delivery.value.handle,
            delivery.value.id,
            delivery.value.reason === "dm",
          ) ||
        delivery.value.expiresAt <= (yield* Clock.currentTimeMillis)
      ) {
        yield* discard;
        continue;
      }
      if (!(yield* featureEnabled(delivery.value.feature, origin))) continue;
      const commandId = CommandId.make(row.id);
      const threadId = ThreadId.make(row.thread);
      const target = yield* threads.getThreadShell(threadId);
      if (
        target &&
        !target.deletedAt &&
        !target.archivedAt &&
        !(yield* threads.hasReceipt(commandId))
      ) {
        if (destination === undefined) continue;
        const resolve = destination(threadId).pipe(Effect.orElseSucceed(() => undefined));
        const current = yield* resolve;
        if (target.projectId !== row.project || (current !== undefined && current !== origin)) {
          yield* discard;
          continue;
        }
        if (deferred.has(origin)) continue;
        const { instanceId, model } = target.modelSelection;
        if ((yield* blocked(target.projectId, instanceId, model, threadId)) !== undefined) continue;
        const relay = current === undefined ? undefined : yield* enrolment.relay(origin);
        if (!relay || (yield* admissionState(relay)).kind !== "running") {
          deferred.add(origin);
          continue;
        }
        // Admission can await a relay read while the thread changes workspace.
        const latest = yield* resolve;
        if (latest !== origin) {
          if (latest === undefined) deferred.add(origin);
          else yield* discard;
          continue;
        }
        if (delivery.value.expiresAt <= (yield* Clock.currentTimeMillis)) {
          yield* discard;
          continue;
        }
        if (!(yield* featureEnabled(delivery.value.feature, origin))) continue;
        yield* threads.sendToThread({
          threadId,
          projectId: ProjectId.make(row.project),
          commandId,
          messageId: MessageId.make(row.id),
          text: row.body,
          attachments: [],
          mode: "queue",
          createdBy: "agent",
          creationSource: "server",
        });
      }
      yield* sql`DELETE FROM banneret_held WHERE id=${row.id}`.pipe(Effect.orDie);
    }
  });
  const whenRunning = <A, E, R, B, F, S>(
    work: Effect.Effect<A, E, R>,
    skipped: Effect.Effect<B, F, S>,
    scope?: PauseRelay | string | null,
  ) =>
    dispatch(
      Effect.flatMap(admissionState(scope), (state): Effect.Effect<A | B, E | F, R | S> =>
        state.kind === "running" ? work : skipped,
      ),
    );
  const withInboxAdmission = <A, E, R, F>(
    relay: PauseRelay,
    consume: (paused: boolean) => Effect.Effect<A, E, R>,
    onWaiting: (reason: string) => F,
  ) =>
    dispatch(
      Effect.flatMap(admissionState(relay), (state): Effect.Effect<A, E | F, R> =>
        state.kind === "waiting"
          ? Effect.fail(onWaiting(state.reason))
          : consume(state.kind === "paused"),
      ),
    );
  const reason = "Automatic work is paused.";
  /** Why a new turn on this thread's own model is held by the usage guard, if it is. */
  const guardHeld = (thread: {
    readonly id?: ThreadId;
    readonly projectId: ProjectId | string;
    readonly modelSelection: { readonly instanceId: string; readonly model: string };
  }) =>
    blocked(
      thread.projectId,
      thread.modelSelection.instanceId,
      thread.modelSelection.model,
      thread.id,
    );
  const workflowStart =
    <Args extends ReadonlyArray<unknown>, A, E, R>(
      project: string | null,
      start: (...args: Args) => Effect.Effect<A, E, R>,
    ) =>
    (...args: Args) =>
      dispatch(
        Effect.flatMap(
          automaticAdmission(project),
          (state): Effect.Effect<A, E | WorkflowPauseHold, R> =>
            state.kind === "running"
              ? start(...args)
              : Effect.fail(
                  new WorkflowPauseHold({
                    message: state.kind === "waiting" ? state.reason : reason,
                  }),
                ),
        ),
      );
  const startOnSignal = (
    start: Workflows["Service"]["start"],
    project: string,
    workflow: string,
    input: unknown,
    idempotencyKey: string,
  ) => workflowStart(project, start)(workflow, input, { idempotencyKey });
  const automaticAdmission = Effect.fn("BanneretPause.automaticAdmission")(function* (
    project: string | null,
    selection?: { readonly instanceId: string; readonly model: string },
    threadId?: ThreadId | null,
  ): Effect.fn.Return<Admission> {
    const scope = project === null ? null : yield* projectScope(project);
    if (scope !== undefined) {
      const state = yield* admissionState(scope);
      // The usage guard holds new work on one stopped account; work on other accounts goes on.
      const stopped =
        state.kind === "running" && project !== null && selection !== undefined
          ? yield* blocked(project, selection.instanceId, selection.model, threadId)
          : undefined;
      return stopped === undefined ? state : { kind: "waiting", reason: stopped };
    }
    if (yield* paused) return { kind: "paused" };
    return { kind: "waiting", reason: "Waiting for the relay to report its pause state." };
  });
  const hook = <A, E, R>(start: Effect.Effect<A, E, R>) =>
    whenRunning(start, Effect.fail(new WorkflowInputError({ problem: reason })), null);
  // A manual run ignores the pause. A paused webhook delivery fails with the caller's skip error;
  // any other paused trigger reports that it started nothing.
  const scheduledRun = <
    A,
    E,
    R,
    T extends {
      readonly threadId?: ThreadId | null;
      readonly projectId: ProjectId;
      readonly modelSelection?: { readonly instanceId: string; readonly model: string };
    },
    F = never,
  >(
    trigger: string,
    run: Effect.Effect<A, E, R>,
    task: T,
    WebhookSkip: (new (props: { reason: string }) => F) | undefined,
  ) =>
    trigger === "manual"
      ? run
      : dispatch(
          Effect.flatMap(
            automaticAdmission(task.projectId, task.modelSelection, task.threadId),
            (
              state,
            ): Effect.Effect<A | { task: T; threadId: null; dispatchFailed: false }, E | F, R> =>
              state.kind === "running"
                ? run
                : WebhookSkip
                  ? Effect.fail(
                      new WebhookSkip({ reason: state.kind === "waiting" ? state.reason : reason }),
                    )
                  : Effect.succeed({ task, threadId: null, dispatchFailed: false }),
          ),
        );
  return {
    guardHeld,
    paused,
    joined,
    read,
    recovery,
    admissionState,
    held,
    discarded,
    set,
    setPersonal,
    hold,
    drain,
    whenRunning,
    hook,
    workflowStart,
    startOnSignal,
    scheduledRun,
    withInboxAdmission,
  };
});
