// Banneret Hub: Settings lists and revokes the cross-workspace grants this machine holds for
// linked environments' threads, and shows what the CLI asked for, which a person confirms or declines.
// The CLI itself changes no grant (apps/server/src/banneret/personRequests.ts).
import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "./auth.ts";
import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

export const CROSS_WORKSPACE_WS_METHODS = {
  list: "server.banneretPeerGrants",
  act: "server.banneretPeerGrantAct",
} as const;

const ApprovalChallenge = Schema.Struct({
  authority: Schema.String,
  revision: Schema.Int,
});
export type ApprovalChallenge = typeof ApprovalChallenge.Type;

const GrantSignature = Schema.Struct({
  deviceKey: Schema.String,
  signature: Schema.String,
});
export type GrantSignature = typeof GrantSignature.Type;

const CrossWorkspaceApproval = Schema.Struct({
  ...ApprovalChallenge.fields,
  id: Schema.String,
  action: Schema.Literals(["grant", "revoke", "restore"]),
  threadId: ThreadId,
  linkId: Schema.NullOr(Schema.String),
  expiresAt: Schema.Int,
});
type CrossWorkspaceApproval = typeof CrossWorkspaceApproval.Type;

export const SignedCrossWorkspaceApproval = Schema.Struct({
  approval: CrossWorkspaceApproval,
  proof: GrantSignature,
});
export type SignedCrossWorkspaceApproval = typeof SignedCrossWorkspaceApproval.Type;

export const crossWorkspaceApprovalMessage = (approval: CrossWorkspaceApproval) =>
  JSON.stringify([
    "banneret.cross-workspace.approval.v1",
    approval.authority,
    approval.action,
    approval.threadId,
    approval.linkId,
    approval.id,
    approval.revision,
    approval.expiresAt,
  ]);

export const BanneretPeerGrant = Schema.Struct({
  /** The link session here the thread calls through, which a person approved at pairing. */
  linkId: Schema.String,
  /** The link's name in Connections; null once the session is gone. */
  linkLabel: Schema.NullOr(Schema.String),
  /** The environment the link said it comes from when it was paired; a label only. */
  environmentId: Schema.NullOr(EnvironmentId),
  /** That environment's name, when this machine links to it too. */
  environmentLabel: Schema.NullOr(Schema.String),
  threadId: ThreadId,
  /** The title the thread last called with; null until it calls. */
  title: Schema.NullOr(Schema.String),
});
export type BanneretPeerGrant = typeof BanneretPeerGrant.Type;

/** What the CLI asked a person for: a grant or a revoke, shown from facts the server holds, never CLI text. */
export const BanneretPersonRequest = Schema.Struct({
  id: Schema.String,
  action: Schema.Literals(["grant", "revoke"]),
  threadId: ThreadId,
  /** The thread's title on this machine; null for a thread on another machine, or one that is gone. */
  threadTitle: Schema.NullOr(Schema.String),
  environmentLabel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The link session the thread calls through, for a thread on another machine. */
  linkId: Schema.NullOr(Schema.String),
  linkLabel: Schema.NullOr(Schema.String),
  /** What the link says it comes from; a label only. */
  environmentId: Schema.NullOr(EnvironmentId),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  approval: Schema.optionalKey(ApprovalChallenge),
  appRevoke: Schema.optionalKey(Schema.Boolean),
  canRestore: Schema.optionalKey(Schema.Boolean),
});
export type BanneretPersonRequest = typeof BanneretPersonRequest.Type;

const BanneretIncomingLink = Schema.Struct({
  linkId: Schema.String,
  label: Schema.NullOr(Schema.String),
  /** The peer's unverified claim. */
  environmentId: Schema.NullOr(EnvironmentId),
  pairedAt: Schema.String,
});

export const BanneretPeerGrantList = Schema.Struct({
  /**
   * Whether workspace policy turns grants on, machine-wide or for a listed row. While off, no grant or request
   * is listed. An older machine sends nothing, which reads as on.
   */
  grantsEnabled: Schema.optionalKey(Schema.Boolean),
  /** Whether the session is a person's. Any other session gets no grant, request or name: `waiting` alone. */
  person: Schema.Boolean,
  grants: Schema.Array(BanneretPeerGrant),
  requests: Schema.Array(BanneretPersonRequest),
  incoming: Schema.Array(BanneretIncomingLink),
  waiting: Schema.Int,
  unconfirmed: Schema.optionalKey(
    Schema.Array(Schema.Struct({ threadId: ThreadId, linkId: Schema.NullOr(Schema.String) })),
  ),
});
export type BanneretPeerGrantList = typeof BanneretPeerGrantList.Type;

export const BanneretPeerGrantAct = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("revoke"),
    linkId: Schema.String,
    threadId: ThreadId,
  }),
  Schema.Struct({
    kind: Schema.Literal("decide"),
    id: Schema.String,
    decision: Schema.Literals(["confirm", "decline", "restore"]),
    /** What the person was shown. The server answers only a request that is exactly this. */
    action: Schema.Literals(["grant", "revoke"]),
    threadId: ThreadId,
    linkId: Schema.NullOr(Schema.String),
    proof: Schema.optionalKey(GrantSignature),
  }),
]);
export type BanneretPeerGrantAct = typeof BanneretPeerGrantAct.Type;

/** What a decision came to. `refusal` says why a confirmation was held back; the request stays pending. */
export const BanneretPersonDecision = Schema.Struct({
  state: Schema.Literals(["pending", "confirmed", "declined", "withdrawn", "expired"]),
  refusal: Schema.optionalKey(Schema.String),
});
export type BanneretPersonDecision = typeof BanneretPersonDecision.Type;

export class BanneretCrossWorkspaceError extends Schema.TaggedError<BanneretCrossWorkspaceError>()(
  "BanneretCrossWorkspaceError",
  { message: Schema.String },
) {}

const error = Schema.Union([BanneretCrossWorkspaceError, EnvironmentAuthorizationError]);

export const crossWorkspaceRpcs = [
  Rpc.make(CROSS_WORKSPACE_WS_METHODS.list, {
    payload: Schema.Struct({}),
    success: BanneretPeerGrantList,
    error,
  }),
  Rpc.make(CROSS_WORKSPACE_WS_METHODS.act, {
    payload: BanneretPeerGrantAct,
    /** Null for a revoke. */
    success: Schema.NullOr(BanneretPersonDecision),
    error,
  }),
] as const;
