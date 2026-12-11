import {
  EnvironmentId,
  ProjectId,
  type BanneretWorkspace,
  type LocalApi,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { moveToWorkspace, moveToWorkspaceItem } from "./moveToWorkspace";
import { projectIdentityKeys, projectOwnership } from "./workspaces.logic";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";

const project = {
  id: ProjectId.make("clone"),
  environmentId: EnvironmentId.make("desk"),
  environmentLabel: "Desk",
  title: "Site test clone",
  workspaceRoot: "/projects/clone",
  repositoryIdentity: { canonicalKey: "github.com/example/site", rootPath: "/projects/clone" },
} as SidebarProjectSnapshot["memberProjects"][number];
const group = { isScratch: false, memberProjects: [project] } as unknown as SidebarProjectSnapshot;
const [repoKey] = projectIdentityKeys(project) as [string];
const company: BanneretWorkspace = {
  id: "company",
  name: "Company",
  kind: "enterprise",
  relay: { origin: "https://relay.example", displayName: "Company" },
  projectKeys: [repoKey],
  updatedAt: "2026-11-26T10:00:00.000Z",
};

const apiAnswering = (answer: boolean) => {
  const confirm = vi.fn(async (_message: string) => answer);
  return { api: { dialogs: { confirm } } as unknown as LocalApi, confirm };
};
const owner = () => projectOwnership(project, currentWorkspaces());

afterEach(() => useWorkspacesStore.setState({ local: [], byEnvironment: {} }));

describe("Move to workspace", () => {
  it("is not offered without a workspace", () => {
    expect(moveToWorkspaceItem(group, [])).toBeNull();
  });

  it("offers every choice for a project of unclear ownership", () => {
    expect(
      moveToWorkspaceItem(group, [company])?.children?.map((item) => [item.label, item.disabled]),
    ).toEqual([
      ["Default", false],
      ["Company", false],
    ]);
  });

  it("moves to Default without asking", async () => {
    useWorkspacesStore.setState({ local: [company], byEnvironment: {} });
    const { api, confirm } = apiAnswering(false);
    expect(owner()).toBeNull();
    expect(await moveToWorkspace(api, project, null)).toBe(true);
    expect(owner()).toBeUndefined();
    expect(currentWorkspaces()[0]?.projectKeys).toEqual([repoKey]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("shares with a company only after a confirm that names the folder", async () => {
    useWorkspacesStore.setState({ local: [company], byEnvironment: {} });
    const refused = apiAnswering(false);
    expect(await moveToWorkspace(refused.api, project, "company")).toBe(false);
    expect(owner()).toBeNull();
    expect(refused.confirm).toHaveBeenCalledWith(
      "Share Site test clone with Company?\nDesk · /projects/clone",
    );
    expect(await moveToWorkspace(apiAnswering(true).api, project, "company")).toBe(true);
    expect(owner()?.id).toBe("company");
  });
});
