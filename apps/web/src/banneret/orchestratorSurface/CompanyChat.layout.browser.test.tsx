// Banneret Hub: company chat in the Orchestrator surface at every supported window size, in the width the right
// panel gives it. The list and an open conversation stay inside the panel: the composer is reachable and nothing
// runs off the side.
import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { chatRpc } from "../chat/client";
import { keepBrowserStorage } from "../test/browserStorage";
import {
  expectClickable,
  expectInside,
  expectUnclipped,
  forEachViewport,
  windowRect,
} from "../test/viewports";
import { useEnterpriseFeed } from "../useEnterpriseFeed";
import { OrchestratorPanel } from "./OrchestratorPanel";
import { useOrchestratorRole } from "./role";
import { cleanUp, setUp, thread } from "./surface.testkit";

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
    target: { environmentId: "desk", relayOrigin: "https://chat.test" },
  }),
}));
vi.mock("./role", async (original) => ({
  ...(await original<typeof import("./role")>()),
  useOrchestratorRole: vi.fn(),
}));

function Frame() {
  return (
    <div style={{ width: "min(24rem, 100vw)", height: "100vh" }} className="flex flex-col border-l">
      <OrchestratorPanel threadRef={thread} />
    </div>
  );
}

async function showChat(resources: AsyncDisposableStack) {
  await commands.companyChat("start");
  resources.defer(() => commands.companyChat("stop"));
  resources.use(vi.spyOn(chatRpc, "run")).mockImplementation(async (_target, action) => {
    const result = await commands.companyChat("call", action);
    if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code });
    return result.value;
  });
  setUp({});
  vi.mocked(useOrchestratorRole).mockReturnValue({
    role: "main",
    environmentId: "desk",
    relayOrigin: "https://chat.test",
    projectId: null,
  } as never);
  vi.mocked(useEnterpriseFeed).mockReturnValue({
    environmentId: "desk",
    target: { environmentId: "desk", relayOrigin: "https://chat.test" },
    workspace: { id: "w1", name: "Company workspace" },
    enrolment: {
      me: {
        login: "ada",
        id: "p_me",
        permissions: [],
        role: { id: "founder", name: "Founder" },
        admission: "member",
      },
    },
    feed: {
      sectionsKnown: true,
      sections: ["chat"],
      chatFlags: ["channels", "threads", "dms"],
      chatRevision: 1,
      needs: [],
    },
  } as never);
  const router = createRouter({
    routeTree: createRootRoute({ component: Frame }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router as never} />);
}

forEachViewport("Company chat list in the Orchestrator surface", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  await using screen = await showChat(resources);
  await expect.element(screen.getByTestId("company-chat-list")).toBeVisible();
  const panel = screen.getByTestId("orchestrator-surface").element();
  expectInside(panel, windowRect(), "the Orchestrator surface");
  const body = screen.container.querySelector("#orchestrator-tabpanel")!;
  expect(body.scrollWidth, "the panel does not scroll sideways").toBeLessThanOrEqual(
    body.clientWidth + 1,
  );
  for (const row of screen.container.querySelectorAll("[data-testid=chat-row]"))
    expectClickable(row, "a conversation row");
  await at.screenshot();
});

forEachViewport("Company chat conversation in the Orchestrator surface", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  await using resources = new AsyncDisposableStack();
  await using screen = await showChat(resources);
  await page.getByRole("button", { name: /#platform/ }).click();
  const input = page.getByRole("textbox", { name: "Channel message" });
  await expect.element(input).toBeVisible();
  await expect.element(page.getByText("The release candidate is ready for review.")).toBeVisible();
  const panel = screen.getByTestId("orchestrator-surface").element();
  expectInside(panel, windowRect(), "the Orchestrator surface");
  const view = screen.getByTestId("company-chat-view").element();
  expectInside(view, panel.getBoundingClientRect(), "the conversation");
  expectClickable(
    screen.container.querySelector(
      "[data-chat-composer] textarea, [data-chat-composer] [role=textbox]",
    )!,
    "the composer",
  );
  expectClickable(
    page.getByRole("button", { name: "Back to the list" }).element(),
    "the back button",
  );
  expectUnclipped(
    page.getByRole("button", { name: /Open in Chats/ }).element(),
    "Open in Chats",
    "x",
  );
  await at.screenshot();
});
