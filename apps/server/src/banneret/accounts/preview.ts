import type { WorkspaceClaudePreview } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Request, Result } from "./Gate.ts";
import { remedies } from "./selection.ts";

const chooseAgain = "This workspace uses another Claude instance. Select it, then press Send.";

/**
 * What the composer shows before Send. It saves and switches nothing, and Send resolves the
 * person's selection again. No login, home or catalog leaves the executing machine.
 */
export const previewClaudeSelection = Effect.fn("WorkspaceAccount.previewSelection")(function* (
  resolve: (request: Request) => Effect.Effect<Result>,
  input: WorkspaceClaudePreview,
) {
  const request: Request = {
    projectId: input.projectId,
    threadId: input.threadId,
    launchWorkspace: input.threadId ? undefined : input.launchWorkspace,
    instanceId: input.instanceId,
    model: input.model,
    implicit: input.implicit,
    // Send refuses to leave the thread's Claude instance, so the preview must too.
    previousId: input.previousId,
  };
  const result = yield* resolve(request);
  if (!("hold" in result)) return { instanceId: result.id };
  // A conflict can be a wrong pick or a real login or history mismatch. Only the first clears
  // when the workspace's own instance passes the same checks for this thread.
  const own =
    result.hold === "selection_conflict" && !input.implicit
      ? yield* resolve({ ...request, implicit: true, model: undefined })
      : undefined;
  // The account may have disappeared or changed while the other instance was selected.
  if (own && own.workspace !== result.workspace)
    return { hold: remedies.workspace_unknown, code: "workspace_unknown" };
  const code = own && "hold" in own ? own.hold : result.hold;
  const reselect = own && "id" in own && own.id !== input.instanceId ? own.id : undefined;
  return {
    hold: reselect ? chooseAgain : remedies[code],
    code,
    ...(result.workspace && { workspace: result.workspace }),
    ...(reselect && { reselect }),
  };
});
