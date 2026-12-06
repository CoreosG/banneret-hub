// Banneret Hub: a workflow's agent is not started, or sent a message, on a model the usage guard holds.
import * as Effect from "effect/Effect";
import { WorkflowAgentError } from "../../workflows/WorkflowAgents.ts";
import { UsageGuard } from "./Guard.ts";

export const refuseHeld = Effect.fn("UsageGuard.refuseHeld")(function* (
  project: string,
  selection: { readonly instanceId: string; readonly model: string },
) {
  const held = yield* (yield* UsageGuard).holds(project, selection);
  if (held !== undefined) return yield* new WorkflowAgentError({ reason: held });
});
