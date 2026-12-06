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
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { SidebarGroup, SidebarMenu, SidebarProvider } from "../components/ui/sidebar";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useQuietThreadShell } from "../state/entities";
import { relayKey } from "./enrolmentStore";
import { PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { useWithoutShownOrchestrators } from "./sidebarOrchestrators";
import { SidebarProjectFolderHeader } from "./setupSync/SidebarProjectSetupSync";

vi.mock("../state/entities", { spy: true });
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
}

const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    useOrchestrators.setState({ byRelay: {} });
    vi.mocked(useQuietThreadShell).mockRestore();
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

it("keeps the orchestrator in the list while the folder is closed", async () => {
  using _clean = cleanUp();
  designate({ projects: { [projectId]: orchestrator } }, shell(orchestrator, "Notes planning"));
  await using _screen = await mount(<Folder collapsed threads={threads()} />);
  await expect.element(page.getByRole("button", { name: /^Orchestrator/ })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("list", { name: "Threads" }).getByText("Notes planning"))
    .toBeVisible();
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
