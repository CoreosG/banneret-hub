import "../index.css";
import { EnvironmentId, ThreadId, type OutsideChatAction } from "@t3tools/contracts";
import { expect, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { OutsideChatHeader } from "./OutsideChat";
import { forEachViewport } from "./test/viewports";

const call = vi.hoisted(() => vi.fn());
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => ({
  ...(await load<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: call,
}));

forEachViewport("an outside chat can reconnect and shows the active tools", async (at) => {
  const thread = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("outside-sandbox-00000000-0000-0000-0000-000000000001"),
  };
  call
    .mockReset()
    .mockImplementation((_registry, _command, { input }: { input: OutsideChatAction }) =>
      Promise.resolve({
        _tag: "Success",
        value: {
          state: input.kind === "reconnect" ? "connected" : "disconnected",
          threadId: thread.threadId,
          machine: "Studio",
          sandbox: "Small sandbox",
        },
      }),
    );
  await using screen = await render(<OutsideChatHeader thread={thread} />);
  await expect
    .element(screen.getByText("Agent on Studio · working in Small sandbox"))
    .toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Disconnected" })).toBeVisible();
  await expect
    .element(screen.getByText("Your machine runs the agent. Keep it connected."))
    .toBeVisible();
  await expect.element(screen.getByText(/keeps running until its idle limit/)).toBeVisible();
  await screen.getByRole("button", { name: "Reconnect" }).click();
  await expect.element(screen.getByRole("img", { name: "Connected" })).toBeVisible();
  await expect
    .element(screen.getByText("Built-in shell and edit are off · sandbox tools in use"))
    .toBeVisible();
  await at.screenshot();
});
