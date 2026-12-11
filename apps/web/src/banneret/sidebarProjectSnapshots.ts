export { useSidebarWorkspaceProjects as useScope } from "./useWorkspaceScopedProjects";
// Banneret Hub: the sidebar's project snapshots. No project is per machine: every scratch root a
// machine has (its home, T3 Code's old one, an earlier install's) shares one group named
// "No project · <machine>", never a folder path. This machine's group comes first.
import type { EnvironmentId } from "@t3tools/contracts";

import {
  buildSidebarProjectSnapshots as buildUpstreamSnapshots,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import type { Project } from "../types";
import { isWorkspaceScratch } from "./workspaces.logic";

/** The title the server gives a No project home. */
const HOME_TITLE = "No project";

export function newThreadProjectLabel(
  label: string,
  project: Pick<Project, "isScratch" | "legacyScratch">,
) {
  return label !== HOME_TITLE || isWorkspaceScratch(project) ? label : "No project (project)";
}

/** A machine's No project name, as the sidebar and the New thread picker show it. */
export function noProjectName(
  environmentId: EnvironmentId,
  machines: {
    readonly primaryEnvironmentId: EnvironmentId | null;
    readonly resolveEnvironmentLabel: (environmentId: EnvironmentId) => string | null;
  },
  title = HOME_TITLE,
) {
  const machine =
    machines.resolveEnvironmentLabel(environmentId)?.trim() ||
    (environmentId === machines.primaryEnvironmentId ? "This machine" : "Unnamed machine");
  return `${title} · ${machine}`;
}

type Ordered = Pick<SidebarProjectSnapshot, "displayName" | "environmentPresence" | "isScratch">;

/** The No project groups as one block where the first of them sorts: this machine, then by name. */
export function orderNoProjectGroups<TGroup extends Ordered>(groups: ReadonlyArray<TGroup>) {
  const first = groups.findIndex((group) => group.isScratch);
  if (first < 0) return [...groups];
  const block = groups
    .filter((group) => group.isScratch)
    .toSorted(
      (a, b) =>
        Number(b.environmentPresence === "local-only") -
          Number(a.environmentPresence === "local-only") ||
        a.displayName.localeCompare(b.displayName),
    );
  const rest = groups.filter((group) => !group.isScratch);
  return [...rest.slice(0, first), ...block, ...rest.slice(first)];
}

export const buildSidebarProjectSnapshots = (
  input: Parameters<typeof buildUpstreamSnapshots>[0],
  resolve?: Parameters<typeof buildUpstreamSnapshots>[1],
) => {
  const machines = new Map<EnvironmentId, Array<(typeof input.projects)[number]>>();
  const ordinary = input.projects.filter((project) => {
    if (!isWorkspaceScratch(project)) return true;
    // Every root on the machine joins one group; its home leads so the group opens and copies it.
    const scratch = { ...project, isScratch: true as const, repositoryIdentity: null };
    const projects = machines.get(project.environmentId) ?? [];
    machines.set(
      project.environmentId,
      project.isScratch && !project.legacyScratch ? [scratch, ...projects] : [...projects, scratch],
    );
    return false;
  });
  const machineGroups = [...machines].flatMap(([environmentId, projects]) =>
    buildUpstreamSnapshots({ ...input, projects, groupScratchProjects: true }, resolve).map(
      (group) => ({
        ...group,
        projectKey: `${group.projectKey}:${environmentId}`,
        displayName: noProjectName(environmentId, input, group.displayName),
      }),
    ),
  );
  return orderNoProjectGroups([
    ...machineGroups,
    ...buildUpstreamSnapshots({ ...input, projects: ordinary }, resolve).map(withNewThreadLabel),
  ]);
};

function withNewThreadLabel(group: SidebarProjectSnapshot) {
  const displayName = newThreadProjectLabel(group.displayName, group);
  return displayName === group.displayName ? group : { ...group, displayName };
}

/** The palette offers one No project entry per machine, so every scratch root counts as one. */
export const buildPaletteProjectSnapshots = (
  input: Parameters<typeof buildUpstreamSnapshots>[0],
  ...rest: Parameters<typeof buildUpstreamSnapshots> extends [unknown, ...infer R] ? R : []
) =>
  buildUpstreamSnapshots(
    {
      ...input,
      projects: input.projects.map((project) =>
        isWorkspaceScratch(project) ? { ...project, isScratch: true as const } : project,
      ),
    },
    ...rest,
  ).map(withNewThreadLabel);
