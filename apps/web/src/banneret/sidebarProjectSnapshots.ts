export { useWorkspaceScopedProjects as useScope } from "./useWorkspaceScopedProjects";
// Banneret Hub: the sidebar's project snapshots. Upstream puts every machine's No project home in
// one group. Another group can still read "No project": a folder its server no longer uses as the
// home (such as a database brought from another data directory), or a machine whose config names no
// home. Such twins say where they are.
import {
  buildSidebarProjectSnapshots as buildUpstreamSnapshots,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";

/** The title the server gives a No project home. */
const HOME_TITLE = "No project";

export function newThreadProjectLabel(
  label: string,
  project: Pick<SidebarProjectSnapshot, "isScratch" | "legacyScratch" | "workspaceRoot">,
) {
  if (label !== HOME_TITLE || project.isScratch) return label;
  return project.legacyScratch ? `${label} · ${project.workspaceRoot}` : "No project (project)";
}

type Group = Pick<
  SidebarProjectSnapshot,
  "displayName" | "isScratch" | "memberProjects" | "workspaceRoot"
>;

const machinesOf = (group: Group) =>
  [...new Set(group.memberProjects.flatMap((member) => member.environmentLabel ?? []))]
    .toSorted()
    .join(", ");

function labelNoProjectTwins<TGroup extends Group>(groups: ReadonlyArray<TGroup>): TGroup[] {
  const twins = groups.filter((group) => group.isScratch || group.displayName === HOME_TITLE);
  if (twins.length < 2) return [...groups];
  return groups.map((group) => {
    if (!twins.includes(group)) return group;
    const machines = machinesOf(group);
    const namesIt = machines !== "" && twins.filter((t) => machinesOf(t) === machines).length === 1;
    // On the same machine only the folder differs, and the home keeps the plain name.
    const where = namesIt ? machines : group.isScratch ? null : group.workspaceRoot;
    return where === null ? group : { ...group, displayName: `${group.displayName} · ${where}` };
  });
}

export const buildSidebarProjectSnapshots = (
  input: Parameters<typeof buildUpstreamSnapshots>[0],
  resolve?: Parameters<typeof buildUpstreamSnapshots>[1],
) => {
  const machines = new Map<string, Array<(typeof input.projects)[number]>>();
  const ordinary = input.projects.filter((project) => {
    if (!project.isScratch && !project.legacyScratch) return true;
    const scratch = { ...project, isScratch: true as const, repositoryIdentity: null };
    const projects = machines.get(project.environmentId);
    if (projects) projects.push(scratch);
    else machines.set(project.environmentId, [scratch]);
    return false;
  });
  const machineGroups = [...machines.values()].flatMap((projects) =>
    buildUpstreamSnapshots({ ...input, projects, groupScratchProjects: true }, resolve).map(
      (group) => ({
        ...group,
        projectKey: `${group.projectKey}:${group.environmentId}`,
      }),
    ),
  );
  return labelNoProjectTwins([
    ...machineGroups,
    ...buildUpstreamSnapshots({ ...input, projects: ordinary }, resolve),
  ]).map(withNewThreadLabel);
};

function withNewThreadLabel(group: SidebarProjectSnapshot) {
  const displayName = newThreadProjectLabel(group.displayName, group);
  return displayName === group.displayName ? group : { ...group, displayName };
}

export const buildPaletteProjectSnapshots = (input: Parameters<typeof buildUpstreamSnapshots>[0]) =>
  buildUpstreamSnapshots(input).map(withNewThreadLabel);
