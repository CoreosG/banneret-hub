import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";
import { EnvironmentAuthorizationError } from "./auth.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

/**
 * The composer's "Workspace & relay" value. `ask` holds every Hub write for an exact-call approval;
 * `allow` runs non-sensitive Hub writes in the person's own turns without one.
 */
export const WorkspaceRelayAccess = Schema.Literals(["ask", "allow"]);
export type WorkspaceRelayAccess = typeof WorkspaceRelayAccess.Type;

export const WorkspaceRelayState = Schema.Struct({
  /** What the approval hold applies now: `ask` while a company lock or an unreadable policy forbids Allow. */
  value: WorkspaceRelayAccess,
  /** The value saved for this thread, or the default it would start with. */
  chosen: WorkspaceRelayAccess,
  defaultValue: WorkspaceRelayAccess,
  /** Why Allow cannot be chosen here; absent when the person decides. */
  lockedReason: Schema.optionalKey(Schema.String),
});
export type WorkspaceRelayState = typeof WorkspaceRelayState.Type;

const ThreadTarget = Schema.Struct({
  threadId: ThreadId,
  /** A draft's project, for a thread that does not exist on the server yet. */
  projectId: Schema.optionalKey(ProjectId),
});

export class WorkspaceRelayError extends Schema.TaggedError<WorkspaceRelayError>()(
  "WorkspaceRelayError",
  { message: Schema.String },
) {}

export const WORKSPACE_RELAY_WS_METHODS = {
  watch: "server.banneretWorkspaceRelayWatch",
  set: "server.banneretWorkspaceRelaySet",
} as const;

export const workspaceRelayRpcs = [
  Rpc.make(WORKSPACE_RELAY_WS_METHODS.watch, {
    stream: true,
    payload: Schema.Struct({ target: Schema.NullOr(ThreadTarget) }),
    success: WorkspaceRelayState,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(WORKSPACE_RELAY_WS_METHODS.set, {
    /** `target` null saves the default for new threads (Settings). */
    payload: Schema.Struct({ target: Schema.NullOr(ThreadTarget), value: WorkspaceRelayAccess }),
    success: WorkspaceRelayState,
    error: Schema.Union([EnvironmentAuthorizationError, WorkspaceRelayError]),
  }),
] as const;
