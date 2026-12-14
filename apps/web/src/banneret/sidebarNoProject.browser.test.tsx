// Banneret Hub: "No project" in the sidebar across machines. Each machine with No project threads
// has one folder named after it, this machine's first; its scratch roots share that folder. The
// sidebar sits in its frame, at the default width the app gives it.
import "../index.css";

import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { projectOwnership, workspaceProjectKey } from "./workspaces.logic";
import { currentWorkspaces, useWorkspacesStore } from "./workspacesStore";
import { render } from "../../test/render";
import Sidebar from "../components/Sidebar";
import { Sidebar as SidebarFrame, SidebarProvider } from "../components/ui/sidebar";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useProjects, useQuietThreadShells } from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import {
  expectClickable,
  expectInside,
  expectNoOverlap,
  expectNoPageScroll,
  forEachViewport,
  numbered,
  windowRect,
} from "./test/viewports";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../components/sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

// The desktop sidebar: below 768px it is a sheet that starts closed.
await page.viewport(900, 700);

const PC = EnvironmentId.make("pc");
const MAC = EnvironmentId.make("mac");
const WSL = EnvironmentId.make("wsl");
const LABELS = { [PC]: "PC", [MAC]: "Mac", [WSL]: "WSL" } as Record<EnvironmentId, string>;

function noProject(
  environmentId: EnvironmentId,
  id: string,
  workspaceRoot: string,
  kind: "home" | "legacy",
): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    title: "No project",
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    ...(kind === "home" ? { isScratch: true as const } : {}),
    ...(kind === "legacy" ? { legacyScratch: true as const } : {}),
  };
}

/** Folders and rows stay inside the sidebar, one per line; a name too long ends in an ellipsis. */
function expectSidebarLayout() {
  expectNoPageScroll();
  const frame = document.querySelector('[data-slot="sidebar-container"]')!.getBoundingClientRect();
  expect([frame.left, frame.top, frame.width, frame.bottom]).toEqual([
    0,
    0,
    256,
    window.innerHeight,
  ]);
  const rows = [...document.querySelectorAll("[data-sidebar-row]")];
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expectInside(row, frame, "a sidebar row");
  expectNoOverlap(numbered("sidebar row", rows));
  for (const folder of document.querySelectorAll('[data-testid="sidebar-project-folder"]')) {
    const button = folder.querySelector("button")!;
    const name = button.querySelector<HTMLElement>(".truncate")!;
    const chevron = button.querySelector(":scope > svg:last-child")!;
    expectInside(name, button.getBoundingClientRect(), "the folder name");
    expectNoOverlap({ "the folder name": name, "the chevron": chevron });
    expectClickable(button, "the folder");
    if (name.scrollWidth > name.clientWidth) {
      expect(getComputedStyle(name).textOverflow).toBe("ellipsis");
      // Machine names this short are never cut.
      expect(name.textContent).not.toMatch(/· (PC|Mac|WSL)$/);
    }
  }
}

async function expectFolderMenu() {
  const button = document.querySelector<HTMLElement>(
    '[data-testid="sidebar-project-folder"] button',
  )!;
  await userEvent.click(button, { button: "right" });
  await expect.element(page.getByRole("menu")).toBeVisible();
  await vi.waitFor(() => {
    expectInside(page.getByRole("menu").element(), windowRect(), "the folder menu");
    expectClickable(
      page.getByRole("menuitem", { name: "Project settings" }).element(),
      "Project settings",
    );
  });
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
}

async function folderNames(
  primary: EnvironmentId,
  projects: ReadonlyArray<Project>,
  /** Runs while the sidebar is up. */
  whileShown?: () => Promise<void>,
  /** Projects listed here have no threads. */
  empty: ReadonlyArray<Project> = [],
) {
  const stack = new DisposableStack();
  const previous = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true });
  const machines = [...new Set([primary, ...projects.map((project) => project.environmentId)])];
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(primary);
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue(machines);
  vi.mocked(useEnvironmentIdentities).mockReturnValue(
    machines.map((environmentId) => ({
      environmentId,
      label: LABELS[environmentId],
    })) as ReturnType<typeof useEnvironmentIdentities>,
  );
  vi.mocked(useProjects).mockReturnValue([...projects, ...empty] as Project[]);
  vi.mocked(useQuietThreadShells).mockReturnValue(
    projects.map((project) => {
      const thread = makeThreadFixture({
        environmentId: project.environmentId,
        id: ThreadId.make(`thread-${project.id}`),
        projectId: project.id,
        title: `Work in ${project.id}`,
      });
      // Personal, so the threads need no workspace list from their machines.
      return { ...thread, source: { ...thread.source, scratchWorkspaceId: null } };
    }),
  );
  const screen = await render(
    <SidebarProvider>
      <SidebarFrame side="left" collapsible="offcanvas">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarFrame>
    </SidebarProvider>,
  );
  await expect.element(screen.getByTestId("sidebar-project-folder").first()).toBeVisible();
  await vi.waitFor(expectSidebarLayout);
  await whileShown?.();
  const names = [...document.querySelectorAll('[data-testid="sidebar-project-folder"]')].map(
    (folder) => folder.querySelector("button .truncate")!.textContent,
  );
  await expectFolderMenu();
  await screen.unmount();
  stack.dispose();
  return names;
}

const windowsHome = noProject(PC, "pc-home", "C:\\Users\\user-a\\.banneret\\scratch", "home");
const windowsLegacy = noProject(PC, "pc-legacy", "C:\\Users\\user-a\\.t3\\scratch", "legacy");
// An earlier install's home, which the server flags like T3 Code's old one.
const windowsEarlier = noProject(PC, "pc-old", "D:\\Users\\user-a\\.banneret\\scratch", "legacy");
const macHome = noProject(MAC, "mac-home", "/Users/user-a/.banneret/scratch", "home");
const macLegacy = noProject(MAC, "mac-old", "/Users/user-a/.t3/scratch", "legacy");
const wslHome = noProject(WSL, "wsl-home", "/home/user-a/.banneret/scratch", "home");

// The tested report: a Windows machine with two scratch roots, a Mac, and a machine with no threads.
forEachViewport(
  "No project folders name their machines and stay inside the sidebar",
  async (at) => {
    await folderNames(PC, [windowsLegacy, windowsEarlier, macHome], () => at.screenshot(), [
      wslHome,
    ]);
  },
);

it("settles an unassigned checkout through the sidebar project menu", async () => {
  using stack = new DisposableStack();
  const before = useWorkspacesStore.getState();
  stack.defer(() => useWorkspacesStore.setState(before));
  const project: Project = {
    id: ProjectId.make("site"),
    environmentId: PC,
    title: "Site",
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    workspaceRoot: "/projects/site",
    repositoryIdentity: {
      canonicalKey: "github.com/example/site",
      rootPath: "/projects/site",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/example/site.git",
      },
    },
  };
  useWorkspacesStore.setState({
    activeId: null,
    byEnvironment: {},
    local: [
      {
        id: "company",
        name: "Company",
        kind: "enterprise",
        relay: { origin: "https://relay.example", displayName: "Company" },
        projectKeys: [workspaceProjectKey(project)],
        updatedAt: "2026-11-26T10:00:00.000Z",
      },
    ],
  });
  expect(projectOwnership(project, currentWorkspaces())).toBeNull();
  await folderNames(PC, [project], async () => {
    const warning = page.getByRole("button", { name: /Unassigned/ });
    warning.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Open project menu" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menu")).toBeVisible();
    const actions = Array.from(document.querySelectorAll('[role="menuitem"]:not([disabled])'));
    const move = page.getByRole("menuitem", { name: "Move to workspace" });
    const index = actions.indexOf(move.element());
    expect(index).toBeGreaterThanOrEqual(0);
    await userEvent.keyboard("{Home}" + "{ArrowDown}".repeat(index));
    await expect.element(move).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(page.getByRole("menuitem", { name: "Default", exact: true }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    expect(projectOwnership(project, currentWorkspaces())).toBeNull();
    await expect.element(warning).toHaveFocus();
    await warning.click();
    await page.getByRole("button", { name: "Open project menu" }).click();
    await userEvent.hover(page.getByRole("menuitem", { name: "Move to workspace" }));
    await page.getByRole("menuitem", { name: "Default", exact: true }).click();
    await expect.element(warning).not.toBeInTheDocument();
    expect(projectOwnership(project, currentWorkspaces())).toBeUndefined();
  });
});

describe("No project folders across machines", () => {
  it("merges every scratch root on a machine into one folder named after it", async () => {
    expect(
      await folderNames(PC, [windowsLegacy, windowsEarlier], async () => {
        await expect.element(page.getByText("Work in pc-legacy", { exact: true })).toBeVisible();
        await expect.element(page.getByText("Work in pc-old", { exact: true })).toBeVisible();
      }),
    ).toEqual(["No project · PC"]);
  });

  it("names the machine when it is the only one, on macOS too", async () => {
    expect(await folderNames(MAC, [macHome, macLegacy])).toEqual(["No project · Mac"]);
  });

  it("puts this machine first and the others by name", async () => {
    expect(await folderNames(PC, [wslHome, macHome, windowsHome])).toEqual([
      "No project · PC",
      "No project · Mac",
      "No project · WSL",
    ]);
  });

  it("never shows a folder path", async () => {
    const names = await folderNames(MAC, [windowsHome, windowsLegacy, macLegacy]);
    expect(names).toEqual(["No project · Mac", "No project · PC"]);
    for (const name of names) expect(name).not.toMatch(/[\\/]/);
  });

  it("hides an empty No project folder even when it is pinned", async () => {
    const pinned = { ...windowsHome, pinnedAt: "2026-01-02T00:00:00.000Z" };
    expect(await folderNames(PC, [macHome], undefined, [pinned])).toEqual(["No project · Mac"]);
  });

  it("hides a machine whose No project has no threads", async () => {
    expect(await folderNames(PC, [macHome], undefined, [windowsHome, wslHome])).toEqual([
      "No project · Mac",
    ]);
  });
});
