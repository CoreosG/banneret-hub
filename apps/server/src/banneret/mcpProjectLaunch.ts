import * as NodePath from "@effect/platform-node/NodePath";
import { OrchestratorMcpFailure, type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { unavailable } from "../mcp/threadAccess.ts";
import { launchThread } from "../orchestration-v2/ThreadMessageIntake.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import {
  localCliLookupFailed,
  localCliWorkspaceAllowed,
  readLocalCliLaunchScope,
} from "./localThreadCli.ts";
import { scratchWorkspaceForMcpLaunch, withScratchWorkspace } from "./scratchCreation.ts";
import { ownerOf, ownersByKey } from "./relay/Facts.ts";
import { readProjectWorkspaceIdentity } from "./workspaceThreadListFilter.ts";
import { readForMemory } from "./Workspaces.ts";

export const prepareMcpThreadLaunch = Effect.fnUntraced(function* (
  caller: Parameters<typeof scratchWorkspaceForMcpLaunch>[0],
  scope: Pick<McpInvocationScope, "environmentId" | "thread" | "client">,
  projectId: ProjectId,
) {
  const unavailableProject = () =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "The project is no longer available.",
    });
  if ((yield* readLocalCliLaunchScope(scope)) === localCliLookupFailed)
    return yield* unavailableProject();
  const workspaceId = yield* scratchWorkspaceForMcpLaunch(
    caller,
    scope.environmentId,
    projectId,
  ).pipe(Effect.mapError(unavailable));
  const targetWorkspace = yield* Effect.gen(function* () {
    if (workspaceId === "personal") return null;
    const workspaces = yield* readForMemory;
    if (workspaceId !== null) {
      return workspaces.find((workspace) => workspace.id === workspaceId && !workspace.deleted);
    }
    if (workspaces.length === 0) return null;
    const project = yield* (yield* ProjectService).getShell(projectId);
    if (Option.isNone(project)) return undefined;
    const owners = ownersByKey(workspaces);
    const identified = yield* readProjectWorkspaceIdentity(
      project.value,
      Option.getOrUndefined(yield* Effect.serviceOption(ProjectEnrichmentService)),
      owners.keys().some((key) => key.startsWith("repo:")),
    );
    if (identified === undefined) return undefined;
    const owner = ownerOf(owners, identified, scope.environmentId);
    return owner === null ? undefined : (owner ?? null);
  }).pipe(Effect.provide(NodePath.layer), Effect.mapError(unavailable));
  if (targetWorkspace === undefined || !(yield* localCliWorkspaceAllowed(targetWorkspace)))
    return yield* unavailableProject();
  return {
    launchThread: (input: Parameters<typeof launchThread>[0]) =>
      launchThread(input).pipe(withScratchWorkspace(workspaceId)),
  };
});
