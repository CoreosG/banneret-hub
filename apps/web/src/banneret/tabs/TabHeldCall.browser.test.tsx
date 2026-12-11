import "../../index.css";

import type { EnvironmentId, CallApproval } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useChatTabMark } from "./useTabSignals";

const { desktop, approvals } = await vi.hoisted(async () => {
  const { EnvironmentId } = await import("@t3tools/contracts");
  const desktop = EnvironmentId.make("desktop");
  const held: CallApproval = {
    id: "held-call",
    threadId: "held-thread",
    threadTitle: "Saving a preference",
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
  };
  return { desktop, approvals: new Map([[desktop, [held]]]) };
});

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  useConnectedEnvironmentIds: () => [desktop],
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentsWithScope: () => new Set([desktop]),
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

// A thread whose run is still going: a held tool call leaves it running.
const running = (id: string) =>
  ({
    environmentId: desktop,
    id,
    archivedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    runtime: { status: "running" },
    blockedOnThreadWait: false,
    latestRun: null,
    lastVisitedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
  }) as unknown as Parameters<typeof useChatTabMark>[0];

function Mark({ id }: { id: string }) {
  return <output aria-label={id}>{useChatTabMark(running(id), false) ?? "none"}</output>;
}

it("marks a background tab waiting on you while its thread has a held tool call", async () => {
  await using view = await render(
    <>
      <Mark id="held-thread" />
      <Mark id="busy-thread" />
    </>,
  );
  await expect
    .element(view.getByRole("status", { name: "held-thread" }))
    .toHaveTextContent("needs");
  await expect
    .element(view.getByRole("status", { name: "busy-thread" }))
    .toHaveTextContent("working");
});
