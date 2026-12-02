import "../index.css";

import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { QuestionDialog } from "./ThreadMoveHost";
import { askQuestion, useQuestion } from "./threadMoveStore";
import { expectClickable, expectUnclipped, forEachViewport } from "./test/viewports";

const settle = vi.fn(async () => {});
const keep = vi.fn(async () => {});
const ask = () =>
  askQuestion({
    title:
      "Settle the current orchestrator Guild invites and the long tail of the planning thread?",
    lines: [
      '"Weekly planning" becomes the orchestrator. Keep both leaves the old thread active as an ordinary thread.',
      "It moves to No project first, which is part of Company.",
      "This thread stops being your main orchestrator for Personal.",
    ],
    buttons: [
      { label: "Settle", primary: true, run: settle },
      { label: "Keep both", run: keep },
    ],
  });

it("runs the chosen button once and closes", async () => {
  settle.mockClear();
  ask();
  await using screen = await render(<QuestionDialog />);
  await screen.getByRole("button", { name: "Settle" }).click();
  await vi.waitFor(() => expect(useQuestion.getState().question).toBeNull());
  expect(settle).toHaveBeenCalledOnce();
});

it("Cancel closes the question without running anything", async () => {
  keep.mockClear();
  ask();
  await using screen = await render(<QuestionDialog />);
  await screen.getByRole("button", { name: "Cancel" }).click();
  await vi.waitFor(() => expect(useQuestion.getState().question).toBeNull());
  expect(keep).not.toHaveBeenCalled();
});

forEachViewport("the replace question shows its choices", async (at) => {
  ask();
  await using screen = await render(<QuestionDialog />);
  const dialog = screen.getByRole("alertdialog");
  await expect.element(dialog).toBeVisible();
  for (const name of ["Cancel", "Settle", "Keep both"])
    expectClickable(screen.getByRole("button", { name, exact: true }).element(), name);
  expectUnclipped(dialog.element(), "the question");
  await at.screenshot();
  useQuestion.setState({ question: null, busy: false });
});
