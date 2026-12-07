// Banneret Hub: "Orchestrator" is one entry of the right panel's "Open a surface" menu, offered only in
// orchestrator threads. Choosing it opens one tab.
import "../../index.css";

import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FileMetadataThreadContext } from "../../hooks/FileMetadataThreadProvider";
import { useRightPanelStore } from "../../rightPanelStore";
import { keepBrowserStorage } from "../test/browserStorage";
import { useOrchestratorSurfaceActions } from "./launcher";
import { useCompanyChat } from "./CompanyChat";
import { useOrchestratorRole } from "./role";
import { useSurfaceState } from "./surfaceState";
import { main, thread } from "./surface.testkit";

vi.mock("./CompanyChat", () => ({ useCompanyChat: vi.fn(() => null) }));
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
const mount = (ui: React.ReactNode) =>
  render(<FileMetadataThreadContext.Provider value={ref}>{ui}</FileMetadataThreadContext.Provider>);

const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    vi.mocked(useOrchestratorRole).mockReset();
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
