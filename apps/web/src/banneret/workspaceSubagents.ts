import { useScopedWorkspaceChoice } from "./workspaceScope";
import { useScratchOwners } from "./scratchOwnership";
import { useWorkspaces } from "./workspacesStore";
import { effectiveWorkspaceId } from "./workspaces.logic";
import { deriveThreadSubagentsOverview } from "@t3tools/client-runtime/state/thread-subagents";
import { threadPlace, type ThreadPlace } from "./orchestratorSurface/inWorkspace";

export function workspaceSubagents(
  input: Parameters<typeof deriveThreadSubagentsOverview>[0],
  environmentId: string,
  place: (environmentId: string, threadId: string) => ThreadPlace,
) {
  const projection = input.projection;
  // A remote task can exist without a local shell. A local task can also be
  // present twice, once in the family and once in the parent's projection.
  return deriveThreadSubagentsOverview({
    ...input,
    projection: projection && {
      ...projection,
      subagents: projection.subagents.filter(
        ({ remoteChild }) =>
          !remoteChild || place(remoteChild.environmentId, remoteChild.threadId) !== "other",
      ),
    },
    isThreadHidden: (id) => input.isThreadHidden?.(id) || place(environmentId, id) === "other",
  });
}

export function useWorkspaceSubagents(
  input: Parameters<typeof workspaceSubagents>[0],
  environmentId: string,
) {
  const workspaces = useWorkspaces();
  const owners = useScratchOwners((state) => state.byEnvironment);
  const active = effectiveWorkspaceId(useScopedWorkspaceChoice(), workspaces);
  return workspaceSubagents(input, environmentId, (env, id) =>
    threadPlace(env, id, active, workspaces, owners),
  );
}
