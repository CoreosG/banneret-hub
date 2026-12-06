// Banneret Hub: a start with tabs saved from the last run. A tab for a draft that is gone leads
// nowhere, so it does not sit beside the new draft the start page opens.
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { ENVIRONMENT_ID, PROJECT_ID, type FakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import { within } from "../test/viewports";
import { TABS_STORAGE_KEY } from "./tabs.logic";
import { WORKSPACE_TABS_STORAGE_KEY } from "./workspaceTabs.logic";
import { __reloadTabsForTests, useTabsStore } from "./tabsStore";
import { __reloadWorkspaceTabsForTests } from "./workspaceTabsStore";

// App imports start primary discovery, so its HTTP fixture must already be installed.
await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } =
    await import("../../../test/fakeEnvironment");
  const THREAD = threadWithHistory("thread-dead-draft", 3);
  installFakeEnvironment([THREAD]);
});

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Opening a chat of a project that belongs to another workspace switches to that workspace, so the
// chat's project (render) belongs to the one under test.

await page.viewport(1400, 900);
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

async function mountApp(path: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await within(router.load(), `loading ${path}`, 30_000);
  const container = document.createElement("div");
  container.style.cssText = "height: 100vh; width: 100vw;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return { router, screen };
}

const tabTitles = () =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) => tab.textContent);

const SEEDED = DraftId.make("draft-saved-last-run");

/**
 * What a quit leaves saved: one kept tab for a draft, with the tabs showing Chats. Browser storage
 * is shared by every file in the run, and a saved Workspaces setting keeps the chats tabs from
 * following the route, so this file sets the one it needs.
 */
function saveDraftTab() {
  localStorage.removeItem(WORKSPACE_TABS_STORAGE_KEY);
  __reloadWorkspaceTabsForTests();
  localStorage.setItem(
    TABS_STORAGE_KEY,
    JSON.stringify({
      tabs: [
        {
          id: "tab-saved",
          kind: "thread",
          href: `/draft/${SEEDED}`,
          workspaceId: null,
          threadRef: { environmentId: ENVIRONMENT_ID, threadId: "thread-saved" },
          title: "New thread",
          pinned: false,
          kept: true,
          lastActiveAt: 1,
        },
      ],
      activeId: null,
      hidden: false,
    }),
  );
  __reloadTabsForTests();
}

it("drops a saved draft tab whose draft is gone, so a start has one New thread tab", async () => {
  using _storage = keepBrowserStorage();
  // An empty draft that no project reopens on is not saved with the drafts, so there is none here.
  saveDraftTab();
  const app = await mountApp("/");
  await using _screen = app.screen;
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//));
  const opened = app.router.state.location.pathname;
  expect(opened).not.toBe(`/draft/${SEEDED}`);
  // The new draft has its tab; the dead one is not beside it.
  await vi.waitFor(() =>
    expect(useTabsStore.getState().tabs.map((tab) => tab.href)).toEqual([opened]),
  );
  // The store holds the tab before the tab strip has drawn it.
  await vi.waitFor(() => expect(tabTitles()).toEqual(["New thread"]));
});

it("keeps a saved draft tab whose draft has text", async () => {
  using _storage = keepBrowserStorage();
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), SEEDED);
  drafts.setPrompt(SEEDED, "Plan the work");
  using _draft = { [Symbol.dispose]: () => drafts.clearDraftThread(SEEDED) };
  saveDraftTab();
  const app = await mountApp("/");
  await using _screen = app.screen;
  await vi.waitFor(() => expect(app.router.state.location.pathname).toMatch(/^\/draft\//));
  // The start page opens a draft of its own beside it; text is never dropped.
  await vi.waitFor(() => expect(tabTitles()).toEqual(["New thread", "New thread"]));
  expect(useTabsStore.getState().tabs.map((tab) => tab.href)).toContain(`/draft/${SEEDED}`);
});
