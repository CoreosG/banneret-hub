import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ProjectService } from "../../project/ProjectService.ts";
import { projectKeyFromRemote } from "../relay/projectKey.ts";
import { featureEnabled } from "../Features.ts";
import { readDesignations } from "../OrchestratorState.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import { readScratchWorkspaceId } from "../ScratchOwnership.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { readForMemory } from "../Workspaces.ts";
import { ownerOf, ownersByKey } from "../relay/Facts.ts";

export const threadWorkspace = Effect.fn("Banneret.threadWorkspace")(function* (
  threadId: ThreadId,
  projectId: ProjectId,
  environment: EnvironmentId,
) {
  const project = yield* (yield* ProjectService).getShell(projectId);
  if (Option.isNone(project)) return null;
  const workspaces = yield* readForMemory;
  const designations = yield* readDesignations;
  const folders = yield* Effect.serviceOption(ManagedProjectFolders);
  const scratch =
    project.value.legacyScratch ||
    (Option.isSome(folders) && (yield* folders.value.isScratchProject(projectId)));
  const scratchOwner = scratch ? yield* readScratchWorkspaceId(threadId) : null;
  const claimed = scratch
    ? workspaces.find((workspace) => workspace.id === scratchOwner)
    : ownerOf(ownersByKey(workspaces), project.value, environment);
  if (claimed === null) return null;
  const owner = claimed;
  // A thread no workspace owns is in Personal, whose designations sit under their own key.
  const enabled = yield* featureEnabled("orchestrators", owner?.relay?.origin, owner?.id);
  const roles = enabled ? designations[owner?.id ?? PERSONAL_KEY] : undefined;
  return {
    owner,
    root: project.value.workspaceRoot,
    projectKey: project.value.repositoryIdentity
      ? projectKeyFromRemote(project.value.repositoryIdentity.locator.remoteUrl)
      : null,
    main: roles?.main === threadId,
    orchestrator: roles?.main === threadId || roles?.projects[projectId] === threadId,
  };
});
