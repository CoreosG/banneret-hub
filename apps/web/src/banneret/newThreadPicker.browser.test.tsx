// Banneret Hub: the New thread picker (Ctrl+Shift+O) follows the active workspace like the sidebar,
// and names each machine's No project row after the machine, never a folder path.
import "../index.css";

import type { BanneretWorkspace } from "@t3tools/contracts";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { CommandPalette } from "../components/CommandPalette";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import type { Project } from "../types";
import { workspaceProjectKey } from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

const PC = EnvironmentId.make("pc");
const MAC = EnvironmentId.make("mac");
const ROOTS: Record<string, string> = {
  [PC]: "C:\\Users\\user-a\\.banneret\\scratch",
  [MAC]: "/Users/user-a/.banneret/scratch",
};

const state = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  startScratchThread: vi.fn(async (_environmentId: string) => undefined),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => state.projects,
  useVisibleThreadShells: () => [],
  useDelegatedUnderParent: () => new Set<string>(),
}));
vi.mock("../hooks/useScratchProject", async (original) => ({
  ...(await original<typeof import("../hooks/useScratchProject")>()),
  useScratchProject: () => ({
    scratchEnvironmentId: () => PC,
    scratchWorkspaceRootFor: (environmentId: string | null) =>
      environmentId === null ? null : (ROOTS[environmentId] ?? null),
    startScratchThread: state.startScratchThread,
    openScratchProject: vi.fn(async () => null),
  }),
}));
vi.mock("../state/environments", { spy: true });

function project(
  environmentId: EnvironmentId,
  id: string,
  title: string,
  workspaceRoot: string,
  flag?: "home" | "legacy",
): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    title,
    workspaceRoot,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
    scripts: [],
    ...(flag === "home" ? { isScratch: true as const } : {}),
    ...(flag === "legacy" ? { legacyScratch: true as const } : {}),
  };
}

const pcHome = project(PC, "pc-home", "No project", ROOTS[PC]!, "home");
const pcLegacy = project(
  PC,
  "pc-legacy",
  "No project",
  "C:\\Users\\user-a\\.t3\\scratch",
  "legacy",
);
const macHome = project(MAC, "mac-home", "No project", ROOTS[MAC]!, "home");
const personalApp = project(PC, "personal-app", "Personal app", "C:\\work\\personal-app");
const clientPortal = project(MAC, "client-portal", "Client portal", "/Users/user-a/client-portal");
// The server never flags a folder a workspace claims as No project, whatever its path.
const claimedFolder = project(MAC, "claimed-folder", "No project", "/Users/user-a/.t3/scratch");

const company: BanneretWorkspace = {
  id: "company",
  name: "Company",
  kind: "enterprise",
  projectKeys: [workspaceProjectKey(clientPortal), workspaceProjectKey(claimedFolder)],
  updatedAt: "2026-11-26T10:00:00.000Z",
};

async function openPicker(activeId: string | null) {
  removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useWorkspacesStore.setState({ byEnvironment: { [PC]: [company] }, local: [], activeId });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(PC);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: PC, label: "Workstation" },
    { environmentId: MAC, label: "Laptop" },
  ]);
  state.projects = [pcHome, pcLegacy, macHome, personalApp, clientPortal, claimedFolder];
  state.startScratchThread.mockClear();
  const screen = await render(<CommandPalette>{null}</CommandPalette>);
  openCommandPalette({ open: "new-thread-in" });
  await expect.element(page.getByPlaceholder("Search...")).toHaveFocus();
  return {
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      useWorkspacesStore.setState({ byEnvironment: {}, local: [], activeId: null });
    },
  };
}

// A project row's name starts with its favicon's initials.
const row = (name: string) =>
  page.getByRole("option", { name: new RegExp(`(?:^|\\s)${name}(?:$| )`) });

describe("New thread picker", () => {
  it("names each machine's No project row after the machine, this machine first", async () => {
    await using _picker = await openPicker(null);

    await expect.element(row("No project · Workstation")).toBeVisible();
    await expect.element(row("No project · Laptop")).toBeVisible();
    const options = [...document.querySelectorAll('[role="option"]')].map(
      (option) => option.textContent ?? "",
    );
    for (const option of options) expect(option).not.toMatch(/scratch|\\Users|\/Users/);
    // This machine's row, which the shortcut starts, then the other machines.
    const noProject = options.flatMap((option, index) =>
      option.startsWith("No project") ? [index] : [],
    );
    expect(noProject).toHaveLength(2);
    expect(noProject[1]).toBe(noProject[0]! + 1);
    expect(options[noProject[0]!]).toMatch(/^No project · Workstation/);
    expect(options[noProject[1]!]).toMatch(/^No project · Laptop/);

    await row("No project · Laptop").click();
    await vi.waitFor(() => expect(state.startScratchThread).toHaveBeenCalledWith(MAC));
  });

  it("lists only Personal projects while Personal is active", async () => {
    await using _picker = await openPicker(null);

    await expect.element(row("Personal app")).toBeVisible();
    await expect.element(row("Client portal")).not.toBeInTheDocument();
    await expect.element(row("No project \\(project\\)")).not.toBeInTheDocument();
  });

  it("lists the company's projects, and every machine's No project, in the company workspace", async () => {
    await using _picker = await openPicker("company");

    await expect.element(row("Client portal")).toBeVisible();
    await expect.element(row("No project \\(project\\)")).toBeVisible();
    await expect.element(row("Personal app")).not.toBeInTheDocument();
    await expect.element(row("No project · Workstation")).toBeVisible();
    await expect.element(row("No project · Laptop")).toBeVisible();

    await row("No project · Workstation").click();
    await vi.waitFor(() => expect(state.startScratchThread).toHaveBeenCalledWith(PC));
  });
});
