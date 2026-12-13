import { RunId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { PauseBanner } from "./Pause";
import "~/index.css";
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

it("shows held work and targets the displayed run when stopped", async () => {
  const onAction = vi.fn();
  const run = { runId: RunId.make("running"), threadId: ThreadId.make("thread"), title: "Review" };
  await using screen = await render(
    <PauseBanner
      status={{ paused: true, held: 2, running: [run] }}
      label="This machine"
      disabled={false}
      onAction={onAction}
    />,
  );
  await expect.element(screen.getByText(/2 held/)).toBeVisible();
  await screen.getByRole("button", { name: "Stop", exact: true }).click();
  expect(onAction).toHaveBeenLastCalledWith({
    kind: "stop",
    threadId: run.threadId,
    runId: run.runId,
  });
  await screen.getByRole("button", { name: "Stop all" }).click();
  await page.getByRole("button", { name: "Stop everything" }).click();
  expect(onAction).toHaveBeenLastCalledWith({ kind: "stopAll" });
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(onAction).toHaveBeenLastCalledWith({ kind: "resume" });
});

it("shows the waiting relay immediately and keeps local Stop available", async () => {
  const onAction = vi.fn();
  const run = { runId: RunId.make("running"), threadId: ThreadId.make("thread"), title: "Review" };
  const origin = "https://relay.example.test";
  await using screen = await render(
    <PauseBanner
      status={{
        paused: false,
        waiting: "Waiting for the relay to report its pause state.",
        held: 0,
        running: [run],
      }}
      label="This machine"
      origin={origin}
      disabled={false}
      onAction={onAction}
    />,
  );
  await expect
    .element(screen.getByRole("region", { name: "Waiting for pause state" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Stop", exact: true }).click();
  expect(onAction).toHaveBeenLastCalledWith({
    kind: "stop",
    threadId: run.threadId,
    runId: run.runId,
    relayOrigin: origin,
  });
});

it("distinguishes a company pause from a machine-only pause in the same workspace", async () => {
  const origin = "https://relay.example.test";
  const onAction = vi.fn();
  const banner = (paused: boolean) => (
    <PauseBanner
      status={{
        paused: true,
        localPaused: !paused,
        held: 0,
        running: [],
        targets: [{ relayOrigin: origin, name: "Example", supported: true, paused }],
      }}
      label="Desk"
      origin={origin}
      disabled={false}
      onAction={onAction}
    />
  );
  await using screen = await render(banner(true));
  const notice = screen.getByRole("region");
  expect(notice.element().textContent).toContain("all your machines in this company");
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(onAction).toHaveBeenLastCalledWith({ kind: "resume", relayOrigin: origin });
  await screen.rerender(banner(false));
  expect(notice.element().textContent).toContain("Automatic work on Desk waits");
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(onAction).toHaveBeenLastCalledWith({ kind: "resumeLocal" });
});
