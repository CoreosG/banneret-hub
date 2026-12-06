// Banneret Hub: the New thread picker (Ctrl+Shift+O) follows the active workspace like the sidebar,
// and names each machine's No project row after the machine, never a folder path.
import "../index.css";

import type { BanneretWorkspace } from "@t3tools/contracts";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { CommandPalette } from "../components/CommandPalette";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  usePrimaryEnvironmentId,
} from "../state/environments";
import type { Project } from "../types";
import { useGroupByMachineStore } from "./newThreadPickerGrouping";
import { expectClickable, expectUnclipped, forEachViewport } from "./test/viewports";
import { workspaceProjectKey } from "./workspaces.logic";
import { useWorkspacesStore } from "./workspacesStore";

const PC = EnvironmentId.make("pc");
const MAC = EnvironmentId.make("mac");
const SERVER = EnvironmentId.make("server");
const BUILDER = EnvironmentId.make("builder");
const ROOTS: Record<string, string> = {
  [PC]: "C:\\Users\\user-a\\.banneret\\scratch",
  [MAC]: "/Users/user-a/.banneret/scratch",
};

const state = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  startScratchThread: vi.fn(async (_environmentId: string) => undefined),
  silent: new Set<string>(),
  /** This machine's links: the machines it names, and how each answered when listed. */
  links: [] as ReadonlyArray<{
    readonly environmentId: string;
    readonly label: string;
    readonly status: "reachable" | "unreachable";
  }>,
}));
vi.mock("../state/peerLinks", async (original) => {
  const actual = await original<typeof import("../state/peerLinks")>();
  return {
    ...actual,
    useLinkedEnvironments: () => new Map(state.links.map((l) => [l.environmentId, l.label])),
  };
});
vi.mock("./pickerLinkHealth", () => ({
  linkHealth: () => Atom.make(AsyncResult.success({ links: state.links })),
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
      environmentId === null || state.silent.has(environmentId)
        ? null
        : (ROOTS[environmentId] ?? null),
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

const GROUP_KEY = "banneret:new-thread-picker:group-by-machine";

async function openPicker(
  activeId: string | null,
  options: {
    readonly linked?: boolean;
    readonly silent?: boolean;
    readonly links?: typeof state.links;
  } = {},
) {
  removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
  localStorage.removeItem(GROUP_KEY);
  useGroupByMachineStore.setState({ on: false });
  state.silent = new Set(options.silent ? [MAC] : []);
  state.links = options.links ?? [];
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue(options.silent ? [PC] : [PC, MAC]);
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useWorkspacesStore.setState({ byEnvironment: { [PC]: [company] }, local: [], activeId });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(PC);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: PC, label: "Workstation" },
    ...(options.linked === false ? [] : [{ environmentId: MAC, label: "Laptop" }]),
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

const groupSwitch = () => page.getByRole("switch", { name: "Group by machine" });
const headings = () =>
  [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent ?? "");

describe("New thread picker, grouped by machine", () => {
  it("shows the switch only while another machine is linked, off by default", async () => {
    {
      await using _picker = await openPicker(null, { linked: false });
      await expect.element(row("Personal app")).toBeVisible();
      await expect.element(groupSwitch()).not.toBeInTheDocument();
    }
    await using _picker = await openPicker(null);
    await expect.element(groupSwitch()).toBeVisible();
    await expect.element(groupSwitch()).not.toBeChecked();
    await expect.element(row("Personal app")).toBeVisible();
    // Flat: the rows name the workspace, never a folder path.
    expect(headings().find((text) => text.includes("Personal app"))).toMatch(
      /Personal app.*Personal/,
    );
    expect(headings().join("\n")).not.toMatch(/C:|\/Users/);
  });

  it("groups by machine with the switch or Alt+G, and remembers the choice", async () => {
    await using _picker = await openPicker("company");
    await groupSwitch().click();
    await expect.element(groupSwitch()).toBeChecked();
    expect(localStorage.getItem(GROUP_KEY)).toBe("1");
    await expect.element(page.getByText("Workstation", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Laptop", { exact: true })).toBeVisible();
    expect(headings().find((text) => text.includes("Client portal"))).toMatch(/Company/);

    await page.getByPlaceholder("Search...").click();
    await userEvent.keyboard("{Alt>}g{/Alt}");
    await expect.element(groupSwitch()).not.toBeChecked();
    expect(localStorage.getItem(GROUP_KEY)).toBeNull();
    await userEvent.keyboard("{Alt>}g{/Alt}");
    await expect.element(groupSwitch()).toBeChecked();
  });

  it("starts the grouped list with this machine, and numbers projects only", async () => {
    await using _picker = await openPicker(null);
    await groupSwitch().click();
    const options = headings();
    expect(options[0]).toMatch(/^No project · Workstation/);
    const laptop = options.findIndex((text) => text.startsWith("No project · Laptop"));
    expect(laptop).toBeGreaterThan(0);
    // Numbered shortcuts follow the shown order, so the first project comes before the next machine.
    expect(options.findIndex((text) => text.includes("Personal app"))).toBeLessThan(laptop);
  });

  it("keeps only the groups a search matches while grouped", async () => {
    await using _picker = await openPicker("company");
    await groupSwitch().click();
    await page.getByPlaceholder("Search...").fill("client");
    await expect.element(row("Client portal")).toBeVisible();
    await expect.element(page.getByText("Workstation", { exact: true })).not.toBeInTheDocument();
    await expect.element(row("No project · Laptop")).not.toBeInTheDocument();
  });

  it("shows the switch for machines known only through this machine's links", async () => {
    await using _picker = await openPicker(null, {
      linked: false,
      links: [
        { environmentId: SERVER, label: "Build server", status: "reachable" },
        { environmentId: BUILDER, label: "Spare builder", status: "unreachable" },
      ],
    });
    await expect.element(row("Personal app")).toBeVisible();
    await expect.element(groupSwitch()).toBeVisible();
    await page.getByPlaceholder("Search...").click();
    await userEvent.keyboard("{Alt>}g{/Alt}");
    await expect.element(groupSwitch()).toBeChecked();
    // This machine's rows, then one quiet line for the machine that does not answer.
    await expect.element(page.getByText("Workstation", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/Not heard from for/)).toBeVisible();
    expect(headings()[0]).toMatch(/^No project · Workstation/);
    const list = page.getByRole("listbox").element().textContent ?? "";
    expect(list.match(/Not heard from for/g)).toHaveLength(1);
    expect(list.indexOf("Spare builder")).toBeGreaterThan(list.indexOf("Personal app"));
    expect(list.indexOf("Not heard from")).toBeGreaterThan(list.indexOf("Spare builder"));
    // This app never lists a link-only machine's projects, so the line promises none.
    await expect
      .element(page.getByText("Linked through Workstation; not answering."))
      .toBeVisible();
    expect(list).not.toContain("show here again");
    // The machine that answers has no projects here and no No project home this client can reach.
    await expect.element(page.getByText("Spare builder", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Build server", { exact: true })).not.toBeInTheDocument();
    await userEvent.keyboard("{Alt>}g{/Alt}");
    await expect.element(groupSwitch()).not.toBeChecked();
    await expect.element(page.getByText(/Not heard from for/)).not.toBeInTheDocument();
  });

  it("keeps an added machine's No project row beside a link-only machine not heard from", async () => {
    await using _picker = await openPicker(null, {
      links: [{ environmentId: BUILDER, label: "Spare builder", status: "unreachable" }],
    });
    await groupSwitch().click();
    // Laptop has no Personal projects, but offers its No project home.
    await expect.element(row("No project · Laptop")).toBeVisible();
    await expect.element(page.getByText("Spare builder", { exact: true })).toBeVisible();
    const list = page.getByRole("listbox").element().textContent ?? "";
    expect(list.match(/Not heard from for/g)).toHaveLength(1);
    expect(list.indexOf("Not heard from")).toBeGreaterThan(list.indexOf("No project · Laptop"));
  });

  it("gives a machine not heard from one line at the end, and hides it in a search", async () => {
    await using _picker = await openPicker(null, { silent: true });
    await groupSwitch().click();
    await expect.element(page.getByText(/Not heard from for/)).toBeVisible();
    await expect
      .element(page.getByText("Its projects show here again when it reconnects."))
      .toBeVisible();
    await expect.element(row("No project · Laptop")).not.toBeInTheDocument();
    await expect.element(row("Client portal")).not.toBeInTheDocument();
    await page.getByPlaceholder("Search...").fill("personal");
    await expect.element(page.getByText(/Not heard from for/)).not.toBeInTheDocument();
  });
});

forEachViewport("the New thread picker, grouped by machine, fits", async (at) => {
  await using _picker = await openPicker(null, { silent: true });
  await groupSwitch().click();
  await expect.element(page.getByText(/Not heard from for/)).toBeVisible();
  await expect.element(row("Personal app")).toBeVisible();
  const dialog = page.getByRole("dialog").element();
  await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
  expectUnclipped(dialog, "picker");
  expectUnclipped(page.getByText(/Not heard from for/).element(), "not heard from line");
  expectClickable(groupSwitch().element(), "Group by machine switch");
  // The dialog keeps its CSS size, as every palette does, and never grows with the window.
  expect(dialog.getBoundingClientRect().height).toBeLessThanOrEqual(560);
  expect(dialog.getBoundingClientRect().width).toBeLessThanOrEqual(640);
  await at.screenshot();
});

forEachViewport(
  "the New thread picker, grouped, with every machine answering, fits",
  async (at) => {
    await using _picker = await openPicker(null);
    await groupSwitch().click();
    await expect.element(row("No project · Laptop")).toBeVisible();
    const dialog = page.getByRole("dialog").element();
    await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
    expectUnclipped(dialog, "picker");
    expectClickable(groupSwitch().element(), "Group by machine switch");
    await at.screenshot();
  },
);
