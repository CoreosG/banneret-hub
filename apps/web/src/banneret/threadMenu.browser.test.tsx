import "../index.css";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuItem, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { buildThreadActionMenuItems } from "../components/threadActionMenu.logic";
import { dismissContextMenu } from "../contextMenuFallback";
import { createLocalApi } from "../localApi";
import { relayKey } from "./enrolmentStore";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectInside, forEachViewport, windowRect } from "./test/viewports";
import { banneretThreadMenu, threadMenuFor } from "./threadMenu";
import { closeMovePicker, useMovePicker } from "./threadMoveStore";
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

it("Move to… is one plain item, also in a native desktop menu, and opens the picker", async () => {
  using _storage = keepBrowserStorage();
  using menu = showMenu({ desktop: true });
  await expect(menu.result).resolves.toBeNull();
  const items = (
    menu.native.mock.calls[0] as unknown[] | undefined
  )?.[0] as ContextMenuItem<string>[];
  const move = items.find((item) => item.label === "Move to…");
  expect(move).toMatchObject({ id: "banneret-move" });
  expect(move?.children).toBeUndefined();
  await banneretThreadMenu({ environmentId: env, threadId: "t1" as ThreadId })!.run(
    "banneret-move",
  );
  expect(useMovePicker.getState().ref).toEqual({ environmentId: env, threadId: "t1" });
  closeMovePicker();
});

it("the sidebar menu shows Move to… without a submenu", async () => {
  using _storage = keepBrowserStorage();
  using _menu = showMenu({ linkedOnly: true });
  await expect.element(moveTo()).toBeVisible();
  await expect.element(moveTo()).not.toHaveAttribute("aria-haspopup");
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
