// Banneret Hub: worktrees that cleanup keeps because they hold unsaved work, and the disk
// they use on each machine.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { ThreadId } from "./baseSchemas.ts";

export const BANNERET_WORKTREES_WS_METHODS = {
  needs: "server.banneretWorktreeNeeds",
  resolve: "server.banneretWorktreeResolve",
  disk: "server.banneretWorktreeDisk",
} as const;

export const KeptWorktree = Schema.Struct({
  path: Schema.String,
  threadId: ThreadId,
  threadTitle: Schema.String,
  branch: Schema.NullOr(Schema.String),
  reason: Schema.String,
  idleDays: Schema.Number,
  /** Changes whenever the worktree does. An action names the state its owner saw. */
  fingerprint: Schema.String,
});
export type KeptWorktree = typeof KeptWorktree.Type;

export const KeptWorktreeAction = Schema.Literals(["keep", "archive", "delete"]);
export type KeptWorktreeAction = typeof KeptWorktreeAction.Type;

export const KeptWorktreeResult = Schema.Struct({
  archivePath: Schema.NullOr(Schema.String),
  deletedBranch: Schema.NullOr(Schema.String),
});
export type KeptWorktreeResult = typeof KeptWorktreeResult.Type;

export const WorktreeDiskUsage = Schema.Struct({
  /** Free space on the disk that holds the worktree folder. */
  freeBytes: Schema.NullOr(Schema.Number),
  /** All worktree folders together; null until first measured, or when it cannot be. */
  worktreesBytes: Schema.NullOr(Schema.Number),
  measuring: Schema.Boolean,
});
export type WorktreeDiskUsage = typeof WorktreeDiskUsage.Type;

export class BanneretWorktreeError extends Schema.TaggedError<BanneretWorktreeError>()(
  "BanneretWorktreeError",
  { message: Schema.String, code: Schema.optionalKey(Schema.Literal("feature_unavailable")) },
) {}

const error = Schema.Union([BanneretWorktreeError, EnvironmentAuthorizationError]);

export const banneretWorktreeRpcs = [
  Rpc.make(BANNERET_WORKTREES_WS_METHODS.needs, {
    payload: Schema.Struct({ workspaceId: Schema.NonEmptyString }),
    success: Schema.Array(KeptWorktree),
    error,
  }),
  Rpc.make(BANNERET_WORKTREES_WS_METHODS.resolve, {
    payload: Schema.Struct({
      path: Schema.String,
      fingerprint: Schema.String,
      action: KeptWorktreeAction,
    }),
    success: KeptWorktreeResult,
    error,
  }),
  Rpc.make(BANNERET_WORKTREES_WS_METHODS.disk, {
    payload: Schema.Struct({ workspaceId: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
    success: WorktreeDiskUsage,
    error,
  }),
] as const;
