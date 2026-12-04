import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { fakeTimers, render } from "../../test/render";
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
    expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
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
    expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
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
    expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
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
    expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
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

it("keeps the place a move was held from after the move ran", async () => {
  const call = {
    id: "moved",
    threadTitle: "Fix sign-in redirect",
    turn: "run",
    sensitive: false,
    threadId: "thread",
    source: "banneret",
    name: "banneret_thread_move",
    args: '{"action":"move","projectId":null}',
    allowAlways: true,
    expiresAt: Date.parse("2100-01-01T00:00:00.000Z"),
    state: "ran" as const,
    actor: "person",
    reason: "",
    fromPlace: "Company · company-app",
    toPlace: "Company · No project",
  };
  await using _view = await render(
    <CallApprovalCard call={call} decide={vi.fn()} environmentId={EnvironmentId.make("desk")} />,
  );
  // The thread now lives in No project, so only the held place can still name its origin.
  await expect.element(page.getByText("From", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Company · company-app", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Company · No project", { exact: true })).toBeVisible();
});

it("counts down to the machine's expiry, then shows the call as expired with only Dismiss", async () => {
  const held = Date.parse("2026-12-04T09:00:00.000Z");
  const call = {
    id: "lapsing",
    threadTitle: "Builder",
    turn: "run",
    sensitive: false,
    threadId: "thread",
    source: "banneret",
    name: "banneret_chat_post",
    args: '{"text":"hi"}',
    allowAlways: true,
    expiresAt: held + 24 * 3_600_000,
    state: "pending" as const,
    actor: "",
    reason: "",
  };
  const decide = vi.fn().mockResolvedValue({ ...call, state: "expired" });
  // The countdown and the expiry read the clock on their first render.
  using _timers = fakeTimers({ now: held + 30_000 });
  await using _view = await render(<CallApprovalCard call={call} decide={decide} />);
  await expect.element(page.getByText("Expires in 23 h")).toBeVisible();

  vi.advanceTimersByTime(23 * 3_600_000 + 47 * 60_000);
  await expect.element(page.getByText("Expires in 12 min")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Approve once" })).toBeEnabled();

  vi.advanceTimersByTime(13 * 60_000);
  await expect.element(page.getByRole("status")).toHaveTextContent("Expired, ask again");
  await expect.element(page.getByText(/Expires in/)).not.toBeInTheDocument();
  for (const name of ["Approve once", "Always allow this tool for this thread", "Deny"])
    await expect.element(page.getByRole("button", { name })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Dismiss" }).click();
  expect(decide).toHaveBeenCalledWith("dismiss", "");
});

it("shows a move kept for the turn's end, lets the person cancel it, and shows why one failed", async () => {
  const call = {
    id: "own-move",
    threadTitle: "Builder",
    turn: "run",
    sensitive: false,
    threadId: "thread",
    source: "banneret",
    name: "banneret_thread_move",
    args: '{"action":"move","projectId":null}',
    allowAlways: false,
    expiresAt: 0,
    state: "scheduled" as const,
    actor: "Desk",
    reason: "Will move when this turn ends.",
  };
  const decide = vi.fn().mockResolvedValue({
    ...call,
    state: "refused",
    reason: "Cancelled before the turn ended.",
  });
  {
    await using _view = await render(<CallApprovalCard call={call} decide={decide} />);
    await expect.element(page.getByText("Waiting for the turn to end")).toBeVisible();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Decision saved by Desk. Will move when this turn ends.");
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(decide).toHaveBeenCalledWith("refuse", "");
  }
  await using _view = await render(
    <CallApprovalCard
      call={{ ...call, state: "failed", reason: "Finish or stop the current turn first." }}
      decide={decide}
    />,
  );
  await expect.element(page.getByText("Failed", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("Decision saved by Desk. Finish or stop the current turn first.");
  await expect.element(page.getByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
});

it("shows why a move Workspace & relay let run did not run, with nobody named", async () => {
  const reason =
    "Workspace & relay changed to Ask first, so this move did not run. Ask for it again to approve it.";
  await using _view = await render(
    <CallApprovalCard
      call={{
        id: "allowed-move",
        threadTitle: "Builder",
        turn: "run",
        sensitive: false,
        threadId: "thread",
        source: "banneret",
        name: "banneret_thread_move",
        args: '{"action":"move","projectId":null}',
        allowAlways: false,
        expiresAt: 0,
        state: "failed",
        actor: "",
        reason,
      }}
      decide={vi.fn()}
    />,
  );
  await expect.element(page.getByText("Failed", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("status")).toHaveTextContent(reason);
  expect(page.getByRole("status").element().textContent).toBe(reason);
});
