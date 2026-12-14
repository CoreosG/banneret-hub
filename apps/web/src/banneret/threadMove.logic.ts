// Banneret Hub: the places the Move to… picker offers, and what the picker says about them.
import {
  type BanneretWorkspace,
  DEFAULT_WORKSPACE_LABEL,
  type EndedOrchestratorRole,
  type EnvironmentId,
  type ThreadMoveInput,
  type ThreadMovePlan,
} from "@t3tools/contracts";

import type { Project } from "../types";
import { isWorkspaceScratch, workspaceIdForProject } from "./workspaces.logic";

export type MoveTarget = Pick<ThreadMoveInput, "projectId" | "destinationWorkspace">;

export interface MovePlace {
  readonly key: string;
  readonly label: string;
  readonly kind: "none" | "project";
  readonly current: boolean;
  readonly path?: string;
  /** The parent folder, only where two projects of one workspace share a name. */
  readonly folder?: string;
  readonly target: MoveTarget;
}

export interface MoveWorkspace {
  readonly id: string | null;
  readonly name: string;
  /** Why nothing in this workspace can be picked; the picker shows it on the group label. */
  readonly reason?: string;
  readonly places: ReadonlyArray<MovePlace>;
}

const parentFolder = (path: string) =>
  path
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-2) ?? path;

/**
 * Every place on the thread's own machine, by workspace: Personal first, then the others A–Z; in each,
 * No project and then its projects A–Z. Archived projects are left out.
 */
export function movePlaces(input: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
  readonly sourceWorkspace: string | null;
  readonly projects: ReadonlyArray<Project>;
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly enabled: (workspaceId: string | null) => boolean;
  /** Whether this person may move threads between workspaces on this machine. */
  readonly canCrossWorkspaces: boolean;
}): MoveWorkspace[] {
  const { environmentId, project: source, sourceWorkspace } = input;
  const onMachine = input.projects.filter(
    (project) => project.environmentId === environmentId && !project.archivedAt,
  );
  const home =
    onMachine.find((project) => project.isScratch && !project.legacyScratch) ??
    onMachine.find(isWorkspaceScratch);
  const sourceIsScratch = isWorkspaceScratch(source);
  const byWorkspace = new Map<string | null, Project[]>([
    [null, []],
    ...input.workspaces.map((workspace): [string, Project[]] => [workspace.id, []]),
  ]);
  for (const project of onMachine) {
    if (isWorkspaceScratch(project)) continue;
    const id = workspaceIdForProject(project, input.workspaces);
    if (id !== undefined) byWorkspace.get(id)?.push(project);
  }

  return [...byWorkspace]
    .map(([id, projects]): MoveWorkspace => {
      const name =
        id === null
          ? DEFAULT_WORKSPACE_LABEL
          : (input.workspaces.find((w) => w.id === id)?.name ?? "Workspace");
      const here = id === sourceWorkspace;
      const reason = !input.enabled(id)
        ? "Moving threads is off here"
        : !here && !input.canCrossWorkspaces
          ? "Workspace access required"
          : undefined;
      const sorted = [...projects].sort(
        (a, b) => a.title.localeCompare(b.title) || a.workspaceRoot.localeCompare(b.workspaceRoot),
      );
      const names = new Map<string, number>();
      for (const project of sorted) names.set(project.title, (names.get(project.title) ?? 0) + 1);
      const places: MovePlace[] = [
        {
          key: `${id ?? "personal"}:none`,
          label: "No project",
          kind: "none",
          // A thread in an earlier No project root can still move into the home.
          current: here && sourceIsScratch && (home === undefined || home.id === source.id),
          target: here
            ? { projectId: null }
            : {
                projectId: null,
                destinationWorkspace: { environmentId, workspaceId: id ?? "personal" },
              },
        },
        ...sorted.map((project): MovePlace => ({
          key: `${id ?? "personal"}:${project.id}`,
          label: project.title === "No project" ? "No project (project)" : project.title,
          kind: "project",
          current: project.id === source.id,
          path: project.workspaceRoot,
          ...(names.get(project.title)! > 1 ? { folder: parentFolder(project.workspaceRoot) } : {}),
          target: { projectId: project.id },
        })),
      ];
      return { id, name, places, ...(reason ? { reason } : {}) };
    })
    .sort((a, b) => Number(b.id === null) - Number(a.id === null) || a.name.localeCompare(b.name));
}

/** Where Undo sends a thread back to: its project, or No project of the workspace it left. */
export function undoTarget(input: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
  readonly sourceWorkspace: string | null;
  readonly destinationWorkspace: string | null;
}): MoveTarget {
  if (!isWorkspaceScratch(input.project)) return { projectId: input.project.id };
  return input.sourceWorkspace === input.destinationWorkspace
    ? { projectId: null }
    : {
        projectId: null,
        destinationWorkspace: {
          environmentId: input.environmentId,
          workspaceId: input.sourceWorkspace ?? "personal",
        },
      };
}

/** Lowercased text a search matches: the place and its workspace. */
export const placeMatches = (place: MovePlace, workspace: MoveWorkspace, query: string) =>
  query === "" ||
  place.label.toLowerCase().includes(query) ||
  workspace.name.toLowerCase().includes(query);

const roleSentence = (role: EndedOrchestratorRole) =>
  role.role === "main"
    ? `This thread stops being your main orchestrator for ${role.workspace}.`
    : `This thread stops being the orchestrator of ${role.project}.`;

const endedRoleLines = (roles: ReadonlyArray<EndedOrchestratorRole>) => roles.map(roleSentence);

/** The one muted line under a highlighted place: a copy, or a role the move ends. */
export function planNote(plan: Pick<ThreadMovePlan, "mode" | "endedRoles"> | undefined) {
  if (!plan || plan.mode === "refused") return undefined;
  if (plan.mode === "copy") return "Copies the conversation. Files stay in the original folder.";
  return endedRoleLines(plan.endedRoles).join(" ") || undefined;
}
