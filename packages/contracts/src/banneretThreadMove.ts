// Banneret Hub: move a thread to another project, or copy it there when a move would lose its work.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId, ProjectId, ThreadId } from "./baseSchemas.ts";

export const BANNERET_THREAD_MOVE_WS_METHODS = {
  plan: "server.banneretThreadMovePlan",
  move: "server.banneretThreadMove",
  copy: "server.banneretThreadCopy",
} as const;

/** Where a thread goes: a project, or null for No project. */
export const ThreadMoveInput = Schema.Struct({
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  destinationWorkspace: Schema.optional(
    Schema.Struct({
      environmentId: EnvironmentId,
      workspaceId: Schema.String,
    }),
  ),
});
export type ThreadMoveInput = typeof ThreadMoveInput.Type;

/** A role the thread holds that a move would end. Names are for people to read. */
export const EndedOrchestratorRole = Schema.Union([
  Schema.Struct({ role: Schema.Literal("main"), workspace: Schema.String }),
  Schema.Struct({ role: Schema.Literal("project"), project: Schema.String }),
]);
export type EndedOrchestratorRole = typeof EndedOrchestratorRole.Type;

const LinkedProjectMoveRole = Schema.Struct({
  role: Schema.Literal("project"),
  workspaceId: Schema.String,
  projectId: ProjectId,
});

/** Both the full role snapshot and the project slots this move may clear. */
export const LinkedMoveRolePlan = Schema.Struct({
  rolesBeforeMove: Schema.Array(
    Schema.Union([
      Schema.Struct({ role: Schema.Literal("main"), workspaceId: Schema.String }),
      LinkedProjectMoveRole,
    ]),
  ),
  rolesToRemove: Schema.Array(LinkedProjectMoveRole),
});
export type LinkedMoveRolePlan = typeof LinkedMoveRolePlan.Type;

/**
 * What the move would do, worked out the same way the move itself does it: `move` keeps the thread,
 * `copy` is offered when a move would leave its own folder behind, `refused` carries the reason.
 */
export const ThreadMovePlan = Schema.Struct({
  mode: Schema.Literals(["move", "copy", "refused"]),
  reason: Schema.optional(Schema.String),
  endedRoles: Schema.Array(EndedOrchestratorRole),
  rolePlan: Schema.optionalKey(LinkedMoveRolePlan),
});
export type ThreadMovePlan = typeof ThreadMovePlan.Type;

export const ThreadMoveResult = Schema.Struct({ threadId: ThreadId });
export type ThreadMoveResult = typeof ThreadMoveResult.Type;

export class BanneretThreadMoveError extends Schema.TaggedError<BanneretThreadMoveError>()(
  "BanneretThreadMoveError",
  { message: Schema.String, code: Schema.optionalKey(Schema.Literal("feature_unavailable")) },
) {}

const error = Schema.Union([BanneretThreadMoveError, EnvironmentAuthorizationError]);

export const banneretThreadMoveRpcs = [
  Rpc.make(BANNERET_THREAD_MOVE_WS_METHODS.plan, {
    payload: ThreadMoveInput,
    success: ThreadMovePlan,
    error,
  }),
  Rpc.make(BANNERET_THREAD_MOVE_WS_METHODS.move, {
    payload: ThreadMoveInput,
    success: ThreadMoveResult,
    error,
  }),
  Rpc.make(BANNERET_THREAD_MOVE_WS_METHODS.copy, {
    payload: ThreadMoveInput,
    success: ThreadMoveResult,
    error,
  }),
] as const;
