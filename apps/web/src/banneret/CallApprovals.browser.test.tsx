import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { fakeTimers, render } from "../../test/render";
import { CallApprovalCard } from "./CallApprovals";
import { heldCallHash } from "./heldCallHash";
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
    created: Date.parse("2026-12-04T09:00:00.000Z"),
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
    name: "banneret_chat_post",
    args: '{"text":"hi"}',
    allowAlways: true,
    created: Date.parse("2026-12-04T09:00:00.000Z"),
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

it("replaces an approved card with the destination refusal", async () => {
  const call = {
    id: "peer-delete",
    threadTitle: "Builder",
    turn: "run",
    sensitive: true,
    threadId: "thread",
    source: "banneret-local",
    name: "t3_project_delete",
    args: '{"environmentId":"fixture-mac"}',
    allowAlways: false,
    created: 0,
    state: "pending" as const,
    actor: "",
    reason: "",
  };
  const reason = "Approved, but Fixture Mac refused: Confirm the calling device in Settings.";
  const decide = vi.fn().mockResolvedValue({ ...call, state: "failed", actor: "Desk", reason });
  await using _view = await render(<CallApprovalCard call={call} decide={decide} />);
  await page.getByRole("button", { name: "Approve once" }).click();
  await expect.element(page.getByRole("status")).toHaveTextContent(reason);
  await expect.element(page.getByText("Approve this exact call?")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Approve once" })).not.toBeInTheDocument();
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
    created: Date.parse("2026-12-04T09:00:00.000Z"),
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

it("waits for a person with no clock, then shows the call as expired with only Dismiss once its turn ended", async () => {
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
    created: held,
    state: "pending" as const,
    actor: "",
    reason: "",
  };
  const decide = vi.fn().mockResolvedValue({ ...call, state: "expired" });
  using _timers = fakeTimers({ now: held + 30_000 });
  await using view = await render(<CallApprovalCard call={call} decide={decide} />);
  await expect.element(page.getByText("Waiting for you")).toBeVisible();
  await expect.element(page.getByText(/Expires in/)).not.toBeInTheDocument();

  // Three days on, still its decision to make.
  vi.advanceTimersByTime(3 * 24 * 3_600_000);
  await expect.element(page.getByText("Waiting for you")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Approve once" })).toBeEnabled();
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();

  // Its turn ended: the machine says so, and only Dismiss is left.
  await view.rerender(<CallApprovalCard call={{ ...call, state: "expired" }} decide={decide} />);
  await expect.element(page.getByRole("status")).toHaveTextContent("Expired, ask again");
  for (const name of ["Approve once", "Always allow this tool for this thread", "Deny"])
    await expect.element(page.getByRole("button", { name })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Dismiss" }).click();
  expect(decide).toHaveBeenCalledWith("dismiss", "");
});

it("shows why a call its Auto row let run failed, with nobody named", async () => {
  const reason = "The relay refused this post.";
  await using _view = await render(
    <CallApprovalCard
      call={{
        id: "auto-post",
        threadTitle: "Builder",
        turn: "run",
        sensitive: false,
        threadId: "thread",
        source: "banneret",
        name: "banneret_chat_post",
        args: '{"text":"hi"}',
        allowAlways: false,
        created: 0,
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

it("outlines and scrolls to the one held call a Needs you row names, when several share a thread", async () => {
  const call = (id: string) => ({
    id,
    threadTitle: "Builder",
    turn: "run",
    sensitive: false,
    threadId: "thread",
    source: "banneret",
    name: "banneret_chat_post",
    args: "{}",
    allowAlways: false,
    created: Date.parse("2026-12-04T09:00:00.000Z"),
    state: "pending" as const,
    actor: "",
    reason: "",
  });
  const decide = vi.fn();
  await using view = await render(
    <>
      <CallApprovalCard call={call("one")} decide={decide} />
      <CallApprovalCard call={call("two")} decide={decide} />
    </>,
    { router: `/thread#${heldCallHash("two")}` },
  );
  const cards = view.container.querySelectorAll("[data-banneret-call-approval]");
  expect(cards).toHaveLength(2);
  expect(cards[0]?.getAttribute("data-focused")).toBeNull();
  expect(cards[1]?.getAttribute("data-focused")).toBe("true");
});
