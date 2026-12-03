import "../../index.css";
import { EnvironmentId, ProjectId, type ContextMenuItem } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useOptionalSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  resolveSettingsScope,
  type SettingsScopeSearch,
} from "../../components/settings/settingsScope";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import { SetupSyncSettings } from "./Settings";
import { projectSetupMenu } from "./SidebarProjectSetupSync";

const environmentId = EnvironmentId.make("desk");
const project: Project = {
  id: ProjectId.make("notes"),
  workspaceRoot: "/workspace/notes",
  title: "Field Notes",
  environmentId,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const group: SidebarProjectSnapshot = {
  ...project,
  projectKey: "notes-project",
  displayName: "Field Notes",
  groupedProjectCount: 1,
  environmentPresence: "local-only",
  allRemoteMembersAreDesktopLocal: false,
  allRemoteMembersAreWsl: false,
  memberProjects: [{ ...project, physicalProjectKey: "notes-checkout", environmentLabel: "Desk" }],
  memberProjectRefs: [{ environmentId, projectId: project.id }],
  remoteEnvironmentLabels: [],
  pinned: false,
  archived: false,
};

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useSearch: (() => ({})) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProject: (ref) => (ref?.projectId === project.id ? project : null),
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => environmentId,
}));
vi.mock(import("../../components/settings/SettingsScopeContext"), { spy: true });

it.each([1, 7])("opens the setup sync project picker with %s projects", async (count) => {
  const groups = [
    group,
    ...Array.from({ length: count - 1 }, (_, index) => ({
      ...group,
      projectKey: `project-${index}`,
      displayName: `Project ${index}`,
    })),
  ];
  function Example() {
    const [search, selectScope] = useState<SettingsScopeSearch>({});
    vi.mocked(useOptionalSettingsScope).mockReturnValue({
      search,
      selectScope,
      groups,
      connectedEnvironments: [],
      environments: [],
      targets: [],
      scope: resolveSettingsScope(search, groups, [{ environmentId, label: "Desk" }]),
      singleEnvironment: true,
    } as never);
    return <SetupSyncSettings />;
  }

  try {
    await using screen = await render(<Example />);
    await screen.getByRole("button", { name: "Choose a project to sync it separately" }).click();
    await page.getByRole(count > 6 ? "option" : "menuitemradio", { name: "Field Notes" }).click();
    await expect
      .element(screen.getByRole("switch", { name: "Sync project agent setup" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("switch", { name: "Sync global agent setup" }))
      .not.toBeInTheDocument();
  } finally {
    vi.mocked(useOptionalSettingsScope).mockReset();
  }
});

it("opens sync for the checkout represented by the sidebar project row", async () => {
  const show = vi.fn(async (_items: readonly ContextMenuItem<string>[]) => "agent-setup-sync");
  const navigate = vi.fn();
  const openMenu = projectSetupMenu({ contextMenu: { show } } as never, group, navigate);
  await openMenu([], { x: 0, y: 0 }, "mouse");
  expect(show.mock.calls[0]?.[0]).toContainEqual({
    id: "agent-setup-sync",
    label: "Sync agent setup",
  });
  expect(navigate).toHaveBeenCalledWith({
    to: "/settings/agent-setup-sync",
    search: { project: group.projectKey, checkout: "notes-checkout", machine: environmentId },
  });
});
