import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  BANNERET_RELAY_WS_METHODS,
  BANNERET_WORKSPACES_WS_METHODS,
  mergeBanneretWorkspaces,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  WS_METHODS,
  type BanneretWorkspace,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  answerRpc,
  ENVIRONMENT_ID,
  PROJECT_ID,
  removeProject,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { AppRoot } from "../AppRoot";
import { openCommandPalette } from "../commandPaletteBus";
import { startMainAppLocationTracking } from "../components/sidebar/mainAppLocation";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { addProjectToMachine } from "../lib/addProjectToMachine";
import { getRouter } from "../router";
import { __reloadTabsForTests, keep, useTabsStore } from "./tabs/tabsStore";
import { __reloadWorkspaceTabsForTests } from "./tabs/workspaceTabsStore";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  currentWorkspaces,
  openWorkspaceDialog,
  setActiveWorkspace,
  useWorkspacesStore,
} from "./workspacesStore";

// App imports start primary discovery, so its HTTP fixture must already be installed.
await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } = await import("../../test/fakeEnvironment");
  installFakeEnvironment([threadWithHistory("thread-removed", 1)], {
    extraProjects: [{ id: "project-other" as never, title: "other" }],
    newProjectsRoot: "/workspace/new",
    scratchWorkspaceRoot: "/workspace/scratch",
  });
});

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Once for the file: a resize still under way leaves the next test's clicks outside the viewport.
await page.viewport(1280, 800);

const AT = "2026-03-17T19:12:28.000Z";
const RELAY = "https://relay.example";
const shell = (id: ProjectId, workspaceRoot: string): OrchestrationProjectShell => ({
  id,
  title: workspaceRoot.split("/").at(-1)!,
  workspaceRoot,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: AT,
  updatedAt: AT,
});
const pathKey = (root: string) => `path:${ENVIRONMENT_ID}:${root}`;
const workspace = (
  id: string,
  name: string,
  extra: Partial<BanneretWorkspace> = {},
): BanneretWorkspace => ({ id, name, kind: "solo", projectKeys: [], updatedAt: AT, ...extra });

const button = (name: string) => page.getByRole("button", { name, exact: true });

it("switching in Settings or editing a workspace never strands a chat, and new clones join it", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  let stored = [
    workspace("work", "Work", { projectKeys: [pathKey("/workspace/render")] }),
    workspace("client", "Client"),
    workspace("company", "Company", {
      kind: "enterprise",
      relay: { origin: RELAY, displayName: "Company" },
    }),
  ];
  stack.use(
    answerRpc(BANNERET_WORKSPACES_WS_METHODS.list, () => Effect.succeed({ workspaces: stored })),
  );
  stack.use(
    answerRpc(
      BANNERET_WORKSPACES_WS_METHODS.put,
      (input: { workspaces: ReadonlyArray<BanneretWorkspace> }) =>
        Effect.sync(() => {
          stored = mergeBanneretWorkspaces(stored, input.workspaces);
          return { workspaces: stored };
        }),
    ),
  );
  stack.use(
    answerRpc(BANNERET_RELAY_WS_METHODS.status, () =>
      Effect.succeed({
        machine: { environmentId: ENVIRONMENT_ID, hostname: "desk", hubVersion: "1.0.0" },
        enrolments: [
          {
            state: "configured",
            workspaceId: "company",
            relayOrigin: RELAY,
            me: {
              id: "p1",
              login: "demo",
              role: { id: "founder", name: "Founder" },
              admission: "member",
              permissions: ["relay.admin"],
            },
          },
        ],
      }),
    ),
  );
  // The first clone's project reaches the shell, so the link can open it.
  const cloned = Deferred.makeUnsafe<OrchestrationProjectShell>();
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
      Stream.make(
        {
          kind: "snapshot" as const,
          snapshot: {
            schemaVersion: 1 as const,
            snapshotSequence: 1,
            projects: [shell(PROJECT_ID, "/workspace/render")],
            threads: [],
            archivedThreads: [],
          },
        },
        { kind: "synchronized" as const },
      ).pipe(
        Stream.concat(
          Stream.fromEffect(Deferred.await(cloned)).pipe(
            Stream.map((project) => ({ kind: "project.updated" as const, sequence: 2, project })),
          ),
        ),
        Stream.concat(Stream.never),
      ),
    ),
  );
  // A folder that already has a project keeps its id; any other clone makes the one asked for.
  stack.use(
    answerRpc(
      WS_METHODS.projectCloneStart,
      (input: { projectId: ProjectId; destinationPath: string; remoteUrl: string }) => {
        const existing = input.destinationPath === "/workspace/render";
        const projectId = existing ? PROJECT_ID : input.projectId;
        return Deferred.succeed(cloned, shell(projectId, input.destinationPath)).pipe(
          Effect.as({
            projectId,
            cwd: input.destinationPath,
            remoteUrl: input.remoteUrl,
            repository: null,
          }),
        );
      },
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setActiveWorkspace("work");
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  // The app starts this itself: it is what closing Settings returns to.
  stack.defer(startMainAppLocationTracking(router));
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  const path = () => router.state.location.pathname;
  const activeId = () => useWorkspacesStore.getState().activeId;
  const projectKeys = (id: string) =>
    currentWorkspaces().find((entry) => entry.id === id)?.projectKeys;
  const emptyState = button("Start without a project");
  const switchQuestion = page.getByText(/Switch workspace\?/);
  const projectDraft = page.getByRole("heading", { name: /What should we build in/ });
  await expect.poll(path, { timeout: 10_000 }).toMatch(/^\/draft\//);
  const chat = path();
  // Settings returns to the last resolved route, which can trail what is on screen.
  const chatShown = async () => {
    await expect.element(projectDraft).toBeVisible();
    await expect.poll(() => router.state.resolvedLocation?.pathname).toBe(chat);
  };
  await chatShown();
  const openChat = async () => {
    setActiveWorkspace("work");
    await router.navigate({ href: chat });
    await chatShown();
  };
  const closeSettingsOntoEmptyState = async () => {
    await button("Close").click();
    await expect.poll(path, { timeout: 10_000 }).toBe("/");
    await expect.element(emptyState).toBeVisible();
    await expect.element(switchQuestion).not.toBeInTheDocument();
  };

  // Roles' Switch stays in Settings, and closing lands in the company, not on Work's chat.
  await router.navigate({ to: "/settings/accounts" });
  await button("Switch to Company").click();
  await expect.poll(activeId).toBe("company");
  expect(path()).toBe("/settings/accounts");
  await closeSettingsOntoEmptyState();

  // So does the command palette's Switch workspace.
  await openChat();
  await router.navigate({ to: "/settings/general" });
  openCommandPalette({ query: "Switch workspace" });
  await page.getByRole("option", { name: /Switch workspace/ }).click();
  await page.getByRole("option", { name: "Client" }).click();
  await expect.poll(activeId).toBe("client");
  expect(path()).toBe("/settings/general");
  await closeSettingsOntoEmptyState();

  // Taking the open chat's project out of its workspace leaves for the empty state.
  await openChat();
  openWorkspaceDialog({ kind: "manage", workspaceId: "work" });
  await page.getByRole("checkbox", { name: /render/ }).click();
  await button("Save").click();
  await expect.poll(path, { timeout: 10_000 }).toBe("/");
  await expect.element(emptyState).toBeVisible();
  expect(activeId()).toBe("work");

  // A repository cloned from a link joins the workspace it was opened in.
  setActiveWorkspace("client");
  await router.navigate({ href: "/new?repo=example/tool&prompt=Hello" });
  await button("Clone example/tool").click();
  await expect.poll(path, { timeout: 10_000 }).toMatch(/^\/draft\//);
  expect(projectKeys("client")).toEqual([pathKey("/workspace/new/tool")]);
  await expect.element(switchQuestion).not.toBeInTheDocument();

  // So does Add project to machine, unless the folder already had a project.
  const addToMachine = (destinationPath: string) =>
    addProjectToMachine({
      source: { environmentId: ENVIRONMENT_ID, cwd: "/workspace/render" },
      subdirectory: "",
      target: { environmentId: ENVIRONMENT_ID, label: "desk" },
      projectId: ProjectId.make(`requested-${destinationPath.split("/").at(-1)}`),
      title: "copy",
      remoteUrl: "https://github.com/example/render.git",
      destinationPath,
      files: [],
    });
  await addToMachine("/workspace/render");
  await addToMachine("/workspace/copy");
  expect(projectKeys("client")).toEqual([
    pathKey("/workspace/copy"),
    pathKey("/workspace/new/tool"),
  ]);
});

it("drops a removed project's chats, and Cancel on the switch prompt never reopens Settings", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  __reloadWorkspaceTabsForTests();
  __reloadTabsForTests();
  stack.use(
    answerRpc(BANNERET_WORKSPACES_WS_METHODS.list, () =>
      Effect.succeed({
        workspaces: [workspace("side", "Side", { projectKeys: [pathKey("/workspace/render")] })],
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.projectsMutate, (input: { projectId: ProjectId }) =>
      Effect.promise(() => removeProject(input.projectId)),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const drafts = useComposerDraftStore.getState();
  const defaultDraft = DraftId.make("draft-default");
  const removedDraft = DraftId.make("draft-removed");
  drafts.setProjectDraftThreadId(
    scopeProjectRef(ENVIRONMENT_ID, ProjectId.make("project-other")),
    defaultDraft,
  );
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), removedDraft);
  setActiveWorkspace(null);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${defaultDraft}`] }));
  await router.load();
  stack.defer(startMainAppLocationTracking(router));
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  const path = () => router.state.location.pathname;
  const tabHrefs = () => useTabsStore.getState().tabs.map((tab) => tab.href);
  const switchQuestion = page.getByText(/Switch workspace\?/);
  const projectDraft = page.getByRole("heading", { name: /What should we build in/ });
  const emptyState = button("Start without a project");
  const open = async (href: string) => {
    await router.navigate({ href });
    await expect.poll(() => router.state.resolvedLocation?.pathname).toBe(href);
    await expect.poll(tabHrefs).toContain(href);
    keep(useTabsStore.getState().activeId!);
  };
  await expect.element(projectDraft).toBeVisible();
  await open(`/draft/${defaultDraft}`);
  setActiveWorkspace("side");
  await open(`/draft/${removedDraft}`);
  const thread = `/${ENVIRONMENT_ID}/thread-removed`;
  await open(thread);
  await expect.element(page.getByText("thread-removed: question 0")).toBeVisible();

  // Opening a chat of another workspace from Settings, then cancelling, goes back to this one.
  await router.navigate({ to: "/settings/general" });
  await expect.element(button("Close")).toBeVisible();
  await expect.poll(() => router.state.resolvedLocation?.pathname).toBe("/settings/general");
  await router.navigate({ href: `/draft/${defaultDraft}` });
  await expect.element(button("Close")).not.toBeInTheDocument();
  await expect.element(switchQuestion).toBeVisible();
  await button("Cancel").click();
  await expect.poll(path, { timeout: 10_000 }).toBe(thread);
  await expect.element(switchQuestion).not.toBeInTheDocument();

  // Removing the open chat's project drops its chats; closing Settings lands on the empty state.
  await router.navigate({
    to: "/settings/projects",
    search: { project: `${ENVIRONMENT_ID}:/workspace/render` },
  });
  await button("Remove project").click();
  await button("Confirm").click();
  await expect.poll(tabHrefs, { timeout: 10_000 }).toEqual([`/draft/${defaultDraft}`]);
  await button("Close").click();
  await expect.poll(path, { timeout: 10_000 }).toBe("/");
  await expect.element(emptyState).toBeVisible();
  await expect.element(switchQuestion).not.toBeInTheDocument();

  // Back to a removed chat does not leave a blank pane.
  await router.navigate({ href: `/draft/${removedDraft}` });
  await expect.poll(path, { timeout: 10_000 }).toBe("/");

  // Cancel on the remaining tab's prompt stays here.
  await page.getByRole("tab", { name: "New thread" }).click();
  await expect.element(switchQuestion).toBeVisible();
  await button("Cancel").click();
  await expect.poll(path, { timeout: 10_000 }).toBe("/");
  await expect.element(emptyState).toBeVisible();
  await expect.element(switchQuestion).not.toBeInTheDocument();
});
