import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { groupSidebarThreadsByProject } from "../components/Sidebar.logic";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { keepEmptyFolder } from "./projectOrchestrators";

const environmentId = EnvironmentId.make("machine");

const group = (id: string, overrides: Partial<SidebarProjectSnapshot> = {}) => {
  const projectId = ProjectId.make(id);
  return {
    projectKey: id,
    isScratch: false,
    pinned: false,
    archived: false,
    memberProjects: [],
    memberProjectRefs: [{ environmentId, projectId }],
    ...overrides,
  } as unknown as SidebarProjectSnapshot;
};

const thread = (project: string, settledOverride: "settled" | null) => ({
  environmentId,
  projectId: ProjectId.make(project),
  settledOverride,
});

/** The folders the sidebar draws: only threads that are not settled go into them. */
const folders = (
  groups: ReadonlyArray<SidebarProjectSnapshot>,
  threads: ReadonlyArray<ReturnType<typeof thread>>,
) =>
  groupSidebarThreadsByProject(
    groups,
    threads.filter((candidate) => candidate.settledOverride !== "settled"),
    (candidate) => keepEmptyFolder(candidate, false),
  ).map((folder) => folder.group.projectKey);

describe("sidebar folders with nothing active", () => {
  it("keeps a project whose threads are all settled", () => {
    expect(folders([group("app")], [thread("app", "settled"), thread("app", "settled")])).toEqual([
      "app",
    ]);
  });

  it("hides No project when its threads are all settled", () => {
    const noProject = group("no-project", { isScratch: true });
    expect(folders([noProject], [thread("no-project", "settled")])).toEqual([]);
    expect(folders([noProject], [thread("no-project", null)])).toEqual(["no-project"]);
  });

  it("keeps a project with no threads at all", () => {
    expect(folders([group("empty")], [])).toEqual(["empty"]);
  });

  it("leaves an archived project hidden once nothing in it is active", () => {
    expect(folders([group("old", { archived: true })], [thread("old", "settled")])).toEqual([]);
  });
});
