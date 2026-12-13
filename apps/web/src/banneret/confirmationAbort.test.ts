import { expect, it } from "vite-plus/test";

import { confirmDialogsFor, requestConfirmDialog } from "../confirmDialog";

it("removes an aborted queued confirmation while leaving the active one open", async () => {
  const queue = confirmDialogsFor(globalThis.window);
  const unsubscribe = queue.subscribe(() => {});
  try {
    const active = requestConfirmDialog("Keep this confirmation");
    const controller = new AbortController();
    const queued = requestConfirmDialog("Cancel this confirmation", undefined, controller.signal);

    controller.abort();
    await expect(queued).resolves.toBe(false);
    expect(queue.read()).toMatchObject({
      status: "confirming",
      message: "Keep this confirmation",
    });

    queue.respond(queue.read(), true);
    queue.completeClose(queue.read());
    await expect(active).resolves.toBe(true);
    expect(queue.read()).toEqual({ status: "idle" });
  } finally {
    unsubscribe();
  }
});

it("cancels the active workspace switch without answering the next dialog", async () => {
  const queue = confirmDialogsFor(globalThis.window);
  const unsubscribe = queue.subscribe(() => {});
  try {
    const controller = new AbortController();
    const active = requestConfirmDialog("Switch workspace?", undefined, controller.signal);
    const stale = queue.read();
    const next = requestConfirmDialog("Keep this confirmation");
    controller.abort();
    await expect(active).resolves.toBe(false);
    expect(queue.read().status).toBe("closing");
    queue.completeClose(queue.read());
    queue.respond(stale, true);
    expect(queue.read()).toMatchObject({ status: "confirming", message: "Keep this confirmation" });
    queue.respond(queue.read(), true);
    queue.completeClose(queue.read());
    await expect(next).resolves.toBe(true);
  } finally {
    unsubscribe();
  }
});
