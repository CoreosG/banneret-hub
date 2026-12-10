// A file of its own: the app's atom registry is global, so a test mounted after another one in
// the same page keeps that one's connection and project list.
import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  BANNERET_WORKSPACES_WS_METHODS,
  ProjectId,
  WS_METHODS,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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
import { startMainAppLocationTracking } from "../components/sidebar/mainAppLocation";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { getRouter } from "../router";
import { __reloadTabsForTests, keep, useTabsStore } from "./tabs/tabsStore";
import { __reloadWorkspaceTabsForTests } from "./tabs/workspaceTabsStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { setActiveWorkspace } from "./workspacesStore";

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

await page.viewport(1280, 800);

const AT = "2026-03-17T19:12:28.000Z";
const pathKey = (root: string) => `path:${ENVIRONMENT_ID}:${root}`;
const workspace = (
  id: string,
  name: string,
  extra: Partial<BanneretWorkspace> = {},
): BanneretWorkspace => ({ id, name, kind: "solo", projectKeys: [], updatedAt: AT, ...extra });

const button = (name: string) => page.getByRole("button", { name, exact: true });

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
