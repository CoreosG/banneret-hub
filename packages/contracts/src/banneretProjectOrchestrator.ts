// Banneret Hub: the offer of a project orchestrator, and the main orchestrator's view of the ones that
// exist (docs/hub/prd/PRD-ORCH-thread-header.md, part G). Only a person's click designates a chat.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope, EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

/** One call for the list and every answer, to stay under the server's RPC type-depth limit. */
export const BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD =
  "server.banneretProjectOrchestrators" as const;

export const ProjectOrchestratorOfferId = Schema.String.check(
  Schema.isPattern(/^po_[0-9a-f]{24}$/),
);

export const ProjectOrchestratorOfferStatus = Schema.Literals([
  "open",
  "designated",
  "not_now",
  "never",
]);

export const ProjectOrchestratorOffer = Schema.Struct({
  id: ProjectOrchestratorOfferId,
  /** `personal`, or a company workspace's id. */
  workspace: Schema.String,
  project: ProjectId,
  projectName: Schema.String,
  /** The main orchestrator that raised it. */
  thread: ThreadId,
  status: ProjectOrchestratorOfferStatus,
  /** Why the project counted as heavy, in the Hub's own words. */
  reasons: Schema.Array(Schema.String),
  createdAt: Schema.String,
  answeredAt: Schema.NullOr(Schema.String),
  chosenThread: Schema.NullOr(ThreadId),
  /** The project's chats the person may pick from; only on an open offer. */
  chats: Schema.Array(
    Schema.Struct({ id: ThreadId, title: Schema.String, updatedAt: Schema.String }),
  ),
});
export type ProjectOrchestratorOffer = typeof ProjectOrchestratorOffer.Type;

/** A project orchestrator as the main's Work tab lists it. */
export const ProjectOrchestratorRow = Schema.Struct({
  project: ProjectId,
  projectName: Schema.String,
  thread: ThreadId,
  status: Schema.Literals(["working", "needs_you", "idle"]),
  /** Agents running in the project now. */
  agents: Schema.Int,
  lastReportAt: Schema.NullOr(Schema.String),
  /** No agents and no report for a while: the person is asked whether to demote it. */
  suggestDemote: Schema.Boolean,
});
export type ProjectOrchestratorRow = typeof ProjectOrchestratorRow.Type;

export const ProjectOrchestratorList = Schema.Struct({
  /** The open offers; a person also gets those answered in the last day, while the answer holds. */
  offers: Schema.Array(ProjectOrchestratorOffer),
  orchestrators: Schema.Array(ProjectOrchestratorRow),
  /** Projects where the person turned offers off. */
  neverFor: Schema.Array(ProjectId),
});
export type ProjectOrchestratorList = typeof ProjectOrchestratorList.Type;

export const ProjectOrchestratorOfferChoice = Schema.Union([
  Schema.Struct({ choice: Schema.Literal("use_existing"), threadId: ThreadId }),
  Schema.Struct({ choice: Schema.Literals(["create", "not_now", "never"]) }),
]);

export const ProjectOrchestratorActInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("offer"),
    workspaceId: Schema.NonEmptyString,
    offerId: ProjectOrchestratorOfferId,
    answer: ProjectOrchestratorOfferChoice,
  }),
  Schema.Struct({
    kind: Schema.Literal("suggestion"),
    workspaceId: Schema.NonEmptyString,
    projectId: ProjectId,
    answer: Schema.Literals(["demote", "keep"]),
  }),
  /** The project's thread menu: offers stop being refused. */
  Schema.Struct({
    kind: Schema.Literal("offersOn"),
    workspaceId: Schema.NonEmptyString,
    projectId: ProjectId,
  }),
]);
export type ProjectOrchestratorActInput = typeof ProjectOrchestratorActInput.Type;

export class ProjectOrchestratorError extends Schema.TaggedError<ProjectOrchestratorError>()(
  "ProjectOrchestratorError",
  {
    code: Schema.Literals([
      "not_person",
      "not_found",
      "invalid",
      "feature_unavailable",
      "unavailable",
    ]),
    message: Schema.String,
  },
) {}

const RpcError = Schema.Union([EnvironmentAuthorizationError, ProjectOrchestratorError]);

/** `list` reads; every other kind is the person's answer. */
export const ProjectOrchestratorRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list"), workspaceId: Schema.NonEmptyString }),
  ProjectOrchestratorActInput,
]);
export type ProjectOrchestratorRequest = typeof ProjectOrchestratorRequest.Type;

export const projectOrchestratorRpcs = [
  Rpc.make(BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD, {
    payload: ProjectOrchestratorRequest,
    success: ProjectOrchestratorList,
    error: RpcError,
  }),
] as const;

export const PROJECT_ORCHESTRATOR_RPC_SCOPES = {
  [BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD]: AuthOrchestrationOperateScope,
} as const;
export const PROJECT_ORCHESTRATOR_RPC_AGGREGATES = {
  [BANNERET_PROJECT_ORCHESTRATOR_WS_METHOD]: "orchestration",
} as const;
