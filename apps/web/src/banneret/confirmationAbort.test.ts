import { expect, it } from "vite-plus/test";

import {
  completeConfirmDialogClose,
  readConfirmDialogState,
  requestConfirmDialog,
  respondToConfirmDialog,
  subscribeConfirmDialogHost,
} from "../confirmDialog";

it("removes an aborted queued confirmation while leaving the active one open", async () => {
  const unsubscribe = subscribeConfirmDialogHost(() => {});
  try {
    const active = requestConfirmDialog("Keep this confirmation");
    const controller = new AbortController();
    const queued = requestConfirmDialog("Cancel this confirmation", undefined, controller.signal);

    controller.abort();
    await expect(queued).resolves.toBe(false);
    expect(readConfirmDialogState()).toMatchObject({
      status: "confirming",
      message: "Keep this confirmation",
    });

    respondToConfirmDialog(true);
    completeConfirmDialogClose();
    await expect(active).resolves.toBe(true);
    expect(readConfirmDialogState()).toEqual({ status: "idle" });
  } finally {
    unsubscribe();
  }
});
