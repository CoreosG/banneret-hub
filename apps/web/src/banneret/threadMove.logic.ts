// Banneret Hub: what the "Move to…" menu offers and what its questions say.
import type { EndedOrchestratorRole, EnvironmentId, ThreadMovePlan } from "@t3tools/contracts";

import type { Project } from "../types";
export function moveGroups(input: {
  readonly source: EnvironmentId;
  readonly local: EnvironmentId | null;
  readonly projects: ReadonlyArray<Project>;
  readonly machineName: (environmentId: EnvironmentId) => string;
}) {
  const byMachine = new Map<EnvironmentId, Project[]>([[input.source, []]]);
  for (const project of input.projects) {
    const group = byMachine.get(project.environmentId);
    if (group) group.push(project);
    else byMachine.set(project.environmentId, [project]);
  }

  return [...byMachine]
    .map(([environmentId, projects]) => ({
      environmentId,
      name: input.machineName(environmentId),
      isLocal: environmentId === input.local,
      scratch: projects.find((project) => project.isScratch),
      projects: projects
        .filter((project) => !project.isScratch)
        .sort(
          (a, b) =>
            a.title.localeCompare(b.title) || a.workspaceRoot.localeCompare(b.workspaceRoot),
        ),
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
