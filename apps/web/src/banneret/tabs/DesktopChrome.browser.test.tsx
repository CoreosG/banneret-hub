import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  TASK_LEASE_WS_METHODS,
  type BanneretWorkspace,
  type OrchestratorDesignations,
} from "@t3tools/contracts";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "./tabsFrame.css";
import { AppRoot } from "~/AppRoot";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { answerRpc, ENVIRONMENT_ID, type FakeDriver } from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { useOrchestrators } from "../orchestratorStore";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  appRegion as region,
  expectNoDragControls,
  expectVisibleDragRegionsHaveNoDragControls,
} from "../test/dragRegions";
import { expectClickable, forEachViewport } from "../test/viewports";
import { setActiveWorkspace, useWorkspacesStore } from "../workspacesStore";
import { WORKSPACE_TABS_STORAGE_KEY } from "./workspaceTabs.logic";
import {
  __reloadWorkspaceTabsForTests,
  remember,
  useWorkspaceTabsStore,
} from "./workspaceTabsStore";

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

it.each([
  { view: "chat", description: "restores the selected workspace's chat after launching at Home" },
  { view: "stale", description: "opens workspace Home when the saved chat has moved elsewhere" },
  { view: "empty", description: "opens workspace Home when there is no saved view" },
  { view: "link", description: "asks before following a desktop link to another workspace" },
] as const)("$description", async ({ view }) => {
  using _storage = keepBrowserStorage();
  const previousWorkspaces = useWorkspacesStore.getState();
  const previousTabs = useWorkspaceTabsStore.getState();
  using _stores = {
    [Symbol.dispose]: () => {
      useWorkspacesStore.setState(previousWorkspaces);
      useWorkspaceTabsStore.setState(previousTabs);
    },
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const projectKey = `path:${ENVIRONMENT_ID}:/workspace/render`;
  const workspace: BanneretWorkspace = {
    id: "ws-desktop-restore",
    kind: "solo",
    name: "Render workspace",
    projectKeys: view === "chat" ? [projectKey] : [],
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const requested = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<{ workspaces: BanneretWorkspace[] }>();
  using _list = answerRpc("banneretWorkspaces.list", () =>
    Effect.promise(() => {
      requested.resolve();
      return reply.promise;
    }),
  );
  const threadHref = `/${ENVIRONMENT_ID}/${thread.id}`;
  useWorkspacesStore.setState({ byEnvironment: {}, local: [] });
  setActiveWorkspace(workspace.id);
  localStorage.removeItem(WORKSPACE_TABS_STORAGE_KEY);
  __reloadWorkspaceTabsForTests();
  if (view === "chat" || view === "stale") {
    remember(workspace.id, {
      href: threadHref,
      threadRef: { environmentId: ENVIRONMENT_ID, threadId: thread.id },
    });
    __reloadWorkspaceTabsForTests();
  }

  const router = getRouter(createMemoryHistory());
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await requested.promise;
  if (view === "link") await act(() => router.navigate({ href: threadHref }));
  await act(() =>
    reply.resolve({
      workspaces: [
        workspace,
        ...(view === "stale" || view === "link"
          ? [
              {
                ...workspace,
                id: "ws-desktop-other",
                name: "Other workspace",
                projectKeys: [projectKey],
              },
            ]
          : []),
      ],
    }),
  );
  const confirmation = page.getByRole("alertdialog", { name: /Switch workspace/ });
  if (view === "link") {
    await expect.element(confirmation).toBeVisible();
  } else {
    if (view === "chat") {
      await expect
        .element(page.getByRole("button", { name: `Thread actions for ${thread.title}` }))
        .toBeVisible();
    } else {
      await expect.element(page.getByText("What should we work on?")).toBeVisible();
    }
    await expect.element(confirmation).not.toBeInTheDocument();
  }
  expect(router.state.location.href).toBe(view === "chat" || view === "link" ? threadHref : "/");
  expect(useWorkspacesStore.getState().activeId).toBe(workspace.id);
});

it("keeps every supported control out of the native drag region", async () => {
  const controls = {
    button: <button type="button">Action</button>,
    input: <input />,
    textarea: <textarea />,
    select: <select />,
    link: <a href="#destination">Link</a>,
    summary: <summary>Summary</summary>,
    editable: <div contentEditable />,
    plaintext: <div contentEditable="plaintext-only" />,
    focusable: <div tabIndex={0}>Focusable</div>,
    programmatic: <div tabIndex={-1}>Programmatically focusable</div>,
    tab: <div role="tab">Tab</div>,
    customButton: <div role="button">Custom button</div>,
    separator: <div role="separator" />,
  };
  await using _screen = await render(
    <div className="drag-region" data-testid="drag-fixture">
      {Object.entries(controls).map(([name, control]) =>
        name === "summary" ? (
          <details key={name}>{control}</details>
        ) : (
          <div key={name}>{control}</div>
        ),
      )}
    </div>,
  );
  const fixture = page.getByTestId("drag-fixture").element();
  expect(region(fixture)).toBe("drag");
  expectNoDragControls(fixture);
  Object.keys(controls).forEach((name, index) => {
    const control = fixture.children[index]?.firstElementChild;
    expect(control, name).toBeTruthy();
    expect(region(control!), name).toBe("no-drag");
  });
});

it("checks link-only drag regions and allows empty regions", async () => {
  await using _screen = await render(
    <div data-testid="link-only-fixture">
      <div className="drag-region">
        <a href="#destination">Link</a>
      </div>
      <div className="drag-region h-4" />
    </div>,
  );
  const fixture = page.getByTestId("link-only-fixture").element();
  expect([...fixture.children].map(region)).toEqual(["drag", "drag"]);
  expect(fixture.lastElementChild?.checkVisibility()).toBe(true);
  const link = fixture.querySelector("a")!;
  link.style.setProperty("-webkit-app-region", "drag");
  expect(() => expectVisibleDragRegionsHaveNoDragControls(fixture)).toThrow();
  link.style.setProperty("-webkit-app-region", "no-drag");
  expectVisibleDragRegionsHaveNoDragControls(fixture);
});

it("opens the real thread title menu with a pointer", async () => {
  using _storage = keepBrowserStorage();
  await page.viewport(900, 700);
  await using _screen = await openThread();
  const title = page.getByRole("button", { name: `Thread actions for ${thread.title}` });
  await expect.element(title).toBeVisible();
  expect(region(title.element().closest(".drag-region")!)).toBe("drag");
  expect(region(title.element())).toBe("no-drag");
  expectVisibleDragRegionsHaveNoDragControls(document);
  expectClickable(title.element(), "the thread title");
  await title.click();
  await expect
    .element(page.getByRole("menuitem", { name: "Rename thread", exact: true }))
    .toBeVisible();
  expectNoDragControls(page.getByRole("menu").element());
  await userEvent.keyboard("{Escape}");
});

it("updates the sidebar when another window retires its still-active main", async () => {
  using _storage = keepBrowserStorage();
  using _cache = { [Symbol.dispose]: () => useOrchestrators.setState({ byRelay: {} }) };
  let slot: OrchestratorDesignations = { main: thread.id, projects: {} };
  let invalidate: (() => void) | undefined;
  using _read = answerRpc(TASK_LEASE_WS_METHODS.orchestrator, () => Effect.sync(() => slot));
  using _subscribe = answerRpc(TASK_LEASE_WS_METHODS.orchestratorChanges, () =>
    Stream.callback<number>((queue) =>
      Effect.sync(() => {
        invalidate = () => Queue.offerUnsafe(queue, 1);
        Queue.offerUnsafe(queue, 0);
      }),
    ),
  );
  await page.viewport(900, 700);
  await using _screen = await openThread();
  const personal = page.getByRole("list", { name: "Personal", exact: true });
  const oldMain = personal.getByRole("button", { name: /^Orchestrator/ });
  const listed = () => document.querySelector(`[data-thread-item$="${thread.id}"]`);
  await expect.element(oldMain).toBeVisible();
  // The row shows the main, so the thread list leaves it out until it is retired.
  expect(listed()).toBeNull();

  // The fake server retires the designation while keeping the thread shell active.
  await act(() => {
    slot = { main: null, projects: {}, choice: "deferred" };
    if (!invalidate) throw new Error("The sidebar has no designation subscription.");
    invalidate();
  });
  await expect.element(personal.getByRole("button", { name: "Set up orchestrator" })).toBeVisible();
  await expect.element(oldMain).not.toBeInTheDocument();
  await vi.waitFor(() => expect(listed()).not.toBeNull());
  await expect
    .element(page.getByRole("button", { name: `Thread actions for ${thread.title}` }))
    .toBeVisible();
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
  expectNoDragControls(page.getByRole("menu").element());
  await userEvent.keyboard("{Escape}");

  await page.getByRole("button", { name: "Toggle main sidebar" }).click();
  const newThread = page.getByRole("button", { name: "New thread in render" });
  const sidebarSwitcher = page.getByRole("button", { name: "Switch workspace" });
  await expect.element(sidebarSwitcher.getByText("Personal", { exact: true })).toBeVisible();
  expectNoDragControls(sidebarSwitcher.element().closest(".drag-region")!);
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
    expectNoDragControls(files.element().closest("[data-right-panel-tabbar]")!);
    await at.screenshot();
    await userEvent.keyboard("{Escape}");
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  },
  [{ id: "400x700", width: 400, height: 700, deviceScaleFactor: 1 }],
);
