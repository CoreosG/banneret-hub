// Banneret Hub: a start with tabs saved from the last run. A tab for a draft that is gone leads
// nowhere, so it does not sit beside the new draft the start page opens.
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { ENVIRONMENT_ID, PROJECT_ID, type FakeDriver } from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import { within } from "../test/viewports";
import { __reloadTabsForTests, useTabsStore } from "./tabsStore";

// App imports start primary discovery, so its HTTP fixture must already be installed.
const { THREAD } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } =
    await import("../../../test/fakeEnvironment");
  const THREAD = threadWithHistory("thread-dead-draft", 3);
  installFakeEnvironment([THREAD]);
  return { THREAD };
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

/** A kept tab for a new draft, then the app closed: what a quit leaves saved. */
async function quitWithDraftTab(options: { readonly text?: string }) {
  const first = await mountApp(`/${ENVIRONMENT_ID}/${THREAD.id}`);
  await createNewThreadHandler(first.router)(
    scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
    options.text === undefined ? undefined : { prompt: options.text },
  );
  await vi.waitFor(() => expect(first.router.state.location.pathname).toMatch(/^\/draft\//));
  const draftTab = () =>
    [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes("New thread"),
    );
  await vi.waitFor(() => expect(draftTab()).toBeDefined());
  await userEvent.dblClick(draftTab()!);
  const draftId = DraftId.make(first.router.state.location.pathname.slice("/draft/".length));
  await first.screen[Symbol.asyncDispose]();
  return draftId;
}

it("drops a saved draft tab whose draft is gone, so a start has one New thread tab", async () => {
  using _storage = keepBrowserStorage();
  const draftId = await quitWithDraftTab({});
  // An empty draft that no project reopens on is not saved with the drafts.
  useComposerDraftStore.getState().clearDraftThread(draftId);
  __reloadTabsForTests();
  const second = await mountApp("/");
  await using _screen = second.screen;
  await vi.waitFor(() => expect(second.router.state.location.pathname).toMatch(/^\/draft\//));
  await vi.waitFor(() => expect(tabTitles()).toEqual(["New thread"]));
  expect(second.router.state.location.pathname).not.toBe(`/draft/${draftId}`);
}, 60_000);

it("keeps a saved draft tab whose draft has text", async () => {
  using _storage = keepBrowserStorage();
  const draftId = await quitWithDraftTab({ text: "Plan the work" });
  __reloadTabsForTests();
  const second = await mountApp("/");
  await using _screen = second.screen;
  await vi.waitFor(() => expect(second.router.state.location.pathname).toMatch(/^\/draft\//));
  // The start page opens a draft of its own beside it; text is never dropped.
  await vi.waitFor(() => expect(tabTitles()).toEqual(["New thread", "New thread"]));
  expect(useTabsStore.getState().tabs.map((tab) => tab.href)).toContain(`/draft/${draftId}`);
}, 60_000);
