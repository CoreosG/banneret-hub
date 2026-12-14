import "../index.css";

import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestratorDesignations,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { SidebarGroup, SidebarMenu, SidebarProvider } from "../components/ui/sidebar";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import * as localApi from "../localApi";
import { readThreadShell, useQuietThreadShell } from "../state/entities";
import { groupSidebarThreadsByProject } from "../components/Sidebar.logic";
import { relayKey } from "./enrolmentStore";
import { OrchestratorMarker } from "./OrchestratorMarker";
import { MainOrchestratorRow } from "./MainOrchestratorRow";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { keepEmptyFolder } from "./projectOrchestrators";
import { useWithoutShownOrchestrators } from "./sidebarOrchestrators";
import { SidebarProjectFolderHeader } from "./setupSync/SidebarProjectSetupSync";

vi.mock("../state/entities", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock(import("./setupSync/Settings"), async (original) => ({
  ...(await original()),
  useSetupSync: (() => ({ view: null })) as never,
}));

const environmentId = EnvironmentId.make("project-orchestrator");
const projectId = ProjectId.make("notes");
const orchestrator = ThreadId.make("notes-orchestrator");
const target = { environmentId, relayOrigin: PERSONAL_ORIGIN };
type Shell = NonNullable<ReturnType<typeof useQuietThreadShell>>;
const shell = (id: ThreadId, title: string, extra: Partial<Shell> = {}) =>
  ({ id, environmentId, title, ...extra }) as Shell;

const project = {
  id: projectId,
  environmentId,
  workspaceRoot: "/workspace/notes",
  title: "Field Notes",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const group = {
  ...project,
  projectKey: "notes-project",
  displayName: "Field Notes",
  groupedProjectCount: 1,
  environmentPresence: "local-only",
  allRemoteMembersAreDesktopLocal: false,
  allRemoteMembersAreWsl: false,
  memberProjects: [{ ...project, physicalProjectKey: "notes-checkout", environmentLabel: "Desk" }],
  memberProjectRefs: [{ environmentId, projectId }],
  remoteEnvironmentLabels: [],
  pinned: false,
  archived: false,
} as unknown as SidebarProjectSnapshot;

/** What the sidebar draws for one project folder: its header, then the folder's own threads. */
function Folder(props: { collapsed: boolean; threads: ReadonlyArray<Shell> }) {
  const listed = useWithoutShownOrchestrators(props.threads);
  return (
    <SidebarProvider>
      <SidebarGroup>
        <SidebarMenu aria-label="Projects">
          <SidebarProjectFolderHeader
            group={group}
            collapsed={props.collapsed}
            hiddenThreads={[]}
            onToggle={() => undefined}
            onNewThread={() => undefined}
            onContextMenu={() => undefined}
          />
        </SidebarMenu>
        <ul aria-label="Threads">
          {listed.map((thread) => (
            <li key={thread.id}>{thread.title}</li>
          ))}
        </ul>
      </SidebarGroup>
    </SidebarProvider>
  );
}

/** The sidebar's folder building: the list without shown orchestrators, grouped, empty folders kept. */
function Folders(props: { threads: ReadonlyArray<Shell> }) {
  const [collapsed, setCollapsed] = useState(true);
  const listed = useWithoutShownOrchestrators(props.threads);
  const folders = groupSidebarThreadsByProject([group], listed, keepEmptyFolder);
  return (
    <SidebarProvider>
      <button type="button" onClick={() => setCollapsed(false)}>
        Open folders
      </button>
      <SidebarGroup>
        <SidebarMenu aria-label="Projects">
          {folders.map((folder) => (
            <Fragment key={folder.group.projectKey}>
              <SidebarProjectFolderHeader
                group={folder.group}
                collapsed={collapsed}
                hiddenThreads={[]}
                onToggle={() => undefined}
                onNewThread={() => undefined}
                onContextMenu={() => undefined}
              />
              {!collapsed &&
                folder.threads.map((thread) => <li key={thread.id}>{thread.title}</li>)}
            </Fragment>
          ))}
        </SidebarMenu>
      </SidebarGroup>
    </SidebarProvider>
  );
}

const app = (view: React.ReactNode) =>
  createRouter({
    routeTree: createRootRoute({ component: () => view }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });

function designate(designations: Partial<OrchestratorDesignations>, threadShell: Shell | null) {
  useOrchestrators.setState({
    byRelay: { [relayKey(target)]: { main: null, projects: {}, ...designations } },
  });
  vi.mocked(useQuietThreadShell).mockReturnValue(threadShell);
  vi.mocked(readThreadShell).mockReturnValue(threadShell);
}

const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    useOrchestrators.setState({ byRelay: {} });
    vi.mocked(useQuietThreadShell).mockRestore();
    vi.mocked(readThreadShell).mockRestore();
  },
});

const threads = (extra: Partial<Shell> = {}) => [
  shell(orchestrator, "Notes planning", extra),
  shell(ThreadId.make("other"), "Loose ideas"),
];
const mount = (view: React.ReactNode) => render(<RouterProvider router={app(view) as never} />);

it("lists a project's orchestrator once, in its row under the project header", async () => {
  using _clean = cleanUp();
  designate({ projects: { [projectId]: orchestrator } }, shell(orchestrator, "Notes planning"));
  await using screen = await mount(<Folder collapsed={false} threads={threads()} />);

  const row = page.getByRole("button", { name: /^Orchestrator/ });
  await expect.element(row).toBeVisible();
  await expect.element(screen.getByTestId("orchestrator-status")).toHaveTextContent("Waiting");
  const list = page.getByRole("list", { name: "Threads" });
  await expect.element(list.getByText("Loose ideas")).toBeVisible();
  await expect.element(list.getByText("Notes planning")).not.toBeInTheDocument();
  await row.hover();
  await expect.element(page.getByText("Notes planning", { exact: true })).toBeVisible();
});

it.each([
  ["a project's", { projects: { [projectId]: orchestrator } }],
  ["the main", { main: orchestrator }],
])("opens the thread menu on a right-click of %s orchestrator row", async (_, designations) => {
  using _clean = cleanUp();
  designate(
    designations,
    shell(orchestrator, "Notes planning", {
      projectId,
      lineage: {} as never,
      latestRun: null,
      runtime: null,
    }),
  );
  const show = vi.fn().mockResolvedValue(null);
  using _api = vi.spyOn(localApi, "readLocalApi").mockReturnValue({
    contextMenu: { show, close: vi.fn() },
  } as never);
  await using _screen = await mount(
    "main" in designations ? (
      <SidebarProvider>
        <SidebarMenu>
          <MainOrchestratorRow target={target} />
        </SidebarMenu>
      </SidebarProvider>
    ) : (
      <Folder collapsed={false} threads={threads()} />
    ),
  );
  const row = page.getByRole("button", { name: /^Orchestrator/ });
  await expect.element(row).toBeVisible();

  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  row.element().dispatchEvent(event);

  // Prevented, so the system's Cut, Copy and Paste menu never opens.
  expect(event.defaultPrevented).toBe(true);
  await expect.poll(() => show.mock.calls.length).toBe(1);
  expect(show.mock.calls[0]![0].map((item: { id: string }) => item.id)).toEqual(
    expect.arrayContaining(["copy", "archive", "delete"]),
  );
});

it("keeps the orchestrator out of the list while the folder is closed, with no row", async () => {
  using _clean = cleanUp();
  designate({ projects: { [projectId]: orchestrator } }, shell(orchestrator, "Notes planning"));
  await using _screen = await mount(<Folder collapsed threads={threads()} />);
  await expect.element(page.getByRole("button", { name: /^Orchestrator/ })).not.toBeInTheDocument();
  const list = page.getByRole("list", { name: "Threads" });
  await expect.element(list.getByText("Loose ideas")).toBeVisible();
  await expect.element(list.getByText("Notes planning")).not.toBeInTheDocument();
});

it("keeps an archived designation in the list, with no row", async () => {
  using _clean = cleanUp();
  designate(
    { projects: { [projectId]: orchestrator } },
    shell(orchestrator, "Notes planning", { archivedAt: "2026-12-01" as never }),
  );
  await using _screen = await mount(<Folder collapsed={false} threads={threads()} />);
  await expect.element(page.getByRole("button", { name: /^Orchestrator/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("list", { name: "Threads" }).getByText("Notes planning"))
    .toBeVisible();
});

it("gives a project without an orchestrator no row", async () => {
  using _clean = cleanUp();
  designate({ main: ThreadId.make("main"), projects: { other: orchestrator } }, null);
  await using _screen = await mount(<Folder collapsed={false} threads={threads()} />);
  await expect
    .element(page.getByRole("list", { name: "Threads" }).getByText("Notes planning"))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Orchestrator/ })).not.toBeInTheDocument();
});

it("keeps a folder whose only thread is its orchestrator when the row takes the thread", async () => {
  using _clean = cleanUp();
  designate({ projects: { [projectId]: orchestrator } }, shell(orchestrator, "Notes planning"));
  await using _screen = await mount(<Folders threads={[shell(orchestrator, "Notes planning")]} />);
  const folder = page.getByTestId("sidebar-project-folder");
  await expect.element(folder).toBeVisible();

  const element = folder.element();
  const removed = vi.fn();
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.removedNodes) if (node.contains(element)) removed();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  using _timers = fakeTimers();

  await page.getByRole("button", { name: "Open folders" }).click();
  await expect.element(page.getByRole("button", { name: /^Orchestrator/ })).toBeVisible();
  // It stays put: no cycle of the folder going and coming back, even after the timers it set run.
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  observer.disconnect();
  expect(removed).not.toHaveBeenCalled();
  expect(folder.element()).toBe(element);
});

it("leaves a thread that is also the main orchestrator to the main orchestrator's row", async () => {
  using _clean = cleanUp();
  designate(
    { main: orchestrator, projects: { [projectId]: orchestrator } },
    shell(orchestrator, "Notes planning"),
  );
  await using _screen = await mount(<Folder collapsed={false} threads={threads()} />);
  await expect.element(page.getByRole("button", { name: /^Orchestrator/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("list", { name: "Threads" }).getByText("Notes planning"))
    .toBeVisible();
});

it("marks a linked main in the thread list only on the machine that owns it", async () => {
  using _clean = cleanUp();
  designate({ main: orchestrator }, shell(orchestrator, "Notes planning"));
  await using screen = await mount(
    <>
      <OrchestratorMarker thread={{ environmentId, threadId: orchestrator }} />
      <OrchestratorMarker
        thread={{ environmentId: EnvironmentId.make("another"), threadId: orchestrator }}
      />
    </>,
  );
  await expect.element(screen.getByRole("img", { name: "Main orchestrator" })).toBeVisible();
  await screen.getByRole("img", { name: "Main orchestrator" }).hover();
  await expect.element(page.getByText("Main orchestrator", { exact: true })).toBeVisible();
  await act(() =>
    designate({ projects: { [projectId]: orchestrator } }, shell(orchestrator, "Notes planning")),
  );
  await expect.element(screen.getByRole("img", { name: "Project orchestrator" })).toBeVisible();
  await expect
    .element(screen.getByRole("img", { name: "Main orchestrator" }))
    .not.toBeInTheDocument();
});
