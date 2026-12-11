// Banneret Hub: "Needs you" at the top of an orchestrator's chat: its own items as rows that open into the
// panel's card, a header count that folds it, and nothing at all when nothing waits.
import "../../index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useThreadShell } from "../../state/entities";
import { keepBrowserStorage } from "../test/browserStorage";
import { NeedsYouCount, NeedsYouStrip } from "./NeedsYouStrip";
import { useOrchestratorRole } from "./role";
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
const projects = () =>
  setUp({
    items: [
      item({ thread: "main-orch" }),
      item({
        id: ID2,
        title: "A project's item",
        role: "project",
        project: "billing",
        thread: "billing-orch",
      }),
    ],
  });
const both = () => (
  <>
    <NeedsYouCount thread={thread} role={main} />
    <NeedsYouStrip {...thread} />
  </>
);
const row = () => page.getByRole("button", { name: /The retry test fails/ });
const count = () => page.getByRole("button", { name: /^Needs you: / });

it("lists this orchestrator's items, answers from a row and then hides", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted } = projects();
  vi.mocked(useThreadShell).mockReturnValue({ title: "My orchestrator" } as never);
  await using screen = await render(both());
  // Only the main orchestrator's items: the project's belong to the project orchestrator's thread.
  await expect.element(page.getByRole("button", { name: "Needs you · 1" })).toBeVisible();
  await expect.element(row()).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /A project's item/ }))
    .not.toBeInTheDocument();
  // A row: the question, one line of the briefing, where it came from and its age.
  await expect.element(page.getByText("The merge is paused.")).toBeVisible();
  await expect
    .poll(() => screen.getByTestId("open-item-source").element().textContent)
    .toMatch(/^My orchestrator · (\d+ (min|h|d) ago|just now)$/);
  await row().click();
  await expect.element(page.getByText("The retry test expects two deliveries.")).toBeVisible();
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ action: "answer", option: "o1" });
  // Nothing left: the strip and the header count are both gone.
  await expect.element(screen.getByTestId("needs-you-strip")).not.toBeInTheDocument();
  await expect.element(count()).not.toBeInTheDocument();
  vi.mocked(useThreadShell).mockRestore();
});

it("folds from the header count and stays folded for that thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({ items: [item()] });
  vi.mocked(useOrchestratorRole).mockReturnValue(main);
  {
    await using screen = await render(both());
    await expect.element(row()).toBeVisible();
    await expect.element(count()).toHaveAttribute("aria-expanded", "true");
    await count().click();
    await expect.element(screen.getByTestId("needs-you-list")).not.toBeVisible();
    await expect.element(page.getByRole("button", { name: "Needs you · 1" })).toBeVisible();
  }
  await using again = await render(both());
  await expect.element(count()).toHaveAttribute("aria-expanded", "false");
  await expect.element(again.getByTestId("needs-you-list")).not.toBeVisible();
  await page.getByRole("button", { name: "Needs you · 1" }).click();
  await expect.element(row()).toBeVisible();
});

it("sends a note as the answer, with an option only when one was picked", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted } = setUp({
    items: [item(), item({ id: ID2, title: "Second question", updatedAt: "2026-12-06T10:00:00Z" })],
  });
  await using _screen = await render(<NeedsYouStrip {...thread} />);
  await row().click();
  await page.getByRole("button", { name: "Add note" }).click();
  // Nothing is preselected beside a note, so there is nothing to send until one is written.
  await expect
    .element(page.getByRole("radio", { name: /Change the test/ }))
    .toHaveAttribute("aria-checked", "false");
  await expect.element(page.getByRole("button", { name: "Answer", exact: true })).toBeDisabled();
  await page.getByRole("textbox", { name: "Your note" }).fill("Neither: skip it for now.");
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect
    .poll(() => acted.at(-1))
    .toMatchObject({ action: "answer", option: undefined, text: "Neither: skip it for now." });
  await page.getByRole("button", { name: /Second question/ }).click();
  await page.getByRole("button", { name: "Add note" }).click();
  await page.getByRole("radio", { name: /Keep the test and rework/ }).click();
  await page.getByRole("textbox", { name: "Your note" }).fill("Today, please.");
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect
    .poll(() => acted.at(-1))
    .toMatchObject({ action: "answer", option: "o2", text: "Today, please." });
});

it("shows a project orchestrator's own items, and nothing in an ordinary thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  projects();
  vi.mocked(useOrchestratorRole).mockReturnValue({
    ...(main as object),
    role: "project",
    projectId: "billing",
  } as never);
  {
    await using _screen = await render(<NeedsYouStrip {...thread} />);
    await expect.element(page.getByRole("button", { name: /A project's item/ })).toBeVisible();
    await expect.element(row()).not.toBeInTheDocument();
  }
  vi.mocked(useOrchestratorRole).mockReturnValue(null);
  await using screen = await render(<NeedsYouStrip {...thread} />);
  await expect.element(screen.getByTestId("needs-you-strip")).not.toBeInTheDocument();
});
