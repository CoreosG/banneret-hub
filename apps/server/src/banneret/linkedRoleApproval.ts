import type { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const LinkedWriteApprovalGuard = Context.Reference<
  Effect.Effect<void, OrchestratorMcpFailure>
>("banneret/LinkedWriteApprovalGuard", { defaultValue: () => Effect.void });

export const destinationKeyParts = (local: readonly unknown[], linkedEnvironment?: string) =>
  linkedEnvironment === undefined ? local : [...local, linkedEnvironment];
