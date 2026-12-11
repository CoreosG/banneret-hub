import type {
  BanneretWorkspace,
  EnvironmentId,
  ProjectId,
  RepositoryIdentity,
  ScratchOwners,
  ThreadId,
} from "@t3tools/contracts";
import { scratchThreadWorkspaceId, type OrchestrationProjectShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ProjectService } from "../../project/ProjectService.ts";
import { projectKeyFromRemote } from "../relay/projectKey.ts";
import { featureEnabled } from "../Features.ts";
import { readDesignations } from "../OrchestratorState.ts";
import { PERSONAL_KEY } from "../OrchestratorScope.ts";
import { readScratchOwners } from "../ScratchOwnership.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { readForMemory } from "../Workspaces.ts";
import { ownerOf, ownersByKey } from "../relay/Facts.ts";

export function resolveThreadWorkspace(
  threadId: ThreadId,
  project: OrchestrationProjectShell | undefined,
  scratch: boolean,
  workspaces: readonly BanneretWorkspace[],
  owners: ReturnType<typeof ownersByKey>,
  scratchOwners: ScratchOwners,
  environment: EnvironmentId,
) {
  // A No project thread belongs to its recorded owner whether or not its project shell is listed.
  if (scratch) {
    const id = scratchThreadWorkspaceId(scratchOwners, threadId, workspaces);
    // A thread whose owner was lost is nobody's: unknown, like an unreadable store.
    if (typeof id === "object" && id !== null) return null;
    return workspaces.find((workspace) => workspace.id === id);
  }
  return project ? ownerOf(owners, project, environment) : null;
}

/** The workspace that owns a thread, without its orchestrator role; null when that cannot be told. */
export const threadOwner = Effect.fn("Banneret.threadOwner")(function* <E = never, R = never>(
  threadId: ThreadId,
  projectId: ProjectId,
  environment: EnvironmentId,
  resolveRepositoryIdentity?: (root: string) => Effect.Effect<RepositoryIdentity | null, E, R>,
) {
  const project = yield* (yield* ProjectService).getShell(projectId);
  if (Option.isNone(project)) return null;
  const workspaces = yield* readForMemory;
  const folders = yield* Effect.serviceOption(ManagedProjectFolders);
  const scratch =
    project.value.legacyScratch ||
    (Option.isSome(folders) && (yield* folders.value.isScratchProject(projectId)));
  const enriched =
    !scratch && resolveRepositoryIdentity
      ? {
          ...project.value,
          repositoryIdentity: yield* resolveRepositoryIdentity(project.value.workspaceRoot),
        }
      : project.value;
  const claimed = resolveThreadWorkspace(
    threadId,
    enriched,
    scratch,
    workspaces,
    ownersByKey(workspaces),
    scratch ? yield* readScratchOwners : {},
    environment,
  );
  return claimed === null ? null : { owner: claimed, scratch, project: enriched };
});

export const threadWorkspace = Effect.fn("Banneret.threadWorkspace")(function* <
  E = never,
  R = never,
>(
  threadId: ThreadId,
  projectId: ProjectId,
  environment: EnvironmentId,
  resolveRepositoryIdentity?: (root: string) => Effect.Effect<RepositoryIdentity | null, E, R>,
) {
  const found = yield* threadOwner(threadId, projectId, environment, resolveRepositoryIdentity);
  if (found === null) return null;
  const { owner, scratch, project } = found;
  const designations = yield* readDesignations;
  // A thread no workspace owns is in Personal, whose designations sit under their own key.
  const enabled = yield* featureEnabled("orchestrators", owner?.relay?.origin, owner?.id);
  const roles = enabled ? designations[owner?.id ?? PERSONAL_KEY] : undefined;
  return {
    owner,
    scratch,
    root: project.workspaceRoot,
    projectKey: project.repositoryIdentity
      ? projectKeyFromRemote(project.repositoryIdentity.locator.remoteUrl)
      : null,
    main: roles?.main === threadId,
    orchestrator: roles?.main === threadId || roles?.projects[projectId] === threadId,
  };
});
