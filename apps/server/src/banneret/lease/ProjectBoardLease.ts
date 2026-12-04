import {
  BANNERET_STATUS_COLUMNS_FLAG,
  banneretProjectBoardFeatures,
  IssueTrackerKind,
  TaskLeaseError,
  type ProjectLeaseSelection,
  type BanneretBoards,
  type PendingProjectStatus,
  type RetryProjectStatusInput,
  type TaskLeaseRef,
  type TaskLeaseResult,
  type TaskLeaseStatus,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { featureEnabled } from "../Features.ts";
import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { makeSnapshotReader, reshapeBoards } from "../relay/Snapshot.ts";
import { isNamedHost, isRepositoryPath, Trackers } from "../trackers.ts";
import type { ProjectStatusStore, StoredStatus } from "./ProjectStatusStore.ts";

export const unavailable = () =>
  new TaskLeaseError({
    reason: "unavailable",
    detail: "This project item is no longer available on this machine.",
  });

const capabilities = Schema.decodeUnknownOption(
  Schema.Struct({
    sections: Schema.Array(
      Schema.Struct({ kind: Schema.String, flags: Schema.Array(Schema.String) }),
    ),
  }),
);

const readTracker = Schema.decodeOption(IssueTrackerKind);

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

export const requireProjectActions = Effect.fn("ProjectBoardLease.requireActions")(function* (
  relayOrigin: string,
) {
  for (const feature of banneretProjectBoardFeatures) {
    if (!(yield* featureEnabled(feature, relayOrigin)))
      return yield* new TaskLeaseError({
        reason: "feature_unavailable",
        detail: "Project board actions are off in this workspace.",
      });
  }
});

export const readProjectItem = Effect.fn("ProjectBoardLease.readItem")(function* (
  relayOrigin: string,
  selection: ProjectLeaseSelection,
) {
  yield* requireProjectActions(relayOrigin);
  const enrolment = yield* BanneretEnrolment;
  const relay = yield* enrolment.relay(relayOrigin);
  if (!relay) return yield* unavailable();
  const me = (yield* relay.status).me;
  const trackers = yield* Trackers;
  if (!me) return yield* unavailable();
  const advertised = yield* relay
    .signedGet("/relay/v1/capabilities")
    .pipe(Effect.mapError(unavailable));
  const offer = capabilities(advertised.body);
  if (
    offer._tag === "None" ||
    !offer.value.sections.some(
      ({ kind, flags }) =>
        kind === "board" &&
        flags.includes("leases") &&
        flags.includes(BANNERET_STATUS_COLUMNS_FLAG),
    )
  )
    return yield* unavailable();

  const { files } = yield* makeSnapshotReader((path, options) => relay.signedGet(path, options))
    .read(["boards", `board.${selection.boardId}`])
    .pipe(Effect.mapError(unavailable));
  const entry = reshapeBoards(files.boards, files, true)?.boards.find(
    ({ id }) => id === selection.boardId,
  );
  const project = entry?.board?.project;
  const card = entry?.board?.cards.find(({ projectItem }) => projectItem?.id === selection.itemId);
  const item = card?.projectItem;
  if (
    !project ||
    !card ||
    !item ||
    !isNamedHost(project.host) ||
    !same(card.task.ref.host, project.host)
  ) {
    return yield* unavailable();
  }
  const tracker = Option.getOrUndefined(readTracker(card.task.ref.tracker));
  const adapter = tracker && trackers(tracker)?.projects;
  if (!tracker || !adapter) return yield* unavailable();
  return {
    project,
    card,
    item,
    adapter,
    tracker,
    viewer: me.login,
    member: me.id,
    relayOrigin,
    selection,
  };
});

type ProjectItem = Effect.Success<ReturnType<typeof readProjectItem>>;

const address = (context: ProjectItem, repository: string) => ({
  host: context.project.host,
  project: context.project.id,
  item: context.item.id,
  viewer: context.viewer,
  repository,
});

const issueRef = (context: ProjectItem): TaskLeaseRef => {
  const ref = context.card.task.ref;
  return {
    taskId: context.card.task.id,
    tracker: context.tracker,
    host: ref.host,
    scope: ref.scope,
    key: ref.key,
    relayOrigin: context.relayOrigin,
  };
};

/** The card's own signed task, refused when the caller named another task. Reads only. */
export const boundTask = (context: ProjectItem, input: TaskLeaseRef) =>
  input.taskId === undefined || input.taskId === context.card.task.id
    ? Effect.succeed(issueRef(context))
    : Effect.fail(
        new TaskLeaseError({
          reason: "refused",
          detail: "This board card belongs to a different task.",
        }),
      );

const existingIssue = Effect.fn("ProjectBoardLease.existingIssue")(function* (
  context: ProjectItem,
  input: TaskLeaseRef,
) {
  const ref = issueRef(context);
  if (
    context.card.kind === "draft" ||
    input.tracker !== ref.tracker ||
    !same(input.host, ref.host) ||
    !same(input.scope, ref.scope) ||
    input.key !== ref.key
  )
    return yield* unavailable();
  return ref;
});

const convertDraft = Effect.fn("ProjectBoardLease.convertDraft")(function* (
  context: ProjectItem,
  repository: string,
  resolveOnly = false,
) {
  const target = context.project.conversionTarget;
  if (!target || !isRepositoryPath(target.repository) || !same(repository, target.repository))
    return yield* unavailable();
  const key = yield* context.adapter.convert({
    ...address(context, target.repository),
    draft: context.item.draftId,
    repositoryId: target.repositoryId,
    resolveOnly,
  });
  return { ...issueRef(context), scope: target.repository, key };
});

const mapping = ({ project }: ProjectItem, action: "take" | "release") => {
  const id = action === "take" ? project.takeStatus : project.releaseStatus;
  return project.statusOptions.find((option) => option.id === id)?.optionId;
};

export type LeaseObservation = TaskLeaseStatus & {
  readonly leaseGeneration?: string;
  readonly sandboxAgent?: string;
};
type CheckLease = (ref: TaskLeaseRef) => Effect.Effect<LeaseObservation, TaskLeaseError>;
/** Sandbox admission for a Take generation this machine did not admit itself. */
export type AdmitTake = (status: LeaseObservation) => Effect.Effect<unknown, TaskLeaseError>;

export function selectionForTask(boards: BanneretBoards | null | undefined, taskId: string) {
  for (const { id, board } of boards?.boards ?? []) {
    if (!board?.project) continue;
    const card = board.cards.find(({ task, projectItem }) => task.id === taskId && projectItem);
    if (card?.projectItem) return { boardId: id, itemId: card.projectItem.id };
  }
  return undefined;
}

const generation = (status: TaskLeaseStatus) =>
  status.lease?.since
    ? { action: "take" as const, actor: status.lease.holder, at: status.lease.since }
    : !status.lease && status.lastRelease
      ? { action: "release" as const, actor: status.lastRelease.by, at: status.lastRelease.at }
      : undefined;

const sameGeneration = (first: LeaseObservation, second: LeaseObservation) => {
  const a = generation(first);
  const b = generation(second);
  return (
    first.leaseGeneration === second.leaseGeneration &&
    a?.action === b?.action &&
    a?.actor === b?.actor &&
    a?.at === b?.at
  );
};

const notCurrent = () =>
  new TaskLeaseError({
    reason: "refused",
    detail:
      "The claim or the board’s status setting changed. This status update no longer applies.",
  });

const writeStatus = Effect.fn("ProjectBoardLease.writeStatus")(function* (
  context: ProjectItem,
  ref: TaskLeaseRef,
  option: string,
) {
  const field = context.project.statusFieldId;
  if (!field) return yield* unavailable();
  yield* context.adapter.status({ ...address(context, ref.scope), key: ref.key, field, option });
});

export const scopedPending = (context: ProjectItem, pending: StoredStatus) =>
  pending.projectId === context.project.id &&
  pending.projectBoard.boardId === context.selection.boardId &&
  pending.projectBoard.itemId === context.item.id &&
  pending.ref.tracker === context.tracker &&
  same(pending.ref.host, context.project.host) &&
  (context.card.kind === "draft"
    ? !!context.project.conversionTarget &&
      same(context.project.conversionTarget.repository, pending.ref.scope)
    : same(context.card.task.ref.scope, pending.ref.scope) &&
      context.card.task.ref.key === pending.ref.key);

const pendingView = (
  context: ProjectItem,
  { change, message }: StoredStatus,
): PendingProjectStatus => ({
  taskId: context.card.task.id,
  projectBoard: context.selection,
  change,
  message,
});

const currentChange = (context: ProjectItem, status: LeaseObservation) => {
  const current = generation(status);
  if (!current || status.availability !== "available") return undefined;
  const optionId = mapping(context, current.action);
  return optionId
    ? {
        action: current.action,
        at: current.at,
        optionId,
        ...(status.leaseGeneration !== undefined && { generation: status.leaseGeneration }),
      }
    : undefined;
};

const sameChange = (
  a: PendingProjectStatus["change"] | undefined,
  b: PendingProjectStatus["change"],
) =>
  a?.action === b.action &&
  a.at === b.at &&
  a.optionId === b.optionId &&
  a.generation === b.generation;

const pendingChange = (context: ProjectItem, pending: StoredStatus, status: LeaseObservation) => {
  const change = currentChange(context, status);
  return change && (pending.reconcile || sameChange(change, pending.change)) ? change : undefined;
};

export const pendingForRead = (
  context: ProjectItem,
  pending: StoredStatus,
  status: LeaseObservation,
) => {
  if (!scopedPending(context, pending)) return undefined;
  const change = pendingChange(context, pending, status);
  return change ? pendingView(context, { ...pending, change }) : undefined;
};

export const readIssue = (context: ProjectItem) =>
  context.card.kind === "draft"
    ? context.selection.draftRepository
      ? convertDraft(context, context.selection.draftRepository, true)
      : Effect.fail(unavailable())
    : Effect.succeed(issueRef(context));

export const resolveIssue = Effect.fn("ProjectBoardLease.resolveIssue")(function* (
  context: ProjectItem,
  input: TaskLeaseRef,
  mode: "take" | "release" | "read",
) {
  if (context.card.kind !== "draft") return yield* existingIssue(context, input);
  const target = context.selection.draftRepository;
  if (mode === "release" || target === undefined) return yield* unavailable();
  return yield* convertDraft(context, target, mode === "read");
});

const clear = (store: ProjectStatusStore, context: ProjectItem) =>
  store.clear(context.relayOrigin, context.member, context.selection.boardId, context.item.id);

const syncStatus = Effect.fn("ProjectBoardLease.syncStatus")(function* (
  context: ProjectItem,
  ref: TaskLeaseRef,
  store: ProjectStatusStore,
  check: CheckLease,
  admitTake: AdmitTake,
  initial: LeaseObservation,
  retry?: StoredStatus,
) {
  let reconcile = retry?.reconcile === true;
  // The caller admitted the first generation; a Take that lands meanwhile is admitted before its write.
  let admitted = true;
  const pendingFor = (change: PendingProjectStatus["change"], message: string): StoredStatus => ({
    taskId: context.card.task.id,
    projectBoard: context.selection,
    projectId: context.project.id,
    ref,
    change,
    message,
    ...(reconcile && { reconcile: true }),
  });
  const save = (pending: StoredStatus) => store.save(context.relayOrigin, context.member, pending);
  let status = initial;
  for (let attempt = 0; attempt < 3; attempt++) {
    const change = currentChange(context, status);
    if (!change) {
      yield* clear(store, context);
      return undefined;
    }
    const pending = pendingFor(change, "Could not update the project status.");
    yield* save(pending);
    if (!admitted && change.action === "take") {
      if ((yield* Effect.result(admitTake(status)))._tag === "Failure") return pending;
      admitted = true;
    }
    const before = yield* check(ref).pipe(Effect.result);
    if (before._tag === "Failure" || before.success.availability !== "available") return pending;
    if (!sameGeneration(before.success, status)) {
      if (retry && attempt === 0) return yield* notCurrent();
      status = before.success;
      admitted = false;
      continue;
    }
    // A write can land just before the read fails or the machine stops.
    const unverified = { ...pending, reconcile: true } satisfies StoredStatus;
    yield* save(unverified);
    const written = yield* writeStatus(context, ref, change.optionId).pipe(Effect.result);
    const after = yield* check(ref).pipe(Effect.result);
    if (after._tag === "Failure" || after.success.availability !== "available") return unverified;
    if (sameGeneration(after.success, status)) {
      if (written._tag === "Failure") {
        yield* save(pending);
        return pending;
      }
      yield* clear(store, context);
      return undefined;
    }
    reconcile = true;
    status = after.success;
    admitted = false;
  }
  const change = currentChange(context, status);
  if (!change) {
    yield* clear(store, context);
    return undefined;
  }
  const pending = pendingFor(change, "The claim changed while the project status was updating.");
  yield* save(pending);
  return pending;
}, Effect.uninterruptible);

export const afterLease = Effect.fn("ProjectBoardLease.afterLease")(function* (
  context: ProjectItem,
  ref: TaskLeaseRef,
  result: TaskLeaseResult,
  action: "take" | "release",
  store: ProjectStatusStore,
  check: CheckLease,
  admitTake: AdmitTake,
) {
  if (result.outcome !== (action === "take" ? "taken" : "released")) return result;
  const current = generation(result.status);
  if (
    !mapping(context, action) ||
    current?.action !== action ||
    !same(current.actor, context.viewer)
  ) {
    yield* clear(store, context);
    return result;
  }
  const pending = yield* syncStatus(context, ref, store, check, admitTake, result.status);
  return pending
    ? {
        ...result,
        projectStatusProblem: { change: pending.change, message: pending.message },
        status: { ...result.status, pendingProjectStatus: pendingView(context, pending) },
      }
    : result;
});

export const retryStatus = Effect.fn("ProjectBoardLease.retryStatus")(function* (
  input: RetryProjectStatusInput,
  context: ProjectItem,
  ref: TaskLeaseRef,
  store: ProjectStatusStore,
  check: CheckLease,
  admitTake: AdmitTake,
): Effect.fn.Return<TaskLeaseResult, TaskLeaseError> {
  const pending = (yield* store.list(context.relayOrigin, context.member)).find((row) =>
    scopedPending(context, row),
  );
  if (!pending) return yield* notCurrent();
  const status = yield* check(ref);
  if (status.busy || !sameChange(pendingChange(context, pending, status), input.change))
    return yield* notCurrent();
  const failed = yield* syncStatus(context, ref, store, check, admitTake, status, pending);
  if (failed) return yield* new TaskLeaseError({ reason: "failed", detail: failed.message });
  return { outcome: input.change.action === "take" ? "taken" : "released", status };
});
