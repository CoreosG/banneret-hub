import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { unavailable } from "../mcp/threadAccess.ts";
import { launchThread } from "../orchestration-v2/ThreadMessageIntake.ts";
import { scratchWorkspaceForMcpLaunch, withScratchWorkspace } from "./scratchCreation.ts";

export const prepareMcpThreadLaunch = Effect.fnUntraced(function* (
  caller: Parameters<typeof scratchWorkspaceForMcpLaunch>[0],
  scope: { readonly environmentId: EnvironmentId },
  projectId: ProjectId,
) {
  const workspaceId = yield* scratchWorkspaceForMcpLaunch(
    caller,
    scope.environmentId,
    projectId,
  ).pipe(Effect.mapError(unavailable));
  return {
    launchThread: (input: Parameters<typeof launchThread>[0]) =>
      launchThread(input).pipe(withScratchWorkspace(workspaceId)),
  };
});
