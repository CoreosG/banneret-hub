// Banneret Hub: an orchestrator's open items also show as expandable cards in its own conversation, with the
// same actions as the panel; the cards belong to the role the thread holds.
import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import { useOrchestratorRole } from "./role";
import { ThreadOpenItems } from "./ThreadOpenItems";
import { cleanUp, item, main, setUp, thread } from "./surface.testkit";

vi.mock("../../state/entities", { spy: true });
vi.mock("../useEnterpriseFeed", () => ({ useEnterpriseFeed: vi.fn(() => null) }));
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

const ID2 = "oi_000000000000000000000002";

it("shows the thread's open items as cards and answers from them", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  vi.mocked(useOrchestratorRole).mockReturnValue(main);
  const { acted } = setUp({
    items: [
      item(),
      item({ id: ID2, title: "A project's item", role: "project", project: "billing" }),
    ],
  });
  await using screen = await render(<ThreadOpenItems {...thread} />);
  // Only the main orchestrator's items: the project's belong to the project orchestrator's thread.
  await expect.element(page.getByRole("button", { name: /The retry test fails/ })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /A project's item/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByTestId("open-item-updated")).toBeVisible();
  await page.getByRole("button", { name: /The retry test fails/ }).click();
  await expect.element(page.getByText("The retry test expects two deliveries.")).toBeVisible();
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ action: "answer", option: "o1" });
  // An answered item leaves the conversation's cards.
  await expect.element(screen.getByTestId("thread-open-items")).not.toBeInTheDocument();
});

it("shows a project orchestrator's own items, and nothing in an ordinary thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({
    items: [
      item(),
      item({ id: ID2, title: "A project's item", role: "project", project: "billing" }),
    ],
  });
  vi.mocked(useOrchestratorRole).mockReturnValue({
    ...(main as object),
    role: "project",
    projectId: "billing",
  } as never);
  {
    await using _screen = await render(<ThreadOpenItems {...thread} />);
    await expect.element(page.getByRole("button", { name: /A project's item/ })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /The retry test fails/ }))
      .not.toBeInTheDocument();
  }
  vi.mocked(useOrchestratorRole).mockReturnValue(null);
  await using screen = await render(<ThreadOpenItems {...thread} />);
  await expect.element(screen.getByTestId("thread-open-items")).not.toBeInTheDocument();
});
