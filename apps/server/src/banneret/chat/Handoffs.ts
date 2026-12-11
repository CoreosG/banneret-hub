import { makePauseStore } from "../PauseStore.ts";
import {
  ChatHandoffs,
  ChatSettings,
  IssueTrackerKind,
  type BanneretFeedNeedsItem,
  type BanneretTaskRead,
  type ChannelAction,
  type ChannelResult,
  type Handoff,
  type TakeChoice,
  offeredReleaseReasons,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ProjectService } from "../../project/ProjectService.ts";
import { LeaseService, type LeaseServiceShape } from "../lease/LeaseService.ts";
import { requireSandboxAdmission } from "../lease/SandboxAdmission.ts";
import { isNoModel, isNoOrchestrator } from "../Orchestrator.ts";
import { isNoPlace, deliverTake, planTake } from "../TakeDelivery.ts";
import { dropHandoffChoice, heldHandoffChoice, holdHandoffChoice } from "../TakeChoiceStore.ts";

const SEND: TakeChoice = { kind: "send_to_orchestrator" };

/** Accepting needs an orchestrator only when the person sends the task to it (or chooses nothing). */
export const acceptNeedsOrchestrator = (action: {
  readonly kind: string;
  readonly choice?: TakeChoice;
}) =>
  action.kind === "acceptHandoff" &&
  (action.choice === undefined || action.choice.kind === SEND.kind);

/** Where the choice made on accepting is kept until the take it belongs to runs. */
export interface HandoffChoices {
  readonly hold: (id: string, choice: TakeChoice) => Effect.Effect<unknown>;
  readonly held: (id: string) => Effect.Effect<TakeChoice | null>;
  readonly drop: (id: string) => Effect.Effect<unknown>;
}
const memoryChoices = (): HandoffChoices => {
  const all = new Map<string, TakeChoice>();
  return {
    hold: (id, choice) => Effect.sync(() => all.set(id, choice)),
    held: (id) => Effect.sync(() => all.get(id) ?? null),
    drop: (id) => Effect.sync(() => all.delete(id)),
  };
};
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

type RelayEnrolment = Pick<
  FullEnrolment,
  | "origin"
  | "status"
  | "pauseSupport"
  | "signedChat"
  | "signedGet"
  | "capabilitiesVersion"
  | "sandbox"
>;
const isRelayRefusal = Schema.is(RelayCallError);
const decodeSettings = Schema.decodeUnknownEffect(ChatSettings);
const decode = Schema.decodeUnknownEffect(ChatHandoffs);
const decodeRead = Schema.decodeUnknownOption(ChatHandoffs);
/** A take that found no orchestrator before it claimed anything. */
class HandoffWaits extends Schema.TaggedError<HandoffWaits>()("HandoffWaits", {}) {
  override get message(): string {
    return "Nothing was taken. No orchestrator is set up.";
  }
}
const isHandoffWaits = Schema.is(HandoffWaits);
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
  const context =
    yield* Effect.context<
      Effect.Services<
        | ReturnType<typeof deliverTake>
        | ReturnType<typeof planTake>
        | ReturnType<typeof holdHandoffChoice>
      >
    >();
  return handoffsForMachine(
    leases,
    projects,
    (input, task) => deliverTake(input, task).pipe(Effect.provideContext(context)),
    yield* WorkflowDocuments,
    yield* makePauseStore,
    (input) => planTake(input).pipe(Effect.provideContext(context)),
    {
      hold: (id, choice) =>
        holdHandoffChoice(id, choice).pipe(Effect.provideContext(context), Effect.orDie),
      held: (id) => heldHandoffChoice(id).pipe(Effect.provideContext(context), Effect.orDie),
      drop: (id) => dropHandoffChoice(id).pipe(Effect.provideContext(context), Effect.orDie),
    },
  );
});

export function handoffsForMachine(
  leases: LeaseServiceShape,
  projects: Pick<ProjectService["Service"], "listShells">,
  dispatch: (
    input: Parameters<typeof deliverTake>[0],
    task: Parameters<typeof deliverTake>[1],
  ) => Effect.Effect<unknown, { message: string }>,
  workflows: WorkflowDocumentsShape = NO_WORKFLOW_DOCUMENTS,
  pause?: Pick<Effect.Success<typeof makePauseStore>, "whenRunning">,
  plan: (
    input: Parameters<typeof planTake>[0],
  ) => Effect.Effect<unknown, { message: string }> = () => Effect.void,
  choices: HandoffChoices = memoryChoices(),
) {
  const lock = Semaphore.makeUnsafe(1);
  // By relay: the hand-offs to this person that wait only for an orchestrator, either an offer their rule
  // would accept or an accepted one not yet taken. Every pass works them out again, so nothing is stored.
  const unsent = new Map<string, ReadonlySet<string>>();
  const waitsForOrchestrator = (origin: string, id: string | undefined) =>
    id !== undefined && unsent.get(origin)?.has(id) === true;
  /** The receiver's Needs you item for such a hand-off says why it still waits. */
  const explainNeeds = (origin: string, items: ReadonlyArray<BanneretFeedNeedsItem>) =>
    items.map((item) => {
      const next =
        item.kind === "handoff_offer"
          ? "it waits for you to accept it."
          : item.kind === "handoff_stalled"
            ? "it waits until you set one up."
            : undefined;
      return next && waitsForOrchestrator(origin, item.handoffId)
        ? { ...item, title: `${item.title}. No orchestrator is set up, so ${next}` }
        : item;
    });
  /** The hand-offs read, with the same ones marked for their cards. */
  const explainList = (origin: string, result: ChannelResult): ChannelResult => {
    if (!result.ok || !unsent.get(origin)?.size) return result;
    const page = Option.getOrUndefined(decodeRead(result.value));
    if (!page) return result;
    return {
      ok: true,
      value: {
        ...page,
        items: page.items.map((h) =>
          (h.state === "offered" || h.step === "waiting_take") && waitsForOrchestrator(origin, h.id)
            ? { ...h, waitsForOrchestrator: true }
            : h,
        ),
      },
    };
  };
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
      h.step === "waiting_take" && me.id === h.to.id && (!h.machineId || machineId === h.machineId);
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
      // What the receiver chose when accepting; a rule's acceptance chose nothing, so the task goes to the orchestrator.
      const choice: TakeChoice = (yield* choices.held(h.id)) ?? SEND;
      const input = { ...ref, handoffTaskId: h.taskId, choice };
      // Only Send needs an orchestrator; when there is none the hand-off waits, nothing taken.
      yield* plan(input).pipe(
        Effect.mapError((e) => (isNoOrchestrator(e) ? new HandoffWaits() : e)),
      );
      const result = yield* leases.take(input);
      if (result.handoff) yield* dispatch(input, result.handoff);
      yield* choices.drop(h.id);
    }
  });
  const accept = Effect.fn("Handoffs.accept")(function* (
    relay: RelayEnrolment,
    read: ReadTask,
    h: Handoff,
    byRule: boolean,
    choice?: TakeChoice,
  ) {
    const { me, machineId } = yield* relay.status;
    if (h.state !== "offered" || !machineId || me?.id !== h.to.id)
      return yield* invalid("Only the named receiver can accept an open offer.");
    const ref = yield* taskRef(relay, read, h.taskId);
    yield* requireSandboxAdmission(ref, relay);
    // Refused here, nothing is accepted: the claim and the choice are made after the acceptance.
    yield* plan({ ...ref, handoffTaskId: h.taskId, choice: choice ?? SEND });
    const current = yield* leases.check(ref);
    if (
      current.availability !== "available" ||
      current.busy ||
      current.lease?.state !== "active" ||
      current.lease.holder.toLowerCase() !== h.from.login.toLowerCase()
    )
      return yield* invalid(
        current.detail ?? "Check the tracker account and current holder before accepting.",
      );
    // Kept before the relay hears of the acceptance, so a restart in between cannot turn the choice into a send.
    if (choice) yield* choices.hold(h.id, choice);
    const accepted = (yield* relay
      .signedChat("POST", "handoffs/" + h.id + "/accept", {
        machineId,
        ...(byRule && { byRule: true }),
      })
      .pipe(Effect.tapError(() => (choice ? choices.drop(h.id) : Effect.void)))).body;
    return accepted;
  });
  const admit = <A, E, R>(relay: RelayEnrolment, work: Effect.Effect<A, E, R>) =>
    pause === undefined ? work : pause.whenRunning(work, Effect.void, relay);
  /** Accepts what the receiver's own rules cover. Returns the offers that found no orchestrator. */
  const acceptByRule = Effect.fn("Handoffs.acceptByRule")(function* (
    relay: RelayEnrolment,
    read: ReadTask,
    me: string,
  ) {
    const noOrchestrator = new Set<string>();
    const incoming = (yield* list(relay, "offered")).filter((h) => h.to.id === me);
    if (!incoming.length) return noOrchestrator;
    const settings = yield* relay
      .signedChat("GET", "me/settings")
      .pipe(Effect.flatMap((r) => decodeSettings(r.body)));
    if (settings.agentsPaused || settings.agentAsks.default === "off") return noOrchestrator;
    for (const h of incoming)
      if (
        settings.agentAsks.auto.some(
          (r) =>
            "person" in r.from &&
            r.from.person.id === h.from.id &&
            r.kinds.some((k) => k === "handoff"),
        )
      )
        // Any refusal leaves the offer open for a click. Only a missing orchestrator is said to the person.
        yield* admit(
          relay,
          accept(relay, read, h, true).pipe(
            Effect.asVoid,
            Effect.catch((e) =>
              Effect.sync(() => {
                if (isNoOrchestrator(e)) noOrchestrator.add(h.id);
              }),
            ),
          ),
        );
    return noOrchestrator;
  });
  /** `changed` runs when the hand-offs waiting for an orchestrator are not the ones of the last pass. */
  const reconcile = (
    relay: RelayEnrolment,
    read: ReadTask,
    changed: Effect.Effect<void> = Effect.void,
  ) =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const { me } = yield* relay.status;
          if (!me) return;
          const now = new Set<string>();
          for (const h of yield* list(relay, "accepted"))
            yield* admit(
              relay,
              advance(relay, read, h).pipe(
                Effect.catch((e) =>
                  isHandoffWaits(e)
                    ? Effect.sync(() => void now.add(h.id))
                    : Effect.logWarning("Hand-off still waiting", h.id, e.message),
                ),
              ),
            );
          for (const id of yield* acceptByRule(relay, read, me.id)) now.add(id);
          const before = unsent.get(relay.origin) ?? new Set<string>();
          unsent.set(relay.origin, now);
          if (now.size !== before.size || [...now].some((id) => !before.has(id))) yield* changed;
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
            action.kind === "acceptHandoff" ? action.choice : undefined,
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
            ...(isHandoffWaits(e) && { code: "handoff_waits_for_orchestrator" }),
            ...((isNoModel(e) || isNoOrchestrator(e) || isNoPlace(e)) && { code: e.reason }),
          }),
        }),
      );
  return { act, reconcile, explainNeeds, explainList };
}
