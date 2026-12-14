import { WorkspacePolicyContext } from "../workspacePolicy.ts";
import { inputAuthor, VerifiedInputAuthor } from "../messageProvenance.ts";
import { outsideChatEnabled } from "../sandbox/OutsideThread.ts";
// oxlint-disable effecttsgo/node-builtin-import -- creates unique tracker claim and notice IDs.
import { agentAccess, agentMemoryBoxes, readsNotes } from "../memory/agentAccess.ts";
import { layeredIndex } from "../memory/layers.ts";
import { forwardCandidate, newNoteKey, recoverForwards, roleKey } from "../memory/funnel.ts";
import { chatMemory } from "../memory/chatMemory.ts";
import { chatMemoryDir } from "../memory/chatSummary.ts";
import { changeTargets, holderOf, recoverMoves, retarget } from "../memory/retarget.ts";
import { moveBack, moveToPersonal } from "../memory/promote.ts";
import { threadMemoryBoxes } from "../plugins/threadSettings.ts";
import type { NoteStore } from "../memory/store.ts";
import * as NodeCrypto from "node:crypto";
import { makePauseStore } from "../PauseStore.ts";
import { featureEnabled } from "../Features.ts";
import { EXPORT_LOCKED_MESSAGE, exportAllowed } from "../files/transferAccess.ts";
import { workflowHandlers } from "../memory/workflowHandlers.ts";
import { knowledgeConfigured } from "../memory/KbIndex.ts";
import * as Path from "effect/Path";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { approvalHandlers } from "../plugins/approvalHandlers.ts";
import { levelHandlers } from "../plugins/levelHandlers.ts";
import { pluginHandlers } from "../plugins/registry.ts";
import { signInHandlers } from "../sources/signInHandlers.ts";
import { readDesignations } from "../OrchestratorState.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import * as Workspaces from "../Workspaces.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { memoryModeHandlers } from "../memory/mode.ts";
import { providerFileHandlers } from "../memory/providerLinks.ts";
import { chatFollowsHandlers } from "../memory/chatFollows.ts";
import { storedNoteKind } from "../memory/personalNotes.ts";
import { memoryEnabled, memorySettingsHandlers } from "../memory/settings.ts";
import { switchNotice } from "../memory/providerSwitch.ts";
import { switchDraft } from "../memory/switchDraft.ts";
import type {
  MemoryConfirmProposalsInput,
  MemoryRetargetInput,
  memoryReviewInput,
} from "@t3tools/contracts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { skillCatalog, describeSkill } from "../skills/catalog.ts";
import { hubServes, memoryAccess, unavailable } from "../memory/access.ts";
// The tracker holds claim and release state. One operation per task runs in memory.
// See docs/banneret/relay-v1/README.md, "How the Hub writes".
import { IssueTrackerError } from "@t3tools/source-control-core/server/IssueTracker";
import {
  foldLeaseWithClaim,
  BANNERET_POOL_TOOLS,
  formatClaimLine,
  formatTakeoverComment,
  readLeaseTakeoverAttestation,
  type LeaseTakeoverAttestation,
  LEASE_TAKEOVER_PERMISSION,
  leaseHolderKind,
  formatReleaseComment,
  formatWithdrawLine,
  checkReleaseComment,
  LEASE_LABEL_CLAIMED,
  offeredReleaseReasons,
  parseLeaseLine,
  type IssueComment,
  IssueOperationError,
  IssueUnavailableError,
  OrchestratorMcpFailure,
  type LeaseComment,
  type OrchestratorSelection,
  TASK_LEASE_WS_METHODS,
  TaskLeaseError,
  type TaskLeaseRef,
  type TaskLeaseReleaseInput,
  type TaskLeaseResult,
  type TaskLeaseStatus,
  type TaskLeaseTakeInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { BanneretRelayFeed } from "../relay/RelayFeed.ts";
import { offeredTools } from "../agents/AgentRelays.ts";
import * as Orchestrator from "../Orchestrator.ts";
import {
  delivers,
  planTake,
  rememberChoice,
  rememberedChoice,
  routeTake,
  takeChoiceOf,
} from "../TakeDelivery.ts";
import * as ProviderLeases from "../sources/providerLeases.ts";
import type { TaskHandoff } from "../Orchestrator.ts";
import * as ProjectBoardLease from "./ProjectBoardLease.ts";
import * as ProjectStatusStore from "./ProjectStatusStore.ts";
import * as LeaseTracker from "./LeaseTracker.ts";
import { forgetTaskLead, reserveTaskLead } from "./taskLeadLimit.ts";
import * as BanneretEnrolment from "../relay/Enrolment.ts";
import { onlyAssignmentRemains, trackThreadRelease } from "./ThreadLeaseOwnership.ts";
import * as CommentEdits from "./CommentEdits.ts";
import { WorkflowDocuments } from "../relay/WorkflowDocument.ts";
import { OutsideClaimAuthority, requireSandboxAdmission } from "./SandboxAdmission.ts";

/** How long a take waits before reading back who claimed first. */
const alreadyTaken = (machine?: string) =>
  machine ? `Already taken on ${machine}.` : "Already taken.";

const READ_BACK_DELAY = Duration.seconds(10);
/** Older comment pages read before giving up; 100 comments each. */
const MAX_COMMENT_PAGES = 50;
const UPDATE_ATTEMPTS = 3;

export interface LeaseServiceShape {
  readonly projectStatuses?: ProjectStatusStore.ProjectStatusStore;
  readonly check: (
    ref: TaskLeaseRef,
  ) => Effect.Effect<
    ProjectBoardLease.LeaseObservation & { readonly sandboxAgent?: string },
    TaskLeaseError
  >;
  readonly take: (
    input: TaskLeaseTakeInput,
    person?: boolean,
    sandboxId?: string,
  ) => Effect.Effect<TaskLeaseResult & { handoff?: TaskHandoff }, TaskLeaseError>;
  readonly release: (
    input: TaskLeaseReleaseInput,
    expectedAgent?: string,
  ) => Effect.Effect<TaskLeaseResult, TaskLeaseError>;
  readonly finish: (ref: TaskLeaseRef) => Effect.Effect<TaskLeaseResult, TaskLeaseError>;
  readonly withdraw: (ref: TaskLeaseRef) => Effect.Effect<TaskLeaseResult, TaskLeaseError>;
}

const notRunning = Effect.fail(
  new TaskLeaseError({ reason: "unavailable", detail: "Take and release are not running." }),
);

/** A reference with an inert default, so layers built without it (tests, tools) need no stub. */
export class LeaseService extends Context.Reference<LeaseServiceShape>(
  "t3/banneret/lease/LeaseService",
  {
    defaultValue: () => ({
      check: () => notRunning,
      take: () => notRunning,
      release: () => notRunning,
      finish: () => notRunning,
      withdraw: () => notRunning,
    }),
  },
) {}

export interface LeaseServiceOptions {
  readonly readBackDelay: Duration.Input;
}

const taskKey = (ref: TaskLeaseRef) =>
  [ref.tracker, ref.host, ref.scope, ref.key].map((part) => part.toLowerCase()).join(" ");

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const trackerRef = ({ tracker, host, scope, key }: TaskLeaseRef) => ({ tracker, host, scope, key });

/**
 * The numeric comment id every reader of the protocol breaks a same-second tie with: on GitHub the
 * `#issuecomment-<databaseId>` of the url, on GitLab the `#note_<id>` (or the note id itself).
 */
const protocolCommentId = (comment: IssueComment): string =>
  /#(?:issuecomment-|note_)(\d+)$/.exec(comment.url ?? "")?.[1] ?? comment.id;

interface Snapshot {
  readonly detail: Effect.Success<ReturnType<LeaseTracker.LeaseTracker["Service"]["detail"]>>;
  readonly fold: ReturnType<typeof foldLeaseWithClaim>;
  readonly foldComments: readonly LeaseComment[];
  readonly leaseGeneration?: string;
  readonly viewer: string | null;
  readonly availability: TaskLeaseStatus["availability"];
  readonly unavailableDetail?: string;
  readonly mayTakeover?: boolean;
  readonly mayTakeoverAgent?: boolean;
  /** Assignees who hold the unclaimed task against the viewer, when the company counts them. */
  readonly assigneeHold?: ReadonlyArray<string>;
  readonly verifyRelease: boolean;
  readonly pendingUnassignment: boolean;
}

const isTrackerError = Schema.is(IssueTrackerError);
const isOperationError = Schema.is(IssueOperationError);
const isUnavailableError = Schema.is(IssueUnavailableError);

/** One plain sentence for a tracker failure; people and agent tools read it as the reason. */
const describeError = (error: unknown): string => {
  if (isOperationError(error) || isTrackerError(error)) {
    if (error.reason === "rate-limited") {
      return "The tracker's rate limit is used up. Try again in a few minutes.";
    }
    if (error.reason === "read-only") return "The tracker allows only reading this issue.";
    if (error.reason === "not-found") return "The tracker could not find this issue.";
    return `The tracker refused the change: ${error.detail.replace(/\.?$/, ".")}`;
  }
  if (isUnavailableError(error)) {
    return `The tracker is unavailable. ${error.message}`;
  }
  return typeof error === "object" && error !== null && "message" in error
    ? String((error as { message: unknown }).message)
    : "The tracker refused the request.";
};

const projectMembers = Effect.fn("LeaseService.projectMembers")(function* (origin: string) {
  const enrolment = yield* BanneretEnrolment.BanneretEnrolment;
  const relay = yield* enrolment.relay(origin);
  return relay ? (yield* relay.status).me : undefined;
});

const projectStatusProblems = Effect.fn("LeaseService.projectStatusProblems")(function* (
  relayOrigin: string,
) {
  yield* ProjectBoardLease.requireProjectActions(relayOrigin);
  if (yield* ProviderLeases.externalTasks(relayOrigin)) return [];
  const service = yield* LeaseService;
  const store = service.projectStatuses;
  const member = yield* projectMembers(relayOrigin);
  if (!store || !member) return [];
  const rows = yield* store.list(relayOrigin, member.id);
  const results = yield* Effect.forEach(rows, (pending) =>
    Effect.gen(function* () {
      const context = yield* ProjectBoardLease.readProjectItem(relayOrigin, pending.projectBoard);
      if (!ProjectBoardLease.scopedPending(context, pending)) return undefined;
      const ref = yield* ProjectBoardLease.readIssue(context);
      const status = yield* service.check(ref);
      return ProjectBoardLease.pendingForRead(context, pending, status);
    }).pipe(Effect.orElseSucceed(() => undefined)),
  );
  return results.filter((row) => row !== undefined);
});

const make = Effect.fn("LeaseService.make")(function* (options: Partial<LeaseServiceOptions> = {}) {
  const projectStatuses = yield* ProjectStatusStore.make;
  const issues = yield* LeaseTracker.LeaseTracker;
  const enrolment = yield* BanneretEnrolment.BanneretEnrolment;
  const commentEdits = yield* CommentEdits.CommentEdits;
  const workflowDocuments = yield* WorkflowDocuments;
  const readBackDelay = options.readBackDelay ?? READ_BACK_DELAY;
  // The one operation running per task. In memory only; a restart forgets it, and the tracker keeps the truth.
  const operations = new Map<string, string>();

  const failed = (error: unknown) =>
    new TaskLeaseError({ reason: "failed", detail: describeError(error) });

  /** The company's workflow document for the task's relay; null before its capabilities are read. */
  const workflowOf = (ref: TaskLeaseRef) =>
    Effect.sync(() => workflowDocuments.get(ref.relayOrigin));

  const readTracker = Effect.fn("LeaseService.readTracker")(function* (ref: TaskLeaseRef) {
    const detail = yield* issues.detail(ref).pipe(Effect.mapError(failed));
    const comments = [...detail.comments];
    let cursor = detail.commentsCursor;
    for (let page = 0; cursor !== null; page++) {
      if (page >= MAX_COMMENT_PAGES) {
        return yield* new TaskLeaseError({
          reason: "failed",
          detail: "This issue has too many comments to read its lease.",
        });
      }
      const next = yield* issues.comments({ ...ref, cursor }).pipe(Effect.mapError(failed));
      comments.push(...next.comments);
      cursor = next.nextCursor;
    }
    return { detail, comments };
  });

  const read = Effect.fn("LeaseService.read")(function* (ref: TaskLeaseRef) {
    const { relayOrigin } = ref;
    const view = yield* enrolment.status(relayOrigin);
    const me = view.me;
    // A call for a company this machine has not joined has no person to check the login against, so
    // it is refused before the tracker is asked anything.
    if (view.state !== "configured" || me === undefined) {
      return yield* new TaskLeaseError({
        reason: "unavailable",
        detail: `This machine has not joined the company at ${relayOrigin}.`,
      });
    }
    let { detail, comments } = yield* readTracker(ref);
    const document = yield* workflowOf(ref);
    const takeover = document?.leaseTakeover;
    const attestations = new Map<string, LeaseTakeoverAttestation>();
    if (
      document?.leaseTakeoverHistory ||
      (document === null &&
        comments.some((comment) => parseLeaseLine(comment.body)?.kind === "takeover"))
    ) {
      const relay = yield* enrolment.relay(relayOrigin);
      const historyUnavailable = new TaskLeaseError({
        reason: "unavailable",
        detail: "Takeover history could not be verified. Open the task again to retry.",
      });
      if (document === null || !relay) return yield* historyUnavailable;
      const reply = yield* relay
        .signedTakeover(trackerRef(ref))
        .pipe(Effect.mapError(() => historyUnavailable));
      if (!Array.isArray(reply.body)) return yield* historyUnavailable;
      for (const raw of reply.body) {
        const attestation = readLeaseTakeoverAttestation(raw);
        if (!attestation || attestations.has(attestation.commentId))
          return yield* historyUnavailable;
        attestations.set(attestation.commentId, attestation);
      }
      const hasAttestedComments = (snapshot: ReadonlyArray<IssueComment>) => {
        const ids = new Set(snapshot.map(protocolCommentId));
        return [...attestations.keys()].every((id) => ids.has(id));
      };
      // Acceptance can land after the tracker pages were read. Retry the tracker once before folding.
      if (attestations.size > 0 && !hasAttestedComments(comments)) {
        ({ detail, comments } = yield* readTracker(ref).pipe(
          Effect.mapError(() => historyUnavailable),
        ));
        if (!hasAttestedComments(comments)) return yield* historyUnavailable;
      }
    }
    const leaseLines = comments.filter((comment) => parseLeaseLine(comment.body) !== null);
    // Edit times are read after every comment page and the relay history.
    const edits = yield* commentEdits
      .read({
        tracker: detail.tracker,
        host: detail.host,
        scope: detail.scope,
        commentIds: leaseLines.map(protocolCommentId),
      })
      .pipe(Effect.mapError(failed));
    const isLeaseLine = new Set(leaseLines);
    const foldComments = [];
    for (const comment of comments) {
      const id = protocolCommentId(comment);
      let updatedAt = comment.createdAt;
      if (isLeaseLine.has(comment)) {
        const times = edits.get(id);
        // Dropping the comment could make a held task read as free, so the read fails instead.
        if (times === undefined) {
          return yield* new TaskLeaseError({
            reason: "failed",
            detail: "A lease comment changed while it was read. Try again.",
          });
        }
        if (times.edited) continue;
        if (Date.parse(times.updatedAt) > Date.parse(times.createdAt)) updatedAt = times.updatedAt;
      }
      const takeoverAttestation = attestations.get(id);
      foldComments.push({
        id,
        author: comment.author?.login ?? null,
        createdAt: comment.createdAt,
        updatedAt,
        body: comment.body,
        ...(takeoverAttestation && { takeoverAttestation }),
      });
    }
    const now = yield* DateTime.now;
    const releaseOthersGrant = me.namedPermissions?.includes("leases.releaseOthers")
      ? "leases.releaseOthers"
      : "relay.admin";
    let releaseId: string | undefined;
    let withdrawnAgainst: string | undefined;
    const fold = foldLeaseWithClaim(
      {
        comments: foldComments,
        assignees: detail.assignees.map((actor) => actor.login),
        labels: detail.labels.map((label) => label.name),
        // Only the signed-in person's release permission is available to this fold.
        founders: me.permissions.includes(releaseOthersGrant) ? [me.login] : [],
        now: DateTime.formatIso(now),
        ...(takeover && { leaseTakeover: takeover }),
        ...(document?.claimLabel !== undefined && { claimLabel: document.claimLabel }),
      },
      (comment, _holder, release) => {
        if (release) releaseId = comment.id;
      },
      (login, winningClaimId) => {
        if (detail.viewer && same(login, detail.viewer)) withdrawnAgainst = winningClaimId;
      },
    );
    const viewer = detail.viewer;
    const can = detail.capabilities;
    const may = detail.viewerPermissions;
    // A takeover leaves the old holder assigned, so that assignment holds nothing.
    const assigned =
      document?.assigneeCountsAsHold && fold.lease === null
        ? detail.assignees
            .map((actor) => actor.login)
            .filter((login) => !fold.displaced.some((name) => same(name, login)))
        : [];
    const assigneeHold = assigned.some((login) => same(login, viewer ?? "")) ? [] : assigned;
    const base = {
      ...(assigneeHold.length > 0 && { assigneeHold }),
      detail,
      fold,
      viewer,
      foldComments,
      ...(fold.claim
        ? { leaseGeneration: fold.claim.id }
        : fold.lastRelease && releaseId !== undefined
          ? { leaseGeneration: releaseId }
          : {}),
      // A previous race is not evidence that a later assignment should be undone.
      pendingUnassignment:
        viewer !== null &&
        withdrawnAgainst !== undefined &&
        fold.claim?.id === withdrawnAgainst &&
        !fold.lease?.claimants.some((login) => same(login, viewer)) &&
        detail.assignees.some(({ login }) => same(login, viewer)),
      verifyRelease: takeover !== undefined || attestations.size > 0,
    };
    if (!can.comment || !can.labels || !can.assignees) {
      return {
        ...base,
        availability: "unsupported",
        unavailableDetail:
          "This tracker cannot comment, label and assign, so take and release are off.",
      } satisfies Snapshot;
    }
    if (viewer === null) {
      return {
        ...base,
        availability: "signed-out",
        unavailableDetail: `No tracker account is signed in. Sign in as ${me.login} to take tasks.`,
      } satisfies Snapshot;
    }
    if (me !== undefined && !same(me.login, viewer)) {
      return {
        ...base,
        availability: "wrong-account",
        unavailableDetail: `The tracker is signed in as ${viewer}, but the relay knows you as ${me.login}.`,
      } satisfies Snapshot;
    }
    if (!may.comment || !may.labels || !may.assignees) {
      return {
        ...base,
        availability: "no-permission",
        unavailableDetail: `Signed in as ${viewer}. You need triage access on ${detail.scope} to take tasks there. Ask someone who can grant it.`,
      } satisfies Snapshot;
    }
    return {
      ...base,
      availability: "available",
      mayTakeover:
        document?.leaseTakeoverHistory === true &&
        takeover !== undefined &&
        me.permissions.includes(LEASE_TAKEOVER_PERMISSION),
      mayTakeoverAgent: document?.leaseTakeoverAgent === true,
    } satisfies Snapshot;
  });

  /** The last counted release, when it ended the viewer's own claim and nothing stands after it. */
  const ownRelease = (snapshot: Snapshot) => {
    const last = snapshot.fold.releases.at(-1);
    return snapshot.fold.lastRelease !== null &&
      last !== undefined &&
      snapshot.viewer !== null &&
      same(last.holder, snapshot.viewer)
      ? last
      : null;
  };

  const actionsOf = (snapshot: Snapshot): TaskLeaseStatus["actions"] => {
    const viewer = snapshot.viewer;
    const lease = snapshot.fold.lease;
    if (snapshot.availability !== "available" || viewer === null) {
      return { take: false, release: false, finish: false, withdraw: false };
    }
    const position = lease?.claimants.findIndex((login) => same(login, viewer)) ?? -1;
    const incomplete = lease?.state === "incomplete" && same(lease.holder, viewer);
    return {
      take: lease === null,
      ...(snapshot.mayTakeover &&
        !snapshot.fold.takeover &&
        position < 0 &&
        (snapshot.fold.timing?.kind === "person" ||
          (snapshot.mayTakeoverAgent && snapshot.fold.timing?.kind === "agent")) &&
        (lease?.state === "stale" || lease?.state === "expired") && { takeover: true }),
      release: position === 0 && lease?.state !== "incomplete",
      finish: incomplete && (position === 0 || ownRelease(snapshot) !== null),
      withdraw: incomplete || position > 0 || snapshot.pendingUnassignment,
    };
  };

  const statusOf = (snapshot: Snapshot, ref: TaskLeaseRef): ProjectBoardLease.LeaseObservation => ({
    availability: snapshot.availability,
    ...(snapshot.unavailableDetail === undefined ? {} : { detail: snapshot.unavailableDetail }),
    viewer: snapshot.viewer,
    lease: snapshot.fold.lease,
    lastRelease: snapshot.fold.lastRelease,
    ...(snapshot.fold.takeover && { takeover: snapshot.fold.takeover }),
    actions: actionsOf(snapshot),
    busy: operations.has(taskKey(ref)),
    ...(snapshot.leaseGeneration !== undefined && { leaseGeneration: snapshot.leaseGeneration }),
  });

  const requireAvailable = (snapshot: Snapshot) =>
    snapshot.availability === "available" && snapshot.viewer !== null
      ? Effect.succeed(snapshot.viewer)
      : Effect.fail(
          new TaskLeaseError({
            reason: "unavailable",
            detail: snapshot.unavailableDetail ?? "Take and release are unavailable here.",
          }),
        );

  /** Runs one operation on a task, refusing a second one that overlaps it. */
  const exclusive = <A>(
    ref: TaskLeaseRef,
    kind: string,
    effect: Effect.Effect<A, TaskLeaseError>,
  ): Effect.Effect<A, TaskLeaseError> =>
    Effect.suspend(() => {
      const key = taskKey(ref);
      const running = operations.get(key);
      if (running !== undefined) {
        return Effect.fail(
          new TaskLeaseError({
            reason: "busy",
            detail: `A ${running} is already running on this task.`,
          }),
        );
      }
      operations.set(key, kind);
      return effect.pipe(Effect.ensuring(Effect.sync(() => operations.delete(key))));
    });

  /** One step that may fail without failing the operation: the detail of the failure, or null. */
  const attempt = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<string | null> =>
    Effect.match(effect, { onFailure: describeError, onSuccess: () => null });

  const comment = (ref: TaskLeaseRef, body: string) => issues.comment({ ...ref, body });

  /** Re-reads the issue and writes only the assignee and label sets that change. */
  const reconcile = Effect.fn("LeaseService.reconcile")(function* (
    ref: TaskLeaseRef,
    change: (current: {
      readonly assignees: ReadonlyArray<string>;
      readonly labels: ReadonlyArray<string>;
    }) => { readonly assignees: ReadonlyArray<string>; readonly labels: ReadonlyArray<string> },
  ) {
    const detail = yield* issues.detail(ref);
    const current = {
      assignees: detail.assignees.map((actor) => actor.login),
      labels: detail.labels.map((label) => label.name),
    };
    const next = change(current);
    const differs = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
      a.length !== b.length || a.some((name) => !b.some((other) => same(name, other)));
    const assignees = differs(next.assignees, current.assignees) ? next.assignees : undefined;
    const labels = differs(next.labels, current.labels) ? next.labels : undefined;
    if (assignees === undefined && labels === undefined) return;
    yield* issues.update({
      ...ref,
      ...(assignees === undefined ? {} : { assignees }),
      ...(labels === undefined ? {} : { labels }),
    });
  });

  const withLabel = (labels: ReadonlyArray<string>, label: string) =>
    labels.some((name) => same(name, label)) ? labels : [...labels, label];
  const withoutName = (names: ReadonlyArray<string>, name: string) =>
    names.filter((other) => !same(other, name));

  const result = Effect.fn("LeaseService.result")(function* (
    ref: TaskLeaseRef,
    outcome: TaskLeaseResult["outcome"],
    detail?: string,
    retryLabels = false,
  ) {
    const snapshot = yield* read(ref);
    const status = statusOf(snapshot, ref);
    return {
      outcome,
      ...(detail === undefined ? {} : { detail }),
      // Every operation answers from inside `exclusive`, so the lock it sees is its own: no other
      // change to this task can be running on this server.
      status: {
        ...status,
        actions: { ...status.actions, finish: retryLabels || status.actions.finish },
        busy: false,
      },
    } satisfies TaskLeaseResult;
  });

  const claimLabelOf = (ref: TaskLeaseRef) =>
    workflowOf(ref).pipe(Effect.map((document) => document?.claimLabel ?? LEASE_LABEL_CLAIMED));

  /** Assign the holder and add the claim label, re-reading before each of up to three tries. */
  const assignHolder = Effect.fn("LeaseService.assignHolder")(function* (
    ref: TaskLeaseRef,
    viewer: string,
  ) {
    const label = yield* claimLabelOf(ref);
    yield* reconcile(ref, (current) => ({
      assignees: current.assignees.some((name) => same(name, viewer))
        ? current.assignees
        : [...current.assignees, viewer],
      labels: withLabel(current.labels, label),
    })).pipe(Effect.retry({ times: UPDATE_ATTEMPTS - 1 }));
  });

  /**
   * The tracker side of a release, after its comment: put the company's pause label on open draft pull requests,
   * or take it off open ones on a take. Without `leases.labels.paused` there is no pause label.
   */
  const setPaused = Effect.fn(function* (
    ref: TaskLeaseRef,
    viewer: string,
    applied: boolean,
    label: string | null,
  ) {
    if (label === null) return;
    const detail = yield* issues.detail(ref);
    for (const pr of detail.linkedPullRequests) {
      if (pr.state === "open" && (!applied || pr.isDraft))
        yield* issues.pausePullRequest(ref, pr.repository, pr.number, viewer, applied, label);
    }
  });

  const settleRelease = Effect.fn("LeaseService.settleRelease")(function* (
    ref: TaskLeaseRef,
    viewer: string,
    othersStanding: boolean,
  ) {
    const claimLabel = yield* claimLabelOf(ref);
    const unassigned = yield* attempt(
      reconcile(ref, (current) => ({
        assignees: withoutName(current.assignees, viewer),
        labels: othersStanding ? current.labels : withoutName(current.labels, claimLabel),
      })),
    );
    if (unassigned !== null) {
      return yield* result(
        ref,
        "incomplete",
        `The release comment is posted, but unassigning failed: ${unassigned} Finish retries it.`,
      );
    }
    const label = (yield* workflowOf(ref))?.pauseLabel ?? null;
    const paused = yield* attempt(setPaused(ref, viewer, true, label));
    if (paused !== null) {
      return yield* result(
        ref,
        "incomplete",
        `Released, but adding ${label} to the draft pull request failed: ${paused} Finish retries it.`,
        true,
      );
    }
    return yield* result(ref, "released");
  });

  const admit = Effect.fn("LeaseService.admit")(function* (
    ref: TaskLeaseRef,
    sandboxId?: string,
    claimAgent?: string,
  ) {
    return yield* requireSandboxAdmission(ref, yield* enrolment.relay(ref.relayOrigin), {
      bookingId: sandboxId,
      claimAgent,
    });
  });
  // After the claim is written a refusal leaves it standing, so it must not read as "did not happen".
  const admitClaimed = (ref: TaskLeaseRef, sandboxId?: string, claimAgent?: string) =>
    admit(ref, sandboxId, claimAgent).pipe(
      Effect.mapError((error) => new TaskLeaseError({ reason: "failed", detail: error.detail })),
    );

  /** Complete a take the viewer holds: assignee, `claimed`, and no pause label on open pull requests. */
  const settleTake = Effect.fn("LeaseService.settleTake")(function* (
    ref: TaskLeaseRef,
    viewer: string,
    claimAgent: string | undefined,
    sandboxId?: string,
    admitted: TaskLeaseRef = ref,
    claimJustWritten = true,
  ) {
    // Finish rechecks before any write, so its refusal stays a plain refusal.
    yield* (claimJustWritten ? admitClaimed : admit)(admitted, sandboxId, claimAgent);
    const assigned = yield* attempt(assignHolder(ref, viewer));
    if (assigned !== null) {
      return yield* result(ref, "incomplete", `Assigning you failed: ${assigned}`);
    }
    const label = (yield* workflowOf(ref))?.pauseLabel ?? null;
    const unpaused = yield* attempt(setPaused(ref, viewer, false, label));
    if (unpaused !== null) {
      return yield* result(
        ref,
        "taken",
        `Taken, but removing ${label} from the pull request failed: ${unpaused} Finish retries it.`,
        true,
      );
    }
    return yield* result(ref, "taken");
  });

  // null clears an incomplete take and its label. A lost race must keep the label.
  // Tracker updates replace the whole assignee list. A loser can otherwise erase
  // a concurrent repair by the winner with a list read just before that repair.
  const clearAssignment = Effect.fn("LeaseService.clearAssignment")(function* (
    ref: TaskLeaseRef,
    viewer: string,
    winningClaim: string | null | undefined,
  ) {
    if (winningClaim === null) {
      const claimLabel = yield* claimLabelOf(ref);
      return yield* reconcile(ref, (current) => ({
        assignees: withoutName(current.assignees, viewer),
        labels: withoutName(current.labels, claimLabel),
      }));
    }
    const delays =
      Duration.toMillis(Duration.fromInputUnsafe(readBackDelay)) > 0 ? [0, 250, 750, 2000] : [0];
    for (const delay of delays) {
      if (delay) yield* Effect.sleep(delay);
      const snapshot = yield* read(ref);
      const currentViewer = yield* requireAvailable(snapshot);
      const assignees = snapshot.detail.assignees.map(({ login }) => login);
      if (!assignees.some((name) => same(name, viewer))) return;
      const holder = snapshot.fold.lease?.holder;
      if (
        !same(currentViewer, viewer) ||
        !snapshot.pendingUnassignment ||
        snapshot.fold.claim?.id !== winningClaim ||
        !holder
      )
        return yield* new TaskLeaseError({
          reason: "refused",
          detail: "The claim changed. Check the task again.",
        });
      if (!assignees.some((name) => same(name, holder))) continue;
      return yield* issues.update({ ...ref, assignees: withoutName(assignees, viewer) });
    }
    return yield* new TaskLeaseError({
      reason: "failed",
      detail: "The tracker has not confirmed the winner’s assignment yet.",
    });
  });

  /** Withdraw the viewer's standing claim with a system reason, then unassign them. */
  const withdrawClaim = Effect.fn("LeaseService.withdrawClaim")(function* (
    ref: TaskLeaseRef,
    viewer: string,
    line: string,
    winningClaim: string | null | undefined,
    outcome: "lost" | "withdrawn",
    detail?: string,
  ) {
    const posted = yield* attempt(comment(ref, line));
    if (posted !== null) {
      // Losing a race happens after the claim and assignment are written, so it never fails silently.
      if (outcome === "lost") {
        return yield* result(
          ref,
          "incomplete",
          `${detail ?? "Someone else claimed first."} Withdrawing your claim failed: ${posted}`,
        );
      }
      return yield* new TaskLeaseError({ reason: "failed", detail: posted });
    }
    const unassigned = yield* attempt(clearAssignment(ref, viewer, winningClaim));
    if (unassigned !== null) {
      const answer = yield* result(ref, "incomplete");
      return {
        ...answer,
        detail: onlyAssignmentRemains(answer)
          ? `${answer.status.lease?.holder} holds the task. ${unassigned} Choose “Unassign me” to retry.`
          : `The claim is withdrawn, but unassigning you failed: ${unassigned} Check the task again.`,
      };
    }
    return yield* result(ref, outcome, detail);
  });

  const needsPauseRetry = Effect.fn("LeaseService.needsPauseRetry")(function* (
    ref: TaskLeaseRef,
    snapshot: Snapshot,
  ) {
    if (snapshot.availability !== "available" || snapshot.viewer === null) return false;
    const holder = snapshot.fold.lease?.claimants[0];
    const released = holder === undefined && ownRelease(snapshot) !== null;
    if (!released && (holder === undefined || !same(holder, snapshot.viewer))) return false;
    const label = (yield* workflowOf(ref))?.pauseLabel;
    if (!label) return false;
    for (const pr of snapshot.detail.linkedPullRequests) {
      if (pr.state !== "open" || (released && !pr.isDraft)) continue;
      if (
        yield* issues
          .needsPauseLabel(ref, pr.repository, pr.number, released, label)
          .pipe(Effect.orElseSucceed(() => true))
      )
        return true;
    }
    return false;
  });

  const check = Effect.fn("LeaseService.check")(function* (input: TaskLeaseRef) {
    const ref = input;
    const snapshot = yield* read(ref);
    const status = statusOf(snapshot, ref);
    const finish =
      status.actions.finish || (!status.busy && (yield* needsPauseRetry(ref, snapshot)));
    return {
      ...status,
      actions: { ...status.actions, finish },
      ...(snapshot.fold.sandboxAgent && { sandboxAgent: snapshot.fold.sandboxAgent }),
    };
  });

  const take = (
    input: TaskLeaseTakeInput,
    person = false,
    sandboxId?: string,
    admitted: TaskLeaseRef = input,
  ): ReturnType<LeaseServiceShape["take"]> => {
    const ref = input;
    return exclusive(
      ref,
      "take",
      Effect.gen(function* (): Effect.fn.Return<
        TaskLeaseResult & { handoff?: TaskHandoff },
        TaskLeaseError
      > {
        const before = yield* read(ref);
        const viewer = yield* requireAvailable(before);
        if (input.takeover) {
          const relay = yield* enrolment.relay(ref.relayOrigin);
          if (!relay || !actionsOf(before).takeover)
            return yield* new TaskLeaseError({
              reason: "refused",
              detail: "You cannot request a takeover on this claim.",
            });
          const undoPlace = yield* reserveTaskLead(enrolment, yield* workflowOf(ref), ref);
          const requestId = NodeCrypto.randomUUID();
          yield* comment(ref, formatTakeoverComment(viewer, requestId)).pipe(
            Effect.andThen(() => relay.signedTakeover(trackerRef(ref), requestId)),
            Effect.tapError(() => undoPlace),
            Effect.mapError(failed),
          );
          const after = yield* result(ref, "takeover_pending").pipe(Effect.result);
          if (after._tag === "Success")
            return {
              ...after.success,
              ...(after.success.status.takeover?.by.toLowerCase() !== viewer.toLowerCase() && {
                detail:
                  "The notice was posted. The tracker did not show a pending takeover for you.",
              }),
            };
          return {
            outcome: "takeover_pending",
            detail: "The notice was posted. Open the task again to check its status.",
            status: {
              ...statusOf(before, ref),
              busy: false,
              actions: { ...actionsOf(before), takeover: false },
            },
          };
        }
        const lease = before.fold.lease;
        if (lease !== null) {
          if (lease.claimants[0] !== undefined && same(lease.claimants[0], viewer)) {
            if (input.agent?.startsWith("sandbox-") && input.agent !== before.fold.sandboxAgent)
              return yield* new TaskLeaseError({
                reason: "refused",
                detail: "Release your earlier claim before moving to this sandbox.",
              });
            if (lease.state !== "incomplete") {
              yield* admit(admitted, sandboxId, before.fold.sandboxAgent);
              return yield* result(ref, "lost", alreadyTaken(before.fold.claim?.agent));
            }
            return yield* settleTake(ref, viewer, before.fold.sandboxAgent, sandboxId, admitted);
          }
          return yield* new TaskLeaseError({
            reason: "refused",
            detail: same(lease.holder, viewer)
              ? "Your earlier take did not finish. Finish or withdraw it first."
              : lease.claimants.some((login) => same(login, viewer))
                ? "You already claimed it. Withdraw first."
                : `${lease.holder} holds this task.`,
          });
        }
        if (before.assigneeHold)
          return yield* new TaskLeaseError({
            reason: "refused",
            detail: `Assigned to ${before.assigneeHold.join(", ")}. Only an assignee can take this task here.`,
          });
        const document = yield* workflowOf(ref);
        const undoPlace = yield* reserveTaskLead(enrolment, document, ref);
        const label = input.agent ?? "hub";
        const policy = document?.leaseTakeover;
        const agent =
          label.startsWith("sandbox-") || !policy
            ? label
            : person
              ? `person-${label}`.slice(0, 64)
              : input.agent && leaseHolderKind(label) !== "agent"
                ? `agent-${label}`.slice(0, 64)
                : label;
        const body = `${formatClaimLine(viewer, agent)}\n\nClaim ID: ${NodeCrypto.randomUUID()}`;
        const matches = (snapshot: Snapshot) =>
          snapshot.foldComments.some(
            (comment) => comment.id === snapshot.fold.claim?.id && comment.body === body,
          );
        yield* comment(ref, body).pipe(
          Effect.tapError(() => undoPlace),
          Effect.mapError(failed),
        );
        const assigned = yield* attempt(assignHolder(ref, viewer));
        if (assigned !== null) {
          const observed = yield* Effect.result(read(ref));
          if (observed._tag === "Failure")
            return yield* result(
              ref,
              "incomplete",
              `Assigning you failed and the current claim could not be verified: ${assigned}`,
            );
          const snapshot = observed.success;
          if (
            snapshot.fold.claim &&
            same(snapshot.fold.lease?.holder ?? "", viewer) &&
            !matches(snapshot)
          )
            return yield* result(ref, "lost", alreadyTaken(snapshot.fold.claim?.agent));
          const withdrawn = yield* attempt(comment(ref, formatWithdrawLine("take_failed")));
          return withdrawn === null
            ? yield* result(
                ref,
                "withdrawn",
                `Assigning you failed, so the take was withdrawn: ${assigned}`,
              )
            : yield* result(
                ref,
                "incomplete",
                `Assigning you failed and the take could not be withdrawn: ${withdrawn}`,
              );
        }
        // Two people may take at once: the earliest claim wins, so wait for both to land and read again.
        if (Duration.toMillis(Duration.fromInputUnsafe(readBackDelay)) > 0) {
          yield* Effect.sleep(readBackDelay);
        }
        const after = yield* read(ref);
        const claimants = after.fold.lease?.claimants ?? [];
        const position = claimants.findIndex((login) => same(login, viewer));
        if (position === 0) {
          const claim = after.fold.claim;
          if (!claim || !matches(after))
            return yield* result(ref, "lost", alreadyTaken(claim?.agent));
          const taken = yield* settleTake(
            ref,
            viewer,
            after.fold.sandboxAgent,
            sandboxId,
            admitted,
          );
          if (!delivers(input.choice) || taken.outcome !== "taken") return taken;
          return {
            ...taken,
            handoff: {
              url: before.detail.url,
              title: before.detail.title,
              note: before.fold.lastRelease?.note ?? null,
              claim: claim.id,
            },
          };
        }
        if (position < 0) {
          return yield* result(
            ref,
            "incomplete",
            "Your claim does not show on the tracker. Withdraw to undo the assignment.",
          );
        }
        const winner = claimants[0] ?? "";
        return yield* withdrawClaim(
          ref,
          viewer,
          formatWithdrawLine("lost_claim", `@${winner}`),
          after.fold.claim?.id,
          "lost",
          `${winner} took it first.`,
        );
      }).pipe(
        // A duplicate take also returns "lost" when the viewer already holds the task.
        // A failed read proves nothing about an earlier claim, so only undo a failed
        // initial comment above or a confirmed withdrawal here.
        Effect.tap((answer) => {
          const { lease, viewer } = answer.status;
          const lostToAnother =
            answer.outcome === "lost" && lease && viewer && !same(lease.holder, viewer);
          return lostToAnother || answer.outcome === "withdrawn" || onlyAssignmentRemains(answer)
            ? forgetTaskLead(enrolment, ref)
            : Effect.void;
        }),
      ),
    );
  };

  const release: LeaseServiceShape["release"] = (input, expectedAgent) => {
    const ref = input;
    const written = {
      reason: input.reason,
      reasonText: input.reasonText,
      freeToContinue: input.freeToContinue,
      note: input.note,
      followUps: input.followUps,
    };
    return exclusive(
      ref,
      "release",
      Effect.gen(function* () {
        const document = yield* workflowOf(ref);
        const invalid = checkReleaseComment(
          written,
          offeredReleaseReasons(document?.releaseReasons),
        );
        if (invalid !== null)
          return yield* new TaskLeaseError({ reason: "invalid", detail: invalid });
        const before = yield* read(ref);
        const viewer = yield* requireAvailable(before);
        const claimants = before.fold.lease?.claimants ?? [];
        if (expectedAgent && claimants.length && before.fold.sandboxAgent !== expectedAgent)
          return yield* new TaskLeaseError({
            reason: "refused",
            detail: "The current claim is not this sandbox's claim.",
          });
        if (claimants[0] !== undefined && same(claimants[0], viewer)) {
          yield* comment(ref, formatReleaseComment(written)).pipe(Effect.mapError(failed));
          if (!before.verifyRelease) return yield* settleRelease(ref, viewer, claimants.length > 1);
          const checked = yield* read(ref).pipe(Effect.result);
          if (checked._tag === "Failure")
            return {
              outcome: "incomplete",
              detail: "The release comment was posted. Open the task again to check who holds it.",
              status: { ...statusOf(before, ref), busy: false },
            };
          const after = checked.success;
          const counted = after.fold.releases
            .slice(before.fold.releases.length)
            .some((release) => same(release.holder, viewer) && same(release.by, viewer));
          if (!counted)
            return {
              outcome: "lost",
              detail: "The tracker did not count your release. Check who holds the task now.",
              status: { ...statusOf(after, ref), busy: false },
            };
          return yield* settleRelease(ref, viewer, (after.fold.lease?.claimants.length ?? 0) > 0);
        }
        // A retry of a release whose comment already landed: finish it without a second comment.
        if (ownRelease(before) !== null)
          return yield* settleRelease(ref, viewer, claimants.length > 0);
        return yield* new TaskLeaseError({
          reason: "refused",
          detail: "You do not hold this task.",
        });
      }),
    );
  };

  const finish: LeaseServiceShape["finish"] = (input) => {
    const ref = input;
    return exclusive(
      ref,
      "finish",
      Effect.gen(function* () {
        const before = yield* read(ref);
        const viewer = yield* requireAvailable(before);
        const claimants = before.fold.lease?.claimants ?? [];
        if (claimants[0] !== undefined && same(claimants[0], viewer)) {
          return yield* settleTake(ref, viewer, before.fold.sandboxAgent, undefined, ref, false);
        }
        if (claimants.length === 0 && ownRelease(before) !== null) {
          return yield* settleRelease(ref, viewer, false);
        }
        return yield* new TaskLeaseError({
          reason: "refused",
          detail: "Nothing of yours is unfinished on this task.",
        });
      }),
    );
  };

  const withdraw: LeaseServiceShape["withdraw"] = (input) => {
    const ref = input;
    return exclusive(
      ref,
      "withdraw",
      Effect.gen(function* () {
        const before = yield* read(ref);
        const viewer = yield* requireAvailable(before);
        const lease = before.fold.lease;
        const claimants = lease?.claimants ?? [];
        const position = claimants.findIndex((login) => same(login, viewer));
        if (position === 0) {
          if (lease?.state !== "incomplete") {
            return yield* new TaskLeaseError({
              reason: "refused",
              detail: "You hold this task. Release it instead.",
            });
          }
          return yield* withdrawClaim(
            ref,
            viewer,
            formatWithdrawLine("take_failed"),
            null,
            "withdrawn",
          );
        }
        if (position > 0) {
          return yield* withdrawClaim(
            ref,
            viewer,
            formatWithdrawLine("lost_claim", `@${claimants[0] ?? ""}`),
            before.fold.claim?.id,
            "withdrawn",
          );
        }
        // No claim of the viewer's stands, but the tracker still names them: clear what is left.
        if (
          before.pendingUnassignment ||
          (lease !== null && lease.state === "incomplete" && same(lease.holder, viewer))
        ) {
          const cleared = yield* attempt(
            clearAssignment(ref, viewer, before.pendingUnassignment ? before.fold.claim?.id : null),
          );
          if (cleared !== null) {
            return yield* new TaskLeaseError({ reason: "failed", detail: cleared });
          }
          return yield* result(ref, "withdrawn");
        }
        return yield* new TaskLeaseError({
          reason: "refused",
          detail: "Nothing of yours is unfinished on this task.",
        });
      }),
    );
  };

  const leaseWrites = new Map<string, { lock: Semaphore.Semaphore; users: number }>();

  function orderLeaseWrites<A, E, R>(
    ref: TaskLeaseRef,
    work: Effect.Effect<A, E, R>,
    project = false,
  ) {
    return Effect.suspend(() => {
      const key = taskKey(ref);
      const running = leaseWrites.get(key);
      if (!running && !project) return work;
      const entry = running ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
      entry.users++;
      leaseWrites.set(key, entry);
      return entry.lock
        .withPermits(1)(work)
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (--entry.users === 0) leaseWrites.delete(key);
            }),
          ),
        );
    });
  }

  const projectSelection = Effect.fn("LeaseService.projectSelection")(function* (
    input: TaskLeaseRef,
  ) {
    if (input.projectBoard) return input.projectBoard;
    if (!input.taskId) return undefined;
    const feed = yield* BanneretRelayFeed;
    const state = Option.getOrUndefined(yield* Stream.runHead(feed.events(input.relayOrigin)));
    return state?.board?.leases
      ? ProjectBoardLease.selectionForTask(state.board.value, input.taskId)
      : undefined;
  });

  const checkScoped = Effect.fn("LeaseService.checkScoped")(function* (input: TaskLeaseRef) {
    const selection = yield* projectSelection(input);
    if (!selection) return yield* check(input);
    const store = projectStatuses;
    const member = yield* projectMembers(input.relayOrigin);
    const pending =
      store && member
        ? (yield* store.list(input.relayOrigin, member.id)).find(
            ({ projectBoard }) =>
              projectBoard.boardId === selection.boardId &&
              projectBoard.itemId === selection.itemId,
          )
        : undefined;
    const context = yield* ProjectBoardLease.readProjectItem(
      input.relayOrigin,
      pending?.projectBoard ?? selection,
    );
    const ref = yield* ProjectBoardLease.resolveIssue(context, input, "read");
    const status = yield* check(ref);
    const pendingProjectStatus =
      pending && ProjectBoardLease.pendingForRead(context, pending, status);
    return pendingProjectStatus ? { ...status, pendingProjectStatus } : status;
  });

  const takeScoped = Effect.fn("LeaseService.takeScoped")(function* (
    input: TaskLeaseTakeInput,
    person = false,
    sandboxId?: string,
  ): Effect.fn.Return<TaskLeaseResult & { handoff?: TaskHandoff }, TaskLeaseError> {
    const selection = yield* projectSelection(input);
    const store = projectStatuses;
    if (input.retryProjectStatus && (!selection || !store))
      return yield* ProjectBoardLease.unavailable();
    const context =
      selection && store
        ? yield* ProjectBoardLease.readProjectItem(input.relayOrigin, selection)
        : undefined;
    // Admit the selected card's signed task before any tracker write, draft conversion included.
    const admitted = context ? yield* ProjectBoardLease.boundTask(context, input) : input;
    const admission = input.retryProjectStatus ? undefined : yield* admit(admitted, sandboxId);
    const ref = context
      ? yield* ProjectBoardLease.resolveIssue(
          context,
          input,
          input.retryProjectStatus ? "read" : "take",
        )
      : input;
    if (input.retryProjectStatus && context && selection && store) {
      const change = input.retryProjectStatus;
      return yield* orderLeaseWrites(
        ref,
        Effect.gen(function* () {
          if (change.action === "take") {
            const status = yield* check(ref);
            yield* admit(admitted, sandboxId, status.sandboxAgent);
          }
          return yield* ProjectBoardLease.retryStatus(
            { relayOrigin: input.relayOrigin, projectBoard: selection, change },
            context,
            ref,
            store,
            check,
            (status) => admit(admitted, sandboxId, status.sandboxAgent),
          );
        }),
        true,
      );
    }
    return yield* orderLeaseWrites(
      ref,
      Effect.gen(function* () {
        const agent =
          admission?.agent ?? (input.agent?.startsWith("sandbox-") ? "hub" : input.agent);
        const result = yield* take({ ...input, ...ref, agent }, person, sandboxId, admitted).pipe(
          Effect.mapError((error) =>
            context?.card.kind === "draft"
              ? new TaskLeaseError({
                  reason: error.reason,
                  detail: `Issue ${ref.scope}#${ref.key} exists. ${error.detail}`,
                })
              : error,
          ),
        );
        const answer =
          context && store
            ? yield* ProjectBoardLease.afterLease(
                context,
                ref,
                result,
                "take",
                store,
                check,
                (status) => admitClaimed(admitted, sandboxId, status.sandboxAgent),
              )
            : result;
        return {
          ...answer,
          ...(context?.card.kind === "draft" &&
            result.handoff && { handoff: { ...result.handoff, ref } }),
        };
      }),
      context !== undefined,
    );
  });

  const finishOrRelease = Effect.fn("LeaseService.finishOrRelease")(function* (
    input: TaskLeaseRef,
    run: (ref: TaskLeaseRef) => Effect.Effect<TaskLeaseResult, TaskLeaseError>,
  ) {
    const selection = yield* projectSelection(input);
    const store = projectStatuses;
    const context =
      selection && store
        ? yield* ProjectBoardLease.readProjectItem(input.relayOrigin, selection)
        : undefined;
    const ref = context ? yield* ProjectBoardLease.resolveIssue(context, input, "release") : input;
    const admitTake: ProjectBoardLease.AdmitTake = (status) =>
      admit(ref, undefined, status.sandboxAgent);
    return yield* orderLeaseWrites(
      ref,
      Effect.gen(function* () {
        const result = yield* run(ref);
        if (!context) return result;
        if (result.outcome === "released" || result.outcome === "taken")
          return yield* ProjectBoardLease.afterLease(
            context,
            ref,
            result,
            result.outcome === "taken" ? "take" : "release",
            store,
            check,
            admitTake,
          );
        return result;
      }),
      context !== undefined,
    );
  });

  return {
    check: checkScoped,
    take: takeScoped,
    release: (input, expectedAgent) =>
      finishOrRelease(input, (ref) => release({ ...input, ...ref }, expectedAgent)).pipe(
        Effect.tap(({ outcome }) =>
          outcome === "released" ? forgetTaskLead(enrolment, input) : Effect.void,
        ),
      ),
    finish: (ref) => finishOrRelease(ref, finish),
    withdraw: (ref) =>
      orderLeaseWrites(ref, withdraw(ref)).pipe(
        Effect.tap((answer) =>
          answer.outcome === "withdrawn" || onlyAssignmentRemains(answer)
            ? forgetTaskLead(enrolment, ref)
            : Effect.void,
        ),
      ),
    projectStatuses,
  } satisfies LeaseServiceShape;
});

export const layerWith = (options: Partial<LeaseServiceOptions>) =>
  Layer.effect(LeaseService, make(options));

export const layer = layerWith({}).pipe(
  Layer.provide(Layer.mergeAll(CommentEdits.layer, LeaseTracker.layer)),
);

const requireTasks = Effect.fn("LeaseService.requireTasks")(function* (origin: string) {
  if (!(yield* featureEnabled("tasksAndLeases", origin)))
    return yield* new TaskLeaseError({
      reason: "feature_unavailable",
      detail: "Tasks and leases are off in this workspace.",
    });
  if (!(yield* featureEnabled("providerIntegrations", origin)))
    return yield* new TaskLeaseError({
      reason: "feature_unavailable",
      detail: "Provider integrations are off in this workspace.",
    });
});

export const requireTakeover = Effect.fn("LeaseService.requireTakeover")(function* (
  origin: string,
) {
  yield* requireTasks(origin);
  if (!(yield* featureEnabled("leaseTakeover", origin)))
    return yield* new TaskLeaseError({
      reason: "feature_unavailable",
      detail: "Task takeovers are off in this workspace.",
    });
});

const requireProviderTasks = Effect.fn("LeaseService.requireProviderTasks")(function* (
  origin: string,
) {
  if (!(yield* featureEnabled("plugins", origin)))
    return yield* new TaskLeaseError({
      reason: "feature_unavailable",
      detail: "This task source is off in this workspace.",
    });
});

export const checkTask = Effect.fn("LeaseService.checkTask")(function* (input: TaskLeaseRef) {
  yield* requireTasks(input.relayOrigin);
  const owner = yield* ProviderLeases.externalTasks(input.relayOrigin);
  if (owner) yield* requireProviderTasks(input.relayOrigin);
  return owner
    ? yield* ProviderLeases.check(input, owner)
    : yield* (yield* LeaseService).check(input);
});

/** The task limit around a write to a plugin that owns claims. */
const takeOnce = Effect.fn("LeaseService.takeOnce")(function* (
  input: TaskLeaseTakeInput,
  threadId?: ThreadId,
  person = false,
  sandboxId?: string,
) {
  const owner = yield* ProviderLeases.externalTasks(input.relayOrigin);
  if (owner && sandboxId !== undefined)
    return yield* new TaskLeaseError({
      reason: "refused",
      detail: "Sandbox claims are unavailable for this task.",
    });
  if (owner) yield* requireProviderTasks(input.relayOrigin);
  if (owner) return yield* ProviderLeases.take(input, owner, threadId);
  const { handoff, ...answer } = yield* (yield* LeaseService).take(input, person, sandboxId);
  return handoff ? yield* routeTake(input, handoff, answer) : answer;
});

/** Takes the task, then carries out the person's choice. Anything that can be refused is refused first. */
export const takeTask = Effect.fn("LeaseService.takeTask")(
  function* (input: TaskLeaseTakeInput, threadId?: ThreadId, person = false, sandboxId?: string) {
    yield* requireTasks(input.relayOrigin);
    yield* planTake(input);
    const answer: TaskLeaseResult = yield* takeOnce(input, threadId, person, sandboxId).pipe(
      Effect.provideService(VerifiedInputAuthor, inputAuthor(person)),
    );
    const { choice } = input;
    if (!choice || answer.outcome !== "taken") return answer;
    const destination =
      answer.destination ??
      (choice.kind === "claim_only" ? { kind: "claimed" as const } : undefined);
    if (destination)
      yield* rememberChoice(input.relayOrigin, rememberedChoice(choice, destination));
    return destination ? { ...answer, destination } : answer;
  },
  Effect.map((result: TaskLeaseResult): TaskLeaseResult => result),
);

const releaseTaskImpl = Effect.fn("LeaseService.releaseTask")(function* (
  input: TaskLeaseReleaseInput,
  expectedAgent?: string,
  threadId?: ThreadId,
) {
  yield* requireTasks(input.relayOrigin);
  const owner = yield* ProviderLeases.externalTasks(input.relayOrigin);
  if (owner) yield* requireProviderTasks(input.relayOrigin);
  if (owner && expectedAgent)
    return yield* new TaskLeaseError({
      reason: "refused",
      detail: "Sandbox claims are unavailable for this task.",
    });
  if (!owner && input.delegatedRelease)
    return yield* new TaskLeaseError({
      reason: "refused",
      detail: "Releasing someone else's claim works only with a company task source.",
    });
  return owner
    ? yield* ProviderLeases.release(input, owner, threadId)
    : yield* (yield* LeaseService).release(input, expectedAgent);
});

const isTaskLeaseError = Schema.is(TaskLeaseError);
const leaseOwnershipError = (error: unknown) =>
  isTaskLeaseError(error)
    ? error
    : new TaskLeaseError({
        reason: "unavailable",
        detail: "Could not read the thread's task leases.",
      });

export const releaseTask = (...args: Parameters<typeof releaseTaskImpl>) =>
  trackThreadRelease(args[0], releaseTaskImpl(...args)).pipe(Effect.mapError(leaseOwnershipError));

const repairTask = Effect.fn("LeaseService.repairTask")(function* (
  input: TaskLeaseRef,
  action: "finish" | "withdraw",
) {
  yield* requireTasks(input.relayOrigin);
  const owner = yield* ProviderLeases.externalTasks(input.relayOrigin);
  if (owner) yield* requireProviderTasks(input.relayOrigin);
  return owner
    ? yield* ProviderLeases.noRepair(owner)
    : yield* (yield* LeaseService)[action](input);
});

const trackedRepair = (input: TaskLeaseRef, action: "finish" | "withdraw") =>
  trackThreadRelease(input, repairTask(input, action)).pipe(Effect.mapError(leaseOwnershipError));

export const withdrawTask = (input: TaskLeaseRef) => trackedRepair(input, "withdraw");

/** Handlers for the lease RPCs, spread into the WebSocket handler group. */
const memoryRpcError = (error: { message: string; code?: string }) =>
  new TaskLeaseError({
    reason:
      error.code === "feature_unavailable" || error.code === "company_locked"
        ? error.code
        : "unavailable",
    detail: error.message,
  });

/**
 * The dropped candidates a person may see or restore from this thread: the main orchestrator's queue covers
 * every project; a project orchestrator's covers only its own, never another project's.
 */
const reviewedQueue = Effect.fn("BanneretMemory.reviewedQueue")(function* (
  access: Effect.Success<ReturnType<typeof memoryAccess>>,
  threadId: ThreadId,
) {
  if (access.main) return undefined;
  const { thread } = yield* (yield* ThreadManagementService).getThreadRecords(threadId, []);
  return roleKey(false, thread.projectId);
});

/** Where a read came from: the workspace store and the thread's project, from server state. */
const placeOf = Effect.fn("BanneretMemory.placeOf")(function* (
  access: Effect.Success<ReturnType<typeof memoryAccess>>,
  threadId: ThreadId,
) {
  const { thread } = yield* (yield* ThreadManagementService).getThreadRecords(threadId, []);
  return `${access.storeId}:${thread.projectId}`;
});

const reviewAccess = Effect.fn("BanneretMemory.reviewAccess")(function* (threadId: ThreadId) {
  const access = yield* memoryAccess(threadId, yield* (yield* ServerEnvironment).getEnvironmentId);
  if (!access.orchestrator) return yield* unavailable();
  return access;
});

/**
 * Create, delete, Change and Restore are the main orchestrator's: a project orchestrator reads its notes
 * and its dropped list and changes nothing, whatever the session. (Person-only is checked beside this.)
 */
const mainAccess = Effect.fn("BanneretMemory.mainAccess")(function* (threadId: ThreadId) {
  const access = yield* reviewAccess(threadId);
  if (!access.main)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only the main orchestrator creates, deletes, changes or restores memory.",
    });
  return access;
});

const checkTakeover = Effect.fn("LeaseService.checkTakeover")(function* (origin: string) {
  const policy = (yield* WorkflowDocuments).get(origin)?.leaseTakeover;
  if (!policy || !(yield* featureEnabled("leaseTakeover", origin))) return false;
  const enrolment = yield* BanneretEnrolment.BanneretEnrolment;
  const relay = yield* enrolment.relay(origin);
  if (!relay) return false;
  const { me } = yield* relay.status;
  if (!me?.permissions.includes(LEASE_TAKEOVER_PERMISSION)) return false;
  return relay;
});

const takeoverPause = Effect.fn("LeaseService.takeoverPause")(function* () {
  const database = yield* Effect.serviceOption(SqlClient.SqlClient);
  return Option.isSome(database)
    ? yield* makePauseStore.pipe(Effect.provideService(SqlClient.SqlClient, database.value))
    : undefined;
});

/** The take call. `person` marks the take as the person's own; only a session that counts may say so. */
const takeRpc = Effect.fn("LeaseService.rpc.take")(function* (
  input: TaskLeaseTakeInput,
  person: boolean,
  verifiedOutsideBooking?: string,
) {
  if (input.outsideBookingId !== undefined) {
    if (
      !verifiedOutsideBooking ||
      input.takeover ||
      input.choice ||
      input.retryProjectStatus ||
      !(yield* outsideChatEnabled())
    )
      return yield* new TaskLeaseError({
        reason: "refused",
        detail: "This outside booking cannot claim the task.",
      });
    const relay = yield* (yield* BanneretEnrolment.BanneretEnrolment).relay(input.relayOrigin);
    const booking = yield* (
      relay?.sandbox({ kind: "read", id: verifiedOutsideBooking }).pipe(Effect.option) ??
      Effect.succeedNone
    );
    if (Option.getOrUndefined(booking)?.control !== "outside")
      return yield* new TaskLeaseError({
        reason: "refused",
        detail: "This outside booking cannot claim the task.",
      });
    return yield* takeTask(input, undefined, person, verifiedOutsideBooking).pipe(
      Effect.provideService(OutsideClaimAuthority, {
        relayOrigin: input.relayOrigin,
        bookingId: verifiedOutsideBooking,
      }),
    );
  }
  if (input.retryProjectStatus) return yield* takeTask(input, undefined, person);
  if (input.takeover) {
    yield* requireTakeover(input.relayOrigin);
    const owner = yield* ProviderLeases.externalTasks(input.relayOrigin);
    const relay = yield* checkTakeover(input.relayOrigin);
    const refused = new TaskLeaseError({
      reason: "refused",
      detail: "Task takeovers are unavailable here.",
    });
    const pause = relay && (yield* takeoverPause());
    if (!relay || !pause) return yield* refused;
    const service = yield* LeaseService;
    const work = owner
      ? ProviderLeases.takeover(input, owner).pipe(Effect.map((result): TaskLeaseResult => result))
      : service.take(input, person);
    return yield* pause.whenRunning(work, Effect.fail(refused), relay);
  }
  return yield* takeTask(input, undefined, person);
});

export const rpcHandlers = {
  [TASK_LEASE_WS_METHODS.sandboxHandoff]: Effect.fn("LeaseService.rpc.sandboxHandoff")(
    function* (input: { relayOrigin: string; taskId: string; requestId: string }) {
      yield* requireTasks(input.relayOrigin);
      if (!(yield* featureEnabled("sharedMachines", input.relayOrigin)))
        return yield* new TaskLeaseError({
          reason: "feature_unavailable",
          detail: "Shared machines are off in this workspace.",
        });
      if (!(yield* featureEnabled("orchestrators", input.relayOrigin)))
        return yield* new TaskLeaseError({
          reason: "feature_unavailable",
          detail: "Orchestrators are off in this workspace.",
        });
      const feed = yield* BanneretRelayFeed;
      const view = yield* (yield* BanneretEnrolment.BanneretEnrolment).status(input.relayOrigin);
      const tools = offeredTools(
        (yield* feed.mcpTools(input.relayOrigin)) ?? [],
        view.me?.permissions ?? [],
      );
      if (
        view.state !== "configured" ||
        !view.me ||
        !BANNERET_POOL_TOOLS.every((name) => tools.has(name)) ||
        !tools.has("banneret_lease_take")
      )
        return yield* new TaskLeaseError({
          reason: "unavailable",
          detail: `Sandbox tools are unavailable. Relay account: ${view.me?.login ?? "Not available"}.`,
        });
      if ((yield* WorkflowDocuments).get(input.relayOrigin)?.pool) {
        const pool = yield* BanneretEnrolment.poolResources(input).pipe(
          Effect.mapError(
            (error) => new TaskLeaseError({ reason: "unavailable", detail: error.message }),
          ),
        );
        if (
          !pool.sandboxes?.images.length ||
          !pool.hosts.some(
            (host) =>
              host.reporting &&
              Object.values(host.policy?.limits.sandbox_slots ?? {}).some((count) => count > 0),
          )
        )
          return yield* new TaskLeaseError({
            reason: "unavailable",
            detail: "This company requires a sandbox, but no reporting host offers one.",
          });
      }
      const card = (yield* feed.task(input.relayOrigin, input.taskId)).value;
      if (!card)
        return yield* new TaskLeaseError({
          reason: "unavailable",
          detail: "The task is unavailable.",
        });
      return yield* Orchestrator.sendTask(
        { ...card.task.ref, relayOrigin: input.relayOrigin, handoffTaskId: input.taskId },
        {
          url: card.task.ref.url,
          title: card.task.title,
          note: card.lastRelease?.note ?? null,
          claim: input.requestId,
        },
        true,
      ).pipe(
        Effect.mapError((error) =>
          Orchestrator.isNoModel(error) || Orchestrator.isNoOrchestrator(error)
            ? error
            : new TaskLeaseError({ reason: "failed", detail: error.message }),
        ),
      );
    },
  ),
  ...memorySettingsHandlers,
  ...memoryModeHandlers,
  ...providerFileHandlers,
  ...chatFollowsHandlers,
  // Workflow registration imports orchestration, which also reaches the lease service.
  // Read these handlers at call time so module initialization order cannot omit them.
  "memory.workflow": (input: Parameters<(typeof workflowHandlers)["memory.workflow"]>[0]) =>
    workflowHandlers["memory.workflow"](input),
  "memory.workflowNeeds": (
    input: Parameters<(typeof workflowHandlers)["memory.workflowNeeds"]>[0],
  ) => workflowHandlers["memory.workflowNeeds"](input),
  "memory.repoSetting": Effect.fn("BanneretMemory.repoSetting")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    const access = yield* reviewAccess(threadId);
    return { ...(yield* access.open((s) => s.repo.setting())), enterprise: access.enterprise };
  }, Effect.mapError(memoryRpcError)),
  "memory.setRepo": Effect.fn("BanneretMemory.setRepo")(function* ({
    threadId,
    url,
    projects,
    privateConfirmed,
  }: {
    threadId: ThreadId;
    url: string;
    projects: boolean;
    privateConfirmed?: boolean | undefined;
  }) {
    const access = yield* reviewAccess(threadId);
    yield* access.open((s) => s.repo.setting());
    return yield* Effect.promise(async () => {
      try {
        await access.repo.configure(url, projects, privateConfirmed);
        return url ? "Git copy enabled." : "Git copy disabled.";
      } catch (e) {
        return e instanceof Error ? e.message : "Could not configure Git copy.";
      }
    });
  }, Effect.mapError(memoryRpcError)),
  "memory.gitCopyKey": Effect.fn("BanneretMemory.gitCopyKey")(function* (
    input: import("@t3tools/contracts").MemoryGitKeyInput,
  ) {
    const access = yield* reviewAccess(input.threadId);
    yield* access.open((s) => s.repo.setting());
    return yield* Effect.promise(() => access.repo.key(input));
  }, Effect.mapError(memoryRpcError)),
  "memory.sync": Effect.fn("BanneretMemory.sync")(function* ({ threadId }: { threadId: ThreadId }) {
    const access = yield* reviewAccess(threadId);
    yield* access.open((s) => s.repo.setting());
    return yield* Effect.promise(access.repo.sync);
  }, Effect.mapError(memoryRpcError)),
  "memory.relayCopy": Effect.fn("BanneretMemory.relayCopy")(function* (
    input: import("@t3tools/contracts").MemoryRelayCopyInput,
  ) {
    const access = yield* reviewAccess(input.threadId);
    yield* access.open((s) => s.copy.setting());
    const copy = access.relayCopy;
    return yield* Effect.promise(() => {
      switch (input.action) {
        case "read":
          return copy.view();
        case "sync":
          return copy.sync().then(() => copy.view());
        case "setup":
        case "pause":
        case "resume":
        case "remove":
          return copy[input.action]();
        case "confirm":
        case "cancel":
        case "restore":
          return copy[input.action](input.pendingId);
        case "unlock":
          return copy.unlock(input.phrase);
      }
    });
  }, Effect.mapError(memoryRpcError)),
  "memory.preferences": Effect.fn("BanneretMemory.preferences")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    return yield* (yield* reviewAccess(threadId)).open((s) => ({
      folders: s.folders(),
      nudges: s.nudges(threadId),
      watcher: {
        enabled: s.reminders(threadId).enabled(),
        muted: s.reminders(threadId).muted(),
      },
    }));
  }, Effect.mapError(memoryRpcError)),
  "memory.configure": Effect.fn("BanneretMemory.configure")(function* ({
    threadId,
    folders,
    watcher,
    nudges,
  }: {
    threadId: ThreadId;
    watcher?: import("@t3tools/contracts").MemoryPreferencesInput["watcher"];
    folders: readonly string[];
    nudges: boolean;
  }) {
    const path = yield* Path.Path;
    if (folders.some((f) => !path.isAbsolute(f)))
      return yield* new TaskLeaseError({
        reason: "failed",
        detail: "Choose absolute knowledge folder paths.",
      });
    yield* (yield* reviewAccess(threadId)).open((s) => {
      s.configure(threadId, folders, nudges);
      if (watcher) {
        const r = s.reminders(threadId);
        r.configure(watcher.enabled);
        for (const k of r.muted()) if (!watcher.muted.includes(k)) r.mute(k, false);
        for (const k of watcher.muted) r.mute(k, true);
      }
    });
    knowledgeConfigured();
  }, Effect.mapError(memoryRpcError)),
  "memory.targets": Effect.fn("BanneretMemory.targets")(
    function* () {
      if (!(yield* memoryEnabled)) return [];
      const roles = yield* readDesignations;
      const { workspaces } = yield* Workspaces.list();
      const targets = new Set<ThreadId>();
      const personal = roles[PERSONAL_KEY];
      if (
        personal &&
        (yield* featureEnabled("orchestrators")) &&
        (yield* featureEnabled("memory"))
      ) {
        if (personal.main) targets.add(personal.main);
        for (const threadId of Object.values(personal.projects)) targets.add(threadId);
      }
      for (const workspace of workspaces) {
        const role = roles[workspace.id];
        if (!role || workspace.deleted || workspace.kind !== "enterprise" || !workspace.relay)
          continue;
        if (
          !(yield* featureEnabled("orchestrators", workspace.relay.origin)) ||
          !(yield* featureEnabled("memory", workspace.relay.origin))
        )
          continue;
        if (role.main) targets.add(role.main);
        for (const threadId of Object.values(role.projects)) targets.add(threadId);
      }
      return [...targets];
    },
    Effect.mapError(
      // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
      () => new TaskLeaseError({ reason: "unavailable", detail: "Could not load orchestrators." }),
    ),
  ),
  "memory.confirmProposals": Effect.fn("BanneretMemory.confirmProposals")(function* (
    input: MemoryConfirmProposalsInput,
  ) {
    const { threadId } = input;
    const access = yield* memoryAccess(
      threadId,
      yield* (yield* ServerEnvironment).getEnvironmentId,
    );
    // Personal proposals wait in the Personal store, so their confirmation runs there. A group
    // never mixes the two stores, and an undo goes to the store that holds the confirmation.
    // Only Project proposals can be confirmed in a batch. Single proposals may share a key
    // with a proposal in the other store, so use the version the person reviewed.
    let personal = false;
    if (access.orchestrator) {
      if ("confirmationId" in input) {
        personal = yield* access.openPersonal(
          (store) => store.hasUndo(threadId, input.confirmationId),
          undefined,
          false,
        );
      } else if (input.notes.length === 1) {
        const { key, version } = input.notes[0]!;
        const holder = yield* holderOf(access, key, version);
        if (!holder) return yield* unavailable();
        personal = holder === "personal";
      }
    }
    const confirm = (store: NoteStore) => {
      if ("confirmationId" in input) {
        store.undoProposals(threadId, input.confirmationId);
        return null;
      }
      return store.confirmProposals(threadId, access.orchestrator, access.main, input.notes);
    };
    return yield* personal ? access.openPersonal(confirm, undefined, false) : access.open(confirm);
  }, Effect.mapError(memoryRpcError)),
  "memory.importFile": Effect.fn("BanneretMemory.importFile")(function* ({
    threadId,
    name,
    content,
    batch,
  }: {
    threadId: ThreadId;
    name: string;
    content: string;
    batch: string;
  }) {
    const access = yield* reviewAccess(threadId);
    // Each store takes only its own layers, so a note marked personal goes to the Personal store and
    // never into the workspace's.
    const shared = yield* access.open((s) => s.importFile(name, content, batch));
    const own = yield* access.openPersonal(
      (s) => s.importFile(name, content, batch, undefined, (scope) => scope === "personal"),
      undefined,
      false,
    );
    return {
      proposed: shared.proposed + own.proposed,
      skipped: shared.skipped + own.skipped,
      reason: shared.reason || own.reason,
    };
  }, Effect.mapError(memoryRpcError)),
  "memory.exportFiles": Effect.fn("BanneretMemory.exportFiles")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    // Banneret Hub: an export of every note, so a company machine's lock refuses it.
    if (!(yield* exportAllowed))
      return yield* Effect.fail({ code: "company_locked", message: EXPORT_LOCKED_MESSAGE });
    const access = yield* reviewAccess(threadId);
    return yield* access.open((s) => s.exportFiles());
  }, Effect.mapError(memoryRpcError)),
  "memory.skills": Effect.fn("BanneretMemory.skills")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    const { skills, access } = yield* skillCatalog(
      threadId,
      yield* (yield* ServerEnvironment).getEnvironmentId,
      { person: true },
    );
    if (!access.orchestrator) return yield* unavailable();
    return Array.from(skills.values(), describeSkill);
  }, Effect.mapError(memoryRpcError)),
  "memory.list": Effect.fn("BanneretMemory.list")(function* ({
    threadId,
    pendingOnly,
    forTimeline,
  }: {
    threadId: ThreadId;
    pendingOnly: boolean;
    forTimeline?: boolean | undefined;
  }) {
    const access = yield* memoryAccess(
      threadId,
      yield* (yield* ServerEnvironment).getEnvironmentId,
    );
    const timelineThread = forTimeline ? threadId : undefined;
    if (access.orchestrator) {
      yield* recoverForwards(access);
      yield* recoverMoves(access);
    }
    const own = access.orchestrator
      ? yield* access.openPersonal(
          (s) => s.list(pendingOnly, access.main, timelineThread),
          undefined,
          false,
        )
      : [];
    const shared = yield* access.open((s) => {
      if (access.orchestrator) return s.list(pendingOnly, access.main, timelineThread);
      // A chat shows no proposal cards: what it proposed went to its orchestrator. It lists only notes
      // already confirmed from its own turns, for its timeline.
      const local = s.correctionKeys(threadId, false);
      return s
        .list(pendingOnly)
        .filter(
          (note) =>
            local.has(note.key) &&
            note.origin?.threadId === threadId &&
            note.origin.turn &&
            !["disputed", "proposed"].includes(note.trust),
        );
    });
    const place = yield* placeOf(access, threadId);
    const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
    const projectBound = yield* access.open(
      (s) =>
        new Set(
          shared
            .filter((note) => note.funnel && s.pointsAtProject(note.key))
            .map((note) => note.key),
        ),
    );
    return yield* Effect.forEach([...shared, ...own], (note) =>
      Effect.gen(function* () {
        // Change offers the layers the sending chat ticked, which the server also checks on a change.
        const changeTo =
          access.main && access.orchestrator && note.trust === "proposed" && note.funnel
            ? yield* changeTargets(
                { ...note, pointsAtProject: projectBound.has(note.key) },
                environment,
              ).pipe(Effect.orElseSucceed(() => []))
            : undefined;
        return {
          ...note,
          place,
          ...(note.funnel ? { funnel: { ...note.funnel, ...(changeTo ? { changeTo } : {}) } } : {}),
        };
      }),
    );
  }, Effect.mapError(memoryRpcError)),
  "memory.dropped": Effect.fn("BanneretMemory.dropped")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    const access = yield* reviewAccess(threadId);
    const queue = yield* reviewedQueue(access, threadId);
    const place = yield* placeOf(access, threadId);
    return yield* access.open((s) =>
      s.droppedCandidates(queue).map((c) => ({
        place,
        key: c.key,
        text: c.text,
        kind: c.kind,
        scope: c.scope,
        why: c.why ?? "",
        reason: c.dropReason,
        seen: c.seen,
        chain: [...c.chain],
        droppedAt: c.droppedAt,
        expiresAt: c.expiresAt,
      })),
    );
  }, Effect.mapError(memoryRpcError)),
  /** What this orchestrator still holds: its own queue only, so a project orchestrator sees its project's. */
  "memory.held": Effect.fn("BanneretMemory.held")(function* ({ threadId }: { threadId: ThreadId }) {
    const access = yield* reviewAccess(threadId);
    const { thread } = yield* (yield* ThreadManagementService).getThreadRecords(threadId, []);
    const holder = roleKey(access.main, thread.projectId);
    const place = yield* placeOf(access, threadId);
    return yield* access.open((s) =>
      s.heldCandidates(holder).map((c) => ({
        place,
        key: c.key,
        text: c.text,
        kind: c.kind,
        scope: c.scope,
        why: c.why ?? "",
        reason: c.reason,
        seen: c.seen,
        chain: [...c.chain],
      })),
    );
  }, Effect.mapError(memoryRpcError)),
  /** The chat's own summary, for the Memory page's read-only "This chat" group. */
  "memory.chatSummary": Effect.fn("BanneretMemory.chatSummary")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    // A chat that no longer has memory on (This chat unticked, guest-shared, archived, deleted) shows
    // nothing, even if a summary is still on disk from before.
    const access = yield* reviewAccess(threadId).pipe(Effect.orElseSucceed(() => undefined));
    if (!access) return null;
    const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
    if (!(yield* agentMemoryBoxes(threadId, environment)).boxes.includes("chat")) return null;
    const place = yield* placeOf(access, threadId);
    const row = chatMemory(yield* chatMemoryDir).read(threadId);
    return row?.text ? { place, text: row.text } : null;
  }, Effect.mapError(memoryRpcError)),
  /**
   * Change: moves a queued proposal to a layer its sending chat ticked, refusing anything else. With a
   * `kind`, moves notes about the person out of a company workspace, or back.
   */
  "memory.retarget": Effect.fn("BanneretMemory.retarget")(function* (input: MemoryRetargetInput) {
    const { threadId } = input;
    const access = yield* mainAccess(threadId);
    yield* recoverMoves(access);
    const environment = yield* (yield* ServerEnvironment).getEnvironmentId;
    if ("kind" in input) {
      const company =
        access.enterprise &&
        // Undo stays open after Personal is unticked; nothing more leaves.
        (input.kind === "undo" ||
          (yield* threadMemoryBoxes(threadId, environment)).boxes.includes("personal"));
      if (!company)
        return yield* new TaskLeaseError({
          reason: "unavailable",
          detail: "Moving notes to Personal is not available here.",
        });
      if (input.kind === "toPersonal")
        return { failed: yield* moveToPersonal(access, input.notes) };
      if (input.kind === "undo") return { failed: yield* moveBack(access, input.keys) };
      yield* access.open((s) => s.promote.keep());
      return { failed: [] };
    }
    const { key, version, scope } = input;
    const holder = yield* holderOf(access, key, version);
    if (!holder) return yield* unavailable();
    const note =
      holder === "personal"
        ? yield* access.openPersonal((s) => s.queuedNote(key), undefined, false)
        : yield* access.open((s) => s.queuedNote(key));
    if (!note?.funnel) return yield* unavailable();
    const allowed = yield* changeTargets(note, environment);
    if (!allowed.includes(scope))
      return yield* new TaskLeaseError({
        reason: "unavailable",
        detail:
          "That layer is not one the chat that sent it ticked, or your company does not allow it.",
      });
    yield* retarget(access, { key, version, scope });
    return { failed: [] };
  }, Effect.mapError(memoryRpcError)),
  /** + New note: a confirmed note the person wrote, whole or not at all. */
  "memory.addNote": Effect.fn("BanneretMemory.addNote")(function* ({
    threadId,
    scope,
    text,
    kind,
    pathGlobs,
  }: {
    threadId: ThreadId;
    scope: "project" | "workspace" | "personal";
    text: string;
    kind: "rule" | "fact" | "preference";
    pathGlobs?: readonly string[] | undefined;
  }) {
    const access = yield* mainAccess(threadId);
    // A rule or a preference is a standing instruction; a fact is context and never one.
    const note = {
      key: newNoteKey("note"),
      scope,
      text: text.trim(),
      kind: storedNoteKind[kind],
      pathGlobs,
    } as const;
    // The company cannot stop the person writing a Personal note: it lives in their own store.
    const key =
      scope === "personal"
        ? yield* access.openPersonal((s) => s.addNote(note), undefined, false)
        : yield* access.open((s) => s.addNote(note));
    return { key };
  }, Effect.mapError(memoryRpcError)),
  /** Delete with Undo, step one: the note is kept for five seconds, gone from every read. */
  "memory.deleteNote": Effect.fn("BanneretMemory.deleteNote")(function* ({
    threadId,
    key,
    version,
  }: {
    threadId: ThreadId;
    key: string;
    version: string;
  }) {
    const access = yield* mainAccess(threadId);
    const holder = yield* holderOf(access, key, version);
    if (!holder) return yield* unavailable();
    const undoId = newNoteKey("undo");
    return yield* holder === "personal"
      ? access.openPersonal((s) => s.trashNote(key, version, undoId), undefined, false)
      : access.open((s) => s.trashNote(key, version, undoId));
  }, Effect.mapError(memoryRpcError)),
  /** Step two, the other way: the note comes back as it was, if the five seconds are not over. */
  "memory.undoDelete": Effect.fn("BanneretMemory.undoDelete")(function* ({
    threadId,
    undoId,
  }: {
    threadId: ThreadId;
    undoId: string;
  }) {
    const access = yield* mainAccess(threadId);
    if (yield* access.open((s) => s.hasTrash(undoId)))
      return yield* access.open((s) => s.undoTrash(undoId));
    return yield* access.openPersonal((s) => s.undoTrash(undoId), undefined, false);
  }, Effect.mapError(memoryRpcError)),
  /** The person puts a dropped candidate back into the queue, as a pending proposal to review. */
  "memory.restoreDropped": Effect.fn("BanneretMemory.restoreDropped")(function* ({
    threadId,
    key,
  }: {
    threadId: ThreadId;
    key: string;
  }) {
    const access = yield* mainAccess(threadId);
    const queue = yield* reviewedQueue(access, threadId);
    yield* recoverForwards(access);
    const candidate = yield* access.open((s) => s.droppedCandidate(key, queue));
    // One step, refused if the candidate changed or was removed since the person saw it.
    yield* forwardCandidate(access, {
      candidate,
      from: "dropped",
      chain: candidate.chain,
      reason: "Restored by you.",
      scope: candidate.scope,
    });
  }, Effect.mapError(memoryRpcError)),
  "memory.review": Effect.fn("BanneretMemory.review")(function* ({
    threadId,
    key,
    version,
    action,
  }: typeof memoryReviewInput.Type) {
    const access = yield* memoryAccess(
      threadId,
      yield* (yield* ServerEnvironment).getEnvironmentId,
    );
    const review = (s: NoteStore) =>
      s.reviewInChat(key, version, action, threadId, access.orchestrator, access.main);
    // Conflict cards belong to the thread's workspace, even when the other side is Personal.
    if ("id" in action || !access.orchestrator) return yield* access.open(review);
    const holder = yield* holderOf(access, key, version);
    if (!holder) return yield* unavailable();
    return yield* holder === "personal"
      ? access.openPersonal(review, undefined, false)
      : access.open(review);
  }, Effect.mapError(memoryRpcError)),
  ...levelHandlers,
  ...pluginHandlers,
  "plugins.view": Effect.fn("WorkspacePlugins.open")(function* ({
    relayOrigin,
    id,
    url,
  }: {
    relayOrigin: string;
    id: string;
    url: string;
  }) {
    const feed = yield* BanneretRelayFeed;
    const state = Option.getOrUndefined(yield* Stream.runHead(feed.events(relayOrigin)));
    if (
      !state?.joined ||
      !state.live ||
      state.pluginsStale ||
      !(yield* featureEnabled("plugins", relayOrigin)) ||
      !state.workspacePlugins?.some((plugin) => plugin.id === id && plugin.view?.url === url)
    )
      return yield* new TaskLeaseError({
        reason: "unavailable",
        detail: "Refresh this workspace before opening the link.",
      });
    return url;
  }),
  "memory.switchNotice": switchNotice,
  "memory.switchDraft": switchDraft,
  ...signInHandlers,
  "memory.summary": Effect.fn("BanneretMemory.summary")(function* ({
    threadId,
  }: {
    threadId: ThreadId;
  }) {
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    const access = yield* memoryAccess(threadId, environmentId);
    const serves = yield* hubServes(threadId, environmentId, "memory");
    const records = serves
      ? yield* (yield* ThreadManagementService).getThreadRecords(threadId, ["providerThreads"])
      : undefined;
    const driver = records?.providerThreads.find(
      (provider) => provider.providerInstanceId === records.thread.providerInstanceId,
    )?.driver;
    // Only notes this thread's boxes deliver can be left out of its index.
    const scoped = serves ? yield* agentAccess(threadId, environmentId) : undefined;
    const omitted =
      scoped && readsNotes(scoped.boxes)
        ? (yield* layeredIndex(scoped, { thread: threadId, driver }, "preview")).omitted
        : 0;
    const own = access.orchestrator
      ? yield* access.openPersonal((store) => store.counts(access.main), "watcher", false)
      : undefined;
    const queue = access.orchestrator ? yield* reviewedQueue(access, threadId) : undefined;
    const place = yield* placeOf(access, threadId);
    // A card for a key held in two boxes shows only while both boxes are still ticked. Its Personal
    // side is a local reference, so its text is read from the Personal store here and not before.
    const ticked = (yield* threadMemoryBoxes(threadId, environmentId)).boxes;
    const layerConflicts = yield* Effect.gen(function* () {
      const cards = (yield* access.open((store) => store.layerConflicts(threadId))).filter((c) =>
        [c.a, c.b].every((side) => ticked.includes(side.layer)),
      );
      return yield* Effect.forEach(cards, (card) =>
        card.b.layer === "personal"
          ? access
              .openPersonal((s) => s.conflictSide(card.b.key), "watcher", false)
              .pipe(Effect.map((side) => ({ ...card, b: side })))
          : Effect.succeed(card),
      );
    }).pipe(Effect.orElseSucceed(() => []));
    // Offered only where the person ticked Personal and the company allows it.
    const mayMove = access.enterprise && access.main && ticked.includes("personal");
    return yield* access.open((store) => {
      const clashes = layerConflicts.length ? { layerConflicts } : {};
      if (access.orchestrator) {
        const watcher = store.reminders(threadId);
        const counts = store.counts(access.main);
        return {
          total: counts.total + (own?.total ?? 0),
          proposed: counts.proposed + (own?.proposed ?? 0),
          disputed: counts.disputed + (own?.disputed ?? 0),
          ...(serves ? { omitted } : {}),
          ...clashes,
          dropped: store.droppedCandidates(queue).length,
          place,
          main: access.main,
          ...(mayMove
            ? {
                promote: {
                  offer: !store.promote.answered(),
                  notes: store.promote.candidates(),
                },
              }
            : {}),
          ...(watcher.enabled()
            ? {
                reminders: {
                  ...watcher.status(),
                  latest: watcher.latest(),
                  contradictions: store.openConflicts(threadId),
                },
              }
            : {}),
        };
      }
      // A chat shows no proposal cards, only that it sent some to its orchestrator.
      const sent = store.sentFrom(threadId);
      return sent || omitted || layerConflicts.length || store.correctionKeys(threadId, false).size
        ? { cardsOnly: true, total: 0, proposed: 0, disputed: 0, omitted, sent, place, ...clashes }
        : null;
    });
  }, Effect.mapError(memoryRpcError)),
  [TASK_LEASE_WS_METHODS.orchestrator]: (input: OrchestratorSelection) =>
    Orchestrator.selection(input, "agent"),
  [TASK_LEASE_WS_METHODS.orchestratorChanges]: (input: {
    readonly relayOrigin?: string | undefined;
  }) => Orchestrator.subscribeDesignations(input.relayOrigin),
  [TASK_LEASE_WS_METHODS.takeChoice]: (input: { readonly relayOrigin: string }) =>
    takeChoiceOf(input.relayOrigin).pipe(Effect.map((last) => ({ person: true, last }))),
  [TASK_LEASE_WS_METHODS.check]: Effect.fn("LeaseService.rpc.check")(function* (
    input: TaskLeaseRef,
  ) {
    const status = yield* checkTask(input);
    if (!status.actions.takeover) return status;
    const relay = yield* checkTakeover(input.relayOrigin);
    const pause = relay && (yield* takeoverPause());
    const allowed = relay && pause && (yield* pause.admissionState(relay)).kind === "running";
    return allowed ? status : { ...status, actions: { ...status.actions, takeover: false } };
  }),
  [TASK_LEASE_WS_METHODS.take]: (input: TaskLeaseTakeInput) => takeRpc(input, true),
  [TASK_LEASE_WS_METHODS.release]: (input: TaskLeaseReleaseInput) => releaseTask(input),
  [TASK_LEASE_WS_METHODS.projectProblems]: (input: { readonly relayOrigin: string }) =>
    projectStatusProblems(input.relayOrigin),
  [TASK_LEASE_WS_METHODS.finish]: (input: TaskLeaseRef) => trackedRepair(input, "finish"),
  [TASK_LEASE_WS_METHODS.withdraw]: (input: TaskLeaseRef) => withdrawTask(input),
};

/**
 * Only a person manages plugins and memory. An agent's session, which the CLI
 * and MCP clients carry as a bot, is refused whatever scopes it holds.
 */
const personOnly = (person: Effect.Effect<boolean>) => {
  const pluginAccess = "Only a person at a confirmed device can manage or open plugins.";
  const guard =
    <I, A, E, R>(
      handler: (input: I) => Effect.Effect<A, E, R>,
      detail = "Only a person can confirm or change memory, from their own device.",
    ) =>
    (input: I) =>
      Effect.flatMap(person, (ok): Effect.Effect<A, E | TaskLeaseError, R> =>
        ok
          ? handler(input)
          : Effect.fail(
              new TaskLeaseError({
                reason: "unavailable",
                detail,
              }),
            ),
      );
  return {
    "plugins.view": guard(rpcHandlers["plugins.view"], pluginAccess),
    "plugins.preview": guard(rpcHandlers["plugins.preview"], pluginAccess),
    "plugins.signIn": guard(rpcHandlers["plugins.signIn"], pluginAccess),
    "plugins.add": guard(rpcHandlers["plugins.add"], pluginAccess),
    "plugins.remove": guard(rpcHandlers["plugins.remove"], pluginAccess),
    "memory.review": guard(rpcHandlers["memory.review"]),
    "memory.confirmProposals": guard(rpcHandlers["memory.confirmProposals"]),
    "memory.setSetting": guard(rpcHandlers["memory.setSetting"]),
    "memory.restoreDropped": guard(rpcHandlers["memory.restoreDropped"]),
    // Dropped candidates carry the wording and origin of other chats, so only a person sees them.
    "memory.dropped": guard(rpcHandlers["memory.dropped"]),
    // Held candidates and the chat summary carry other chats' wording, so only a person sees them.
    "memory.held": guard(rpcHandlers["memory.held"]),
    "memory.chatSummary": guard(rpcHandlers["memory.chatSummary"]),
    // Reads this chat and spends the account the person picks on it.
    "memory.switchDraft": guard(
      rpcHandlers["memory.switchDraft"],
      "Only a person can ask for a switch draft, from their own device.",
    ),
    "memory.retarget": guard(rpcHandlers["memory.retarget"]),
    "memory.addNote": guard(rpcHandlers["memory.addNote"]),
    "memory.deleteNote": guard(rpcHandlers["memory.deleteNote"]),
    "memory.undoDelete": guard(rpcHandlers["memory.undoDelete"]),
    // Lists files on this machine and the person's own rules.
    "memory.chatFollows": guard(rpcHandlers["memory.chatFollows"]),
    // Reads files on this machine and takes words from them into memory.
    "memory.providerFiles": guard(rpcHandlers["memory.providerFiles"]),
    // Only a verified person sees the controls that confirm or change notes, so the client reads it here.
    "memory.summary": (input: Parameters<(typeof rpcHandlers)["memory.summary"]>[0]) =>
      Effect.zipWith(rpcHandlers["memory.summary"](input), person, (summary, ok) =>
        summary ? { ...summary, person: ok } : summary,
      ),
  };
};

export const sessionHandlers = (
  session: EnvironmentAuth.AuthenticatedSession,
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  /** Whether this session is the person's, as the server judges it (`isVerifiedPersonSession`). */
  person: Effect.Effect<boolean>,
) => {
  return {
    ...rpcHandlers,
    [TASK_LEASE_WS_METHODS.sandboxHandoff]: (
      input: Parameters<(typeof rpcHandlers)[typeof TASK_LEASE_WS_METHODS.sandboxHandoff]>[0],
    ) =>
      Effect.flatMap(person, (verified) =>
        rpcHandlers[TASK_LEASE_WS_METHODS.sandboxHandoff](input).pipe(
          Effect.provideService(VerifiedInputAuthor, inputAuthor(verified)),
        ),
      ),

    [TASK_LEASE_WS_METHODS.orchestrator]: (input: OrchestratorSelection) =>
      Orchestrator.selection(input, person, session).pipe(
        Effect.provideService(WorkspacePolicyContext, { sessionId: session.sessionId }),
      ),
    // Where a task goes is the person's call, and a take is marked the person's only when this session is.
    [TASK_LEASE_WS_METHODS.take]: Effect.fn("LeaseService.session.take")(function* (
      input: TaskLeaseTakeInput,
    ) {
      const is = yield* person;
      if (input.choice !== undefined && !is)
        return yield* new TaskLeaseError({
          reason: "refused",
          detail: "Only the person at the app can choose where a task goes.",
        });
      return yield* takeRpc(input, is, is ? input.outsideBookingId : undefined);
    }),
    // Only the person has a choice to remember: another kind of session is told so and shown no choices.
    [TASK_LEASE_WS_METHODS.takeChoice]: Effect.fn("LeaseService.session.takeChoice")(
      function* (input: { readonly relayOrigin: string }) {
        if (!(yield* person)) return { person: false, last: null };
        return yield* rpcHandlers[TASK_LEASE_WS_METHODS.takeChoice](input);
      },
    ),
    ...personOnly(person),
    "memory.workflow": Effect.fn(function* (
      input: Parameters<(typeof workflowHandlers)["memory.workflow"]>[0],
    ) {
      if (input.action === "run" || input.action === "enable") {
        const sessions = yield* auth.listClientSessions(session.sessionId).pipe(
          Effect.mapError(
            () =>
              // oxlint-disable-next-line t3code/require-error-cause -- Keep the underlying failure out of the public error sent to the client.
              new TaskLeaseError({
                reason: "unavailable",
                detail: "Could not verify chat permission.",
              }),
          ),
        );
        if (
          !sessions.find((row) => row.current)?.permissions?.includes(AuthOrchestrationOperateScope)
        )
          return yield* new TaskLeaseError({
            reason: "unavailable",
            detail: "Running a workflow review requires permission to start chat turns.",
          });
      }
      return yield* rpcHandlers["memory.workflow"](input);
    }),
    // The person who decided, by what the server verified, not by the label a device gave itself.
    ...approvalHandlers(Effect.succeed("Owner"), person),
  };
};
