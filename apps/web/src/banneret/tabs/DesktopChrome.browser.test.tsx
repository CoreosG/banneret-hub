import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { ENVIRONMENT_ID, type FakeDriver } from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import { expectClickable, forEachViewport } from "../test/viewports";

const { thread } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } =
    await import("../../../test/fakeEnvironment");
  const thread = threadWithHistory("Desktop", 1);
  installFakeEnvironment([thread]);
  return { thread };
});

vi.mock("~/env", () => ({ isElectron: true }));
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

async function openThread() {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 0,
    boringSidebarEnabled: true,
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

const region = (element: Element) =>
  getComputedStyle(element).getPropertyValue("-webkit-app-region");

it("opens the thread title menu with a pointer and keeps chrome controls out of drag regions", async () => {
  using _storage = keepBrowserStorage();
  await page.viewport(900, 700);
  await using _screen = await openThread();
  const title = page.getByRole("button", { name: `Thread actions for ${thread.title}` });
  await expect.element(title).toBeVisible();
  expect(region(title.element().closest(".drag-region")!)).toBe("drag");
  for (const control of document.querySelectorAll(
    ".drag-region :is(button, input, select, a, [role=tab], [role=button], [role=separator])",
  )) {
    if (control.getClientRects().length > 0)
      expect(region(control), control.outerHTML).toBe("no-drag");
  }
  expectClickable(title.element(), "the thread title");
  await title.click();
  await expect
    .element(page.getByRole("menuitem", { name: "Rename thread", exact: true }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
});

it("opens the narrow macOS switcher and dismisses sidebar tooltips when the sheet closes", async () => {
  using _storage = keepBrowserStorage();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await page.viewport(400, 700);
  await using _screen = await openThread();
  const switcher = page.getByRole("button", { name: "Switch workspace" });
  await expect.element(switcher).toBeVisible();
  expect(region(switcher.element())).toBe("no-drag");
  expectClickable(switcher.element(), "the narrow switcher");
  await switcher.click();
  await expect.element(page.getByRole("menuitemradio", { name: "Personal" })).toBeVisible();
  await userEvent.keyboard("{Escape}");

  await page.getByRole("button", { name: "Toggle main sidebar" }).click();
  const newThread = page.getByRole("button", { name: "New thread in render" });
  const sidebarSwitcher = page.getByRole("button", { name: "Switch workspace" });
  await expect.element(sidebarSwitcher.getByText("Personal", { exact: true })).toBeVisible();
  expect(sidebarSwitcher.element().querySelector("[data-brand-label]")?.checkVisibility()).toBe(
    false,
  );
  const tooltip = () => document.querySelector('[data-slot="tooltip-popup"]');
  await sidebarSwitcher.hover();
  await vi.waitFor(() => expect(tooltip()?.textContent).toBe("Personal"), { timeout: 3_000 });

  await newThread.hover();
  await vi.waitFor(() => expect(tooltip()?.textContent).toBe("New thread in render"), {
    timeout: 3_000,
  });
  await userEvent.keyboard("{Meta>}b{/Meta}");
  await vi.waitFor(() => {
    expect(document.querySelector('[data-mobile][data-slot="sidebar"][data-open]')).toBeNull();
    expect(tooltip()?.textContent).not.toBe("New thread in render");
  });
});

forEachViewport(
  "macOS desktop chrome and the right panel",
  async (at) => {
    using _storage = keepBrowserStorage();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await using _screen = await openThread();
    const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    await act(() => useRightPanelStore.getState().open(ref, "files"));
    const panel = page.getByRole("dialog", { name: "Workspace panel" });
    const files = panel.getByRole("button", { name: "Files", exact: true });
    await expect.element(files).toBeVisible();
    const tab = files.element().closest("[data-active-tab]")!;
    expect(tab.getBoundingClientRect().left).toBeGreaterThanOrEqual(90);
    expectClickable(files.element(), "the Files panel tab");
    await at.screenshot();
    await userEvent.keyboard("{Escape}");
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  },
  [{ id: "400x700", width: 400, height: 700, deviceScaleFactor: 1 }],
);
