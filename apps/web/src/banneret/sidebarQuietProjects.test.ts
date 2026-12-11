import { searchThreadList } from "@t3tools/client-runtime/state/thread-list";
import { EnvironmentId, ProjectId, ThreadId, type BanneretWorkspace } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { groupSidebarThreadsByProject } from "../components/Sidebar.logic";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import {
  buildSidebarProjectPickerEntries,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { keepSidebarFolder, quietProjectsKey } from "./sidebarQuietProjects";
import { projectIdentityKeys } from "./workspaces.logic";

const environmentId = EnvironmentId.make("machine");

const group = (id: string, overrides: Partial<SidebarProjectSnapshot> = {}) => {
  const projectId = ProjectId.make(id);
  const member = {
    id: projectId,
    environmentId,
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: { canonicalKey: `github.com/example/${id}`, rootPath: `/projects/${id}` },
  };
  return {
    ...member,
    projectKey: id,
    displayName: id,
    isScratch: false,
    pinned: false,
    archived: false,
    memberProjects: [member],
    memberProjectRefs: [{ environmentId, projectId }],
    ...overrides,
  } as unknown as SidebarProjectSnapshot;
};

const thread = (project: string, settledOverride: "settled" | null) => ({
  id: ThreadId.make(`thread-${project}`),
  environmentId,
  projectId: ProjectId.make(project),
  title: `Fix the ${project} build`,
  branch: null,
  createdAt: "2026-11-26T10:00:00.000Z",
  updatedAt: "2026-11-26T10:00:00.000Z",
  latestUserMessageAt: null,
  latestUserAuthoredMessageAt: null,
  settledOverride,
});

const groups = [group("busy"), group("done"), group("empty")];
const threads = [thread("busy", null), thread("done", "settled")];

/** The folders the sidebar draws: only threads that are not settled go into them. */
const folders = (
  view: Partial<Parameters<typeof keepSidebarFolder>[1]> = {},
  shown: ReadonlyArray<SidebarProjectSnapshot> = groups,
  listed: ReadonlyArray<ReturnType<typeof thread>> = threads,
) =>
  groupSidebarThreadsByProject(
    shown,
    listed.filter((candidate) => candidate.settledOverride !== "settled"),
    (candidate) =>
      keepSidebarFolder(candidate, {
        scoped: false,
        showQuiet: false,
        elsewhere: [],
        workspaces: [],
        ...view,
      }),
  ).map((folder) => folder.group.projectKey);

describe("projects with no active threads", () => {
  it("are hidden by default, whether all settled or empty", () => {
    expect(folders()).toEqual(["busy"]);
  });

  it("all show with the eye on", () => {
    expect(folders({ showQuiet: true })).toEqual(["busy", "done", "empty"]);
  });

  it("show while a thread of theirs is pinned or snoozed, or the sidebar is filtered to them", () => {
    expect(folders({ elsewhere: [thread("done", null)] })).toEqual(["busy", "done"]);
    expect(folders({ scoped: true })).toEqual(["busy", "done", "empty"]);
  });

  it("leave an archived project hidden even with the eye on", () => {
    expect(folders({ showQuiet: true }, [group("old", { archived: true })], [])).toEqual([]);
  });

  it("hide No project with the eye off, and show it with the eye on", () => {
    const noProject = [group("no-project", { isScratch: true })];
    for (const listed of [[thread("no-project", "settled")], []]) {
      expect(folders({}, noProject, listed)).toEqual([]);
      expect(folders({ showQuiet: true }, noProject, listed)).toEqual(["no-project"]);
    }
    expect(folders({}, noProject, [thread("no-project", null)])).toEqual(["no-project"]);
  });

  it("stay visible when their ownership is unclear", () => {
    const [repoKey] = projectIdentityKeys(groups[1]!.memberProjects[0]!) as [string];
    // A company claims the repository and nobody this folder.
    const company: BanneretWorkspace = {
      id: "company",
      name: "Company",
      kind: "enterprise",
      relay: { origin: "https://relay.example", displayName: "Company" },
      projectKeys: [repoKey],
      updatedAt: "2026-11-26T10:00:00.000Z",
    };
    expect(folders({ workspaces: [company] })).toEqual(["busy", "done"]);
  });

  it("are still found by search and by the project picker", () => {
    expect(folders()).not.toContain("done");
    expect(searchThreadList(threads, "done build").titleMatches.map((found) => found.id)).toEqual([
      "thread-done",
    ]);
    expect(
      buildSidebarProjectPickerEntries({ groups, preferredProjectRef: null }).map(
        (entry) => entry.group.projectKey,
      ),
    ).toEqual(["busy", "done", "empty"]);
  });
});

describe("the eye", () => {
  const workspace = (id: string): BanneretWorkspace => ({
    id,
    name: id,
    kind: "solo",
    projectKeys: [],
    updatedAt: "2026-11-26T10:00:00.000Z",
  });
  const workspaces = [workspace("work"), workspace("side")];

  it("is remembered for each workspace on its own", () => {
    setLocalStorageItem(quietProjectsKey("work", workspaces), true, Schema.Boolean);
    const stored = (activeId: string | null) =>
      getLocalStorageItem(quietProjectsKey(activeId, workspaces), Schema.Boolean);
    expect(stored("work")).toBe(true);
    expect(stored("side")).toBeNull();
    expect(stored(null)).toBeNull();
  });

  it("uses Default's choice for a workspace that no longer exists", () => {
    expect(quietProjectsKey("deleted", workspaces)).toBe(quietProjectsKey(null, workspaces));
  });
});
