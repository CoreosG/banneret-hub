import { VerifiedInputAuthor } from "../messageProvenance.ts";
// Banneret Hub: Take and Release when a company source owns tasks. The source's claim is the record: the
// Hub calls its `tasks_claim` and `tasks_release` with the person's own sign-in and reads the answer back.
// Nothing here writes to GitHub or sends a write to the relay. The write's states are in
// docs/banneret/agents.md ("Take and Release against a company's tracker").
// oxlint-disable effecttsgo/node-builtin-import -- idempotency keys.
import * as NodeCrypto from "node:crypto";

import {
  allBoardCards,
  checkReleaseComment,
  DELEGATED_RELEASE_TOOL,
  LEASE_TAKEOVER_TOOL,
  offeredReleaseReasons,
  TaskLeaseError,
  type TaskLeaseDelegatedRelease,
  type TaskLeaseRef,
  type TaskLeaseReleaseInput,
  type TaskLeaseResult,
  type TaskLeaseStatus,
  type TaskLeaseTakeInput,
  type ThreadId,
} from "@t3tools/contracts";
import { isNoOrchestrator, isNoModel } from "../Orchestrator.ts";
import { deliverTake, delivers, isNoPlace, routeTake } from "../TakeDelivery.ts";
import { featureEnabled } from "../Features.ts";
import { levelFor, pluginSource } from "../plugins/levels.ts";
import {
  hasIntent,
  readIntents,
  removeIntent,
  saveIntent,
  type HandoffIntent,
} from "./handoffIntents.ts";
import { forgetTaskLead, reserveTaskLead } from "../lease/taskLeadLimit.ts";
import { WorkflowDocuments } from "../relay/WorkflowDocument.ts";
import { requireSandboxAdmission } from "../lease/SandboxAdmission.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { dropThreadLease, holdThreadLease } from "../lease/ThreadLeaseOwnership.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { companySources, readSavedOwnership, type CompanySource } from "./ownership.ts";
import { findTask, readTask, type ProviderCard } from "./providerTasks.ts";
import { openSource, SourceCallError } from "./sourceClient.ts";

const isTaskLeaseError = Schema.is(TaskLeaseError);
const refused = (detail: string) => new TaskLeaseError({ reason: "refused", detail });
const unavailable = (detail: string) => new TaskLeaseError({ reason: "unavailable", detail });
const failed = (detail: string) => new TaskLeaseError({ reason: "failed", detail });
const quoteIdempotencyKey = Schema.encodeSync(Schema.fromJsonString(Schema.String));

/**
 * Who answers a lease call for this relay, from the saved owners the server trusts. Null: Banneret does,
 * with its own lease rules. Never decided from anything the client sends.
 */
export const externalTasks = Effect.fn("BanneretProviderLeases.owner")(function* (
  relayOrigin: string,
) {
  const live = yield* (yield* BanneretRelayFeed).elsewhere(relayOrigin);
  const saved = yield* readSavedOwnership(relayOrigin);
  const owner = (live ?? saved?.owners)?.tasks;
  if (!owner) return null;
  if (owner.owner === "off") return { off: "Tasks are turned off at this company." } as const;
  const source = saved
    ? companySources(saved).find((one) => one.id === owner.source && one.owns.includes("tasks"))
    : undefined;
  if (owner.leases === "unsupported")
    return {
      off: `${owner.title} owns tasks, but the relay does not leave claims to it, so take and release are off.`,
    } as const;
  return source
    ? ({ source } as const)
    : ({ off: `The Hub cannot use ${owner.title}, which owns tasks here.` } as const);
});
export type ExternalTasks = NonNullable<Effect.Success<ReturnType<typeof externalTasks>>>;

/** The task on this person's own copy of the board. */
const boardTask = Effect.fn("BanneretProviderLeases.boardTask")(function* (
  input: TaskLeaseRef,
  source: CompanySource,
) {
  const feed = yield* BanneretRelayFeed;
  const taskId = input.taskId;
  if (taskId !== undefined) {
    const state = Option.getOrUndefined(yield* Stream.runHead(feed.events(input.relayOrigin)));
    const card =
      allBoardCards(state?.board?.value).find((card) => card.task.id === taskId) ??
      (yield* feed.task(input.relayOrigin, taskId)).value;
    if (card && card.kind !== "draft") return card.task;
  }
  return yield* unavailable(`This task from ${source.title} is not on your board here.`);
});

const canTakeover = ({ lease }: ProviderCard) =>
  lease?.takeoverAllowed === true &&
  !lease.takeover &&
  (lease.state === "stale" || lease.state === "expired");

const personFor = Effect.fn("BanneretProviderLeases.personFor")(function* (relayOrigin: string) {
  const view = yield* (yield* BanneretEnrolment).status(relayOrigin);
  if (view.state !== "configured" || !view.me)
    return yield* unavailable("This machine has not joined the relay.");
  return {
    ...view.me,
    machineId: view.machineId ?? "",
    machineLabel: view.label?.trim().slice(0, 80),
  };
});

type Person = Effect.Success<ReturnType<typeof personFor>>;
const mayRelease = (person: Pick<Person, "login">, holder: string) =>
  person.login.toLowerCase() === holder.toLowerCase();

/** The relay's half of releasing someone else's claim. The source has the other half. */
const mayReleaseOthers = (person: Person) =>
  person.permissions.includes(
    person.namedPermissions?.includes("leases.releaseOthers")
      ? "leases.releaseOthers"
      : "relay.admin",
  );

/** The claim this person may release for its holder: the relay's grant and the source's yes, both. */
const delegatedClaim = (
  { lease }: ProviderCard,
  person: Person,
): TaskLeaseDelegatedRelease | undefined =>
  lease?.releaseAllowed === true &&
  lease.claim &&
  lease.holder.id &&
  !mayRelease(person, lease.holder.login) &&
  mayReleaseOthers(person)
    ? { claim: lease.claim, holderId: lease.holder.id }
    : undefined;

const isCurrentClaim = (
  card: ProviderCard | undefined,
  claim: string,
  person: Pick<Person, "login">,
) => card?.lease?.claim === claim && mayRelease(person, card.lease.holder.login);

const checkReleaseHolder = (
  person: Person,
  card: ProviderCard,
): Effect.Effect<void, TaskLeaseError> =>
  card.lease && !mayRelease(person, card.lease.holder.login)
    ? Effect.fail(refused("You do not have permission to release this claim."))
    : Effect.void;

const requireWrite = Effect.fn("BanneretProviderLeases.requireWrite")(function* (
  threadId: ThreadId | undefined,
  source: CompanySource,
) {
  if (!threadId) return;
  const level = yield* levelFor(threadId, pluginSource("co-" + source.id)).pipe(
    Effect.mapError(() => refused("Could not verify thread access to the task plugin.")),
  );
  if (level !== "read_write")
    return yield* refused(`Write access to ${source.title} is required for this thread.`);
});

const statusOf = (
  card: ProviderCard,
  person: Person,
  busy: boolean,
  offers: { readonly takeover?: boolean; readonly delegatedRelease?: boolean } = {},
): TaskLeaseStatus => {
  const { lease, lastRelease } = card;
  const delegated = offers.delegatedRelease ? delegatedClaim(card, person) : undefined;
  return {
    availability: "available",
    // The plugin contract does not report the account its credential signs in as.
    viewer: null,
    lease: lease
      ? {
          holder: lease.holder.login,
          state: lease.state,
          since: lease.since ?? null,
          claimants: [lease.holder.login],
        }
      : null,
    lastRelease: lastRelease ? { ...lastRelease, by: lastRelease.by.login } : null,
    ...(offers.takeover && lease?.takeover && { takeover: lease.takeover }),
    actions: {
      take: !lease,
      release: lease !== undefined && mayRelease(person, lease.holder.login),
      finish: false,
      withdraw: false,
      ...(offers.takeover && canTakeover(card) && { takeover: true }),
      ...(delegated && { delegatedRelease: delegated }),
    },
    busy,
  };
};

const off = (availability: TaskLeaseStatus["availability"], detail: string): TaskLeaseStatus => ({
  availability,
  detail,
  viewer: null,
  lease: null,
  lastRelease: null,
  actions: { take: false, release: false, finish: false, withdraw: false },
  busy: false,
});

const notShown = (source: CompanySource) =>
  `${source.title} does not show you this task, so take and release are off.`;

const asLeaseError = (error: SourceCallError) => unavailable(error.detail);

/** One write at a time for each task, in memory. */
const running = new Set<string>();
/**
 * Memory only: the idempotency key of a write the source never answered. The same press reuses it, so the
 * source can answer with the first outcome. It goes on a definite answer, another change, or after
 * `PENDING_MS`: an old key must not replay an old outcome.
 */
const pending = new Map<
  string,
  { readonly key: string; readonly change: string; readonly at: number }
>();
const PENDING_MS = 10 * 60_000;

const changeOf = (change: Change) => JSON.stringify(change);

const writeKey = (relayOrigin: string, person: Person, source: CompanySource, taskId: string) =>
  JSON.stringify([relayOrigin, person.machineId, person.id, source.id, source.url, taskId]);

export const check = Effect.fn("BanneretProviderLeases.check")(function* (
  input: TaskLeaseRef,
  owner: ExternalTasks,
) {
  if ("off" in owner) return off("unsupported", owner.off);
  const { source } = owner;
  const person = yield* personFor(input.relayOrigin);
  const task = yield* boardTask(input, source);
  return yield* Effect.gen(function* () {
    const session = yield* openSource(input.relayOrigin, source);
    const card = yield* findTask(session, task.id, task.ref);
    const allowed = (yield* WorkflowDocuments).get(input.relayOrigin)?.leaseTakeover !== undefined;
    return card
      ? statusOf(card, person, running.has(writeKey(input.relayOrigin, person, source, task.id)), {
          takeover: allowed && session.offers(LEASE_TAKEOVER_TOOL),
          delegatedRelease: session.offers(DELEGATED_RELEASE_TOOL),
        })
      : off("no-permission", notShown(source));
  }).pipe(
    Effect.catch((error) => {
      const availability =
        error.kind === "signed_out"
          ? "signed-out"
          : error.kind === "refused"
            ? "no-permission"
            : error.kind === "shape"
              ? "unsupported"
              : undefined;
      return availability
        ? Effect.succeed(off(availability, error.detail))
        : Effect.fail(asLeaseError(error));
    }),
  );
});

type Change =
  | { readonly tool: "tasks_claim"; readonly args: object }
  | { readonly tool: "tasks_release"; readonly args: object }
  | {
      readonly tool: typeof DELEGATED_RELEASE_TOOL;
      readonly claim: TaskLeaseDelegatedRelease;
      readonly args: object;
    }
  | { readonly tool: typeof LEASE_TAKEOVER_TOOL; readonly args: object };

const activeHandoffs = new Set<string>();

const checkSourceFeatures = Effect.fn("BanneretProviderLeases.features")(function* (
  origin: string,
) {
  for (const feature of ["tasksAndLeases", "plugins", "providerIntegrations"] as const) {
    if (!(yield* featureEnabled(feature, origin)))
      return yield* new TaskLeaseError({
        reason: "feature_unavailable",
        detail: "This task source is off in this workspace.",
      });
  }
});

const write = Effect.fn("BanneretProviderLeases.write")(function* (
  relayOrigin: string,
  source: CompanySource,
  target: { readonly board: TaskLeaseRef } | { readonly providerId: string },
  change: Change,
  threadId?: ThreadId,
  options?: {
    readonly key?: string | undefined;
    /** Record the thread as the task's holder before the claim goes out; the caller holds the lock. */
    readonly track?: boolean;
    readonly beforeSend?: Effect.Effect<unknown, TaskLeaseError>;
    readonly handoff?:
      | { readonly input: TaskLeaseTakeInput; readonly scope: Scope.Scope }
      | undefined;
  },
) {
  // The selected card is never read on this path, so a selection could name a different task.
  if ("board" in target && target.board.projectBoard)
    return yield* refused(
      `Project board cards are not taken or released here: ${source.title} owns tasks.`,
    );
  yield* checkSourceFeatures(relayOrigin);
  yield* requireWrite(threadId, source);
  const enrolment = yield* BanneretEnrolment;
  const admit =
    change.tool === "tasks_release" || change.tool === DELEGATED_RELEASE_TOOL
      ? Effect.void
      : Effect.flatMap(enrolment.relay(relayOrigin), (relay) =>
          requireSandboxAdmission("board" in target ? target.board : undefined, relay),
        );
  const person = yield* personFor(relayOrigin);
  const lookup = "providerId" in target ? target : { task: yield* boardTask(target.board, source) };
  const session = yield* openSource(relayOrigin, source).pipe(Effect.mapError(asLeaseError));
  // Resolve both tool names to the same provider task and authorize with the person's sign-in.
  const card = yield* (
    "providerId" in lookup
      ? readTask(session, lookup.providerId)
      : findTask(session, lookup.task.id, lookup.task.ref)
  ).pipe(Effect.mapError(asLeaseError));
  if (!card) return yield* refused(notShown(source));
  const beforeSend = options?.beforeSend ?? Effect.void;
  yield* beforeSend;
  const id = writeKey(relayOrigin, person, source, card.task.id);
  const verb =
    change.tool === "tasks_claim"
      ? "claim"
      : change.tool === LEASE_TAKEOVER_TOOL
        ? "takeover request"
        : "release";
  if (running.has(id))
    return yield* new TaskLeaseError({
      reason: "busy",
      detail: `Another change to this task at ${source.title} is still running.`,
    });
  running.add(id);
  let undoPlace = Effect.void;
  let sent = false;
  let intent: HandoffIntent | undefined;
  return yield* Effect.gen(function* () {
    const leased = { relayOrigin, ...card.task.ref };
    // A task the source no longer holds for this person holds no thread either.
    const forget = dropThreadLease(leased).pipe(Effect.ignoreCause({ log: true }));
    if (change.tool === "tasks_release")
      yield* Effect.tapError(checkReleaseHolder(person, card), () => forget);
    yield* admit;
    const now = yield* Clock.currentTimeMillis;
    const fingerprint = changeOf(change);
    const earlier = pending.get(id);
    const entry =
      !options?.key && earlier && earlier.change === fingerprint && now - earlier.at < PENDING_MS
        ? earlier
        : { key: options?.key ?? NodeCrypto.randomUUID(), change: fingerprint, at: now };
    if (
      change.tool === LEASE_TAKEOVER_TOOL &&
      (!session.offers(LEASE_TAKEOVER_TOOL) || (!canTakeover(card) && entry !== earlier))
    )
      return yield* refused("You cannot request a takeover on this claim.");
    if (change.tool === DELEGATED_RELEASE_TOOL) {
      const offered = delegatedClaim(card, person);
      const same =
        offered?.claim === change.claim.claim && offered.holderId === change.claim.holderId;
      // A repeat of an unanswered press goes through: the source answers it with the first outcome.
      if (
        !session.offers(DELEGATED_RELEASE_TOOL) ||
        !mayReleaseOthers(person) ||
        (!same && entry !== earlier)
      )
        return yield* refused(
          "You cannot release this claim. It may have changed, so open the task again.",
        );
    }
    yield* beforeSend;
    // Board aliases and agent ids must count against the same resolved tracker task.
    if (change.tool === "tasks_claim" || change.tool === LEASE_TAKEOVER_TOOL)
      undoPlace = yield* reserveTaskLead(
        enrolment,
        (yield* WorkflowDocuments).get(relayOrigin),
        leased,
      );
    if (!options?.key) pending.set(id, entry);
    const handoff = options?.handoff;
    if (handoff && !card.lease) {
      intent = {
        author: yield* VerifiedInputAuthor,
        claim: entry.key,
        sourceId: source.id,
        sourceUrl: source.url,
        personId: person.id,
        machineId: person.machineId,
        providerTaskId: card.task.id,
        input: {
          ...handoff.input,
          ...card.task.ref,
          tracker: handoff.input.tracker,
        },
        url: card.task.ref.url,
        title: card.task.title,
        note: card.lastRelease?.note ?? null,
      };
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          activeHandoffs.add(entry.key);
          yield* Scope.addFinalizer(
            handoff.scope,
            Effect.sync(() => activeHandoffs.delete(entry.key)),
          );
        }),
      );
      yield* saveIntent(intent).pipe(Effect.mapError((error) => failed(error.message)));
    }
    const args = {
      ...change.args,
      taskId: card.task.id,
      idempotencyKey: entry.key,
      ...(change.tool === "tasks_claim" &&
        person.machineLabel && { machineLabel: person.machineLabel }),
    };
    yield* requireWrite(threadId, source);
    const undo =
      options?.track && threadId && change.tool === "tasks_claim"
        ? (yield* holdThreadLease(leased, threadId).pipe(
            Effect.mapError((error) =>
              isTaskLeaseError(error)
                ? error
                : unavailable("The Hub could not record this claim. Try again."),
            ),
          )).pipe(Effect.ignoreCause({ log: true }))
        : Effect.void;
    yield* beforeSend.pipe(
      Effect.tapError(() =>
        Effect.gen(function* () {
          if (!earlier) pending.delete(id);
          yield* undo;
          if (intent) yield* removeIntent(intent.claim).pipe(Effect.ignore);
        }),
      ),
    );
    let repeated = entry === earlier;
    sent = true;
    const first = yield* Effect.result(session.call(change.tool, args));
    let outcome = first;
    if (first._tag === "Failure" && first.failure.kind === "no_answer") {
      yield* admit;
      repeated = true;
      outcome = yield* Effect.result(
        openSource(relayOrigin, source).pipe(
          Effect.flatMap((again) =>
            Effect.result(requireWrite(threadId, source).pipe(Effect.andThen(beforeSend))).pipe(
              Effect.flatMap((grant) =>
                grant._tag === "Success"
                  ? again.call(change.tool, args)
                  : Effect.fail(
                      new SourceCallError({ kind: "refused", detail: grant.failure.detail }),
                    ),
              ),
            ),
          ),
        ),
      );
    }
    const unsure = `${source.title} did not answer. Your ${verb} may have gone through. Try again: a repeat is safe.`;
    if (outcome._tag === "Failure") {
      const error = outcome.failure;
      // Only the source's own refusal of this call says the write did not happen.
      if (error.kind === "tool") {
        pending.delete(id);
        yield* undoPlace;
        yield* undo;
        if (intent) yield* removeIntent(intent.claim).pipe(Effect.ignore);
        return yield* refused(error.detail);
      }
      if (!repeated) {
        pending.delete(id);
        return yield* failed(error.detail);
      }
      return yield* failed(error.kind === "no_answer" ? unsure : `${unsure} ${error.detail}`);
    }
    const status = (outcome.success as { readonly status?: unknown }).status;
    const known =
      change.tool === "tasks_claim"
        ? ["claimed", "conflict"]
        : change.tool === LEASE_TAKEOVER_TOOL
          ? ["pending", "refused"]
          : change.tool === DELEGATED_RELEASE_TOOL
            ? ["released", "claim_changed", "refused"]
            : ["released", "not_holder"];
    if (typeof status !== "string" || !known.includes(status))
      return yield* failed(
        `${source.title} answered in a way the Hub does not understand. Your ${verb} may have gone through.`,
      );
    pending.delete(id);
    if (status === "conflict" || status === "refused") yield* undoPlace;
    if (change.tool === "tasks_release") yield* forgetTaskLead(enrolment, leased);
    if (status === "conflict") yield* undo;
    if (
      change.tool === "tasks_release" ||
      (change.tool === DELEGATED_RELEASE_TOOL && status === "released")
    )
      yield* forget;
    const after = yield* openSource(relayOrigin, source).pipe(
      Effect.flatMap((again) => readTask(again, card.task.id)),
      Effect.orElseSucceed(() => undefined),
    );
    const lost = status === "claimed" && after && !isCurrentClaim(after, entry.key, person);
    // A claim the read-back shows someone else holding holds no thread here.
    if (lost) {
      if (!after.lease || !mayRelease(person, after.lease.holder.login)) yield* undoPlace;
      yield* undo;
    }
    if (status === "claimed") yield* admit;
    if (!intent) return { status, repeated, person, after, key: entry.key };
    if (status !== "claimed" || lost) {
      yield* removeIntent(entry.key).pipe(Effect.ignore);
      return { status, repeated, person, after, key: entry.key };
    }
    return { status, repeated, person, after, key: entry.key, intent };
  }).pipe(
    Effect.ensuring(Effect.suspend(() => (sent ? Effect.void : undoPlace))),
    Effect.ensuring(Effect.sync(() => running.delete(id))),
  );
});

const unread = (source: CompanySource, said: string) =>
  off("unsupported", `${said} ${source.title} could not be read back. Open the task again.`);

const losingDetail = (source: CompanySource, card: ProviderCard | undefined) => {
  const machine = card?.lease?.machineLabel?.replace(/\s+/g, " ").trim().slice(0, 80);
  const holder = card?.lease?.holder.login;
  return machine
    ? `Already taken on ${machine}.`
    : holder
      ? `Already taken by ${holder}.`
      : `${source.title} did not confirm a current claim.`;
};

function withIntent<A, E, R>(intent: HandoffIntent, run: Effect.Effect<A, E, R>) {
  return Effect.suspend(() => {
    if (activeHandoffs.has(intent.claim)) return Effect.undefined;
    activeHandoffs.add(intent.claim);
    return run.pipe(Effect.ensuring(Effect.sync(() => activeHandoffs.delete(intent.claim))));
  });
}

const currentIntent = Effect.fn("PluginHandoff.current")(function* (intent: HandoffIntent) {
  const origin = intent.input.relayOrigin;
  const view = yield* (yield* BanneretEnrolment).status(origin);
  if (view.state !== "configured") return false;
  if (!view.me) return yield* unavailable("The joined account is temporarily unavailable.");
  if (view.me.id !== intent.personId || (view.machineId ?? "") !== intent.machineId) return false;
  yield* requireSandboxAdmission(intent.input, yield* (yield* BanneretEnrolment).relay(origin));
  const owner = yield* externalTasks(origin);
  if (
    !owner ||
    "off" in owner ||
    owner.source.id !== intent.sourceId ||
    owner.source.url !== intent.sourceUrl
  )
    return false;
  const source = yield* openSource(origin, owner.source).pipe(Effect.mapError(asLeaseError));
  const card = yield* readTask(source, intent.providerTaskId).pipe(Effect.mapError(asLeaseError));
  if (!card)
    return yield* unavailable("The source did not return the task for claim confirmation.");
  return card.task.ref.url === intent.url && isCurrentClaim(card, intent.claim, view.me);
});

export const recoverHandoffs = Effect.fn("PluginHandoff.recover")(function* () {
  for (const intent of yield* readIntents()) {
    yield* withIntent(
      intent,
      Effect.gen(function* () {
        if (!(yield* hasIntent(intent.claim))) return;
        for (const feature of ["tasksAndLeases", "plugins", "providerIntegrations"] as const) {
          if (!(yield* featureEnabled(feature, intent.input.relayOrigin))) return;
        }
        if (yield* currentIntent(intent)) {
          yield* deliverTake(intent.input, intent).pipe(
            Effect.provideService(VerifiedInputAuthor, intent.author ?? "agent"),
            Effect.catchIf(
              (error) => isNoOrchestrator(error) || isNoModel(error) || isNoPlace(error),
              () => Effect.void,
            ),
          );
        }
        yield* removeIntent(intent.claim);
      }),
    ).pipe(Effect.catch((error) => Effect.logWarning("Could not recover plugin handoff", error)));
  }
});

export const handoffRecovery = Layer.effectDiscard(
  recoverHandoffs().pipe(
    Effect.catch((error) => Effect.logWarning("Could not scan plugin handoffs", error)),
    Effect.repeat(Schedule.spaced("30 seconds")),
    Effect.forkScoped,
    Effect.asVoid,
  ),
);

export const take = Effect.fn("BanneretProviderLeases.take")(function* (
  input: TaskLeaseTakeInput,
  owner: ExternalTasks,
  threadId?: ThreadId,
) {
  if (input.retryProjectStatus)
    return yield* unavailable("This task owner does not support project status retry.");
  if ("off" in owner) return yield* unavailable(owner.off);
  const { source } = owner;
  if (input.handoffTaskId !== undefined && input.handoffTaskId !== input.taskId)
    return yield* new TaskLeaseError({
      reason: "invalid",
      detail: "The hand-off names a different task.",
    });
  const handoff = delivers(input.choice) ? input : undefined;
  const { status, person, after, key, intent } = yield* write(
    input.relayOrigin,
    source,
    { board: input },
    {
      tool: "tasks_claim",
      args: {},
    },
    threadId,
    { handoff: handoff && { input: handoff, scope: yield* Effect.scope } },
  );
  const current = after
    ? statusOf(after, person, false)
    : unread(source, status === "claimed" ? "Your claim was accepted." : "");
  if (status !== "claimed" || (after && !isCurrentClaim(after, key, person)))
    return { outcome: "lost", detail: losingDetail(source, after), status: current } as const;
  const answer = { outcome: "taken", status: current } as const;
  if (!intent) return after ? answer : ({ outcome: "incomplete", status: current } as const);
  const confirmed = yield* Effect.result(currentIntent(intent));
  if (confirmed._tag === "Failure")
    return {
      outcome: "incomplete" as const,
      status: current,
      detail: "The Hub will retry the handoff when it can confirm your claim.",
    };
  if (!confirmed.success) {
    yield* removeIntent(intent.claim).pipe(Effect.ignore);
    return {
      outcome: "lost",
      detail: "Your claim is no longer current.",
      status: current,
    } as const;
  }
  const routed = yield* routeTake(intent.input, intent, answer).pipe(
    Effect.provideService(VerifiedInputAuthor, intent.author ?? "agent"),
  );
  if ("destination" in routed || "handoffFailure" in routed)
    yield* removeIntent(intent.claim).pipe(Effect.ignore);
  return routed;
}, Effect.scoped);

export const takeover = Effect.fn("BanneretProviderLeases.takeover")(function* (
  input: TaskLeaseRef,
  owner: ExternalTasks,
) {
  if (!(yield* WorkflowDocuments).get(input.relayOrigin)?.leaseTakeover)
    return yield* unavailable("Task takeovers are unavailable here.");
  if ("off" in owner) return yield* unavailable(owner.off);
  const { source } = owner;
  const { status, person, after } = yield* write(
    input.relayOrigin,
    source,
    { board: input },
    { tool: LEASE_TAKEOVER_TOOL, args: {} },
  );
  if (status === "refused") return yield* refused("The source refused the takeover request.");
  return {
    outcome: "takeover_pending",
    status: after
      ? statusOf(after, person, false, { takeover: true })
      : unread(source, "Your takeover notice was accepted."),
  } satisfies TaskLeaseResult;
});

export const release = Effect.fn("BanneretProviderLeases.release")(function* (
  input: TaskLeaseReleaseInput,
  owner: ExternalTasks,
  threadId?: ThreadId,
) {
  if ("off" in owner) return yield* unavailable(owner.off);
  const { source } = owner;
  const listed = (yield* WorkflowDocuments).get(input.relayOrigin)?.releaseReasons;
  const invalid = checkReleaseComment(input, offeredReleaseReasons(listed));
  if (invalid !== null) return yield* new TaskLeaseError({ reason: "invalid", detail: invalid });
  // The contract has one note. An Other reason's words and any follow-ups go in it, so nothing is lost.
  const reasonText = input.reason === "other" ? input.reasonText?.trim() : undefined;
  const note = [
    reasonText,
    input.note?.trim(),
    input.followUps?.length ? `Follow-ups: ${input.followUps.join(", ")}` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
  const args = {
    reason: input.reason,
    freeToContinue: input.freeToContinue,
    ...(reasonText ? { reasonText } : {}),
    ...(note ? { note } : {}),
  };
  const claim = input.delegatedRelease;
  const { status, repeated, person, after } = yield* write(
    input.relayOrigin,
    source,
    { board: input },
    claim
      ? { tool: DELEGATED_RELEASE_TOOL, claim, args: { ...claim, ...args } }
      : { tool: "tasks_release", args },
    threadId,
  );
  if (status === "claim_changed")
    return yield* refused(`${source.title} says that claim has changed. Open the task again.`);
  if (status === "refused")
    return yield* refused(`${source.title} did not let you release this claim.`);
  if (status === "not_holder")
    return yield* refused(
      `${source.title} says you do not hold this task.${repeated ? " An earlier try may have released it." : ""}`,
    );
  const result: TaskLeaseResult = {
    outcome: "released",
    status: after ? statusOf(after, person, false) : unread(source, "Your release was accepted."),
  };
  return result;
});

/** Finish and Withdraw repair Banneret's own half-written claims. A company tracker has none. */
export const noRepair = (owner: ExternalTasks) =>
  Effect.fail(
    unavailable(
      "off" in owner
        ? owner.off
        : `${owner.source.title} owns claims here. There is nothing to finish or withdraw.`,
    ),
  );

export const callTaskWrite = Effect.fn("BanneretProviderLeases.callTaskWrite")(function* (
  relayOrigin: string,
  source: CompanySource,
  threadId: ThreadId,
  tool: "tasks_claim" | "tasks_release",
  args: Readonly<Record<string, unknown>>,
  beforeSend?: Effect.Effect<unknown, TaskLeaseError>,
) {
  const owner = yield* externalTasks(relayOrigin);
  if (!owner || "off" in owner || owner.source.id !== source.id || owner.source.url !== source.url)
    return yield* unavailable(owner && "off" in owner ? owner.off : "The task source changed.");
  const { taskId, idempotencyKey, reason, freeToContinue, note } = args;
  if (typeof taskId !== "string" || !taskId) return yield* refused("Choose the task first.");
  if (
    idempotencyKey !== undefined &&
    (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 128)
  )
    return yield* refused("Use an idempotency key of 1 to 128 characters.");
  if (
    tool === "tasks_release" &&
    (typeof reason !== "string" ||
      typeof freeToContinue !== "boolean" ||
      (note !== undefined && typeof note !== "string"))
  )
    return yield* refused("Choose a release reason and say whether the task is free to continue.");
  const answer = yield* write(
    relayOrigin,
    source,
    { providerId: taskId },
    {
      tool,
      args:
        tool === "tasks_claim"
          ? {}
          : { reason, freeToContinue, ...(note !== undefined && { note }) },
    },
    threadId,
    { key: idempotencyKey, track: true, ...(beforeSend && { beforeSend }) },
  );
  if (answer.status !== "claimed") return { status: answer.status };
  if (!answer.after)
    return {
      status: "unconfirmed",
      retryable: true,
      idempotencyKey: answer.key,
      detail: `Claim sent, not yet confirmed. Retry with idempotencyKey ${quoteIdempotencyKey(answer.key)}.`,
    };
  return {
    status: isCurrentClaim(answer.after, answer.key, answer.person) ? "claimed" : "conflict",
  };
});
