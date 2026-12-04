// Banneret Hub: Settings lists and revokes the cross-workspace grants this machine holds for
// linked environments' threads. Only the CLI grants.
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

export const CROSS_WORKSPACE_WS_METHODS = {
  list: "server.banneretPeerGrants",
  revoke: "server.banneretPeerGrantRevoke",
} as const;

export const BanneretPeerGrant = Schema.Struct({
  environmentId: EnvironmentId,
  /** The linked environment's name, when this machine links to it too. */
  environmentLabel: Schema.NullOr(Schema.String),
  threadId: ThreadId,
  /** The title the thread last called with; null until it calls. */
  title: Schema.NullOr(Schema.String),
});
export type BanneretPeerGrant = typeof BanneretPeerGrant.Type;

export const BanneretPeerGrantRevokeInput = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type BanneretPeerGrantRevokeInput = typeof BanneretPeerGrantRevokeInput.Type;

export class BanneretCrossWorkspaceError extends Schema.TaggedError<BanneretCrossWorkspaceError>()(
  "BanneretCrossWorkspaceError",
  { message: Schema.String },
) {}

const error = Schema.Union([BanneretCrossWorkspaceError, EnvironmentAuthorizationError]);

export const crossWorkspaceRpcs = [
  Rpc.make(CROSS_WORKSPACE_WS_METHODS.list, {
    payload: Schema.Struct({}),
    success: Schema.Array(BanneretPeerGrant),
    error,
  }),
  Rpc.make(CROSS_WORKSPACE_WS_METHODS.revoke, {
    payload: BanneretPeerGrantRevokeInput,
    success: Schema.Void,
    error,
  }),
] as const;
