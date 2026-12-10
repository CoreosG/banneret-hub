// Banneret Hub: one workspace per thread group. Groups join across machines by id, which no single
// machine can check, so the app offers a group only inside the workspace that shows it.
import { readProjects } from "../state/entities";
import { useScratchOwners } from "./scratchOwnership";
import { filterThreadsForWorkspace, type WorkspaceBinding } from "./workspaces.logic";
import { readScopedWorkspaceChoice } from "./workspaceScope";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";

/** {@link useWorkspaceScopedThreads} outside React: the threads `binding`'s workspace lists. */
export function threadsInActiveWorkspace<
  TThread extends Parameters<typeof filterThreadsForWorkspace>[0][number],
>(threads: ReadonlyArray<TThread>, binding: WorkspaceBinding): ReadonlyArray<TThread> {
  const state = useWorkspacesStore.getState();
  return filterThreadsForWorkspace(
    threads,
    readProjects(),
    currentWorkspaces(state),
    readScopedWorkspaceChoice(binding),
    useScratchOwners.getState().byEnvironment,
    state.byEnvironment,
  );
}
