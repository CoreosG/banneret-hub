// Banneret Hub: the open thread leaves the thread pin shortcut to a focused chat row. The chat's
// window listener takes keys first, so without this the row would never get it.
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useThreadLifecycle } from "../../components/chat/useThreadLifecycle";

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (() => true) as never,
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async () => undefined) as never,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => async () => undefined) as never,
}));
vi.mock(import("../../hooks/useThreadActions"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadActions: (() => ({})) as never,
  useAcknowledgeThreadWoke: (() => () => undefined) as never,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useChildThreadInputs: (() => []) as never,
}));

it("passes the pin shortcut on to a focused chat row", async () => {
  let pin: ((context: { event: KeyboardEvent }) => unknown) | undefined;
  function Probe() {
    // No open thread record: a key the thread takes ends in nothing, not in `false`.
    const lifecycle = useThreadLifecycle({
      environmentId: "environment:test",
      routeThreadKey: "k",
      activeThreadRef: null,
      activeThreadShell: null,
      activeThread: null,
      localCheckoutBranchMismatch: null,
      currentRouteThreadKeyRef: { current: "k" },
      pendingBackgroundTasks: [],
      turnItems: [],
      gitStatusQuery: { refresh: () => undefined },
      nowMinute: "",
    } as never);
    pin = lifecycle.shortcuts["thread.pin"] as never;
    return (
      <>
        <button type="button" data-pin-shortcut>
          chat row
        </button>
        <button type="button">elsewhere</button>
      </>
    );
  }
  await using screen = await render(<Probe />, { router: "/environment:test/parent" });
  const press = (name: string) =>
    pin!({ event: { target: screen.getByRole("button", { name }).element() } as never });
  expect(press("chat row")).toBe(false);
  expect(press("elsewhere")).not.toBe(false);
});
