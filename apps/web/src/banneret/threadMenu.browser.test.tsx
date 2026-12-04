import "../index.css";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuItem, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { buildThreadActionMenuItems } from "../components/threadActionMenu.logic";
import { dismissContextMenu } from "../contextMenuFallback";
import { createLocalApi } from "../localApi";
import { relayKey } from "./enrolmentStore";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectInside, forEachViewport, windowRect } from "./test/viewports";
import { banneretThreadMenu, threadMenuFor } from "./threadMenu";
import { QuestionDialog } from "./ThreadMoveHost";
import { closeQuestion } from "./threadMoveStore";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });
vi.mock("../state/session", () => ({ readEnvironmentScope: () => true }));

const env = "local" as EnvironmentId;
const remote = "remote" as EnvironmentId;
vi.mock("../state/environments", () => ({
  readEnvironment: (id: EnvironmentId) =>
    id === env ? { label: "Workshop" } : id === remote ? { label: "Studio" } : null,
}));
vi.mock("../state/primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { localEnvironmentIdAtom: Atom.make(() => env) };
});
const linked = [
  { environmentId: "workshop-peer", label: "Test workshop" },
  { environmentId: "library-peer", label: "Test library" },
] as const;
vi.mock("../state/peerLinks", () => ({
  peerLinkEnvironment: { names: () => Atom.make(AsyncResult.success({ links: linked })) },
}));
const project = (id: string, title: string, root: string, extra = {}) => ({
  environmentId: env,
  id: id as ProjectId,
  title,
  workspaceRoot: root,
  ...extra,
});
const projects = [
  project("scratch", "No project", "/scratch", { isScratch: true }),
  project("mine", "Recipe planner", "/me/recipes"),
  project("notes", "Reading notes", "/me/notes"),
  project("co", "Guild platform", "/co/platform"),
  project("co2", "Guild website", "/co/site"),
  project("archive", "Old journal", "/archives/journal", { archivedAt: "2026-01-01T00:00:00Z" }),
  project("scratch", "No project", "/vault/scratch", { environmentId: remote, isScratch: true }),
  project("mine", "Photo library", "/vault/photos", { environmentId: remote }),
];
const moreProjects = [
  project("named-scratch", "No project", "/work/notes"),
  project("legacy", "No project", "/Users/test-user/.t3/scratch", { legacyScratch: true }),
  project("report", "Weekly report", "/home/tester/very-long-workspace-folder/nested/report"),
  project("garden", "Garden plans", "D:\\Users\\Tester\\garden"),
  project("billing", "Billing tools", "/work/billing"),
];
const thread = (id: string, projectId: string, title: string) => ({
  environmentId: env,
  id: id as ThreadId,
  projectId: projectId as ProjectId,
  title,
  archivedAt: null,
  settledAt: null,
  settledOverride: null,
  source: { scratchWorkspaceId: null },
});
const threads = [
  thread("t1", "mine", "Plan the weekly menu"),
  thread("t2", "mine", "Shopping list"),
  thread("t3", "scratch", "Loose ideas"),
  thread("t4", "legacy", "Older loose ideas"),
];
vi.mock("../state/entities", () => ({
  readProjects: () => visibleProjects,
  readProject: (ref: { projectId: string; environmentId: string }) =>
    visibleProjects.find((p) => p.id === ref.projectId && p.environmentId === ref.environmentId) ??
    null,
  readThreadShell: (ref: { threadId: string }) =>
    threads.find((t) => t.id === ref.threadId) ?? null,
  readThreadShells: () => threads,
}));

const base = buildThreadActionMenuItems({
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [],
}) as ReadonlyArray<ContextMenuItem<string>>;

let visibleProjects = projects;

function showMenu(
  input: {
    many?: boolean;
    loose?: boolean;
    legacy?: boolean;
    keyboard?: boolean;
    desktop?: boolean;
    linkedOnly?: boolean;
  } = {},
) {
  visibleProjects = input.many ? [...projects, ...moreProjects] : projects;
  if (input.linkedOnly)
    visibleProjects = visibleProjects.filter((project) => project.environmentId === env);
  const opener = document.createElement("button");
  const threadId = input.legacy ? "t4" : input.loose ? "t3" : "t1";
  opener.textContent = threads.find((thread) => thread.id === threadId)!.title;
  opener.className = "m-4 rounded-md bg-muted px-2 py-1 text-sm text-foreground";
  document.body.append(opener);
  opener.focus();
  const native = vi.fn(async () => null);
  const originalBridge = window.desktopBridge;
  if (input.desktop) {
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { showContextMenu: native },
    });
  }
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [
      {
        id: "company",
        name: "Guild",
        kind: "enterprise",
        projectKeys: [
          `path:${env}:/co/platform`,
          `path:${env}:/co/site`,
          `path:${remote}:/vault/photos`,
        ],
        updatedAt: "2026-12-01T00:00:00Z",
        relay: { origin: "https://relay.example.com", displayName: "Guild" },
      },
    ],
    activeId: null,
  });
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId: env, relayOrigin: PERSONAL_ORIGIN })]: {
        main: "t1" as ThreadId,
        projects: {},
      },
    },
  });
  const menu = banneretThreadMenu({
    environmentId: env,
    threadId: threadId as ThreadId,
  })!;
  const api = createLocalApi();
  if (input.linkedOnly)
    vi.mocked(runAtomCommand).mockResolvedValue(
      AsyncResult.success({ main: null, projects: {} }) as never,
    );
  const result = input.linkedOnly
    ? threadMenuFor(api, { environmentId: env, threadId: threadId as ThreadId }, projects[0]!.id)(
        base as never,
        { x: 24, y: 42 },
        "mouse",
      )
    : api.contextMenu.show(
        [...menu.decorate(base as never), ...menu.items] as ContextMenuItem<string>[],
        { x: 24, y: 42 },
        input.keyboard ? "keyboard" : "mouse",
      );
  return {
    result,
    native,
    opener,
    async runSelection() {
      const selection = await result;
      if (menu.handles(selection)) await menu.run(selection);
    },
    [Symbol.dispose]() {
      dismissContextMenu();
      opener.remove();
      if (input.linkedOnly) vi.mocked(runAtomCommand).mockReset();
      if (input.desktop) {
        if (originalBridge === undefined) Reflect.deleteProperty(window, "desktopBridge");
        else
          Object.defineProperty(window, "desktopBridge", {
            configurable: true,
            value: originalBridge,
          });
      }
    },
  };
}

const moveTo = () => page.getByRole("menuitem", { name: "Move to…" });
const search = () => page.getByRole("searchbox", { name: "Search destinations" });

it("groups destinations by workspace within each machine and shows disabled reasons", async () => {
  using _storage = keepBrowserStorage();
  using menu = showMenu({ loose: true, desktop: true });
  await moveTo().click();
  expect(menu.native).not.toHaveBeenCalled();
  await expect.element(search()).toBeVisible();
  const local = page.getByRole("group", { name: "Workshop · this machine" });
  const away = page.getByRole("group", { name: "Studio" });
  const here = local.getByRole("menuitemradio", { name: "Personal, Workshop", checked: true });
  const other = away.getByRole("menuitem", { name: "No project, Studio" });
  await expect.element(here).toBeDisabled();
  await expect.element(other).toBeDisabled();
  await expect.element(other).toHaveAccessibleDescription("/vault/scratch. Different machine");
  await expect.element(away.getByText("Different machine").first()).toBeVisible();
  await expect
    .element(local.getByRole("menuitem", { name: "Old journal, Workshop" }))
    .toBeDisabled();
  await expect.element(local.getByText("Archived project")).toBeVisible();
  const guild = local.getByRole("group", { name: "Guild" });
  await expect
    .element(guild.getByRole("menuitem", { name: "Guild website, Workshop" }))
    .toBeEnabled();
  await expect.element(local.getByRole("group", { name: "Personal" })).toBeVisible();
  await expect
    .element(
      away
        .getByRole("group", { name: "Guild" })
        .getByRole("menuitem", { name: "Photo library, Studio" }),
    )
    .toBeDisabled();
});

it.each([
  ["No project", 'Move "Plan the weekly menu" to No project?'],
  ["No project (project)", 'Move "Plan the weekly menu" to No project (project)?'],
  ["Guild", 'Move "Plan the weekly menu" to Guild?'],
])("shows a distinct confirmation after selecting %s", async (label, title) => {
  using _storage = keepBrowserStorage();
  using menu = showMenu({ many: true });
  await using screen = await render(<QuestionDialog />);
  vi.mocked(runAtomCommand).mockResolvedValueOnce(
    AsyncResult.success({ mode: "move", endedRoles: [] }) as never,
  );
  try {
    await moveTo().click();
    const destination = page.getByRole("menuitem", { name: `${label}, Workshop`, exact: true });
    await expect.element(destination).toBeEnabled();
    await destination.click();
    await menu.runSelection();
    await expect.element(screen.getByRole("heading", { name: title, exact: true })).toBeVisible();
  } finally {
    closeQuestion();
  }
});

it("focuses search above eight destinations and finds projects by name, full path and machine", async () => {
  using _storage = keepBrowserStorage();
  using _menu = showMenu({ many: true });
  await moveTo().click();
  await expect.element(search()).toHaveFocus();
  await search().fill("garden");
  const garden = page.getByRole("menuitem", { name: "Garden plans, Workshop" });
  await expect.element(garden.getByText("~\\garden")).toBeVisible();
  await expect.element(garden).toHaveAttribute("title", "D:\\Users\\Tester\\garden");
  await search().fill("very-long-workspace-folder");
  const report = page.getByRole("menuitem", { name: "Weekly report, Workshop" });
  await expect.element(report.getByText(/^~.*….*report$/)).toBeVisible();
  await expect
    .element(report)
    .toHaveAttribute("title", "/home/tester/very-long-workspace-folder/nested/report");
  await expect.element(page.getByRole("group", { name: "Guild" })).not.toBeInTheDocument();
  await search().fill("studio");
  await expect.element(page.getByRole("group", { name: "Studio" })).toBeVisible();
  await expect
    .element(page.getByRole("group", { name: "Workshop · this machine" }))
    .not.toBeInTheDocument();
  await search().fill("no-such-project");
  await expect.element(page.getByRole("status")).toHaveTextContent("No matching destinations.");
});

it("opens from the keyboard, navigates filtered rows and restores focus on Escape or selection", async () => {
  using _storage = keepBrowserStorage();
  using menu = showMenu({ many: true, loose: true, keyboard: true });
  await userEvent.keyboard("{End}{ArrowUp}");
  await expect.element(moveTo()).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(search()).toHaveFocus();
  await userEvent.keyboard("studio");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(search()).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(moveTo()).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(search()).toHaveValue("");
  await userEvent.keyboard("garden plans{ArrowDown}");
  const garden = page.getByRole("menuitem", { name: "Garden plans, Workshop" });
  await expect.element(garden).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(search()).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect(menu.result).resolves.toBe("banneret-move:local:project:garden");
  expect(document.activeElement).toBe(menu.opener);
});

it("lists and searches linked machines without an open client connection", async () => {
  using _storage = keepBrowserStorage();
  using _menu = showMenu({ many: true, linkedOnly: true });
  await moveTo().click();
  for (const { label } of linked) {
    await search().fill(label);
    const group = page.getByRole("group", { name: label, exact: true });
    const row = group.getByRole("menuitem", { name: `No project, ${label}` });
    await expect.element(row).toBeDisabled();
    await expect.element(row).toHaveAccessibleDescription("Different machine");
  }
});

it("offers the No project home to a thread in a root the server flags as legacy scratch", async () => {
  using _storage = keepBrowserStorage();
  using _menu = showMenu({ many: true, legacy: true });
  await moveTo().click();
  const local = page.getByRole("group", { name: "Workshop · this machine" });
  await expect
    .element(local.getByRole("menuitem", { name: "No project, Workshop" }))
    .not.toBeDisabled();
  await expect
    .element(local.getByRole("menuitemradio", { name: "Personal, Workshop", checked: true }))
    .toBeDisabled();
  await expect
    .element(local.getByRole("menuitem", { name: "No project (project), Workshop" }))
    .toHaveAttribute("title", "/work/notes");
  await expect.element(local.getByText(/^~.*\.t3/)).not.toBeInTheDocument();
});

forEachViewport("the move picker groups destinations under their machines", async (at) => {
  using _storage = keepBrowserStorage();
  using _menu = showMenu({ many: true, legacy: true, linkedOnly: true });
  await moveTo().click();
  await expect.element(search()).toBeVisible();
  const destination = page.getByRole("menuitem", { name: "Weekly report, Workshop" });
  await expect.element(destination).toBeVisible();
  for (const [label, element] of [
    ["Move to…", moveTo().element()],
    ["Search destinations", search().element()],
    ["Weekly report", destination.element()],
    ["Move destinations", page.getByRole("menu", { name: "Move to…" }).element()],
  ] as const) {
    expectInside(element, windowRect(), label);
  }
  await at.screenshot();

  await search().fill("Test library");
  await expect
    .element(page.getByRole("group", { name: "Test library", exact: true }))
    .toBeVisible();
});

forEachViewport("the thread menu's Orchestrator submenu holds the role items", async (at) => {
  using _storage = keepBrowserStorage();
  using _menu = showMenu();
  const orchestrator = page.getByRole("menuitem", { name: "Orchestrator" });
  await expect.element(orchestrator).toBeVisible();
  await orchestrator.click();
  const retire = page.getByRole("menuitem", { name: "Retire as main orchestrator for Personal" });
  await expect.element(retire).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: "Make my main orchestrator for Guild" }))
    .toBeVisible();
  for (const name of ["Orchestrator", "Retire as main orchestrator for Personal"]) {
    expectInside(page.getByRole("menuitem", { name }).element(), windowRect(), name);
  }
  await at.screenshot();
});
