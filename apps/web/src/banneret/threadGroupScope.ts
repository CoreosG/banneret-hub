// Banneret Hub: one workspace per thread group. Groups join across machines by id, which no single
// machine can check, so the app offers a group only inside the workspace that shows it.
import { readProjects } from "../state/entities";
import { useScratchOwners } from "./scratchOwnership";
import { filterThreadsForWorkspace } from "./workspaces.logic";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";

/** {@link useWorkspaceScopedThreads} outside React: the threads the active workspace lists. */
export function threadsInActiveWorkspace<
  TThread extends Parameters<typeof filterThreadsForWorkspace>[0][number],
>(threads: ReadonlyArray<TThread>): ReadonlyArray<TThread> {
  const state = useWorkspacesStore.getState();
  return filterThreadsForWorkspace(
    threads,
    readProjects(),
    currentWorkspaces(state),
    state.activeId,
    useScratchOwners.getState().byEnvironment,
    state.byEnvironment,
  );
}
