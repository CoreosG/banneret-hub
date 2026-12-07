// Banneret Hub: "Orchestrator" is one entry of the right panel's "Open a surface" menu, offered only in
// orchestrator threads. Choosing it opens one tab; the sidebar's Needs you opens it on the Work tab.
import "../../index.css";

import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRouter,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FileMetadataThreadContext } from "../../hooks/FileMetadataThreadProvider";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { relayKey } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { useOrchestratorSurfaceActions } from "./launcher";
import { useOpenNeedsInOrchestrator } from "./openNeeds";
import { openSetupFor } from "../OrchestratorSetup";
import { useFeature } from "../featuresStore";
import { useCompanyChat } from "./CompanyChat";
import { useOrchestratorRole } from "./role";
import { personKey, useSurfaceState } from "./surfaceState";
import { main, thread } from "./surface.testkit";

vi.mock("../../state/entities", { spy: true });
vi.mock("./CompanyChat", () => ({ useCompanyChat: vi.fn(() => null) }));
vi.mock("../OrchestratorSetup", () => ({ openSetupFor: vi.fn() }));
vi.mock("../featuresStore", async (original) => ({
  ...(await original<typeof import("../featuresStore")>()),
  useFeature: vi.fn(() => true),
}));
vi.mock("../threadMenu", () => ({
  scopeOf: () => ({
    workspaceId: "w1",
    name: "Company workspace",
    target: { environmentId: "desk", relayOrigin: "https://relay.test" },
  }),
}));
vi.mock("./inWorkspace", async () => ({
  threadPlace: (await import("./surface.testkit")).placeOf,
}));
vi.mock("./role", async (original) => ({
  ...(await original<typeof import("./role")>()),
  useOrchestratorRole: vi.fn(),
}));

const ref = thread;
const key = scopedThreadKey(ref);

function Entries() {
  return useOrchestratorSurfaceActions().map((action) => (
    <button
      key={action.label}
      type="button"
      onClick={action.onClick}
      aria-keyshortcuts={action.shortcut}
    >
      {action.label}
    </button>
  ));
}
const mount = (ui: React.ReactNode, r?: AnyRouter) =>
  render(
    <FileMetadataThreadContext.Provider value={ref}>
      {r ? <RouterProvider router={r} /> : ui}
    </FileMetadataThreadContext.Provider>,
  );

const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    vi.mocked(useOrchestratorRole).mockReset();
    vi.mocked(useQuietThreadShell).mockRestore();
    useOrchestrators.setState({ byRelay: {} });
    useSurfaceState.setState({ byPerson: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
  },
});

it("offers Orchestrator in an orchestrator thread and opens one tab", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  vi.mocked(useOrchestratorRole).mockReturnValue(main);
  await using _screen = await mount(<Entries />);
  const entry = page.getByRole("button", { name: "Orchestrator" });
  await expect.element(entry).toHaveAttribute("aria-keyshortcuts", "R");
  await entry.click();
  await entry.click();
  const state = useRightPanelStore.getState().byThreadKey[key];
  expect(state?.surfaces.map((surface) => surface.id)).toEqual(["orchestrator"]);
  expect(state?.activeSurfaceId).toBe("orchestrator");
});

it("offers nothing in an ordinary thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  vi.mocked(useOrchestratorRole).mockReturnValue(null);
  await using _screen = await mount(<Entries />);
  await expect.element(page.getByRole("button", { name: "Orchestrator" })).not.toBeInTheDocument();
});

it("gives a project orchestrator's tab its project", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  vi.mocked(useOrchestratorRole).mockReturnValue({
    ...(main as object),
    role: "project",
    projectId: "billing",
  } as never);
  await using _screen = await mount(<Entries />);
  await page.getByRole("button", { name: "Orchestrator" }).click();
  expect(useRightPanelStore.getState().byThreadKey[key]?.surfaces[0]).toEqual({
    id: "orchestrator",
    kind: "orchestrator",
    projectId: "billing",
  });
});

function SidebarNeeds() {
  const open = useOpenNeedsInOrchestrator({
    environmentId: ref.environmentId,
    relayOrigin: "https://relay.test",
  });
  return (
    <button type="button" onClick={() => (open ? open() : undefined)}>
      {open ? "Needs you (surface)" : "Needs you (page)"}
    </button>
  );
}
const sidebarRouter = () => {
  const root = createRootRoute({ component: SidebarNeeds });
  return createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
};

it("opens Needs you in the main orchestrator's surface, on the Work tab, with no page", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId: ref.environmentId, relayOrigin: "https://relay.test" })]: {
        main: ref.threadId,
        projects: {},
      },
    },
  });
  vi.mocked(useQuietThreadShell).mockReturnValue({
    id: ref.threadId,
    environmentId: ref.environmentId,
    archivedAt: null,
  } as never);
  useSurfaceState.getState().setTab(personKey("https://relay.test", undefined), "memory");
  const r = sidebarRouter();
  await using _screen = await mount(null, r);
  await page.getByRole("button", { name: "Needs you (surface)" }).click();
  await expect.poll(() => r.state.location.pathname).toBe(`/${ref.environmentId}/${ref.threadId}`);
  expect(useRightPanelStore.getState().byThreadKey[key]?.surfaces.map((s) => s.id)).toEqual([
    "orchestrator",
  ]);
  expect(useSurfaceState.getState().byPerson[personKey("https://relay.test", undefined)]?.tab).toBe(
    "work",
  );
});

it("opens the setup card, not a Needs you page, when there is no live main orchestrator", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  vi.mocked(openSetupFor).mockClear();
  const r = sidebarRouter();
  await using _screen = await mount(null, r);
  await page.getByRole("button", { name: "Needs you (surface)" }).click();
  expect(openSetupFor).toHaveBeenCalledTimes(1);
  expect(r.state.location.pathname).toBe("/");
});

it("keeps the Needs you page only where orchestrators are off for the workspace", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  vi.mocked(useFeature).mockReturnValue(false);
  const r = sidebarRouter();
  await using _screen = await mount(null, r);
  await expect.element(page.getByRole("button", { name: "Needs you (page)" })).toBeVisible();
  vi.mocked(useFeature).mockReturnValue(true);
});

it("offers Company chat as its own entry only where the company offers chat, and opens one tab", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  vi.mocked(useOrchestratorRole).mockReturnValue(main);
  {
    await using _screen = await mount(<Entries />);
    await expect.element(page.getByRole("button", { name: "Orchestrator" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Company chat" }))
      .not.toBeInTheDocument();
  }
  vi.mocked(useCompanyChat).mockReturnValue({} as never);
  await using _screen = await mount(<Entries />);
  const entry = page.getByRole("button", { name: "Company chat" });
  await expect.element(entry).toHaveAttribute("aria-keyshortcuts", "C");
  await entry.click();
  await entry.click();
  const state = useRightPanelStore.getState().byThreadKey[key];
  expect(state?.surfaces.map((surface) => surface.id)).toEqual(["company-chat"]);
  vi.mocked(useCompanyChat).mockReturnValue(null);
});
