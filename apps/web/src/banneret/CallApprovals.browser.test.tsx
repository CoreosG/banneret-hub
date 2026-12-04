import { EnvironmentId } from "@t3tools/contracts";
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
    .toHaveTextContent("Denied by Ana. Already released.");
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

it("denies without a reason, with a neutral Deny beside Approve once", async () => {
  const call = {
    id: "post",
    threadTitle: "Builder",
    turn: "run",
    sensitive: false,
    threadId: "thread",
    source: "banneret",
    name: "banneret_chat_post",
    args: '{"text":"hi"}',
    allowAlways: false,
    state: "pending" as const,
    actor: "",
    reason: "",
  };
  const decide = vi.fn().mockResolvedValue({ ...call, state: "refused", actor: "Ana" });
  await using _view = await render(<CallApprovalCard call={call} decide={decide} />);
  await expect.element(page.getByRole("button", { name: "Approve once" })).toBeEnabled();
  await page.getByRole("button", { name: "Deny" }).click();
  expect(decide).toHaveBeenCalledWith("refuse", "");
  await expect.element(page.getByRole("status")).toHaveTextContent("Denied by Ana");
});

it("shows a held thread move in plain words, without its arguments", async () => {
  const call = {
    id: "move",
    threadTitle: "Fix sign-in redirect",
    turn: "run",
    sensitive: false,
    threadId: "thread",
    source: "banneret",
    name: "banneret_thread_move",
    args: '{"action":"move","projectId":null}',
    allowAlways: true,
    state: "pending" as const,
    actor: "",
    reason: "",
  };
  await using _view = await render(
    <CallApprovalCard call={call} decide={vi.fn()} environmentId={EnvironmentId.make("desk")} />,
  );
  await expect.element(page.getByText("Move this thread to another workspace?")).toBeVisible();
  await expect.element(page.getByText("This thread's agent · Fix sign-in redirect")).toBeVisible();
  await expect.element(page.getByText("No project", { exact: true })).toBeVisible();
  await expect.element(page.getByText("This machine (it stays here)")).toBeVisible();
  await expect.element(page.getByText("banneret_thread_move")).not.toBeInTheDocument();
  await expect
    .element(page.getByText(/Approving runs only this move; the next one asks again\./))
    .toBeVisible();
});
