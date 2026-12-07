import type { MemoryBudgetRequest, MemoryBudgetResult } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import { expectNoPageScroll, expectUnclipped, forEachViewport } from "../test/viewports";
import { budget, budgetResult, ENVIRONMENT } from "./fixtures.testkit";
import { MemoryChip } from "./MemoryChip";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

const memory = vi.hoisted(() => ({
  result: undefined as unknown as MemoryBudgetResult,
  fail: false,
  callBudget: vi.fn(),
}));
vi.mock(import("./client"), async () => ({
  callBudget: async (environment: unknown, input: MemoryBudgetRequest) => {
    memory.callBudget(environment, input);
    if (memory.fail) return { ok: false as const, message: "Could not save. Try again." };
    if (input.kind === "setLimits") {
      memory.result = {
        ...memory.result,
        limits: {
          warnPercent: input.warnPercent,
          indexOnlyPercent: input.indexOnlyPercent,
        },
      };
      return { ok: true as const, value: { ...memory.result, budget: null } };
    }
    return { ok: true as const, value: memory.result };
  },
  callModels: vi.fn(),
  callRoundup: vi.fn(),
}));

const thread = { environmentId: ENVIRONMENT, threadId: "thread-1" } as never;
const arrange = (result: MemoryBudgetResult, fail = false, person = true) => {
  memory.result = { ...result, person };
  memory.fail = fail;
  memory.callBudget.mockClear();
};

it("says what memory adds to each turn and what is going in", async () => {
  using _storage = keepBrowserStorage();
  arrange(budgetResult());
  await using screen = await render(<MemoryChip thread={thread} size="sm" />);
  const chip = screen.getByRole("button", { name: "Memory: 7.8k tokens/turn (4% of 10% limit)" });
  await expect.element(chip).toBeVisible();
  expect(memory.callBudget).toHaveBeenCalledWith(ENVIRONMENT, {
    kind: "read",
    threadId: "thread-1",
  });
  await chip.click();
  const parts = screen.getByRole("list", { name: "What is going in" });
  await expect.element(parts).toBeVisible();
  await expect.element(parts.getByText("Chat summary")).toBeVisible();
  await expect.element(parts.getByText("3.8k")).toBeVisible();
  await expect
    .element(screen.getByRole("img", { name: "Memory uses 4% of this chat's context window" }))
    .toBeVisible();
  await expect.element(screen.getByText(/Fine\. Memory warns at 5%/)).toBeVisible();
  // Tokens and shares only: no money, and nothing that pushes.
  expect(document.body.textContent).not.toMatch(/[$€£]\s?\d|\d\s?(USD|EUR|dollars?)/i);
});

it("turns amber over the warning and says only titles are sent past the limit", async () => {
  using _storage = keepBrowserStorage();
  arrange(budgetResult({ budget: budget({ tokens: 12_400, percent: 6.2, state: "warn" }) }));
  {
    await using screen = await render(<MemoryChip thread={thread} size="sm" />);
    const chip = screen.getByRole("button", {
      name: "Memory: 12.4k tokens/turn (6% of 10% limit)",
    });
    await expect.element(chip).toHaveAttribute("data-memory-chip", "warn");
    await chip.click();
    await expect.element(screen.getByText(/Over the 5% warning\. Past 10%/)).toBeVisible();
  }
  arrange(budgetResult({ budget: budget({ tokens: 24_000, percent: 12, state: "indexOnly" }) }));
  await using screen = await render(<MemoryChip thread={thread} size="sm" />);
  await screen.getByRole("button", { name: "Memory: 24k tokens/turn (12% of 10% limit)" }).click();
  await expect.element(screen.getByText(/Only note titles are sent now/)).toBeVisible();
});

it("shows tokens alone when the provider reports no window, and the short form when narrow", async () => {
  using _storage = keepBrowserStorage();
  arrange(budgetResult({ budget: budget({ window: null, percent: null }) }));
  {
    await using screen = await render(<MemoryChip thread={thread} size="sm" />);
    await screen.getByRole("button", { name: "Memory: 7.8k tokens/turn" }).click();
    await expect
      .element(screen.getByText(/does not say how large its context window is/))
      .toBeVisible();
    await expect.element(screen.getByRole("img")).not.toBeInTheDocument();
  }
  arrange(budgetResult());
  await using screen = await render(<MemoryChip thread={thread} size="xs" />);
  await expect.element(screen.getByText("Memory 4% / 10%")).toBeVisible();
});

it("says index only when the cost could not be measured, and lists no parts", async () => {
  using _storage = keepBrowserStorage();
  arrange(
    budgetResult({
      budget: budget({
        measured: false,
        tokens: 0,
        window: null,
        percent: null,
        state: "indexOnly",
      }),
    }),
  );
  await using screen = await render(<MemoryChip thread={thread} size="sm" />);
  await screen.getByRole("button", { name: "Memory: index only" }).click();
  await expect.element(screen.getByText(/could not be worked out/)).toBeVisible();
  await expect
    .element(screen.getByRole("list", { name: "What is going in" }))
    .not.toBeInTheDocument();
});

it("shows a measured zero against the limit in an empty Personal chat", async () => {
  using _storage = keepBrowserStorage();
  arrange(budgetResult({ budget: budget({ tokens: 0, percent: 0 }) }));
  await using screen = await render(<MemoryChip thread={thread} size="xs" />);
  await expect.element(screen.getByText("Memory 0% / 10%")).toBeVisible();
});

it("draws nothing when memory adds nothing to this chat or the read fails", async () => {
  using _storage = keepBrowserStorage();
  arrange(budgetResult({ budget: null }));
  {
    await using screen = await render(<MemoryChip thread={thread} size="sm" />);
    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  }
  arrange(budgetResult(), true);
  await using screen = await render(<MemoryChip thread={thread} size="sm" />);
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
});

it("saves both thresholds for a verified person", async () => {
  using _storage = keepBrowserStorage();
  arrange(budgetResult());
  await using screen = await render(<MemoryChip thread={thread} size="sm" />);
  await screen.getByRole("button", { name: /Memory:/ }).click();
  await screen.getByRole("spinbutton", { name: "Warning (%)" }).fill("9");
  await screen.getByRole("spinbutton", { name: "Titles only (%)" }).fill("8");
  await expect.element(screen.getByRole("button", { name: "Save limits" })).toBeDisabled();
  await screen.getByRole("spinbutton", { name: "Titles only (%)" }).fill("11");
  await screen.getByRole("button", { name: "Save limits" }).click();
  expect(memory.callBudget).toHaveBeenCalledWith(ENVIRONMENT, {
    kind: "setLimits",
    warnPercent: 9,
    indexOnlyPercent: 11,
  });
  await expect.element(screen.getByText("9% warns")).toBeVisible();
  await expect.element(screen.getByText("11% titles only")).toBeVisible();
});

it("lets an agent read the thresholds without editing them", async () => {
  using _storage = keepBrowserStorage();
  arrange(budgetResult(), false, false);
  await using screen = await render(<MemoryChip thread={thread} size="sm" />);
  await screen.getByRole("button", { name: /Memory:/ }).click();
  await expect.element(screen.getByText("5% warns")).toBeVisible();
  await expect.element(screen.getByRole("spinbutton")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Save limits" })).not.toBeInTheDocument();
});

forEachViewport("Personal chat memory budget", async (at) => {
  using _storage = keepBrowserStorage();
  arrange(
    budgetResult({
      budget: budget({ tokens: 18_800, percent: 9.4, state: "warn" }),
      limits: { warnPercent: 9, indexOnlyPercent: 10 },
    }),
  );
  await using screen = await render(
    <div className="flex h-dvh items-end justify-end p-4">
      <MemoryChip thread={thread} size="sm" />
    </div>,
  );
  const chip = screen.getByRole("button", { name: "Memory: 18.8k tokens/turn (9% of 10% limit)" });
  await chip.click();
  const list = screen.getByRole("list", { name: "What is going in" });
  await expect.element(list).toBeVisible();
  expectNoPageScroll();
  expectUnclipped(chip.element(), "the chip");
  expectUnclipped(list.element(), "the parts list");
  const popup = list.element().closest("[role=dialog]") ?? list.element().parentElement!;
  const box = popup.getBoundingClientRect();
  expect(box.left, "the popover starts inside the window").toBeGreaterThanOrEqual(0);
  expect(box.right, "the popover ends inside the window").toBeLessThanOrEqual(window.innerWidth);
  const warn = screen.getByText("9% warns", { exact: true });
  const index = screen.getByText("10% titles only", { exact: true });
  const warnBounds = warn.element().getBoundingClientRect();
  const indexBounds = index.element().getBoundingClientRect();
  expect(warnBounds.right).toBeLessThanOrEqual(indexBounds.left);
  await at.screenshot();
});
