// Banneret Hub: "Tabs show: Workspaces" in the real app (AppRoot with the app's router, against the
// in-process environment): one tab per Banneret workspace, the same choice as the switcher, each
// returning to the route last shown in it. Personal and two joined companies; the first company
// owns the "render" project, the second "web", and Personal keeps "api" and No project.
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  ProjectId,
  ThreadId,
  type BanneretEnrolmentView,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter, type AppRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { environmentThreadStateAtom } from "~/state/threads";
import { answerRpc, ENVIRONMENT_ID, type FakeDriver } from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { storeEnrolmentView } from "../enrolmentStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { expectTabsToldApart } from "../test/tabNames";
import {
  expectClickable,
  expectInside,
  expectNoOverlap,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
  numbered,
  within,
} from "../test/viewports";
import { setActiveWorkspace, useWorkspacesStore } from "../workspacesStore";
import { TABS_STORAGE_KEY } from "./tabs.logic";
import { __reloadTabsForTests, useTabsStore } from "./tabsStore";
import {
  EMPTY_WORKSPACE_TABS,
  RETIRED_WORKSPACE_TABS_STORAGE_KEY,
  WORKSPACE_TABS_STORAGE_KEY,
  type WorkspaceRoute,
} from "./workspaceTabs.logic";
import { selectWorkspaceTab, showWorkspaceTabs } from "./workspaceTabsActions";
import {
  __reloadWorkspaceTabsForTests,
  remember,
  useWorkspaceTabsStore,
} from "./workspaceTabsStore";
import { fakeArchive } from "./fakeArchive.testkit";
import { PREVIOUS_RELEASE_WORKSPACE_TABS } from "./workspaceTabs.testkit";

// App imports start primary discovery, so its HTTP fixture must already be installed.
const { THREAD, OTHER, ARCHIVED, SETTLED } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } =
    await import("../../../test/fakeEnvironment");
  const THREAD = threadWithHistory("thread-tabs", 4);
  const OTHER = threadWithHistory("thread-other", 2);
  const ARCHIVED = threadWithHistory("thread-archived", 1);
  // Older settled: the shell leaves it out, though it is still there.
  const SETTLED = { ...threadWithHistory("thread-settled", 1), olderSettled: true as const };
  const named = (title: string) => ({ id: `project-${title}` as never, title });
  installFakeEnvironment([THREAD, OTHER, ARCHIVED, SETTLED], {
    extraProjects: [
      named("web"),
      named("api"),
      { ...named("No project"), isScratch: true } as { id: never; title: string },
    ],
  });
  return { THREAD, OTHER, ARCHIVED, SETTLED };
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

function company(id: string, name: string, project: string, host: string): BanneretWorkspace {
  return {
    id,
    name,
    kind: "enterprise",
    projectKeys: [`path:${ENVIRONMENT_ID}:/workspace/${project}`],
    updatedAt: "2026-11-26T10:00:00.000Z",
    relay: { origin: `https://${host}.example.com`, displayName: name },
  };
}

const APP = company("ent-1111111111111111", "Banneret App", "render", "app");
const OSS = company("ent-2222222222222222", "OSS Project", "web", "oss");
const COMPANIES = [APP, OSS];

const joined = (workspace: BanneretWorkspace): BanneretEnrolmentView => ({
  state: "configured",
  workspaceId: workspace.id,
  relayOrigin: workspace.relay!.origin,
  displayName: workspace.name,
  machineId: "m_1",
  label: "Ada laptop",
  me: {
    login: "ada-example",
    id: "p_me",
    permissions: ["hub.team"],
    role: { id: "staff", name: "Staff" },
    admission: "member" as const,
  },
});

answerRpc("banneretWorkspaces.list", () => Effect.succeed({ workspaces: COMPANIES }));
answerRpc("banneretRelay.status", () => Effect.succeed({ enrolments: COMPANIES.map(joined) }));

const archive = await fakeArchive();

await page.viewport(1400, 900);
__setClientSettingsForTests({
  ...DEFAULT_CLIENT_SETTINGS,
  onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
});

const apiDraft = "/draft/draft-api";
const chatRoute = (threadId: ThreadId): WorkspaceRoute => ({
  href: `/${ENVIRONMENT_ID}/${threadId}`,
  threadRef: { environmentId: ENVIRONMENT_ID, threadId },
});
const draftRoute = (project: string): WorkspaceRoute => ({
  href: `/draft/draft-${project}`,
  threadRef: { environmentId: ENVIRONMENT_ID, threadId: `draft-${project}` },
});
const boardRoute: WorkspaceRoute = { href: "/board", threadRef: null };

/** An unsent chat with text, which the sidebar lists. */
function draftIn(project: string, text = `Plan the ${project} work`) {
  const draftId = DraftId.make(`draft-${project.replaceAll(" ", "-")}`);
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(
    scopeProjectRef(ENVIRONMENT_ID, ProjectId.make(`project-${project}`)),
    draftId,
  );
  drafts.setPrompt(draftId, text);
  return `/draft/${draftId}`;
}

async function mountApp(path: string) {
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await within(router.load(), `loading ${path}`, 30_000);
  const container = document.createElement("div");
  container.style.cssText = "height: 100vh; width: 100vw;";
  const screen = await render(<AppRoot router={router} />, { container, router: false });
  return { router, screen };
}

const threadPath = (threadId: ThreadId) => `/${ENVIRONMENT_ID}/${threadId}`;
const tablist = (name: string) =>
  document.querySelector<HTMLElement>(`[role="tablist"][aria-label="${name}"]`);
const tabs = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
const tabTitles = () => tabs().map((tab) => tab.textContent);
const tabNamed = (title: string) => tabs().find((tab) => tab.textContent === title)!;
const activeTitle = () =>
  document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.textContent;
const sidebar = () => document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
const sidebarText = () => sidebar().textContent ?? "";
const switcher = () => page.getByRole("button", { name: "Switch workspace" });
const path = () => router.state.location.pathname;
const href = () => router.state.location.href;
const lastRoute = (id: string | null) =>
  useWorkspaceTabsStore.getState().lastRoutes[id ?? ""]?.href;

const COMPANY_ROWS = ["Today", "Needs you", "Board", "Team"];

/** The company rows the sidebar shows now. */
const companyRows = () =>
  [...sidebar().querySelectorAll("button")]
    .map((button) => button.textContent ?? "")
    .filter((text) => COMPANY_ROWS.includes(text));

let app!: Awaited<ReturnType<typeof mountApp>>;
let router!: AppRouter;

/** Drops every unsent chat. */
function discardDrafts() {
  const store = useComposerDraftStore.getState();
  for (const id of Object.keys(store.draftThreadsByThreadKey)) {
    store.clearDraftThread(DraftId.make(id));
  }
}

interface Start {
  readonly mode: "chats" | "workspaces";
  /** Saved from the previous release, which the app reads as Chats and removes. */
  readonly previousRelease?: boolean;
  /** Workspaces on this device besides Personal and the companies. */
  readonly extra?: ReadonlyArray<BanneretWorkspace>;
  /** Where Banneret App last was, with Workspaces tabs; its chat when left out. */
  readonly appRoute?: WorkspaceRoute;
}

/**
 * The app on a company's chat, started from the same saved state whatever ran before: no tabs, the
 * two drafts the tests use, and Chats or Workspaces tabs. Each test starts its own, so one that
 * fails leaves nothing for the next. Disposing unmounts it and puts storage back as it was.
 */
async function start({ mode, previousRelease = false, extra = [], appRoute }: Start) {
  await using stack = new AsyncDisposableStack();
  stack.use(keepBrowserStorage());
  localStorage.removeItem(TABS_STORAGE_KEY);
  localStorage.removeItem(WORKSPACE_TABS_STORAGE_KEY);
  if (previousRelease) {
    localStorage.setItem(RETIRED_WORKSPACE_TABS_STORAGE_KEY, PREVIOUS_RELEASE_WORKSPACE_TABS);
  }
  __reloadTabsForTests();
  __reloadWorkspaceTabsForTests();
  useWorkspacesStore.setState({ byEnvironment: {}, local: extra });
  storeEnrolmentView(ENVIRONMENT_ID, joined(APP));
  setActiveWorkspace(APP.id);
  discardDrafts();
  draftIn("api");
  draftIn("web");
  app = await mountApp(threadPath(THREAD.id));
  router = app.router;
  stack.defer(async () => {
    await app.screen[Symbol.asyncDispose]();
    discardDrafts();
    await act(() => {
      useWorkspaceTabsStore.setState({ ...EMPTY_WORKSPACE_TABS, selecting: null });
      useTabsStore.setState({ tabs: [], activeId: null });
      useWorkspacesStore.setState({ local: [] });
      setActiveWorkspace(null);
    });
  });
  await vi.waitFor(() => expect(tablist("Open tabs")).not.toBeNull());
  if (mode === "workspaces") {
    await act(() => showWorkspaceTabs());
    await vi.waitFor(() => expect(tabTitles()).toHaveLength(3 + extra.length));
    await vi.waitFor(() => expect(activeTitle()).toBe("Banneret App"));
    // Each company and Personal return to a chat of their own: what the tests click through to.
    await act(() => {
      remember(null, draftRoute("api"));
      remember(OSS.id, draftRoute("web"));
      remember(APP.id, appRoute ?? chatRoute(THREAD.id));
    });
  }
  return stack.move();
}

// The first start loads the app's lazy parts. Doing it here keeps that out of the first test's time.
await (await start({ mode: "chats" }))[Symbol.asyncDispose]();

/** The app starts again on the address in front, as after a reload or a restart. */
async function reloadApp() {
  const front = router.state.location.href;
  await app.screen[Symbol.asyncDispose]();
  app = await mountApp(front);
  router = app.router;
}

async function go(to: string) {
  await within(
    act(() => router.navigate({ href: to })),
    `navigating to ${to}`,
  );
}

async function confirmWorkspaceSwitch(name: string) {
  const prompt = page.getByRole("alertdialog", {
    name: `This thread is in ${name}. Switch workspace?`,
  });
  await expect.element(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Confirm" }).click();
}

/** Clicks a tab and waits for its workspace and `to`. */
async function selectTab(name: string, to: string | RegExp) {
  await vi.waitFor(() => expect(tabTitles()).toContain(name));
  await userEvent.click(tabNamed(name));
  await vi.waitFor(() => {
    expect(activeTitle()).toBe(name);
    if (typeof to === "string") expect(path()).toBe(to);
    else expect(path()).toMatch(to);
    expect(useWorkspaceTabsStore.getState().selecting).toBeNull();
  });
}

/** Chooses in the workspace switcher. */
async function pickInSwitcher(name: string) {
  await switcher().click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${name}`) }).click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
}

/** Chooses in Settings → Appearance → Tabs show, then leaves Settings. */
async function chooseTabsShow(label: "Chats" | "Workspaces") {
  const back = href();
  await go("/settings/appearance");
  await page.getByRole("combobox", { name: "Tabs show" }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await expect.element(page.getByRole("combobox", { name: "Tabs show" })).toHaveTextContent(label);
  await go(back);
  await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
}

describe("Tabs show", () => {
  it("reads Chats after the previous release's per-project tabs, and removes them", async () => {
    await using _app = await start({ mode: "chats", previousRelease: true });
    expect(tablist("Workspace tabs")).toBeNull();
    expect(localStorage.getItem(RETIRED_WORKSPACE_TABS_STORAGE_KEY)).toBeNull();
    await go("/settings/appearance");
    await expect
      .element(page.getByRole("combobox", { name: "Tabs show" }))
      .toHaveTextContent("Chats");
    await page.getByRole("combobox", { name: "Tabs show" }).click();
    await vi.waitFor(() =>
      expect(
        page
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      ).toEqual(["Chats", "Workspaces"]),
    );
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
    await go(threadPath(THREAD.id));
    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("asks before crossing workspaces from an open chat in Chats mode too", async () => {
    await using _app = await start({ mode: "chats" });
    await userEvent.dblClick(tabNamed(THREAD.title));
    await go(apiDraft);
    await confirmWorkspaceSwitch("Personal");
    await vi.waitFor(() => expect(useWorkspacesStore.getState().activeId).toBeNull());
    await userEvent.dblClick(tabs().at(-1)!);
    await go(threadPath(THREAD.id));
    await confirmWorkspaceSwitch("Banneret App");
    await vi.waitFor(() => expect(useWorkspacesStore.getState().activeId).toBe(APP.id));
  });

  it("switches to Workspaces with Personal and the companies, moving nothing", async () => {
    await using _app = await start({ mode: "chats" });
    await userEvent.dblClick(tabNamed(THREAD.title));
    const before = useTabsStore.getState();

    await chooseTabsShow("Workspaces");

    await vi.waitFor(() =>
      expect(tabTitles()).toEqual(["Personal", "Banneret App", "OSS Project"]),
    );
    expect(tablist("Open tabs")).toBeNull();
    expect(activeTitle()).toBe("Banneret App");
    expect(path()).toBe(threadPath(THREAD.id));

    await chooseTabsShow("Chats");

    await vi.waitFor(() => expect(tablist("Open tabs")).not.toBeNull());
    const after = useTabsStore.getState();
    expect(after.tabs.map((t) => [t.id, t.href, t.pinned, t.kept])).toEqual(
      before.tabs.map((t) => [t.id, t.href, t.pinned, t.kept]),
    );
    expect(after.activeId).toBe(before.activeId);
    expect(path()).toBe(threadPath(THREAD.id));
    expect(activeTitle()).toBe(THREAD.title);
  });

  it("offers no way to close, move or group tabs", async () => {
    await using _app = await start({ mode: "workspaces" });
    expect(document.querySelector('[role="tab"] button')).toBeNull();
    expect(page.getByRole("button", { name: "Workspaces" }).query()).toBeNull();
    await userEvent.click(tabNamed("Banneret App"), { button: "right" });
    expect(page.getByRole("menu").query()).toBeNull();
    tabNamed("OSS Project").dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(tabs()).toHaveLength(3);
    expect(activeTitle()).toBe("Banneret App");
  });
});

describe("Workspaces tabs", () => {
  it("switch the switcher, the company rows and the thread list with the tab", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Banneret App", threadPath(THREAD.id));
    await vi.waitFor(() => expect(switcher().element().textContent).toContain("Banneret App"));
    await vi.waitFor(() => expect(companyRows()).toEqual(COMPANY_ROWS));
    await vi.waitFor(() => {
      expect(sidebarText()).toContain(THREAD.title);
      expect(sidebarText()).not.toContain("Plan the api work");
    });
    await selectTab("Personal", apiDraft);
    expect(switcher().element().textContent).not.toContain("Banneret App");
    await vi.waitFor(() => expect(companyRows()).toEqual([]));
    await vi.waitFor(() => {
      expect(sidebarText()).toContain("Plan the api work");
      expect(sidebarText()).not.toContain(THREAD.title);
    });
  });

  it("follow the switcher", async () => {
    await using _app = await start({ mode: "workspaces" });
    await pickInSwitcher("OSS Project");
    await vi.waitFor(() => expect(activeTitle()).toBe("OSS Project"));
    await pickInSwitcher("Personal");
    await vi.waitFor(() => expect(activeTitle()).toBe("Personal"));
  });

  it("return each workspace to the chat last open in it", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Banneret App", threadPath(THREAD.id));
    await go(threadPath(OTHER.id));
    await vi.waitFor(() => expect(lastRoute(APP.id)).toBe(threadPath(OTHER.id)));
    await selectTab("Personal", apiDraft);
    await selectTab("Banneret App", threadPath(OTHER.id));
    expect(lastRoute(null)).toBe(apiDraft);
  });

  it("asks before switching to another company and keeps Personal's last chat", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    const webDraft = draftIn("web");
    await go(webDraft);
    expect(activeTitle()).toBe("Personal");
    await confirmWorkspaceSwitch("OSS Project");
    await vi.waitFor(() => expect(activeTitle()).toBe("OSS Project"));
    await vi.waitFor(() => expect(lastRoute(OSS.id)).toBe(webDraft));
    expect(lastRoute(null)).toBe(apiDraft);
    await selectTab("Personal", apiDraft);
    // It stayed there: nothing switched it back.
    expect(activeTitle()).toBe("Personal");
  });

  it("return to a company page with its filters", async () => {
    await using _app = await start({ mode: "workspaces", appRoute: chatRoute(OTHER.id) });
    await selectTab("Banneret App", threadPath(OTHER.id));
    await go("/board?q=tabs");
    await vi.waitFor(() => expect(lastRoute(APP.id)).toContain("/board?"));
    const board = lastRoute(APP.id)!;
    await selectTab("OSS Project", "/draft/draft-web");
    await selectTab("Banneret App", "/board");
    expect(href()).toBe(board);
    // A tab's own click brings its last route back from anywhere.
    await go("/pull-requests");
    await selectTab("Banneret App", "/board");
    expect(lastRoute(OSS.id)).toBe("/draft/draft-web");
    expect(lastRoute(null)).toBe(apiDraft);
  });

  it("keep each company's own chat when the switcher changes under an open page", async () => {
    await using _app = await start({ mode: "workspaces", appRoute: boardRoute });
    await selectTab("OSS Project", "/draft/draft-web");
    await selectTab("Banneret App", "/board");
    await go("/channels/abc");
    await vi.waitFor(() => expect(lastRoute(APP.id)).toBe("/channels/abc"));
    // Through Personal too, which has no company pages.
    for (const name of ["Personal", "OSS Project"]) {
      await pickInSwitcher(name);
      await vi.waitFor(() => expect(activeTitle()).toBe(name));
    }
    expect(path()).toBe("/channels/abc");
    expect(lastRoute(OSS.id)).toBe("/draft/draft-web");
    // Nor does closing Settings, which opens over the view.
    await go("/settings/appearance");
    await go("/channels/abc");
    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
    expect(lastRoute(OSS.id)).toBe("/draft/draft-web");
    await selectTab("Personal", apiDraft);
    await selectTab("OSS Project", "/draft/draft-web");
    await selectTab("Banneret App", "/channels/abc");
    // A page opened under Personal does not become the next company's either.
    await selectTab("Personal", apiDraft);
    await go("/team");
    await pickInSwitcher("OSS Project");
    await vi.waitFor(() => expect(activeTitle()).toBe("OSS Project"));
    expect(lastRoute(OSS.id)).toBe("/draft/draft-web");
    // Showing it again from elsewhere is a new route, and it is OSS Project's.
    await go("/pull-requests");
    await go("/team");
    await vi.waitFor(() => expect(lastRoute(OSS.id)).toBe("/team"));
    await go("/draft/draft-web");
    await vi.waitFor(() => expect(lastRoute(OSS.id)).toBe("/draft/draft-web"));
    await selectTab("Banneret App", "/channels/abc");
    // Nor does a restart with the other company chosen.
    await pickInSwitcher("OSS Project");
    await reloadApp();
    await vi.waitFor(() => expect(activeTitle()).toBe("OSS Project"));
    expect(path()).toBe("/channels/abc");
    expect(lastRoute(OSS.id)).toBe("/draft/draft-web");
    await selectTab("Personal", apiDraft);
    await selectTab("OSS Project", "/draft/draft-web");
    await selectTab("Banneret App", "/channels/abc");
    await go("/board");
    await vi.waitFor(() => expect(lastRoute(APP.id)).toBe("/board"));
  });

  it("ignore a click for a workspace being deleted", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    const drafts = () => Object.keys(useComposerDraftStore.getState().draftThreadsByThreadKey);
    const before = drafts();
    await act(() =>
      selectWorkspaceTab(router, "ws-gone", {
        primary: ENVIRONMENT_ID,
        connected: [ENVIRONMENT_ID],
      }),
    );
    expect(useWorkspacesStore.getState().activeId).toBeNull();
    expect(path()).toBe(apiDraft);
    expect(drafts()).toEqual(before);
  });

  it("keep each workspace's route when tabs are clicked faster than they open", async () => {
    await using _app = await start({ mode: "workspaces", appRoute: boardRoute });
    await selectTab("Banneret App", "/board");
    const before = useWorkspaceTabsStore.getState().lastRoutes;
    tabNamed("OSS Project").click();
    tabNamed("Personal").click();
    await vi.waitFor(() => {
      expect(activeTitle()).toBe("Personal");
      expect(path()).toBe(apiDraft);
      expect(useWorkspaceTabsStore.getState().selecting).toBeNull();
    });
    expect(useWorkspaceTabsStore.getState().lastRoutes).toEqual(before);
  });

  it("open a chat the shell no longer lists while it is still there", async () => {
    await using _app = await start({ mode: "workspaces", appRoute: boardRoute });
    await selectTab("Banneret App", "/board");
    await go(threadPath(SETTLED.id));
    await act(() =>
      useWorkspaceTabsStore.setState((state) => ({
        lastRoutes: {
          ...state.lastRoutes,
          [APP.id]: {
            href: threadPath(SETTLED.id),
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: SETTLED.id },
          },
        },
      })),
    );
    await selectTab("Personal", apiDraft);
    await selectTab("Banneret App", threadPath(SETTLED.id));
    await expect
      .element(page.getByText(`Answer 0 for ${SETTLED.id}.`, { exact: true }))
      .toBeVisible();
  });

  it("open Today when the last chat was archived", async () => {
    await using _app = await start({ mode: "workspaces" });
    await go(threadPath(ARCHIVED.id));
    await vi.waitFor(() => expect(lastRoute(APP.id)).toBe(threadPath(ARCHIVED.id)));
    await selectTab("Personal", apiDraft);
    await act(() => archive(ARCHIVED.id));
    // Both of the server's messages have arrived before anyone could click.
    await vi.waitFor(() => {
      const ref = { environmentId: ENVIRONMENT_ID, threadId: ARCHIVED.id };
      expect(readThreadShell(ref)).toBeNull();
      const detail = appAtomRegistry.get(environmentThreadStateAtom(ENVIRONMENT_ID, ARCHIVED.id));
      if (AsyncResult.isSuccess(detail) && Option.isSome(detail.value.data)) {
        expect(detail.value.data.value.thread.archivedAt).not.toBeNull();
      }
    });
    await selectTab("Banneret App", "/today");
    await vi.waitFor(() => expect(lastRoute(APP.id)).toBe("/today"));
  });

  it("open Today when the last chat's machine is not connected", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    await act(() =>
      useWorkspaceTabsStore.setState((state) => ({
        lastRoutes: {
          ...state.lastRoutes,
          [APP.id]: {
            href: "/environment-away/thread-away",
            threadRef: { environmentId: "environment-away", threadId: "thread-away" },
          },
        },
      })),
    );
    await selectTab("Banneret App", "/today");
  });

  it("open the newest chat of a company with no Today, else a new draft", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    await act(() => {
      useWorkspaceTabsStore.setState({ lastRoutes: {} });
      // Not joined on this machine: no company rows, so no Today.
      storeEnrolmentView(ENVIRONMENT_ID, { ...joined(APP), state: "revoked" });
    });
    try {
      await selectTab("Banneret App", new RegExp(`^/${ENVIRONMENT_ID}/thread-(tabs|other)$`));
    } finally {
      await act(() => storeEnrolmentView(ENVIRONMENT_ID, joined(APP)));
    }
    const empty: BanneretWorkspace = {
      id: "ws-empty",
      name: "Side work",
      kind: "solo",
      projectKeys: [],
      updatedAt: "2026-11-26T10:00:00.000Z",
    };
    await act(() => useWorkspacesStore.setState({ local: [empty] }));
    try {
      // A workspace without projects starts its own No project draft.
      await selectTab("Side work", /^\/draft\//);
      const session = useComposerDraftStore
        .getState()
        .getDraftSession(DraftId.make(path().slice("/draft/".length)));
      expect(session?.projectId).toBe("project-No project");
      await vi.waitFor(() => expect(lastRoute(empty.id)).toBe(path()));
    } finally {
      // A deleted workspace's tab leaves the bar, and Personal is selected.
      await act(() =>
        useWorkspacesStore.setState({
          local: [{ ...empty, deleted: true, updatedAt: "2026-11-27T10:00:00.000Z" }],
        }),
      );
    }
    await vi.waitFor(() =>
      expect(tabTitles()).toEqual(["Personal", "Banneret App", "OSS Project"]),
    );
    expect(activeTitle()).toBe("Personal");
  });

  it("keep the setting and the last routes across a reload", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    const { mode, lastRoutes } = useWorkspaceTabsStore.getState();
    __reloadWorkspaceTabsForTests();
    expect(useWorkspaceTabsStore.getState()).toMatchObject({ mode, lastRoutes, selecting: null });
    expect(mode).toBe("workspaces");
  });

  it("move along the bar with the arrow keys and open with Enter", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    await vi.waitFor(() => expect(lastRoute(null)).toBe(apiDraft));
    tabNamed("Personal").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(tabNamed("Banneret App"));
    expect(activeTitle()).toBe("Personal");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(activeTitle()).toBe("Banneret App"));
  });

  it("leave the header's switcher to change workspace in a window too narrow for the bar", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    await page.viewport(700, 900);
    try {
      const bar = () => document.querySelector<HTMLElement>("[data-banneret-tabs-bar]")!;
      await vi.waitFor(() => expect(getComputedStyle(bar()).display).toBe("none"));
      // In the page header, with the sidebar sheet shut.
      await expect.element(switcher()).toBeVisible();
      await pickInSwitcher("Banneret App");
      await vi.waitFor(() => expect(useWorkspacesStore.getState().activeId).toBe(APP.id));
    } finally {
      await page.viewport(1400, 900);
    }
    await vi.waitFor(() => expect(activeTitle()).toBe("Banneret App"));
  });

  it("keep the page under a tab click still deciding from taking input", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    const body = () => document.querySelector<HTMLElement>("[data-banneret-tabs-body]")!;
    expect(body().inert).toBe(false);
    await act(() => useWorkspaceTabsStore.setState({ selecting: 1 }));
    try {
      expect(body().inert).toBe(true);
      expect(body().dataset.selecting).toBe("");
    } finally {
      await act(() => useWorkspaceTabsStore.setState({ selecting: null }));
    }
    expect(body().inert).toBe(false);
  });

  it("end the wait when the person opens a chat from the sidebar meanwhile", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    // A chat the shell does not list and whose load never answers: the click waits the full 5 s.
    const stuck = ThreadId.make("thread-never-loads");
    await act(() =>
      useWorkspaceTabsStore.setState((state) => ({
        lastRoutes: {
          ...state.lastRoutes,
          [APP.id]: {
            href: threadPath(stuck),
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: stuck },
          },
        },
      })),
    );
    const body = () => document.querySelector<HTMLElement>("[data-banneret-tabs-body]")!;
    await userEvent.click(tabNamed("Banneret App"));
    await vi.waitFor(() => expect(useWorkspaceTabsStore.getState().selecting).not.toBeNull());
    expect(body().inert).toBe(true);
    // The sidebar is outside the inert page, so a real click on a chat goes through.
    await page.elementLocator(sidebar()).getByText(THREAD.title).first().click();
    await vi.waitFor(() => {
      expect(path()).toBe(threadPath(THREAD.id));
      expect(useWorkspaceTabsStore.getState().selecting).toBeNull();
      expect(body().inert).toBe(false);
    });
  });

  it("end the wait when the click's own navigation fails", async () => {
    await using _app = await start({ mode: "workspaces" });
    await selectTab("Personal", apiDraft);
    await act(() =>
      useWorkspaceTabsStore.setState((state) => ({
        lastRoutes: {
          ...state.lastRoutes,
          [APP.id]: {
            href: threadPath(OTHER.id),
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: OTHER.id },
          },
        },
      })),
    );
    using navigate = vi.spyOn(router, "navigate").mockRejectedValueOnce(new Error("no route"));
    await expect(
      act(() =>
        selectWorkspaceTab(router, APP.id, {
          primary: ENVIRONMENT_ID,
          connected: [ENVIRONMENT_ID],
        }),
      ),
    ).rejects.toThrow("no route");
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(useWorkspaceTabsStore.getState().selecting).toBeNull();
    expect(document.querySelector<HTMLElement>("[data-banneret-tabs-body]")!.inert).toBe(false);
  });

  it("put the cursor in the composer when a tab click lands on a chat", async () => {
    await using _app = await start({ mode: "workspaces" });
    await act(() => setActiveWorkspace(APP.id));
    await go(threadPath(THREAD.id));
    await vi.waitFor(() => expect(lastRoute(APP.id)).toBe(threadPath(THREAD.id)));
    await selectTab("Personal", apiDraft);
    await selectTab("Banneret App", threadPath(THREAD.id));
    await vi.waitFor(() => {
      const composer = document.querySelector<HTMLElement>(
        '[data-chat-composer-stack="true"] [contenteditable="true"]',
      );
      expect(composer).not.toBeNull();
      expect(document.activeElement).toBe(composer);
    });
  });

  it("leaves the chats tabs when switched back to Chats", async () => {
    await using _app = await start({ mode: "workspaces" });
    await chooseTabsShow("Chats");
    await vi.waitFor(() => expect(tablist("Open tabs")).not.toBeNull());
    expect(activeTitle()).toBe(THREAD.title);
  });
});

/** The bar fits, and the selected tab stays in view. */
function expectBarLayout() {
  expectNoPageScroll();
  const bar = document.querySelector<HTMLElement>("[data-banneret-tabs-bar]")!;
  expectUnclipped(bar, "the bar");
  const options = page.getByRole("button", { name: "Tabs bar options" }).element();
  expectClickable(options, "the options button");
  const list = tablist("Workspace tabs")!;
  expectNoOverlap({ "the tabs": list, "the options button": options });
  expectNoOverlap(numbered("tab", tabs()));
  const selected = document.querySelector('[role="tab"][aria-selected="true"]')!;
  expectInside(selected, list.getBoundingClientRect(), "the selected tab");
  expectClickable(selected, "the selected tab");
}

forEachViewport("workspace tabs and the company sidebar fit", async (at) => {
  await using _app = await start({ mode: "workspaces" });
  await expect.element(page.getByText(`Answer 3 for ${THREAD.id}.`)).toBeInTheDocument();
  await vi.waitFor(() => {
    expectBarLayout();
    expect(companyRows()).toEqual(COMPANY_ROWS);
    for (const row of document.querySelectorAll("[data-sidebar-row]")) {
      expectInside(row, sidebar().getBoundingClientRect(), "a sidebar row");
    }
  });
  await at.screenshot();
});

const LONG_NAMES = Array.from(
  { length: 9 },
  (_, index) => `Northwind consolidated holdings platform ${index}`,
);

forEachViewport("workspace tabs with a shared start show the part that differs", async (at) => {
  await using _app = await start({
    mode: "workspaces",
    extra: LONG_NAMES.map((name, index) => ({
      id: `ws-long-${index}`,
      name,
      kind: "solo" as const,
      projectKeys: [],
      updatedAt: "2026-11-26T10:00:00.000Z",
    })),
  });
  const alike = () => tabs().filter((tab) => LONG_NAMES.includes(tab.textContent));
  await vi.waitFor(() => expect(alike()).toHaveLength(LONG_NAMES.length));
  await act(() => setActiveWorkspace("ws-long-8"));
  await vi.waitFor(() => expect(activeTitle()).toBe(LONG_NAMES[8]));
  await vi.waitFor(expectBarLayout);
  await at.screenshot();
  // Last: hovering a tab scrolls the bar away from the selected one.
  await expectTabsToldApart(alike(), { closable: false });
});

forEachViewport("the Tabs show setting fits Appearance settings", async (at) => {
  await using _app = await start({ mode: "chats" });
  await go("/settings/appearance");
  const select = page.getByRole("combobox", { name: "Tabs show" });
  await expect.element(select).toBeVisible();
  select.element().scrollIntoView({ block: "center" });
  await vi.waitFor(() => expectClickable(select.element(), "the Tabs show select"));
  await select.click();
  await vi.waitFor(() => {
    const options = page.getByRole("option").elements();
    expect(options.map((option) => option.textContent)).toEqual(["Chats", "Workspaces"]);
    for (const option of options) expectClickable(option, `the ${option.textContent} option`);
  });
  await at.screenshot();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
});
