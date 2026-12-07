import type { LinkedMoveRoleRemovals, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const LinkedWriteApprovalGuard = Context.Reference<
  Effect.Effect<void, OrchestratorMcpFailure>
>("banneret/LinkedWriteApprovalGuard", { defaultValue: () => Effect.void });

/** Bound to one linked organization call and checked after each MCP handshake. */
export const PeerToolSendGuard = Context.Reference<Effect.Effect<void, OrchestratorMcpFailure>>(
  "banneret/PeerToolSendGuard",
  { defaultValue: () => Effect.void },
);

export const destinationKeyParts = (local: readonly unknown[], linkedEnvironment?: string) =>
  linkedEnvironment === undefined ? local : [...local, linkedEnvironment];

/** The slot list held on the verified person's approval card, only available to its replay. */
export const ApprovedLinkedMoveRoles = Context.Reference<LinkedMoveRoleRemovals | undefined>(
  "banneret/ApprovedLinkedMoveRoles",
  { defaultValue: () => undefined },
);

export const linkedMoveRolesChanged =
  "The roles this move would remove have changed. The move needs a new approval.";
