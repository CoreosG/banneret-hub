import "../index.css";

import type { EnvironmentId, CallApproval } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { LocalCallApprovals, useHeldCallCount } from "./CallApprovals";

const { desktop, runner, approvals } = await vi.hoisted(async () => {
  const { EnvironmentId } = await import("@t3tools/contracts");
  const desktop = EnvironmentId.make("desktop");
  const runner = EnvironmentId.make("runner");
  const call = (name: string): CallApproval => ({
    id: name,
    threadId: name,
    threadTitle: name,
    turn: "run",
    source: "banneret",
    name: "banneret_chat_post",
    args: "{}",
    sensitive: false,
    allowAlways: false,
    created: 0,
    state: "pending",
    actor: "",
    reason: "",
  });
  return {
    desktop,
    runner,
    approvals: new Map([
      [desktop, [call("Desktop decision")]],
      [runner, [call("Runner decision")]],
    ]),
  };
});

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useConnectedEnvironmentIds: () => [desktop, runner],
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentsWithScope: () => new Set([desktop, runner]),
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => {
  const actual = await original<typeof import("@t3tools/client-runtime/state/runtime")>();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const fixture = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(AsyncResult.success(approvals.get(environmentId) ?? [])),
  );
  return {
    ...actual,
    createEnvironmentRpcSubscriptionAtomFamily: (
      ...args: Parameters<typeof actual.createEnvironmentRpcSubscriptionAtomFamily>
    ) =>
      args[1].tag === "plugins.approvals"
        ? ({ environmentId }: { environmentId: EnvironmentId }) => fixture(environmentId)
        : actual.createEnvironmentRpcSubscriptionAtomFamily(...args),
  };
});

function NeedsList() {
  const count = useHeldCallCount();
  return (
    <>
      <output aria-label="Sidebar count">{count}</output>
      <LocalCallApprovals />
    </>
  );
}

it("lists every machine's held call once and uses the same calls for the sidebar count", async () => {
  await using view = await render(<NeedsList />, { router: "/needs" });
  await expect.element(view.getByRole("status", { name: "Sidebar count" })).toHaveTextContent("2");
  await expect.element(view.getByRole("link", { name: "Desktop decision" })).toBeVisible();
  await expect.element(view.getByRole("link", { name: "Runner decision" })).toBeVisible();
});
