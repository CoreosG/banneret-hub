import type { LinkedMoveRolePlan, OrchestratorMcpFailure } from "@t3tools/contracts";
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

/** The role plan stored on the verified person's approval card, available during its replay. */
export const ApprovedLinkedMovePlan = Context.Reference<LinkedMoveRolePlan | undefined>(
  "banneret/ApprovedLinkedMovePlan",
  { defaultValue: () => undefined },
);

export const linkedMoveRolesChanged =
  "The thread's orchestrator roles have changed. The move needs a new approval.";
