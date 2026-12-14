// Take and release a task on its work tracker (docs/banneret/relay-v1/README.md, "Lease protocol"). The server
// writes the claim and release comments, the assignee and the `claimed` label on the person's own tracker login;
// clients and agent tools only call these methods. Nothing is stored: every answer is read back from the tracker.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope, EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId, ProjectId, ThreadId } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { IssueRef } from "./issue.ts";
import { RELEASE_TOKEN } from "./leaseProtocol.ts";

export const TASK_LEASE_WS_METHODS = {
  sandboxHandoff: "leases.sandboxHandoff",
  orchestrator: "leases.orchestrator",
  orchestratorChanges: "leases.orchestratorChanges",
  check: "leases.check",
  projectProblems: "server.banneretProjectStatusProblems",
  takeChoice: "server.banneretTakeChoice",
  take: "leases.take",
  release: "leases.release",
  finish: "leases.finish",
  withdraw: "leases.withdraw",
} as const;

/**
 * Why take and release cannot run here. `unsupported`: the tracker cannot comment, label and assign.
 * `read-only`: the issue is outside the project's own scopes. `signed-out`: no tracker login.
 * `no-permission`: the login lacks triage access. `wrong-account`: the tracker login is not the person the
 * relay knows.
 */
export const TaskLeaseAvailability = Schema.Literals([
  "available",
  "unsupported",
  "read-only",
  "signed-out",
  "no-permission",
  "wrong-account",
]);
export type TaskLeaseAvailability = typeof TaskLeaseAvailability.Type;

/** The folded lease: `active`, `conflict` or `incomplete`. Logins as the tracker writes them. */
export const TaskLease = Schema.Struct({
  holder: Schema.String,
  state: Schema.String,
  since: Schema.NullOr(Schema.String),
  claimants: Schema.Array(Schema.String),
});
export type TaskLease = typeof TaskLease.Type;

export const TaskLeaseLastRelease = Schema.Struct({
  by: Schema.String,
  at: Schema.String,
  reason: Schema.String,
  freeToContinue: Schema.Boolean,
  reasonText: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
});
export type TaskLeaseLastRelease = typeof TaskLeaseLastRelease.Type;

export const TaskLeaseTakeoverNotice = Schema.Struct({
  by: Schema.String,
  deadline: Schema.String,
});
const ProjectLeaseSelection = Schema.Struct({
  boardId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
  itemId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_/+=-]{1,128}$/)),
  draftRepository: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});
export type ProjectLeaseSelection = typeof ProjectLeaseSelection.Type;

const ProjectStatusChange = Schema.Struct({
  action: Schema.Literals(["take", "release"]),
  at: Schema.String,
  generation: Schema.optional(Schema.String),
  optionId: Schema.NonEmptyString,
});

export const PendingProjectStatus = Schema.Struct({
  taskId: Schema.String,
  projectBoard: ProjectLeaseSelection,
  change: ProjectStatusChange,
  message: Schema.String,
});
export type PendingProjectStatus = typeof PendingProjectStatus.Type;

/** A task source's optional tool for releasing a claim someone else holds. */
export const DELEGATED_RELEASE_TOOL = "tasks_release_delegated";
/** One claim and its holder, as the task source names them. A newer claim has a new identity. */
export const TaskLeaseDelegatedRelease = Schema.Struct({
  claim: Schema.NonEmptyString,
  holderId: Schema.NonEmptyString,
});
export type TaskLeaseDelegatedRelease = typeof TaskLeaseDelegatedRelease.Type;

export const TaskLeaseStatus = Schema.Struct({
  availability: TaskLeaseAvailability,
  /** One plain sentence when take and release are unavailable. */
  detail: Schema.optional(Schema.String),
  /** The tracker login writes are made as. */
  viewer: Schema.NullOr(Schema.String),
  lease: Schema.NullOr(TaskLease),
  lastRelease: Schema.NullOr(TaskLeaseLastRelease),
  takeover: Schema.optional(TaskLeaseTakeoverNotice),
  /** What the viewer can do now. */
  actions: Schema.Struct({
    take: Schema.Boolean,
    takeover: Schema.optional(Schema.Boolean),
    release: Schema.Boolean,
    /** The viewer may release this claim for its holder. Send it back with the release. */
    delegatedRelease: Schema.optional(TaskLeaseDelegatedRelease),
    finish: Schema.Boolean,
    withdraw: Schema.Boolean,
  }),
  /** An operation on this task is running on this server. */
  busy: Schema.Boolean,
  pendingProjectStatus: Schema.optional(PendingProjectStatus),
});
export type TaskLeaseStatus = typeof TaskLeaseStatus.Type;

/**
 * `taken` and `released` finished every step. `lost`: someone claimed first, and the claim was withdrawn.
 * `withdrawn`: the operation was undone on the tracker. `incomplete`: a step failed after the comment was
 * written, so the tracker shows a half-done lease until Finish or Withdraw. `detail` says what happened.
 */
export const TaskLeaseOutcome = Schema.Literals([
  "taken",
  "takeover_pending",
  "lost",
  "released",
  "withdrawn",
  "incomplete",
]);
export type TaskLeaseOutcome = typeof TaskLeaseOutcome.Type;

/** Where a folder for **Start working here** comes from. Every path is on the machine that takes the task. */
export const TakePlace = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ kind: Schema.Literal("folder"), path: Schema.NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("new_folder"),
    name: Schema.String.check(Schema.isPattern(/^[^/\\\0]{1,100}$/)),
    /** Absent: the machine's folder for new projects. */
    parent: Schema.optional(Schema.NonEmptyString),
  }),
]);
export type TakePlace = typeof TakePlace.Type;

/**
 * What a take or a hand-off Continue does with the task once it is claimed. Absent means the claim only,
 * so an agent's own take sends nothing.
 */
export const TakeChoice = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("send_to_orchestrator"),
    /** Open a new thread under the orchestrator's project instead of sending to the orchestrator. */
    newThread: Schema.optional(Schema.Literal(true)),
  }),
  Schema.Struct({
    kind: Schema.Literal("start_here"),
    place: TakePlace,
    /** Absent: the model a new thread starts with. */
    model: Schema.optional(ModelSelection),
    /** The machine that takes the task; refused when it is not the machine answering. */
    machine: Schema.optional(EnvironmentId),
  }),
  Schema.Struct({ kind: Schema.Literal("claim_only") }),
]);
export type TakeChoice = typeof TakeChoice.Type;

/** What a take did with the task, for the result line. */
export const TakeDestination = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("sent"), threadId: ThreadId, title: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("started"),
    threadId: ThreadId,
    title: Schema.String,
    projectId: ProjectId,
    projectTitle: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("claimed") }),
]);
export type TakeDestination = typeof TakeDestination.Type;

export const TaskLeaseResult = Schema.Struct({
  destination: Schema.optional(TakeDestination),
  /**
   * The task was taken, but nothing received it. `no_model`: this machine has no model to start the
   * thread with. `no_orchestrator`: the person has no orchestrator to send it to. `no_place`: the folder
   * for Start working here could not be made or opened.
   */
  handoffFailure: Schema.optional(Schema.Literals(["no_model", "no_orchestrator", "no_place"])),
  projectStatusProblem: Schema.optional(
    Schema.Struct({
      change: ProjectStatusChange,
      message: Schema.String,
    }),
  ),
  outcome: TaskLeaseOutcome,
  detail: Schema.optional(Schema.String),
  status: TaskLeaseStatus,
});
export type TaskLeaseResult = typeof TaskLeaseResult.Type;

/**
 * Refused before anything was written (`unavailable`, `refused`, `busy`, `invalid`), or the first write failed
 * (`failed`), so the tracker is unchanged. `no_model`: a new thread was needed and this machine has no
 * model for it. `no_orchestrator`: a task needed an orchestrator and the person has none. `no_place`: the
 * folder to start working in cannot be opened or made.
 */
export class TaskLeaseError extends Schema.TaggedError<TaskLeaseError>()("TaskLeaseError", {
  reason: Schema.Literals([
    "unavailable",
    "feature_unavailable",
    "refused",
    "busy",
    "invalid",
    "failed",
    "no_model",
    "no_orchestrator",
    "no_place",
    /** A plugin was made for a contract version this Hub does not accept. */
    "plugin_version",
    /** Banneret Hub: the company that provides this machine keeps its files on it. */
    "company_locked",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const LeaseRpcError = Schema.Union([EnvironmentAuthorizationError, TaskLeaseError]);

/**
 * A task's issue, and the relay whose person acts on it: that relay's `me` decides the account and
 * founder checks. A machine must be joined to act.
 */
export const TaskLeaseRef = Schema.Struct({
  tracker: IssueRef.fields.tracker,
  /** Always set: the task's tracker host (relay-v1 `BoardTaskRef`). */
  host: Schema.String,
  scope: IssueRef.fields.scope,
  key: IssueRef.fields.key,
  relayOrigin: Schema.NonEmptyString,
  /**
   * The relay's board id for the task. When a company source owns tasks, the server finds the task by
   * this alone, on its own copy of the board.
   */
  taskId: Schema.optional(Schema.NonEmptyString),
  projectBoard: Schema.optional(ProjectLeaseSelection),
});
export type TaskLeaseRef = typeof TaskLeaseRef.Type;

export const TaskLeaseTakeInput = Schema.Struct({
  ...TaskLeaseRef.fields,
  retryProjectStatus: Schema.optional(ProjectStatusChange),
  /** A verified person can take the task from the requesting machine of a live outside booking. */
  outsideBookingId: Schema.optionalKey(Schema.NonEmptyString),
  /** The board task ID. A choice that sends the task somewhere needs it. */
  handoffTaskId: Schema.optional(Schema.NonEmptyString),
  choice: Schema.optional(TakeChoice),
  agent: Schema.optional(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,64}$/))),
  takeover: Schema.optional(Schema.Boolean),
});
export type TaskLeaseTakeInput = typeof TaskLeaseTakeInput.Type;

export const TaskLeaseReleaseInput = Schema.Struct({
  ...TaskLeaseRef.fields,
  /** A token on the company's list (the workflow document's `release.reasons`), or `other`. */
  reason: Schema.String.check(Schema.isPattern(RELEASE_TOKEN)),
  /** Required for `other`. One line, at most 200 characters. */
  reasonText: Schema.optional(Schema.String),
  freeToContinue: Schema.Boolean,
  /** Goal, Done and Next, or any plain note; at most 2 KB with the follow-ups. */
  note: Schema.optional(Schema.String),
  /** Issue keys of follow-up work, such as `#51`. */
  followUps: Schema.optional(Schema.Array(Schema.String).check(Schema.isMaxLength(20))),
  /** Releases exactly this claim of someone else's. Only a company task source supports it. */
  delegatedRelease: Schema.optional(TaskLeaseDelegatedRelease),
});
export type TaskLeaseReleaseInput = typeof TaskLeaseReleaseInput.Type;

const WsTaskLeaseCheckRpc = Rpc.make(TASK_LEASE_WS_METHODS.check, {
  payload: TaskLeaseRef,
  success: TaskLeaseStatus,
  error: LeaseRpcError,
});
const WsTaskLeaseTakeRpc = Rpc.make(TASK_LEASE_WS_METHODS.take, {
  payload: TaskLeaseTakeInput,
  success: TaskLeaseResult,
  error: LeaseRpcError,
});
const WsTaskLeaseReleaseRpc = Rpc.make(TASK_LEASE_WS_METHODS.release, {
  payload: TaskLeaseReleaseInput,
  success: TaskLeaseResult,
  error: LeaseRpcError,
});
const RetryProjectStatusInput = Schema.Struct({
  relayOrigin: TaskLeaseRef.fields.relayOrigin,
  projectBoard: ProjectLeaseSelection,
  change: ProjectStatusChange,
});
export type RetryProjectStatusInput = typeof RetryProjectStatusInput.Type;

const WsTaskLeaseFinishRpc = Rpc.make(TASK_LEASE_WS_METHODS.finish, {
  payload: TaskLeaseRef,
  success: TaskLeaseResult,
  error: LeaseRpcError,
});
const WsTaskLeaseWithdrawRpc = Rpc.make(TASK_LEASE_WS_METHODS.withdraw, {
  payload: TaskLeaseRef,
  success: TaskLeaseResult,
  error: LeaseRpcError,
});

/** Where a person stands on having a main orchestrator when none is set: asked later, or never. */
export const OrchestratorChoice = Schema.Literals(["deferred", "declined"]);
export type OrchestratorChoice = typeof OrchestratorChoice.Type;

/** The Banneret tool level of a thread, as `plugins.setLevel` takes it. */
const OrchestratorToolLevel = Schema.Literals(["none", "read", "read_write"]);

/** Spread into `WsRpcGroup` (through the relay group). */
export const OrchestratorSelection = Schema.Union([
  Schema.Struct({
    /** The company's relay. Absent means the Personal workspace. */
    relayOrigin: Schema.optional(Schema.NonEmptyString),
    action: Schema.Literal("get"),
  }),
  Schema.Struct({
    relayOrigin: Schema.optional(Schema.NonEmptyString),
    /** Starts the main orchestrator thread, once: a slot that holds one is refused. */
    action: Schema.Literal("create"),
    /** Absent: the model a new thread starts with. */
    model: Schema.optional(ModelSelection),
    /** Absent: read and write. */
    toolLevel: Schema.optional(OrchestratorToolLevel),
    /** Required when the company's relay names the main on another machine: settle it there, or keep both. */
    replace: Schema.optional(Schema.Literals(["settle", "keep"])),
  }),
  Schema.Struct({
    relayOrigin: Schema.optional(Schema.NonEmptyString),
    /** Changes the model and Banneret tool level of the thread that is main now. */
    action: Schema.Literal("configure"),
    model: Schema.optional(ModelSelection),
    toolLevel: Schema.optional(OrchestratorToolLevel),
  }),
  Schema.Struct({
    relayOrigin: Schema.optional(Schema.NonEmptyString),
    /** Records "Not now" or "I don't want one"; only while no main orchestrator is set. */
    action: Schema.Literal("choose"),
    choice: OrchestratorChoice,
  }),
  Schema.Struct({
    relayOrigin: Schema.optional(Schema.NonEmptyString),
    action: Schema.Literal("set"),
    projectId: Schema.optional(ProjectId),
    threadId: Schema.NullOr(ThreadId),
    /** Required when the slot already holds another thread, here or on another machine: settle it, or keep it as an ordinary one. */
    replace: Schema.optional(Schema.Literals(["settle", "keep"])),
    /** Move a thread from outside the workspace into No project first; without it that thread is refused. */
    moveIn: Schema.optional(Schema.Boolean),
  }),
]);
export type OrchestratorSelection = typeof OrchestratorSelection.Type;

/** A role the person's company relay names on another of their machines. */
export const OrchestratorElsewhere = Schema.Struct({
  role: Schema.Literals(["main", "project"]),
  /** The relay's slot for the role: `main`, or a repository's project slot. */
  slot: Schema.String,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  machineId: Schema.String,
  machine: Schema.String,
  /** False when the relay has not heard from that machine lately. */
  online: Schema.Boolean,
});
export type OrchestratorElsewhere = typeof OrchestratorElsewhere.Type;

export const OrchestratorDesignations = Schema.Struct({
  main: Schema.NullOr(ThreadId),
  /** This machine still holds the main designation, but its thread is unavailable. */
  mainOffline: Schema.optionalKey(Schema.Literal(true)),
  /** `mainOffline` is set, and archive is the sole reason: unarchiving the thread restores it. */
  mainArchivedLocally: Schema.optionalKey(Schema.Literal(true)),
  projects: Schema.Record(Schema.String, ThreadId),
  /** Present only while `main` is null and the person has answered the setup card. */
  choice: Schema.optional(OrchestratorChoice),
  /** Only in a company's `get`: the roles its relay names on the person's other machines. */
  elsewhere: Schema.optional(Schema.Array(OrchestratorElsewhere)),
});
export type OrchestratorDesignations = typeof OrchestratorDesignations.Type;

export const TASK_LEASE_RPCS = [
  Rpc.make(TASK_LEASE_WS_METHODS.sandboxHandoff, {
    payload: Schema.Struct({
      relayOrigin: Schema.NonEmptyString,
      taskId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
      requestId: Schema.String.check(Schema.isUUID()),
    }),
    success: Schema.Struct({ id: ThreadId, title: Schema.String }),
    error: LeaseRpcError,
  }),
  Rpc.make(TASK_LEASE_WS_METHODS.orchestrator, {
    payload: OrchestratorSelection,
    success: OrchestratorDesignations,
    error: LeaseRpcError,
  }),
  Rpc.make(TASK_LEASE_WS_METHODS.orchestratorChanges, {
    stream: true,
    payload: Schema.Struct({ relayOrigin: Schema.optional(Schema.NonEmptyString) }),
    success: Schema.Int,
    error: LeaseRpcError,
  }),
  Rpc.make(TASK_LEASE_WS_METHODS.projectProblems, {
    payload: Schema.Struct({ relayOrigin: TaskLeaseRef.fields.relayOrigin }),
    success: Schema.Array(PendingProjectStatus),
    error: LeaseRpcError,
  }),
  Rpc.make(TASK_LEASE_WS_METHODS.takeChoice, {
    payload: Schema.Struct({ relayOrigin: TaskLeaseRef.fields.relayOrigin }),
    // `person` is false for a session that is not the person's own: it has no choice to make or remember.
    success: Schema.Struct({ person: Schema.Boolean, last: Schema.NullOr(TakeChoice) }),
    error: LeaseRpcError,
  }),
  WsTaskLeaseCheckRpc,
  WsTaskLeaseTakeRpc,
  WsTaskLeaseReleaseRpc,
  WsTaskLeaseFinishRpc,
  WsTaskLeaseWithdrawRpc,
] as const;

/** Every lease call writes to the tracker on the person's behalf, or reads for that, so all need operate. */
export const TASK_LEASE_RPC_SCOPES = {
  [TASK_LEASE_WS_METHODS.sandboxHandoff]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.orchestrator]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.orchestratorChanges]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.check]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.projectProblems]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.takeChoice]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.take]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.release]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.finish]: AuthOrchestrationOperateScope,
  [TASK_LEASE_WS_METHODS.withdraw]: AuthOrchestrationOperateScope,
} as const;

export const TASK_LEASE_RPC_AGGREGATES = {
  [TASK_LEASE_WS_METHODS.sandboxHandoff]: "leases",
  [TASK_LEASE_WS_METHODS.orchestrator]: "leases",
  [TASK_LEASE_WS_METHODS.orchestratorChanges]: "leases",
  [TASK_LEASE_WS_METHODS.check]: "leases",
  [TASK_LEASE_WS_METHODS.projectProblems]: "leases",
  [TASK_LEASE_WS_METHODS.takeChoice]: "leases",
  [TASK_LEASE_WS_METHODS.take]: "leases",
  [TASK_LEASE_WS_METHODS.release]: "leases",
  [TASK_LEASE_WS_METHODS.finish]: "leases",
  [TASK_LEASE_WS_METHODS.withdraw]: "leases",
} as const;
