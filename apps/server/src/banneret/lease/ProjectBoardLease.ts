import {
  BANNERET_STATUS_COLUMNS_FLAG,
  IssueTrackerKind,
  TaskLeaseError,
  type ProjectLeaseSelection,
  type RetryProjectStatusInput,
  type TaskLeaseRef,
  type TaskLeaseResult,
  type TaskLeaseStatus,
  type TaskLeaseTakeInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { BanneretEnrolment } from "../relay/Enrolment.ts";
import { makeSnapshotReader, reshapeBoards } from "../relay/Snapshot.ts";
import { isNamedHost, isRepositoryPath, Trackers } from "../trackers.ts";
import { externalTasks } from "../sources/providerLeases.ts";

const unavailable = () =>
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

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

export const readProjectItem = Effect.fn("ProjectBoardLease.readItem")(function* (
  relayOrigin: string,
  selection: ProjectLeaseSelection,
) {
  const enrolment = yield* BanneretEnrolment;
  const relay = yield* enrolment.relay(relayOrigin);
  if (!relay || (yield* externalTasks(relayOrigin))) return yield* unavailable();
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
  const tracker = Option.getOrUndefined(
    Schema.decodeUnknownOption(IssueTrackerKind)(card.task.ref.tracker),
  );
  const adapter = tracker && trackers(tracker)?.projects;
  if (!tracker || !adapter) return yield* unavailable();
  return { project, card, item, adapter, tracker, viewer: me.login, relayOrigin };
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
    tracker: context.tracker,
    host: ref.host,
    scope: ref.scope,
    key: ref.key,
    relayOrigin: context.relayOrigin,
  };
};

export const existingIssue = Effect.fn("ProjectBoardLease.existingIssue")(function* (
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

export const convertDraft = Effect.fn("ProjectBoardLease.convertDraft")(function* (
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

const statusAt = (context: ProjectItem, status: TaskLeaseStatus, action: "take" | "release") =>
  action === "take"
    ? status.lease && same(status.lease.holder, context.viewer)
      ? status.lease.since
      : null
    : !status.lease && status.lastRelease && same(status.lastRelease.by, context.viewer)
      ? status.lastRelease.at
      : null;

const writeStatus = Effect.fn("ProjectBoardLease.writeStatus")(function* (
  context: ProjectItem,
  ref: TaskLeaseRef,
  option: string,
) {
  const field = context.project.statusFieldId;
  if (!field) return yield* unavailable();
  yield* context.adapter.status({ ...address(context, ref.scope), key: ref.key, field, option });
});

export const afterLease = Effect.fn("ProjectBoardLease.afterLease")(function* (
  context: ProjectItem,
  ref: TaskLeaseRef,
  result: TaskLeaseResult,
  action: "take" | "release",
) {
  const optionId = mapping(context, action);
  if (!optionId || result.outcome !== (action === "take" ? "taken" : "released")) return result;
  const outcome = yield* writeStatus(context, ref, optionId).pipe(Effect.result);
  if (outcome._tag === "Success") return result;
  return {
    ...result,
    projectStatusProblem: {
      change: { action, at: statusAt(context, result.status, action) ?? "", optionId },
      message: outcome.failure.detail,
    },
  };
});

export const takeProjectTask = Effect.fn("ProjectBoardLease.take")(function* <R>(
  input: TaskLeaseTakeInput & { readonly projectBoard: ProjectLeaseSelection },
  take: (ref: TaskLeaseTakeInput) => Effect.Effect<TaskLeaseResult, TaskLeaseError, R>,
) {
  const context = yield* readProjectItem(input.relayOrigin, input.projectBoard);
  const draft = input.projectBoard.draftRepository;
  const ref =
    draft === undefined
      ? yield* existingIssue(context, input)
      : yield* convertDraft(context, draft);
  const answer = yield* take({ ...input, ...ref }).pipe(
    Effect.mapError((error) =>
      draft === undefined
        ? error
        : new TaskLeaseError({
            reason: error.reason,
            detail: `Issue ${ref.scope}#${ref.key} exists. ${error.detail}`,
          }),
    ),
  );
  return yield* afterLease(context, ref, answer, "take");
});

export const retryStatus = Effect.fn("ProjectBoardLease.retryStatus")(
  function* (
    { relayOrigin, projectBoard, change }: RetryProjectStatusInput,
    check: (ref: TaskLeaseRef) => Effect.Effect<TaskLeaseStatus, TaskLeaseError>,
  ) {
    const context = yield* readProjectItem(relayOrigin, projectBoard);
    const ref = projectBoard.draftRepository
      ? yield* convertDraft(context, projectBoard.draftRepository, true)
      : issueRef(context);
    const status = yield* check(ref);
    if (
      status.busy ||
      status.availability !== "available" ||
      statusAt(context, status, change.action) !== change.at ||
      mapping(context, change.action) !== change.optionId
    )
      return yield* new TaskLeaseError({
        reason: "refused",
        detail:
          "The claim or the board’s status setting changed. This status update no longer applies.",
      });
    yield* writeStatus(context, ref, change.optionId);
    return {
      outcome: change.action === "take" ? "taken" : "released",
      status,
    } satisfies TaskLeaseResult;
  },
  Effect.map((result): TaskLeaseResult => result),
);
