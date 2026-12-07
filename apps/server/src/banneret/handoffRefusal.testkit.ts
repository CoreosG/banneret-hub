import { CommandId, type EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import type { ThreadHandoff } from "../peer/handoff/ThreadHandoff.ts";

export const refusalCases = [
  ["branch diverged", false],
  ["checkout blocked", false],
  ["branch diverged", true],
] as const;

/** Exercise the normal departure or settle one that lost its reply before a restart. */
export const attemptRefusedHandoff = Effect.fn("Banneret.testHandoffRefusal")(function* (
  source: {
    readonly handoff: Pick<ThreadHandoff["Service"], "start" | "settle">;
    readonly orchestrator: Pick<OrchestratorV2["Service"], "dispatch" | "getThreadProjection">;
  },
  threadId: ThreadId,
  environmentId: EnvironmentId,
  recovering: boolean,
) {
  if (recovering) {
    yield* source.orchestrator.dispatch({
      type: "thread.handoff.update",
      commandId: CommandId.make("command:handoff:recover-refusal"),
      threadId,
      expected: null,
      handoff: {
        state: "departing",
        handoffId: "recover-refusal",
        environmentId,
        label: "Box",
        projectId: ProjectId.make("project:box"),
        confirmingImport: true,
      },
    });
    yield* source.handoff.settle(threadId);
  } else {
    yield* Effect.flip(source.handoff.start({ threadId, environmentId }));
  }
  const projection = yield* source.orchestrator.getThreadProjection(threadId);
  const handoff = projection.thread.handoff;
  return { projection, message: handoff?.state === "failed" ? handoff.lastError : undefined };
});
