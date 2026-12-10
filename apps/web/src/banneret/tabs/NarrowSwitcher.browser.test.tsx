// Banneret Hub: the workspace switcher in a window narrower than 768 px, where the sidebar is a
// sheet and the tabs bar is not drawn, and the sidebar switcher's name at every layout size.
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { BANNERET_WORKSPACES_WS_METHODS, type BanneretWorkspace } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  answerRpc,
  ENVIRONMENT_ID,
  PROJECT_ID,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectClickable,
  expectNoOverlap,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
  NARROW_VIEWPORT,
  within,
} from "../test/viewports";
import { setActiveWorkspace, useWorkspacesStore } from "../workspacesStore";
import { __reloadTabsForTests, useTabsStore } from "./tabsStore";

// App imports start primary discovery, so its HTTP fixture must already be installed.
const { THREAD } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } =
    await import("../../../test/fakeEnvironment");
  const THREAD = threadWithHistory("thread-switcher", 3);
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

// These layout cases start in the workspace that already owns the chat.
const workspace = (id: string, name: string, projectKeys: string[] = []): BanneretWorkspace => ({
  id,
  name,
  kind: "solo",
  projectKeys,
  updatedAt: "2026-11-26T10:00:00.000Z",
});
const SHORT = workspace("ws-banneret", "banneret", [`path:${ENVIRONMENT_ID}:/workspace/render`]);
const OTHER = workspace("ws-other", "Side work");

answerRpc(BANNERET_WORKSPACES_WS_METHODS.list, () =>
  Effect.succeed({ workspaces: [SHORT, OTHER] }),
);

// Each test gives browser storage back as this file found it.
const asFound = keepBrowserStorage();
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

async function mountApp(stack: AsyncDisposableStack, path: string) {
  setActiveWorkspace(SHORT.id);
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await within(router.load(), `loading ${path}`, 30_000);
  const container = document.createElement("div");
  container.style.cssText = "height: 100vh; width: 100vw;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  stack.defer(() => screen[Symbol.asyncDispose]());
  stack.defer(() => {
    useTabsStore.setState({ tabs: [], activeId: null });
    __reloadTabsForTests();
    setActiveWorkspace(null);
  });
  return router;
}

const narrowSwitcher = () =>
  document.querySelector<HTMLElement>('[data-banneret-switcher="narrow"]');
const sidebarSwitcher = () =>
  document.querySelector<HTMLElement>('[data-banneret-switcher="sidebar"]');

/** Every line of text in the page headers, as boxes. */
function headerText() {
  const boxes: { text: string; box: DOMRect }[] = [];
  const range = document.createRange();
  for (const header of document.querySelectorAll("header")) {
    const walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!node.textContent?.trim() || !parent?.checkVisibility()) continue;
      if (parent.closest(".sr-only")) continue;
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) {
        if (box.width > 0) boxes.push({ text: node.textContent.trim(), box });
      }
    }
  }
  return boxes;
}

const draftPath = () => {
  const draftId = DraftId.make("draft-narrow-switcher");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  return `/draft/${draftId}`;
};

it.each([
  ["a chat and a draft", ["thread", "draft"]],
  ["Today, Board and Map", ["/today", "/board", "/map"]],
  ["Feed, Needs you and Pull requests", ["/feed", "/needs", "/pull-requests"]],
] as const)(
  "sits in the header of %s below 768 px, clear of the toggle and the title",
  async (_, pages) => {
    await using stack = new AsyncDisposableStack();
    stack.defer(() => asFound[Symbol.dispose]());
    await page.viewport(700, 800);
    stack.defer(() => page.viewport(1400, 900));
    const router = await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
    for (const kind of pages) {
      if (kind.startsWith("/")) await act(() => setActiveWorkspace(OTHER.id));
      const path =
        kind === "thread"
          ? `/${ENVIRONMENT_ID}/${THREAD.id}`
          : kind === "draft"
            ? draftPath()
            : kind;
      await act(() => router.navigate({ href: path }));
      await vi.waitFor(() => expect(narrowSwitcher()).not.toBeNull());
      const trigger = narrowSwitcher()!;
      const toggle = document.querySelector<HTMLElement>("[data-sidebar-control] button")!;
      await vi.waitFor(() => {
        expectClickable(trigger, `the switcher on ${kind}`);
        expectNoOverlap({ switcher: trigger, toggle });
        const switcherBox = trigger.getBoundingClientRect();
        for (const { text, box } of headerText()) {
          // The fixed controls sit in the header's first 52 px; what shares their line starts after.
          if (box.top > switcherBox.bottom || box.bottom < switcherBox.top) continue;
          expect(
            box.left >= switcherBox.right - 0.5,
            `"${text}" on ${kind} starts after the switcher`,
          ).toBe(true);
        }
        expectNoPageScroll();
      });
      // The shut sheet keeps its own, out of sight.
      expect(sidebarSwitcher()?.checkVisibility() ?? false).toBe(false);
    }
  },
);

it("changes the workspace without opening the sidebar", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => asFound[Symbol.dispose]());
  await page.viewport(700, 800);
  stack.defer(() => page.viewport(1400, 900));
  const router = await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
  const trigger = page.getByRole("button", { name: /^Switch workspace/ });
  await expect.element(trigger).toBeVisible();
  await trigger.click();
  await page.getByRole("menuitemradio", { name: /^Side work/ }).click();
  await vi.waitFor(() => {
    expect(useWorkspacesStore.getState().activeId).toBe(OTHER.id);
    expect(router.state.location.pathname).toBe("/");
  });
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  // The sheet stays shut.
  expect(
    document.querySelector('[data-slot="sidebar"][data-mobile]:not([data-closed])'),
  ).toBeNull();
  await expect
    .element(page.getByRole("button", { name: "Switch workspace" }))
    .toHaveAttribute("aria-description", "Side work");
});

it("shows the full workspace name as its tooltip", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => asFound[Symbol.dispose]());
  await page.viewport(700, 800);
  stack.defer(() => page.viewport(1400, 900));
  await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
  const trigger = page.getByRole("button", { name: "Switch workspace" });
  await expect.element(trigger).toBeVisible();
  // The chat's project belongs to this workspace, so it is the one the switcher names.
  await expect.element(trigger).toHaveAttribute("aria-description", SHORT.name);
  await trigger.hover();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(SHORT.name),
  );
});

it.each(["{Enter}", " ", "{ArrowDown}"])("opens from the keyboard with %j", async (key) => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => asFound[Symbol.dispose]());
  await page.viewport(700, 800);
  stack.defer(() => page.viewport(1400, 900));
  await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
  const trigger = page.getByRole("button", { name: /^Switch workspace/ });
  await expect.element(trigger).toBeVisible();
  trigger.element().focus();
  await userEvent.keyboard(key);
  await expect.element(page.getByRole("menu")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
});

it("gives way to the sidebar's switcher from 768 px", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => asFound[Symbol.dispose]());
  await page.viewport(900, 700);
  stack.defer(() => page.viewport(1400, 900));
  await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
  await vi.waitFor(() => expect(sidebarSwitcher()).not.toBeNull());
  expect(narrowSwitcher()).toBeNull();
});

it("gives way to an open sheet instead of covering the right panel's first tab", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => asFound[Symbol.dispose]());
  await page.viewport(390, 800);
  stack.defer(() => page.viewport(1400, 900));
  await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
  const ref = scopeThreadRef(ENVIRONMENT_ID, THREAD.id);
  stack.defer(() => {
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  });
  await vi.waitFor(() => expect(narrowSwitcher()).not.toBeNull());
  const trigger = narrowSwitcher()!;
  expectClickable(trigger, "the switcher with the panel shut");
  const box = trigger.getBoundingClientRect();

  await act(() => useRightPanelStore.getState().open(ref, "files"));
  const panel = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="sheet-popup"]');
    expect(found?.checkVisibility()).toBe(true);
    return found!;
  });
  await vi.waitFor(() => {
    expect(getComputedStyle(trigger).visibility, "the switcher is not drawn").toBe("hidden");
    // What a tap at the switcher's place reaches is the panel, not the switcher.
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(hit !== null && panel.contains(hit), "the panel is at the switcher's place").toBe(true);
  });

  await act(() => useRightPanelStore.getState().close(ref));
  await vi.waitFor(() => expect(getComputedStyle(trigger).visibility).toBe("visible"));
  expectClickable(trigger, "the switcher with the panel shut again");
});

// Keep last: layout tests.
forEachViewport("names the workspace in the sidebar switcher without clipping it", async (at) => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => asFound[Symbol.dispose]());
  const router = await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
  await act(() => setActiveWorkspace(SHORT.id));
  const trigger = await vi.waitFor(() => {
    const found = sidebarSwitcher();
    expect(found).not.toBeNull();
    return found!;
  });
  expect(narrowSwitcher()).toBeNull();
  const name = [...trigger.querySelectorAll("span")].find(
    (span) => span.textContent === "banneret",
  )!;
  await vi.waitFor(() => {
    expectUnclipped(trigger, "the switcher");
    expect(name.scrollWidth, "the workspace name is whole").toBeLessThanOrEqual(name.clientWidth);
    expect(trigger.scrollWidth, "the switcher fits its button").toBeLessThanOrEqual(
      trigger.clientWidth,
    );
  });
  // The button and its tooltip use the same name.
  expect(trigger.getAttribute("aria-description")).toBe("banneret");
  expect(router.state.location.pathname).toContain(THREAD.id);
  await at.screenshot();
});

forEachViewport(
  "keeps the header switcher on screen below 768 px",
  async (at) => {
    await using stack = new AsyncDisposableStack();
    stack.defer(() => asFound[Symbol.dispose]());
    await mountApp(stack, `/${ENVIRONMENT_ID}/${THREAD.id}`);
    await vi.waitFor(() => {
      expect(narrowSwitcher()).not.toBeNull();
      expectClickable(narrowSwitcher()!, "the switcher");
      expectNoPageScroll();
    });
    await at.screenshot();
  },
  [NARROW_VIEWPORT],
);
