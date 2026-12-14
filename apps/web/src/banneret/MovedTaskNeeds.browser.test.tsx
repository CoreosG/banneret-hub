import "../index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { PausedAfterMove, type PausedTask } from "./MoveFollowUps";

async function mount(state: Partial<PausedTask>) {
  const onDelete = vi.fn();
  const onRecreate = vi.fn();
  const screen = await render(
    <PausedAfterMove
      thread="Review invoices"
      machine="Laptop"
      tasks={[{ id: "daily", name: "Daily review", schedule: "Every morning", ...state }]}
      onDelete={onDelete}
      onRecreate={onRecreate}
    />,
  );
  return { screen, onDelete, onRecreate };
}

it("offers only cleanup when creation succeeded but deleting the old task failed", async () => {
  const view = await mount({ createdThere: true });
  await using screen = view.screen;
  await expect
    .element(screen.getByText("Created on Laptop. Delete the old copy here."))
    .toBeVisible();
  expect(screen.getByRole("button", { name: "Recreate on Laptop" }).elements()).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: "Delete old copy" }));
  expect(view.onRecreate).not.toHaveBeenCalled();
  expect(view.onDelete).toHaveBeenCalledExactlyOnceWith("daily");
});

it("keeps recreation available when the destination could not save the task", async () => {
  const view = await mount({ failed: true });
  await using screen = view.screen;
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Couldn't create it on Laptop. The task is still paused here.");
  await userEvent.click(screen.getByRole("button", { name: "Recreate on Laptop" }));
  expect(view.onRecreate).toHaveBeenCalledExactlyOnceWith("daily");
  expect(view.onDelete).not.toHaveBeenCalled();
});

it("disables both actions while the request is pending", async () => {
  const view = await mount({ busy: true });
  await using screen = view.screen;
  await expect.element(screen.getByRole("button", { name: "Recreate on Laptop" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Delete task" })).toBeDisabled();
});

it("explains how to review a gated task before enabling it", async () => {
  const view = await mount({ gate: "review" });
  await using screen = view.screen;
  await expect.element(screen.getByText(/Review the gate script/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Copy to Laptop" }));
  expect(view.onRecreate).toHaveBeenCalledExactlyOnceWith("daily");
});

it("keeps the old task when gate support cannot be confirmed", async () => {
  const view = await mount({ gate: "unavailable" });
  await using screen = view.screen;
  await expect
    .element(screen.getByText(/Can't confirm gate script support on Laptop/))
    .toBeVisible();
  expect(screen.getByRole("button", { name: /Copy to|Recreate/ }).elements()).toHaveLength(0);
  expect(view.onRecreate).not.toHaveBeenCalled();
  expect(view.onDelete).not.toHaveBeenCalled();
});

it("explains how to reschedule a one-time task after moving it", async () => {
  await page.viewport(390, 360);
  const view = await mount({
    name: "Check the draft",
    schedule: "Once, 8 May at 09:00",
    runAt: "2020-05-08T09:00:00.000Z",
  });
  await using screen = view.screen;
  await expect.element(screen.getByText(/scheduled time has passed/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Copy to Laptop" }));
  expect(view.onRecreate).toHaveBeenCalledExactlyOnceWith("daily");
  expect(view.onDelete).not.toHaveBeenCalled();
});

it("keeps future one-time tasks runnable and expired gated copies paused", async () => {
  const future = await mount({ runAt: "2099-05-08T09:00:00.000Z" });
  await using screen = future.screen;
  await expect.element(screen.getByRole("button", { name: "Recreate on Laptop" })).toBeVisible();
  const gated = await mount({ gate: "review", runAt: "2020-05-08T09:00:00.000Z" });
  await using expired = gated.screen;
  await expect
    .element(expired.getByText(/Review the gate script and pick a new time/))
    .toBeVisible();
  await expect.element(expired.getByRole("button", { name: "Copy to Laptop" })).toBeVisible();
});
