import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { EnvironmentId, ProjectId, type RepositoryIdentity } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { groupSidebarThreadsByProject } from "../components/Sidebar.logic";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import type { Project } from "../types";
import {
  findArchivedProjectOfRepository,
  projectLifecycleItems,
  runProjectLifecycleItem,
  withoutArchivedProjects,
} from "./projectLifecycle";
import { keepSidebarFolder } from "./sidebarQuietProjects";

const environmentId = EnvironmentId.make("machine");

const project = (id: string, archivedAt: string | null = null) =>
  ({
    id: ProjectId.make(id),
    environmentId,
    workspaceRoot: `/work/${id}`,
    archivedAt,
    repositoryIdentity: { canonicalKey: `github.com/example/${id}` } as RepositoryIdentity,
  }) as Project;

const group = (id: string, overrides: Partial<SidebarProjectSnapshot> = {}) =>
  ({
    projectKey: id,
    displayName: id,
    isScratch: false,
    pinned: false,
    archived: false,
    memberProjects: [project(id)],
    memberProjectRefs: [{ environmentId, projectId: ProjectId.make(id) }],
    ...overrides,
  }) as unknown as SidebarProjectSnapshot;

describe("the project menu", () => {
  it("offers Archive and Remove, and neither for No project", () => {
    expect(projectLifecycleItems(group("app"), true).map((item) => item.label)).toEqual([
      "Archive project",
      "Remove project…",
    ]);
    expect(projectLifecycleItems(group("none", { isScratch: true }), true)).toEqual([]);
  });

  it("leaves Archive out where the project cannot be organized", () => {
    expect(projectLifecycleItems(group("app"), false).map((item) => item.label)).toEqual([
      "Remove project…",
    ]);
  });

  it("archives every checkout, or removes the whole project", () => {
    const actions = { archive: vi.fn(), remove: vi.fn() };
    const app = group("app");
    const [archive, remove] = projectLifecycleItems(app, true);
    expect(runProjectLifecycleItem(archive!.id, app, actions)).toBe(true);
    expect(actions.archive).toHaveBeenCalledExactlyOnceWith(app.memberProjects);
    expect(actions.remove).not.toHaveBeenCalled();
    expect(runProjectLifecycleItem(remove!.id, app, actions)).toBe(true);
    expect(actions.remove).toHaveBeenCalledExactlyOnceWith(app);
    expect(runProjectLifecycleItem("copy-path", app, actions)).toBe(false);
  });
});

describe("an archived project", () => {
  const old = group("old", { archived: true });
  const threads = [{ environmentId, projectId: ProjectId.make("old") }];

  it("has no folder with the eye on, even when the sidebar was filtered to it", () => {
    const listed = withoutArchivedProjects(threads, [project("old", "2026-01-01T00:00:00.000Z")]);
    for (const scoped of [false, true]) {
      expect(
        groupSidebarThreadsByProject([old], listed, (candidate) =>
          keepSidebarFolder(candidate, { scoped, showQuiet: true, elsewhere: [], workspaces: [] }),
        ),
      ).toEqual([]);
    }
  });

  it("is not offered by the project pickers", () => {
    expect(pickableProjectGroups([group("app"), old]).map((entry) => entry.projectKey)).toEqual([
      "app",
    ]);
  });

  it("takes its threads out of the sidebar, and only its own", () => {
    const both = [...threads, { environmentId, projectId: ProjectId.make("app") }];
    expect(
      withoutArchivedProjects(both, [project("app"), project("old", "2026-01-01T00:00:00.000Z")]),
    ).toEqual([both[1]]);
  });

  it("is the one a new clone of its repository asks about, on its own machine only", () => {
    const projects = [project("app"), project("old", "2026-01-01T00:00:00.000Z")];
    const find = (url: string, machine: string = environmentId) =>
      findArchivedProjectOfRepository(projects, machine, url)?.id;
    expect(find("git@github.com:example/old.git")).toBe("old");
    expect(find("https://github.com/example/old")).toBe("old");
    expect(find("https://github.com/example/app")).toBeUndefined();
    expect(find("https://github.com/example/old", "other")).toBeUndefined();
    // Once a fresh project holds its folder, there is nothing to bring back.
    const replaced = [
      ...projects,
      { ...project("new"), workspaceRoot: "/work/old", archivedAt: null },
    ];
    expect(
      findArchivedProjectOfRepository(replaced, environmentId, "https://github.com/example/old"),
    ).toBeUndefined();
  });
});
