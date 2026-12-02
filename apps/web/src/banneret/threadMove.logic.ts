// Banneret Hub: what the "Move to…" menu offers and what its questions say.
import type {
  BanneretWorkspace,
  EndedOrchestratorRole,
  EnvironmentId,
  ProjectId,
  ThreadMovePlan,
} from "@t3tools/contracts";

import type { Project } from "../types";
import { workspaceIdForProject } from "./workspaces.logic";

export interface MoveGroup {
  readonly key: string;
  readonly name: string;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
}

/** The projects of the thread's machine, by workspace: Personal first, then the others by name. */
export function moveGroups(input: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<Project>;
  readonly workspaces: ReadonlyArray<BanneretWorkspace>;
}): ReadonlyArray<MoveGroup> {
  const byWorkspace = new Map<string | null, Project[]>();
  for (const project of input.projects) {
    if (project.environmentId !== input.environmentId || project.isScratch) continue;
    if (project.archivedAt) continue;
    const owner = workspaceIdForProject(project, input.workspaces);
    byWorkspace.set(owner, [...(byWorkspace.get(owner) ?? []), project]);
  }
  const named = (id: string | null) =>
    id === null ? "Personal" : (input.workspaces.find((w) => w.id === id)?.name ?? "Workspace");
  return [...byWorkspace.entries()]
    .toSorted(([a], [b]) => (a === null ? -1 : b === null ? 1 : named(a).localeCompare(named(b))))
    .map(([id, projects]) => ({
      key: id ?? "personal",
      name: named(id),
      projects: projects
        .map((project) => ({ id: project.id, title: project.title }))
        .toSorted((a, b) => a.title.localeCompare(b.title)),
    }));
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
      "It keeps its history. Its next turn continues from a summary of the conversation, in the new folder.",
      ...endedRoleLines(input.plan.endedRoles),
    ],
    confirm: "Move",
  };
}
