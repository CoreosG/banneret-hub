import "../index.css";

import type { ContextMenuItem, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { buildThreadActionMenuItems } from "../components/threadActionMenu.logic";
import { dismissContextMenu, showContextMenuFallback } from "../contextMenuFallback";
import { relayKey } from "./enrolmentStore";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectInside, forEachViewport, windowRect } from "./test/viewports";
import { banneretThreadMenu } from "./threadMenu";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock("../state/session", () => ({ readEnvironmentScope: () => true }));

const env = "local" as EnvironmentId;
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
];
const thread = (id: string, projectId: string, title: string) => ({
  environmentId: env,
  id: id as ThreadId,
  projectId: projectId as ProjectId,
  title,
  archivedAt: null,
  settledAt: null,
  settledOverride: null,
});
const threads = [
  thread("t1", "mine", "Plan the weekly menu"),
  thread("t2", "mine", "Shopping list"),
  thread("t3", "scratch", "Loose ideas"),
];
vi.mock("../state/entities", () => ({
  readProjects: () => projects,
  readProject: (ref: { projectId: string }) => projects.find((p) => p.id === ref.projectId) ?? null,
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

function showMenu() {
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [
      {
        id: "company",
        name: "Guild",
        kind: "enterprise",
        projectKeys: [`path:${env}:/co/platform`, `path:${env}:/co/site`],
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
  const menu = banneretThreadMenu({ environmentId: env, threadId: "t1" as ThreadId })!;
  void showContextMenuFallback(
    [...menu.decorate(base as never), ...menu.items] as ContextMenuItem<string>[],
    { x: 24, y: 24 },
  );
}

forEachViewport("the thread menu lists Move to… with every workspace's projects", async (at) => {
  using _storage = keepBrowserStorage();
  showMenu();
  const moveTo = page.getByRole("menuitem", { name: "Move to…" });
  await expect.element(moveTo).toBeVisible();
  await moveTo.click();
  await expect.element(page.getByRole("menuitem", { name: "Guild website" })).toBeVisible();
  for (const name of ["Move to…", "Orchestrator", "Guild website"]) {
    const item = page.getByRole("menuitem", { name }).element();
    expectInside(item, windowRect(), name);
  }
  await at.screenshot();
  dismissContextMenu();
});

forEachViewport("the thread menu's Orchestrator submenu holds the role items", async (at) => {
  using _storage = keepBrowserStorage();
  showMenu();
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
  dismissContextMenu();
});
