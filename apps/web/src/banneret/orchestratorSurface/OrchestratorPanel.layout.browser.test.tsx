// Banneret Hub: the Orchestrator surface at every supported window size, in the width the right panel gives
// it (24rem, or the whole window where the panel is a sheet). Nothing runs off the side, nothing is cut off,
// and every Open button can be reached.
import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectClickable,
  expectInside,
  expectUnclipped,
  forEachViewport,
  windowRect,
} from "../test/viewports";
import { OrchestratorPanel } from "./OrchestratorPanel";
import { call, cleanUp, item, run, setUp, shell, thread } from "./surface.testkit";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", () => ({ useConnectedEnvironmentIds: () => ["desk"] }));
vi.mock("../useEnterpriseFeed", () => ({ useEnterpriseFeed: vi.fn(() => null) }));
vi.mock("../CallApprovals", async () => ({
  callApprovalsFeed: (await import("./surface.testkit")).heldAtom,
}));
vi.mock("./inWorkspace", async () => ({
  threadPlace: (await import("./surface.testkit")).placeOf,
}));
vi.mock("../threadMenu", () => ({
  scopeOf: () => ({
    workspaceId: "w1",
    name: "Company workspace",
    target: { environmentId: "desk", relayOrigin: "https://relay.test" },
  }),
}));
vi.mock("./role", async (original) => ({
  ...(await original<typeof import("./role")>()),
  useOrchestratorRole: vi.fn(),
}));

const LONG =
  "A very long title that has to wrap inside a narrow panel without running off its side "
    .repeat(2)
    .trim();

function Frame() {
  // The right panel's own width: 24rem inline, the window's width where it opens as a sheet.
  return (
    <div style={{ width: "min(24rem, 100vw)", height: "100vh" }} className="flex flex-col border-l">
      <OrchestratorPanel threadRef={thread} />
    </div>
  );
}

forEachViewport("Orchestrator surface Work tab", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({
    calls: [call],
    shells: [shell("run", run("running", { title: LONG })), shell("stuck", run("failed"))],
    items: [
      item({ title: LONG }),
      item({ id: "oi_000000000000000000000002", title: "Second", updated: false }),
    ],
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: Frame }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await using screen = await render(<RouterProvider router={router as never} />);
  const panel = screen.getByTestId("orchestrator-surface").element();
  await expect.element(page.getByRole("tab", { name: /^Work/ })).toBeVisible();
  await page
    .getByRole("button", { name: new RegExp(LONG.slice(0, 20)) })
    .first()
    .click();
  expectInside(panel, windowRect(), "the Orchestrator surface");
  const body = screen.container.querySelector("#orchestrator-tabpanel")!;
  expect(body.scrollWidth, "the panel does not scroll sideways").toBeLessThanOrEqual(
    body.clientWidth + 1,
  );
  for (const button of screen.container.querySelectorAll("[data-testid=needs-row] button"))
    expectClickable(button, "an Open button");
  for (const tab of screen.container.querySelectorAll("[role=tab]"))
    expectUnclipped(tab, "a tab", "x");
  for (const row of screen.container.querySelectorAll("[data-testid=agent-row]"))
    expectUnclipped(row, "an agent row", "x");
  await at.screenshot();
});
