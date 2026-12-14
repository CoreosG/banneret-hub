import { SidebarProjectFolderHeader } from "../components/sidebar/SidebarProjectFolderHeader";
import { OwnershipUnclearMark } from "./OwnershipUnclearMark";
import { observeRoute, useTabsStore, keep } from "./tabs/tabsStore";
import appCss from "../index.css?inline";
import * as Atom from "effect/reactivity/Atom";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  mergeBanneretWorkspaces,
  withWorkspaceClaims,
  ProjectId,
  ThreadId,
  type BanneretWorkspace,
  type ScratchOwnersRepairResult,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { COMPOSER_DRAFT_STORAGE_KEY, DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import {
  readProject,
  useDelegatedUnderParent,
  useProject,
  useProjects,
  useQuietThreadShells,
  useThreadShell,
} from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import type { Project } from "../types";
import { WorkspaceNoThreads } from "./WorkspaceNoThreads";
import { ToastProvider, toastManager } from "../components/ui/toast";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { makeThreadFixture } from "../test-fixtures";
import { useScratchOwners } from "./scratchOwnership";
import {
  repairCommand,
  scratchOwnersRepairRpc,
  useScratchOwnersRepair,
} from "./ScratchOwnersRepair";
import { heldContinueRpc, messageDigest } from "./HeldContinue";
import { useWorkspaceScopedThreads } from "./useWorkspaceScopedThreads";
import { WorkspacesHost } from "./WorkspacesHost";
import { useWorkspaceThreadRoute } from "./useWorkspaceThreadRoute";
import {
  notificationDescription,
  WorkspaceNotificationDescription,
} from "./workspaceNotifications";
import { useEnrolmentStore } from "./enrolmentStore";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import {
  filterThreadsForWorkspace,
  resolveWorkspaces,
  workspaceProjectKey,
} from "./workspaces.logic";
import {
  loadEnvironmentWorkspaces,
  UNSUPPORTED,
  useWorkspacesStore,
  workspacesRpc,
} from "./workspacesStore";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });

const LOCAL = EnvironmentId.make("local");

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: LOCAL,
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

const projects = [project("alpha"), project("beta"), project("gamma")];

function setup() {
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [],
    activeId: null,
    dialog: null,
  });
  // The environment's server: it keeps the newest copy of each workspace.
  let stored: BanneretWorkspace[] = [];
  vi.spyOn(workspacesRpc, "list").mockImplementation(async () => ({ workspaces: stored }));
  vi.spyOn(workspacesRpc, "put").mockImplementation(async (_environmentId, workspaces) => {
    stored = mergeBanneretWorkspaces(stored, workspaces);
    return { workspaces: stored };
  });
  vi.mocked(useProjects).mockReturnValue(projects);
  vi.mocked(useQuietThreadShells).mockReturnValue([]);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([LOCAL]);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([]);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(LOCAL);
  vi.mocked(useThreadShell).mockReturnValue(null);
  vi.mocked(useProject).mockImplementation(
    (ref) => projects.find((candidate) => candidate.id === ref?.projectId) ?? null,
  );
  return { stored: () => stored };
}

function SidebarHarness() {
  const groups = useSidebarProjectGroups();
  const threads = useWorkspaceScopedThreads(useQuietThreadShells());
  const router = useRouter();
  const { shownTarget } = useWorkspaceThreadRoute();
  return (
    <>
      <WorkspaceSwitcher homeLabel="T3 Code home" onBackdrop={false}>
        <span>Brand</span>
      </WorkspaceSwitcher>
      <ul aria-label="Sidebar projects">
        {groups.map((group) => (
          <li key={group.projectKey}>{group.displayName}</li>
        ))}
      </ul>
      <p aria-label="Empty sidebar">
        <WorkspaceNoThreads fallback="No threads yet" />
      </p>
      <ul aria-label="Sidebar threads">
        {threads.map((thread) => (
          <li key={thread.id}>
            <button
              type="button"
              onClick={() =>
                void router.navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId: thread.environmentId, threadId: thread.id },
                })
              }
            >
              {thread.title}
            </button>
          </li>
        ))}
      </ul>
      {shownTarget?.kind === "server" ? (
        <div data-testid="chat-contents">{shownTarget.threadRef.threadId}</div>
      ) : null}
      <ConfirmDialogHost />
      <WorkspacesHost />
    </>
  );
}

// The thread route the app uses, so opening a thread changes the router's params as it does there.
function createThreadRouter() {
  const root = createRootRoute({ component: SidebarHarness });
  const thread = createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" });
  const draft = createRoute({ getParentRoute: () => root, path: "/draft/$draftId" });
  return createRouter({
    routeTree: root.addChildren([thread, draft]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    disableGlobalCatchBoundary: true,
  });
}

const sidebarProjects = () => page.getByRole("list", { name: "Sidebar projects" });

// The switcher's radio items; the check is aria-hidden, so it is found by its slot.
function checkedWorkspaces() {
  return [...document.querySelectorAll('[role="menuitemradio"]')].flatMap((item) =>
    item.querySelector('[data-slot="menu-radio-item-indicator"]') === null
      ? []
      : [item.textContent],
  );
}

// The switcher only shows from the md breakpoint up, and the dialog's layering comes from the app's
// stylesheet.
async function prepareScreen(stack: DisposableStack) {
  await page.viewport(1280, 800);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
}

const clientWork = (projectKeys: string[]): BanneretWorkspace => ({
  id: "client",
  name: "Client work",
  kind: "solo",
  projectKeys,
  updatedAt: "2026-11-26T10:00:00.000Z",
});

describe("WorkspaceSwitcher", () => {
  it("explains which checkout is missing a company folder assignment", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    const canonicalKey = "github.com/example/shared";
    const member = {
      ...project("desktop"),
      repositoryIdentity: {
        canonicalKey,
        rootPath: "/projects/desktop",
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://github.com/example/shared.git",
        },
      },
      environmentLabel: "Desk",
    };
    const company: BanneretWorkspace = {
      ...clientWork([workspaceProjectKey(member)]),
      kind: "enterprise",
      relay: { origin: "https://relay.example", displayName: "Client" },
    };
    useWorkspacesStore.setState({ byEnvironment: { [LOCAL]: [company] } });
    stack.defer(() => useWorkspacesStore.setState({ byEnvironment: {} }));
    const onToggle = vi.fn();
    const onContextMenu = vi.fn();
    const group = {
      ...member,
      projectKey: canonicalKey,
      displayName: "Shared project",
      memberProjects: [member],
    } as never;
    await using row = await render(
      <ul className="dark w-[272px] bg-sidebar text-sidebar-foreground p-2">
        <SidebarProjectFolderHeader
          group={group}
          collapsed
          hiddenThreads={[]}
          onToggle={onToggle}
          onNewThread={vi.fn()}
          onContextMenu={onContextMenu}
        />
      </ul>,
    );
    await page.viewport(320, 280);

    const warning = row.getByRole("button", { name: "Unassigned · Shared project" });
    await warning.click();
    expect(onToggle).not.toHaveBeenCalled();
    await expect.element(page.getByText("Desk · /projects/desktop", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(warning).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await page.getByRole("button", { name: "Open project menu" }).click();
    expect(onContextMenu).toHaveBeenCalledWith(group, expect.anything(), "mouse");
    await row.getByRole("button", { name: "Shared project", exact: true }).click();
    expect(onToggle).toHaveBeenCalledOnce();
    await row.unmount();
    await using screen = await render(
      <OwnershipUnclearMark group={{ memberProjects: [member] } as never} />,
    );
    await userEvent.hover(screen.getByText("Unassigned"));
    await expect
      .element(page.getByText(/right-click the project and choose Move to workspace/))
      .toBeVisible();
    await expect.element(page.getByText("Desk · /projects/desktop", { exact: true })).toBeVisible();
  });

  it("opens the join wizard for an unreadable saved join with no workspace", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    useEnrolmentStore.setState({ unreadable: { [LOCAL]: ["ent-unreadable"] } });
    stack.defer(() => useEnrolmentStore.setState({ unreadable: {} }));
    const router = createThreadRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(
      page.getByRole("menuitem", { name: /This company's saved join could not be read · Re-join/ }),
    );
    expect(useWorkspacesStore.getState().dialog).toEqual({ kind: "enterprise" });
  });

  it("scopes the sidebar to a new workspace, switches back, and follows an opened thread", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    const router = createThreadRouter();
    // The test drives a router that has the thread route, not render()'s empty one.
    await using _screen = await render(<RouterProvider router={router} />, { router: false });

    await expect.element(sidebarProjects().getByText("alpha")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(page.getByRole("menuitem", { name: "New workspace…" }));
    await userEvent.fill(page.getByLabelText("Name"), "Client work");
    await userEvent.click(page.getByText("beta", { exact: true }).last());
    await userEvent.click(page.getByRole("button", { name: "Create workspace" }));

    // The new workspace is active and shows only its project; the server stored it.
    await expect.element(sidebarProjects().getByText("beta")).toBeVisible();
    await expect.element(sidebarProjects().getByText("alpha")).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(server.stored().map((entry) => entry.name)).toEqual(["Client work"]),
    );

    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Default" }));
    await expect.element(sidebarProjects().getByText("alpha")).toBeVisible();
    await expect.element(sidebarProjects().getByText("gamma")).toBeVisible();
    await expect.element(sidebarProjects().getByText("beta")).not.toBeInTheDocument();

    // A link opens the thread and asks before switching to its workspace.
    const threadRef = scopeThreadRef(LOCAL, ThreadId.make("t1"));
    vi.mocked(useThreadShell).mockReturnValue({
      environmentId: LOCAL,
      id: threadRef.threadId,
      projectId: ProjectId.make("beta"),
    } as EnvironmentThreadShell);
    await act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: "local", threadId: "t1" },
      }),
    );
    const confirmation = page.getByRole("alertdialog", { name: /Client work/ });
    await expect.element(confirmation).toBeVisible();
    expect(useWorkspacesStore.getState().activeId).toBeNull();
    await userEvent.click(confirmation.getByRole("button", { name: "Confirm" }));
    await expect.element(sidebarProjects().getByText("beta")).toBeVisible();
    await expect.element(sidebarProjects().getByText("alpha")).not.toBeInTheDocument();
  });

  it("switches to the workspace of a draft opened in one of its projects", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    const drafts = useComposerDraftStore.getState();
    stack.defer(() => {
      useComposerDraftStore.setState(drafts, true);
      localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
    });
    // Personal is active; beta belongs to Client work.
    useWorkspacesStore.setState({ local: [clientWork([workspaceProjectKey(projects[1]!)])] });
    const router = createThreadRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await expect.element(sidebarProjects().getByText("alpha")).toBeVisible();
    await expect.element(sidebarProjects().getByText("beta")).not.toBeInTheDocument();

    // "New thread in beta" (palette, sidebar or keybinding) opens a draft route for beta.
    const draftId = DraftId.make("draft-beta");
    drafts.setLogicalProjectDraftThreadId(
      "beta",
      scopeProjectRef(LOCAL, projects[1]!.id),
      draftId,
      {
        threadId: ThreadId.make("draft-thread"),
      },
    );
    await act(() => router.navigate({ to: "/draft/$draftId", params: { draftId } }));
    const confirmation = page.getByRole("alertdialog", { name: /Client work/ });
    await expect.element(confirmation).toBeVisible();
    expect(useWorkspacesStore.getState().activeId).toBeNull();
    await userEvent.click(confirmation.getByRole("button", { name: "Confirm" }));

    await expect.element(sidebarProjects().getByText("beta")).toBeVisible();
    await expect.element(sidebarProjects().getByText("alpha")).not.toBeInTheDocument();
    expect(useWorkspacesStore.getState().activeId).toBe("client");
  });

  it.each(["Cancel", "Escape"])(
    "closes the switch question on %s when a draft's own picker moves it out of the workspace",
    async (answer) => {
      using stack = new DisposableStack();
      await prepareScreen(stack);
      setup();
      const drafts = useComposerDraftStore.getState();
      stack.defer(() => {
        useComposerDraftStore.setState(drafts, true);
        localStorage.removeItem(COMPOSER_DRAFT_STORAGE_KEY);
      });
      // Client work is active and owns beta; alpha is Default's.
      useWorkspacesStore.setState({
        local: [clientWork([workspaceProjectKey(projects[1]!)])],
        activeId: "client",
      });
      const router = createThreadRouter();
      await using _screen = await render(<RouterProvider router={router} />, { router: false });
      const draftId = DraftId.make("draft-beta");
      drafts.setLogicalProjectDraftThreadId(
        "beta",
        scopeProjectRef(LOCAL, projects[1]!.id),
        draftId,
        { threadId: ThreadId.make("draft-thread") },
      );
      await act(() => router.navigate({ to: "/draft/$draftId", params: { draftId } }));
      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

      // The draft's machine or project picker puts it in a Default project, on the same route.
      await act(() =>
        useComposerDraftStore
          .getState()
          .setDraftThreadContext(draftId, { projectRef: scopeProjectRef(LOCAL, projects[0]!.id) }),
      );
      const confirmation = page.getByRole("alertdialog", { name: /Default/ });
      await expect.element(confirmation).toBeVisible();
      if (answer === "Cancel") {
        await userEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
      } else {
        await userEvent.keyboard("{Escape}");
      }
      // Nothing changed: the draft is back in beta, on screen, and the question does not come back.
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(
          projects[1]!.id,
        ),
      );
      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
      expect(useWorkspacesStore.getState().activeId).toBe("client");
      expect(router.state.location.pathname).toBe(`/draft/${draftId}`);
    },
  );

  it.each([true, false])(
    "goes home on Cancel and discards only a rejected preview (kept %s)",
    async (kept) => {
      using stack = new DisposableStack();
      await prepareScreen(stack);
      setup();
      useWorkspacesStore.setState({
        local: [clientWork([workspaceProjectKey(projects[1]!)])],
        activeId: "client",
      });
      vi.mocked(useThreadShell).mockReturnValue({
        environmentId: LOCAL,
        id: ThreadId.make("t1"),
        projectId: ProjectId.make("beta"),
      } as EnvironmentThreadShell);
      const router = createThreadRouter();
      await using _screen = await render(<RouterProvider router={router} />, { router: false });
      await act(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: "local", threadId: "t1" },
        }),
      );
      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

      // Another window moves the open thread into alpha, a Default project.
      vi.mocked(useThreadShell).mockReturnValue({
        environmentId: LOCAL,
        id: ThreadId.make("t1"),
        projectId: ProjectId.make("alpha"),
      } as EnvironmentThreadShell);
      await act(() =>
        useWorkspacesStore.setState({ local: [clientWork([workspaceProjectKey(projects[1]!)])] }),
      );
      const before = useTabsStore.getState();
      stack.defer(() => useTabsStore.setState(before, true));
      useTabsStore.setState({ tabs: [], activeId: null, activating: null });
      observeRoute({
        kind: "thread",
        href: router.state.location.pathname,
        threadRef: { environmentId: "local", threadId: "t1" },
        title: "Thread outside Client work",
        draft: false,
      });
      const preview = useTabsStore.getState().tabs[0]!;
      if (kept) keep(preview.id);
      const confirmation = page.getByRole("alertdialog", { name: /Default/ });
      await expect.element(confirmation).toBeVisible();
      await userEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
      expect(useWorkspacesStore.getState().activeId).toBe("client");
      expect(useTabsStore.getState().tabs).toHaveLength(kept ? 1 : 0);
    },
  );

  it("opens only the active workspace's No project rows without switching", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    const scratch = { ...project("scratch"), title: "No project", isScratch: true as const };
    const personalFixture = makeThreadFixture({
      id: ThreadId.make("personal"),
      projectId: scratch.id,
      environmentId: LOCAL,
      title: "Personal notes",
    });
    // The server sends null for a No project thread it has no named workspace for.
    const personal = {
      ...personalFixture,
      source: { ...personalFixture.source, scratchWorkspaceId: null },
    };
    const company = makeThreadFixture({
      id: ThreadId.make("company"),
      projectId: scratch.id,
      environmentId: LOCAL,
      title: "Company notes",
    });
    useWorkspacesStore.setState({ local: [clientWork([])], activeId: "client" });
    useScratchOwners.setState({ byEnvironment: { [LOCAL]: { [company.id]: "client" } } });
    stack.defer(() => useScratchOwners.setState({ byEnvironment: {} }));
    vi.mocked(useProjects).mockReturnValue([scratch]);
    vi.mocked(useProject).mockReturnValue(scratch);
    vi.mocked(useQuietThreadShells).mockReturnValue([personal, company]);
    const router = createThreadRouter();
    vi.mocked(useThreadShell).mockImplementation(
      (ref) => [personal, company].find((thread) => thread.id === ref?.threadId) ?? null,
    );
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    const companyRow = page.getByRole("button", { name: "Company notes" });
    const personalRow = page.getByRole("button", { name: "Personal notes" });
    await expect.element(companyRow).toBeVisible();
    await expect.element(personalRow).not.toBeInTheDocument();
    await userEvent.click(companyRow);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/company"));
    expect(useWorkspacesStore.getState().activeId).toBe("client");
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

    await expect.element(page.getByTestId("chat-contents")).toHaveTextContent("company");
    // A settings or other workspace change may leave the URL alone. The content is still gated.
    await act(() => useWorkspacesStore.setState({ activeId: null }));
    expect(router.state.location.pathname).toBe("/local/company");
    await expect.element(page.getByTestId("chat-contents")).not.toBeInTheDocument();
    await act(() => useWorkspacesStore.setState({ activeId: "client" }));
    await expect.element(page.getByTestId("chat-contents")).toHaveTextContent("company");

    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Default" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await expect.element(page.getByTestId("chat-contents")).not.toBeInTheDocument();
    await expect.element(personalRow).toBeVisible();
    await expect.element(companyRow).not.toBeInTheDocument();
    await userEvent.click(personalRow);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/personal"));
    expect(useWorkspacesStore.getState().activeId).toBeNull();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();

    await act(() =>
      router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: LOCAL, threadId: company.id },
      }),
    );
    const confirmation = page.getByRole("alertdialog", { name: /Client work/ });
    await expect.element(confirmation).toBeVisible();
    await expect.element(page.getByTestId("chat-contents")).not.toBeInTheDocument();
    await userEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/personal"));
    await expect.element(page.getByTestId("chat-contents")).toHaveTextContent("personal");

    expect(useWorkspacesStore.getState().activeId).toBeNull();
    await expect.element(personalRow).toBeVisible();

    await act(() => router.navigate({ href: "/local/company" }));
    await expect.element(confirmation).toBeVisible();
    // Programmatic navigation, such as a browser Back action, must close the old prompt.
    await act(() => router.navigate({ href: "/local/personal" }));
    await expect.element(confirmation).not.toBeInTheDocument();
    await expect.element(page.getByTestId("chat-contents")).toHaveTextContent("personal");
  });

  // The reported Mac: eight deleted workspaces and one Enterprise entry it never joined, no ownership
  // snapshot, a shell with no owner hint, and an active workspace left over from that entry.
  it.each([true, false])(
    "lists and opens its own No project thread (enrolments read: %s)",
    async (enrolmentsRead) => {
      using stack = new DisposableStack();
      await prepareScreen(stack);
      const server = setup();
      const deleted = Array.from({ length: 8 }, (_, index) => ({
        ...clientWork([]),
        id: `solo-${index}`,
        deleted: true as const,
      }));
      const neverJoined: BanneretWorkspace = {
        id: "ent-1111111111111111",
        name: "Never joined",
        kind: "enterprise",
        projectKeys: ["a", "b", "c", "d", "e", "f"].map((key) => `repo:example/${key}`),
        updatedAt: "2026-11-27T10:00:00.000Z",
        relay: { origin: "https://never-joined.example", displayName: "Never joined" },
      };
      await workspacesRpc.put(LOCAL, [...deleted, neverJoined]);
      expect(server.stored()).toHaveLength(9);
      useWorkspacesStore.setState({ activeId: neverJoined.id });
      if (enrolmentsRead) useEnrolmentStore.setState({ views: { [LOCAL]: [] } });
      stack.defer(() => useEnrolmentStore.setState({ views: {} }));
      const scratch = { ...project("scratch"), title: "No project", isScratch: true as const };
      const thread = makeThreadFixture({
        id: ThreadId.make("mac-chat"),
        projectId: scratch.id,
        environmentId: LOCAL,
        title: "Mac chat",
      });
      expect(thread.source.scratchWorkspaceId).toBeUndefined();
      vi.mocked(useProjects).mockReturnValue([scratch]);
      vi.mocked(useProject).mockReturnValue(scratch);
      vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
      vi.mocked(useThreadShell).mockReturnValue(thread);
      const router = createThreadRouter();
      await using _screen = await render(<RouterProvider router={router} />, { router: false });
      const row = page.getByRole("button", { name: "Mac chat" });
      await expect.element(row).toBeVisible();
      await userEvent.click(row);
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/mac-chat"));
      await expect.element(page.getByTestId("chat-contents")).toHaveTextContent("mac-chat");
      if (enrolmentsRead) {
        await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
        await vi.waitFor(() => expect(checkedWorkspaces()).toEqual(["Default"]));
        await expect
          .element(page.getByRole("menuitemradio", { name: /Never joined/ }))
          .not.toBeInTheDocument();
        await userEvent.keyboard("{Escape}");
      }
    },
  );

  it("warns once in the switcher when a machine's No project ownership cannot be read", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    useScratchOwners.setState({ unreadable: { [LOCAL]: true } });
    stack.defer(() => useScratchOwners.setState({ unreadable: {} }));
    const router = createThreadRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await expect
      .element(page.getByRole("menuitem", { name: /No project ownership .* could not be read/ }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
  });

  it("assigns threads that lost their owner only to the owner the person picks", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    useScratchOwners.setState({
      unreadable: { [LOCAL]: true },
      byEnvironment: { [LOCAL]: { t3: "unassigned" } as never },
    });
    stack.defer(() => useScratchOwners.setState({ unreadable: {}, byEnvironment: {} }));
    stack.use(vi.spyOn(repairCommand, "permissionAtom")).mockImplementation(() => Atom.make(true));
    stack.defer(() => useScratchOwnersRepair.setState({ open: false, busy: false, rows: [] }));
    const preview: ScratchOwnersRepairResult = {
      state: "preview",
      kept: 2,
      dropped: 1,
      seeded: 0,
      fingerprint: "f1",
      unassigned: [
        { threadId: ThreadId.make("t1"), title: "Notes" },
        { threadId: ThreadId.make("t2"), title: "Plan" },
      ],
      targets: [
        { id: "personal", name: "Default" },
        { id: "client", name: "Client work" },
      ],
      continuable: [],
    };
    const call = stack
      .use(vi.spyOn(scratchOwnersRepairRpc, "call"))
      .mockImplementation(async (_environmentId, input) =>
        input.confirm === undefined
          ? { result: preview }
          : {
              result: {
                ...preview,
                state: "repaired" as const,
                unassigned: [{ threadId: ThreadId.make("t2"), title: "Plan" }],
                backup: "/userdata/banneret/old.bak",
              },
            },
      );
    const router = createThreadRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await expect
      .element(page.getByRole("menuitem", { name: /1 No project thread is unassigned .* Assign…/ }))
      .toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: /could not be read .* Repair…/ }));
    const dialog = page.getByRole("alertdialog");
    await expect
      .element(dialog.getByText(/2 owners recovered from the file; 1 unreadable entry dropped/))
      .toBeVisible();
    // Nothing is chosen by default: every thread starts as "Leave unassigned".
    await expect
      .element(dialog.getByRole("combobox", { name: "Owner of Plan" }))
      .toHaveTextContent("Leave unassigned");
    expect(call.mock.calls).toEqual([[LOCAL, {}]]);
    await userEvent.click(dialog.getByRole("combobox", { name: "Owner of Notes" }));
    await userEvent.click(page.getByRole("option", { name: "Client work" }));
    await userEvent.click(dialog.getByRole("button", { name: "Apply" }));
    await expect
      .element(dialog.getByText(/The old file is at \/userdata\/banneret\/old\.bak\./))
      .toBeVisible();
    expect(call.mock.calls).toEqual([
      [LOCAL, {}],
      [LOCAL, { confirm: "f1", assign: { t1: "client" } }],
    ]);
  });
  it("offers Continue for a hand-off that waited, shows its message first, and sends it once", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    useScratchOwners.setState({
      unreadable: {},
      byEnvironment: { [LOCAL]: { t1: "unassigned" } as never },
    });
    stack.defer(() => useScratchOwners.setState({ unreadable: {}, byEnvironment: {} }));
    stack.use(vi.spyOn(repairCommand, "permissionAtom")).mockImplementation(() => Atom.make(true));
    stack.defer(() => useScratchOwnersRepair.setState({ open: false, busy: false, rows: [] }));
    const handoff = { threadId: ThreadId.make("t1"), title: "Notes" };
    const preview: ScratchOwnersRepairResult = {
      state: "preview",
      kept: 0,
      dropped: 0,
      seeded: 0,
      fingerprint: "f1",
      unassigned: [handoff],
      targets: [{ id: "client", name: "Client work" }],
      continuable: [],
    };
    stack
      .use(vi.spyOn(scratchOwnersRepairRpc, "call"))
      .mockImplementation(async (_environmentId, input) => ({
        result:
          input.confirm === undefined
            ? preview
            : {
                ...preview,
                state: "repaired" as const,
                unassigned: [],
                continuable: [{ ...handoff, prompt: "Pick up the retry work where it stopped." }],
              },
      }));
    const sent = stack
      .use(vi.spyOn(heldContinueRpc, "continueThread"))
      .mockResolvedValueOnce({ message: "The thread could not take the message." })
      .mockResolvedValue({ sent: true });
    const router = createThreadRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(
      page.getByRole("menuitem", { name: /1 No project thread is unassigned/ }),
    );
    const dialog = page.getByRole("alertdialog");
    // Nothing to continue while the thread is unassigned.
    await expect.element(dialog.getByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("combobox", { name: "Owner of Notes" }));
    await userEvent.click(page.getByRole("option", { name: "Client work" }));
    await userEvent.click(dialog.getByRole("button", { name: "Apply" }));
    // The message the other machine wrote is shown before anything is sent.
    await expect
      .element(dialog.getByLabelText("The held message"))
      .toHaveTextContent("Pick up the retry work where it stopped.");
    expect(sent).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Continue" }));
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("The thread could not take the message.");
    // A refused send can be tried again.
    await userEvent.click(dialog.getByRole("button", { name: "Continue" }));
    await expect.element(dialog.getByRole("button", { name: "Sent" })).toBeDisabled();
    // What goes back is the digest of the text on the screen.
    const digest = await messageDigest("Pick up the retry work where it stopped.");
    expect(sent.mock.calls).toEqual([
      [LOCAL, "t1", digest],
      [LOCAL, "t1", digest],
    ]);
  });
  it("uses a generic notification body for a scratch thread owned by another workspace", () => {
    setup();
    const scratch = { ...project("scratch"), isScratch: true as const };
    const thread = makeThreadFixture({
      id: ThreadId.make("company-note"),
      projectId: scratch.id,
      environmentId: LOCAL,
      title: "Private title",
    });
    vi.mocked(readProject).mockReturnValue(scratch);
    useWorkspacesStore.setState({
      local: [clientWork([])],
      activeId: null,
      byEnvironment: { [LOCAL]: [] },
    });
    useScratchOwners.setState({ byEnvironment: { [LOCAL]: { [thread.id]: "client" } } });
    try {
      expect(notificationDescription(thread, true)).toBe("A thread in Client work finished.");
      useWorkspacesStore.setState({ activeId: "client" });
      expect(notificationDescription(thread, true)).toBe("Private title");
    } finally {
      useScratchOwners.setState({ byEnvironment: {} });
    }
  });

  it("refreshes the title of a toast that was already open when the workspace changed", async () => {
    setup();
    const scratch = { ...project("scratch"), isScratch: true as const };
    const thread = makeThreadFixture({
      id: ThreadId.make("company-toast"),
      projectId: scratch.id,
      environmentId: LOCAL,
      title: "Confidential company title",
    });
    vi.mocked(readProject).mockReturnValue(scratch);
    useWorkspacesStore.setState({
      local: [clientWork([])],
      activeId: "client",
      byEnvironment: { [LOCAL]: [] },
    });
    useScratchOwners.setState({ byEnvironment: { [LOCAL]: { [thread.id]: "client" } } });
    await using _screen = await render(
      <ToastProvider timeout={0}>
        <span />
      </ToastProvider>,
    );
    const status = "A thread in Client work finished.";
    try {
      await act(() => {
        toastManager.add({
          title: "Thread completed",
          description: <WorkspaceNotificationDescription thread={thread} completion />,
        });
      });
      await expect.element(page.getByText(thread.title, { exact: true })).toBeVisible();
      await act(() => useWorkspacesStore.setState({ activeId: null }));
      await expect.element(page.getByText(thread.title, { exact: true })).not.toBeInTheDocument();
      await expect.element(page.getByText(status, { exact: true })).toBeVisible();
    } finally {
      useScratchOwners.setState({ byEnvironment: {} });
    }
  });

  it("checks the active workspace in the menu", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    useWorkspacesStore.setState({ local: [clientWork([])] });
    const router = createThreadRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });

    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await expect.element(page.getByRole("menuitemradio", { name: "Client work" })).toBeVisible();
    expect(checkedWorkspaces()).toEqual(["Default"]);

    await userEvent.click(page.getByRole("menuitemradio", { name: "Client work" }));
    // Picking closes the menu; reopen it once it has gone.
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await expect
      .element(page.getByRole("menuitemradio", { name: "Client work" }))
      .toHaveAttribute("aria-checked", "true");
    await vi.waitFor(() => expect(checkedWorkspaces()).toEqual(["Client work"]));
  });

  it("names the active workspace when the sidebar has no threads", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    setup();
    useWorkspacesStore.setState({ local: [clientWork([])] });
    const router = createThreadRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    const empty = page.getByLabelText("Empty sidebar");

    await expect.element(empty).toHaveTextContent("No threads yet");
    await act(() => useWorkspacesStore.setState({ activeId: "client" }));
    await expect.element(empty).toHaveTextContent("No threads in Client work yet");
  });
});

describe("loadEnvironmentWorkspaces", () => {
  const workspace: BanneretWorkspace = {
    id: "w1",
    name: "Client work",
    kind: "solo",
    projectKeys: [],
    updatedAt: "2026-11-26T10:00:00.000Z",
  };

  it("settles a machine that cannot answer on no workspaces, shows its threads and asks again", async () => {
    setup();
    using _timers = fakeTimers();
    {
      const scratch = { ...project("scratch"), isScratch: true as const };
      const company = {
        id: "company",
        environmentId: LOCAL,
        projectId: scratch.id,
        source: { scratchWorkspaceId: "w1" },
      };
      const copy = () => useWorkspacesStore.getState().byEnvironment[LOCAL];
      const listed = () => {
        const { local, byEnvironment } = useWorkspacesStore.getState();
        return filterThreadsForWorkspace(
          [company],
          [scratch],
          resolveWorkspaces(local, ...Object.values(byEnvironment)),
          null,
          {},
          byEnvironment,
        );
      };
      // A timed-out read settles on no workspaces: the thread shows in Personal meanwhile.
      vi.mocked(workspacesRpc.list).mockResolvedValue(null);
      await loadEnvironmentWorkspaces(LOCAL);
      expect(copy()).toEqual([]);
      expect(listed()).toEqual([company]);
      // It asks again, and the answer places the thread in its workspace.
      vi.mocked(workspacesRpc.list).mockResolvedValue({ workspaces: [workspace] });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(copy()).toEqual([workspace]);
      expect(listed()).toEqual([]);
      // A machine without the method has no workspaces, and is not asked again.
      useWorkspacesStore.setState({ byEnvironment: {} });
      vi.mocked(workspacesRpc.list).mockClear().mockResolvedValue(UNSUPPORTED);
      await loadEnvironmentWorkspaces(LOCAL);
      expect(copy()).toEqual([]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(workspacesRpc.list).toHaveBeenCalledTimes(1);
      // No answer keeps the last copy.
      vi.mocked(workspacesRpc.list).mockResolvedValue(null);
      useWorkspacesStore.setState({ byEnvironment: { [LOCAL]: [workspace] } });
      await loadEnvironmentWorkspaces(LOCAL, 3);
      expect(copy()).toEqual([workspace]);
      expect(workspacesRpc.put).not.toHaveBeenCalled();
    }
  });

  it.each(["peer", "local"])(
    "synchronizes a released folder when %s answers first",
    async (first) => {
      setup();
      const peer = EnvironmentId.make("peer");
      const key = "path:local:/projects/site";
      const active = withWorkspaceClaims(workspace, new Map([[key, false]]), workspace.updatedAt);
      const updatedAt = "2026-11-26T10:01:00.000Z";
      const released = withWorkspaceClaims(
        { ...active, updatedAt },
        new Map([[key, true]]),
        updatedAt,
      );
      const copies = new Map([
        [LOCAL, [released]],
        [peer, [active]],
      ]);
      vi.mocked(workspacesRpc.list).mockImplementation(async (id) => ({
        workspaces: copies.get(id)!,
      }));
      const ready = new Set<EnvironmentId>();
      for (const id of first === "peer" ? [peer, LOCAL] : [LOCAL, peer]) {
        await loadEnvironmentWorkspaces(id, 0, ready);
      }
      expect(workspacesRpc.put).toHaveBeenCalledTimes(1);
      expect(workspacesRpc.put).toHaveBeenCalledWith(peer, [released]);
      expect(useWorkspacesStore.getState().byEnvironment[peer]).toEqual([released]);
    },
  );

  it("does not send a later answer to a timed-out, disconnected or departed peer", async () => {
    setup();
    const left = EnvironmentId.make("left");
    const offline = EnvironmentId.make("offline");
    const missing = EnvironmentId.make("missing");
    const connected = new Set([LOCAL, left, offline, missing]);
    const ready = new Set<EnvironmentId>();
    const company: BanneretWorkspace = {
      ...workspace,
      kind: "enterprise",
      relay: { origin: "https://relay.example", displayName: "Company" },
    };
    vi.mocked(workspacesRpc.list)
      .mockResolvedValueOnce({ workspaces: [{ ...company, deleted: true }] })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ workspaces: [] })
      .mockResolvedValueOnce({ workspaces: [company] });
    await loadEnvironmentWorkspaces(left, 0, ready, connected);
    await loadEnvironmentWorkspaces(missing, 3, ready, connected);
    await loadEnvironmentWorkspaces(offline, 0, ready, connected);
    connected.delete(offline);
    ready.delete(offline);
    vi.mocked(workspacesRpc.put).mockClear();
    await loadEnvironmentWorkspaces(LOCAL, 0, ready, connected);
    expect(workspacesRpc.put).not.toHaveBeenCalled();
    expect(useWorkspacesStore.getState().byEnvironment[left]?.[0]?.deleted).toBe(true);
  });

  it("sends an environment that is behind the workspaces it lacks", async () => {
    const server = setup();
    useWorkspacesStore.setState({ local: [workspace] });
    await loadEnvironmentWorkspaces(LOCAL);
    expect(server.stored()).toEqual([workspace]);
    expect(useWorkspacesStore.getState().byEnvironment[LOCAL]).toEqual([workspace]);
  });
});
