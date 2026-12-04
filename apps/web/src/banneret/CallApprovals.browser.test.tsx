import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { CallApprovalCard } from "./CallApprovals";
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

it("shows the stored arguments, omits always for a restricted call, and returns the winning decision", async () => {
  const call = {
    id: "call",
    threadTitle: "Builder",
    turn: "run",
    sensitive: true,
    threadId: "thread",
    source: "plugin:tracker",
    name: "tasks_release",
    args: '{"taskId":"T398"}',
    allowAlways: false,
    state: "pending" as const,
    actor: "",
    reason: "",
  };
  const decide = vi
    .fn()
    .mockResolvedValue({ ...call, state: "refused", actor: "Ana", reason: "Already released." });
  await using _view = await render(<CallApprovalCard call={call} decide={decide} />);
  await expect.element(page.getByText(/"T398"/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: /always allow/i })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Approve once" }).click();
  expect(decide).toHaveBeenCalledWith("once", "");
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("Refused by Ana. Already released.");
});

it("says a decision was saved only when someone made one", async () => {
  const call = {
    id: "ran",
    threadTitle: "Builder",
    turn: "run",
    sensitive: false,
    threadId: "thread",
    source: "banneret",
    name: "banneret_thread_move",
    args: '{"action":"move","projectId":null}',
    allowAlways: true,
    state: "failed" as const,
    actor: "",
    reason: "",
  };
  const decide = vi.fn();
  {
    await using _view = await render(<CallApprovalCard call={call} decide={decide} />);
    await expect.element(page.getByRole("status")).toBeInTheDocument();
    expect(page.getByRole("status").element().textContent).toBe("");
  }
  await using _view = await render(
    <CallApprovalCard call={{ ...call, actor: "Desk" }} decide={decide} />,
  );
  await expect.element(page.getByRole("status")).toHaveTextContent("Decision saved by Desk");
});
