// Banneret Hub: the Orchestrator surface's Setup tab at every supported window size, in the width the right
// panel gives it (24rem, or the whole window where the panel is a sheet). Nothing runs off the side, nothing
// is cut off, and every control can be reached.
import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { fakeTimers, render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  type AtViewport,
  expectClickable,
  expectInside,
  expectUnclipped,
  forEachViewport,
  windowRect,
} from "../test/viewports";
import { OrchestratorPanel } from "./OrchestratorPanel";
import { useOrchestratorRole } from "./role";
import {
  companySetup,
  fakeSetup,
  fakeWatch,
  NOW,
  personalSetup,
  usageFor,
  watchStatus,
} from "./setup.testkit";
import { forgetSetup, setSetupClient } from "./setupStore";
import { cleanUp, setUp, thread } from "./surface.testkit";
import { forgetWatch, setWatchClient } from "./watchStore";

vi.mock("../../state/entities", { spy: true });
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => [thread.environmentId],
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("../useEnterpriseFeed", () => ({ useEnterpriseFeed: vi.fn(() => null) }));
vi.mock("../CallApprovals", async () => ({
  callApprovalsFeed: (await import("./surface.testkit")).heldAtom,
}));
vi.mock("./inWorkspace", async () => ({
  threadPlace: (await import("./surface.testkit")).placeOf,
}));
vi.mock("../threadMenu", () => ({
  scopeOf: (environmentId: EnvironmentId, relayOrigin: string) => ({
    workspaceId: relayOrigin === "" ? null : "company",
    name: relayOrigin === "" ? "Personal" : "Company workspace",
    target: { environmentId, relayOrigin },
  }),
}));
vi.mock("./role", async (original) => ({
  ...(await original<typeof import("./role")>()),
  useOrchestratorRole: vi.fn(),
}));
vi.mock("./watchRpc", () => ({
  watchCommand: { permissionAtom: () => Atom.make(true) },
  rpcWatchClient: {},
}));
vi.mock("./useNeedsWaiting", () => ({ useNeedsWaiting: () => [] }));
vi.mock("./setupRpc", () => ({
  setupCommand: { permissionAtom: () => Atom.make(true) },
  rpcSetupClient: {},
}));
vi.mock("../usageGuard/store", async () => ({
  useUsageGuard: () => (globalThis as { __usage?: never }).__usage,
  useCanChangeUsageGuard: () => true,
}));

const forgetSetupOnDispose = (): Disposable => ({
  [Symbol.dispose]: () => {
    setSetupClient(null);
    forgetSetup();
  },
});
const minutesFromNow = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

function Frame() {
  // The right panel's own width: 24rem inline, the window's width where it opens as a sheet.
  return (
    <div style={{ width: "min(24rem, 100vw)", height: "100vh" }} className="flex flex-col border-l">
      <OrchestratorPanel threadRef={thread} />
    </div>
  );
}

/** The tab as a company's orchestrator reads it, or as the Personal one does. */
async function checkSetupTab(at: AtViewport, personal: boolean) {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  using _setup = forgetSetupOnDispose();
  setSetupClient(fakeSetup(personal ? personalSetup() : companySetup()).client);
  // A fixed clock, so "2 min ago" in the screenshots is true of the sample data.
  using _timers = fakeTimers({ now: NOW, shouldAdvanceTime: true });
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue({
    role: "main",
    environmentId: thread.environmentId,
    relayOrigin: personal ? "" : "https://relay.test",
    projectId: null,
  });
  (globalThis as { __usage?: unknown }).__usage = usageFor(personal ? "personal" : "company");
  setWatchClient(
    fakeWatch(
      watchStatus(
        { mode: "proactive", quietHours: { start: "22:00", end: "07:00" } },
        {
          waiting: "quiet_hours",
          pendingChanges: 1,
          lastCheckAt: minutesFromNow(-2),
          nextCheckAt: minutesFromNow(8),
          lastWakeAt: minutesFromNow(-19),
        },
      ),
    ).client,
  );
  forgetWatch();
  const router = createRouter({
    routeTree: createRootRoute({ component: Frame }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await using screen = await render(<RouterProvider router={router as never} />);
  const surface = screen.getByTestId("orchestrator-surface");
  await expect
    .element(surface.getByText(personal ? "Personal" : "Company workspace"))
    .toBeVisible();
  const panel = surface.element();
  await page.getByRole("tab", { name: "Setup" }).click();
  await expect.element(screen.getByTestId("orchestrator-setup")).toBeVisible();
  await expect.element(screen.getByRole("radio", { name: "Proactive" })).toBeChecked();
  expectInside(panel, windowRect(), "the Orchestrator surface");
  const body = screen.container.querySelector("#orchestrator-tabpanel")!;
  expect(body.scrollWidth, "the panel does not scroll sideways").toBeLessThanOrEqual(
    body.clientWidth + 1,
  );
  for (const tab of screen.container.querySelectorAll("[role=tab]"))
    expectUnclipped(tab, "a tab", "x");
  // The panel scrolls inside itself, so a control is reached by scrolling it into view.
  for (const control of screen.container.querySelectorAll(
    "[role=radio], [role=switch], select, button[aria-label^='Remove access']",
  )) {
    control.scrollIntoView({ block: "center" });
    expectClickable(control, "a control");
  }
  // Every row of the new sections fits the panel's width, long names included.
  for (const row of screen.container.querySelectorAll("[data-item]"))
    expectUnclipped(row, "a row", "x");
  setWatchClient(null);
  // The new sections sit below the mode and usage, so the picture is taken scrolled to them.
  body.scrollTop = body.scrollHeight;
  await at.screenshot();
}

forEachViewport("Orchestrator surface Setup tab", (at) => checkSetupTab(at, false));
forEachViewport("Orchestrator surface Setup tab, Personal", (at) => checkSetupTab(at, true));
