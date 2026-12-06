// Banneret Hub: the projects a recipe can run in: this workspace's projects on this machine.
import { useProjects } from "../../state/entities";
import { workspaceIdForProject } from "../workspaces.logic";
import { useWorkspaces } from "../workspacesStore";

export interface RecipeProject {
  readonly id: string;
  readonly title: string;
}

export function useRecipeProjects(environmentId: string, workspaceId: string): RecipeProject[] {
  const workspaces = useWorkspaces();
  return useProjects()
    .filter(
      (p) =>
        p.environmentId === environmentId && workspaceIdForProject(p, workspaces) === workspaceId,
    )
    .map((p) => ({ id: p.id, title: p.title }));
}
