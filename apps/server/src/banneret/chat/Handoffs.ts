import { makePauseStore } from "../PauseStore.ts";
import {
  ChatHandoffs,
  ChatSettings,
  IssueTrackerKind,
  type BanneretTaskRead,
  type ChannelAction,
  type ChannelResult,
  type Handoff,
  offeredReleaseReasons,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ProjectService } from "../../project/ProjectService.ts";
import { LeaseService, type LeaseServiceShape } from "../lease/LeaseService.ts";
import { isNoModel, isNoOrchestrator, sendTask } from "../Orchestrator.ts";
import type { RelayEnrolment as FullEnrolment } from "../relay/Enrolment.ts";
import { RelayCallError } from "../relay/RelayClient.ts";
import {
  NO_WORKFLOW_DOCUMENTS,
  WorkflowDocuments,
  type WorkflowDocumentsShape,
} from "../relay/WorkflowDocument.ts";
import { invalid } from "./AgentChat.ts";
import { verifyPushedWork } from "./pushedWork.ts";
import { handoffNote } from "./handoffNote.ts";

type RelayEnrolment = Pick<FullEnrolment, "origin" | "status" | "pauseSupport" | "signedChat">;
const isRelayRefusal = Schema.is(RelayCallError);
const decodeSettings = Schema.decodeUnknownEffect(ChatSettings);
const decode = Schema.decodeUnknownEffect(ChatHandoffs);
type ReadTask = (id: string) => Effect.Effect<BanneretTaskRead>;
type Action = Extract<
  ChannelAction,
  { kind: "offerHandoff" | "acceptHandoff" | "advanceHandoff" | "withdrawHandoff" }
>;
const list = Effect.fn("Handoffs.list")(function* (relay: RelayEnrolment, state?: string) {
  const offers: Handoff[] = [];
  let cursor: string | null = null;
  do {
    const page: ChatHandoffs = yield* relay
      .signedChat(
        "GET",
        "handoffs?limit=100" +
          (state ? "&state=" + state : "") +
          (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      )
      .pipe(Effect.flatMap((r) => decode(r.body)));
    offers.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return offers;
});

const taskRef = Effect.fn("Handoffs.taskRef")(function* (
  relay: RelayEnrolment,
  read: ReadTask,
  id: string,
) {
  const task = (yield* read(id)).value?.task;
  if (!task) return yield* invalid("The hand-off task is unavailable.");
  return {
    tracker: IssueTrackerKind.make(task.ref.tracker),
    host: task.ref.host,
    scope: task.ref.scope,
    key: task.ref.key,
    relayOrigin: relay.origin,
  };
});

// The relay persists consent and the tracker persists ownership. The Hub only serializes live writes.
// Offered -> accept, decline, withdraw, expiry or void. Only acceptance permits a lease change.
// Accepted + giver holds -> release. Accepted + free -> take and read back. A standing claim closes done or lost.
// Restart reads accepted rows again. A stalled row uses the same checked step as automatic reconciliation.
export const makeHandoffs = Effect.gen(function* () {
  const leases = yield* LeaseService;
  const projects = yield* ProjectService;
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof sendTask>>>();
  return handoffsForMachine(
    leases,
    projects,
    (input, task) => sendTask(input, task).pipe(Effect.provideContext(context)),
    yield* WorkflowDocuments,
    yield* makePauseStore,
  );
});

export function handoffsForMachine(
  leases: LeaseServiceShape,
  projects: Pick<ProjectService["Service"], "listShells">,
  dispatch: (
    input: Parameters<typeof sendTask>[0],
    task: Parameters<typeof sendTask>[1],
  ) => Effect.Effect<unknown, { message: string }>,
  workflows: WorkflowDocumentsShape = NO_WORKFLOW_DOCUMENTS,
  pause?: Pick<Effect.Success<typeof makePauseStore>, "whenRunning">,
) {
  const lock = Semaphore.makeUnsafe(1);
  const advance = Effect.fn("Handoffs.advance")(function* (
    relay: RelayEnrolment,
    read: ReadTask,
    h: Handoff,
  ) {
    const { me, machineId } = yield* relay.status;
    if (!me || h.state !== "accepted") return;
    const give =
      h.step === "waiting_release" && me.id === h.from.id && machineId === h.fromMachineId;
    const take =
      h.step === "waiting_take" &&
      me.id === h.to.id &&
      (!h.machineId || machineId === h.machineId) &&
      !workflows.get(relay.origin)?.pool;
    if (!give && !take) return;
    const ref = yield* taskRef(relay, read, h.taskId);
    const current = yield* leases.check(ref);
    if (
      give &&
      current.actions.release &&
      current.lease?.holder.toLowerCase() === h.from.login.toLowerCase()
    ) {
      // A company whose list leaves out `handing_over` still gets a release it offers: `other`, in words.
      const listed = offeredReleaseReasons(workflows.get(ref.relayOrigin)?.releaseReasons);
      const handingOver = listed.some((reason) => reason.id === "handing_over");
      yield* leases.release({
        ...ref,
        reason: handingOver ? "handing_over" : "other",
        reasonText: (handingOver ? "to @" : "Handing over to @") + h.to.login,
        freeToContinue: true,
        note: yield* handoffNote(h.note),
      });
    } else if (take && current.actions.take && !current.lease) {
      const input = { ...ref, handoffTaskId: h.taskId };
      const result = yield* leases.take(input);
      if (result.handoff)
        yield* dispatch(input, { ...result.handoff, ...(h.newThread && { newThread: true }) });
    }
  });
  const accept = Effect.fn("Handoffs.accept")(function* (
    relay: RelayEnrolment,
    read: ReadTask,
    h: Handoff,
    byRule: boolean,
    newThread = false,
  ) {
    if (workflows.get(relay.origin)?.pool)
      return yield* invalid(
        "This company requires a sandbox. Accepting a hand-off directly is unavailable.",
      );
    const { me, machineId } = yield* relay.status;
    if (h.state !== "offered" || !machineId || me?.id !== h.to.id)
      return yield* invalid("Only the named receiver can accept an open offer.");
    const current = yield* leases.check(yield* taskRef(relay, read, h.taskId));
    if (
      current.availability !== "available" ||
      current.busy ||
      current.lease?.state !== "active" ||
      current.lease.holder.toLowerCase() !== h.from.login.toLowerCase()
    )
      return yield* invalid(
        current.detail ?? "Check the tracker account and current holder before accepting.",
      );
    return (yield* relay.signedChat("POST", "handoffs/" + h.id + "/accept", {
      machineId,
      ...(byRule && { byRule: true }),
      ...(newThread && { newThread: true }),
    })).body;
  });
  const admit = <A, E, R>(relay: RelayEnrolment, work: Effect.Effect<A, E, R>) =>
    pause === undefined ? work : pause.whenRunning(work, Effect.void, relay);
  const reconcile = (relay: RelayEnrolment, read: ReadTask) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const { me } = yield* relay.status;
          if (!me) return;
          for (const h of yield* list(relay, "accepted"))
            yield* admit(
              relay,
              advance(relay, read, h).pipe(
                Effect.catch((e) => Effect.logWarning("Hand-off still waiting", h.id, e.message)),
              ),
            );
          const incoming = (yield* list(relay, "offered")).filter((h) => h.to.id === me.id);
          if (!incoming.length) return;
          const settings = yield* relay
            .signedChat("GET", "me/settings")
            .pipe(Effect.flatMap((r) => decodeSettings(r.body)));
          if (settings.agentsPaused || settings.agentAsks.default === "off") return;
          for (const h of incoming)
            if (
              settings.agentAsks.auto.some(
                (r) =>
                  "person" in r.from &&
                  r.from.person.id === h.from.id &&
                  r.kinds.some((k) => k === "handoff"),
              )
            )
              yield* admit(relay, accept(relay, read, h, true).pipe(Effect.ignore));
        }),
      )
      .pipe(Effect.ignore);
  const act = (
    relay: RelayEnrolment,
    read: ReadTask,
    action: Action,
    taskLinks: boolean,
  ): Effect.Effect<ChannelResult> =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          if (action.kind === "offerHandoff") {
            const o = action.offer;
            const ref = yield* taskRef(relay, read, o.taskId);
            if (!(yield* leases.check(ref)).actions.release)
              return yield* invalid("You must hold this task to offer it.");
            yield* handoffNote(o.note);
            yield* verifyPushedWork(yield* projects.listShells(), ref, o.branch, o.headSha);
            // The relay finds the task's thread itself. A relay without task threads has no such call. A task
            // can also have none, when no channel may show its title, and the offer goes without it.
            if (taskLinks && !o.threadRootId)
              yield* relay.signedChat("PUT", "tasks/" + o.taskId + "/thread").pipe(Effect.ignore);
            return (yield* relay.signedChat("POST", "handoffs", o)).body;
          }
          const h = (yield* list(relay)).find((row) => row.id === action.id);
          if (!h) return yield* invalid("The offer is unavailable.");
          if (action.kind === "withdrawHandoff")
            return (yield* relay.signedChat("POST", "handoffs/" + h.id + "/withdraw", {})).body;
          if (action.kind === "advanceHandoff") {
            yield* advance(relay, read, h);
            return h;
          }
          return yield* accept(
            relay,
            read,
            h,
            false,
            action.kind === "acceptHandoff" && action.newThread === true,
          );
        }),
      )
      .pipe(
        Effect.match({
          onSuccess: (value) => ({ ok: true as const, value }),
          // A relay refusal keeps its code, so the card can say it in plain words.
          onFailure: (e) => ({
            ok: false as const,
            message: e.message,
            ...(isRelayRefusal(e) && { code: e.code }),
            ...((isNoModel(e) || isNoOrchestrator(e)) && { code: e.reason }),
          }),
        }),
      );
  return { act, reconcile };
}
