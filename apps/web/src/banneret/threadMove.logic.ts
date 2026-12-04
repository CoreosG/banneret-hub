// Banneret Hub: what the "Move to…" menu offers and what its questions say.
import {
  type BanneretWorkspace,
  type EndedOrchestratorRole,
  type EnvironmentId,
  type ThreadMovePlan,
} from "@t3tools/contracts";

import type { Project } from "../types";
import { isWorkspaceScratch, workspaceIdForProject } from "./workspaces.logic";

function groupByWorkspace(projects: readonly Project[], workspaces: readonly BanneretWorkspace[]) {
  const groups = new Map<string | null, Project[]>([
    [null, []],
    ...workspaces.map((workspace): [string, Project[]] => [workspace.id, []]),
  ]);
  for (const project of projects) {
    if (isWorkspaceScratch(project)) continue;
    const id = workspaceIdForProject(project, workspaces);
    if (id === undefined) continue;
    const group = groups.get(id);
    if (group) group.push(project);
    else groups.set(id, [project]);
  }

  return [...groups]
    .map(([id, projects]) => ({
      id,
      name:
        id === null
          ? "Personal"
          : (workspaces.find((workspace) => workspace.id === id)?.name ?? "Workspace"),
      projects: projects.sort(
        (a, b) => a.title.localeCompare(b.title) || a.workspaceRoot.localeCompare(b.workspaceRoot),
      ),
    }))
    .sort((a, b) => Number(b.id === null) - Number(a.id === null) || a.name.localeCompare(b.name));
}

export function moveGroups(input: {
  readonly source: EnvironmentId;
  readonly local: EnvironmentId | null;
  readonly projects: ReadonlyArray<Project>;
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
  readonly linkedMachines?: ReadonlyMap<EnvironmentId, string>;
  readonly machineName: (environmentId: EnvironmentId) => string | undefined;
}) {
  const byMachine = new Map<EnvironmentId, Project[]>([[input.source, []]]);
  if (input.local !== null) byMachine.set(input.local, []);
  for (const id of input.linkedMachines?.keys() ?? []) byMachine.set(id, []);
  for (const project of input.projects) {
    const group = byMachine.get(project.environmentId);
    if (group) group.push(project);
    else byMachine.set(project.environmentId, [project]);
  }

  return [...byMachine]
    .map(([environmentId, projects]) => ({
      environmentId,
      name:
        input.machineName(environmentId) ??
        input.linkedMachines?.get(environmentId) ??
        "Unnamed machine",
      isLocal: environmentId === input.local,
      scratch:
        projects.find((project) => project.isScratch && !project.legacyScratch) ??
        projects.find(isWorkspaceScratch),
      workspaces: groupByWorkspace(projects, input.workspaces),
    }))
    .sort((a, b) => Number(b.isLocal) - Number(a.isLocal) || a.name.localeCompare(b.name));
}

const roleSentence = (role: EndedOrchestratorRole) =>
  role.role === "main"
    ? `This thread stops being your main orchestrator for ${role.workspace}.`
    : `This thread stops being the orchestrator of ${role.project}.`;

export const endedRoleLines = (roles: ReadonlyArray<EndedOrchestratorRole>) =>
  roles.map(roleSentence);

/** The question before a move, or before a copy when the thread has a folder of its own. */
export function moveQuestion(input: {
  readonly threadTitle: string;
  readonly targetLabel: string;
  readonly plan: Pick<ThreadMovePlan, "mode" | "endedRoles">;
  readonly keepFolder?: boolean;
}) {
  if (input.plan.mode === "copy")
    return {
      title: `Copy "${input.threadTitle}" into ${input.targetLabel}?`,
      lines: [
        "This thread has work in its own folder, and a move would leave it behind.",
        `The copy is a new thread in ${input.targetLabel} that starts from this conversation. The original stays where it is and links to the copy.`,
      ],
      confirm: "Copy into project",
    };
  return {
    title: `Move "${input.threadTitle}" to ${input.targetLabel}?`,
    lines: [
      input.keepFolder
        ? "It keeps its history and continues in the same folder."
        : "It keeps its history. Its next turn continues from a summary of the conversation, in the new folder.",
      ...endedRoleLines(input.plan.endedRoles),
    ],
    confirm: "Move",
  };
}
