// A Stop the provider never finishes, in the whole app. The server marks the request unresponsive
// 30 seconds after Stop; the thread then says so and offers Force stop until the turn ends.
import "../index.css";
// Warm the app's lazy chat route before its controls are exercised.
import "../components/ChatView";

import { createMemoryHistory } from "@tanstack/react-router";
import { ORCHESTRATION_V2_WS_METHODS, TurnItemId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  answerRpc,
  emitThreadEvent,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { AppRoot } from "../AppRoot";
import * as primaryAuth from "../environments/primary/auth";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { getRouter } from "../router";
import { keepBrowserStorage } from "./test/browserStorage";

vi.mock("../environments/primary/auth", { spy: true });
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it("offers Force stop once the provider has not ended the turn, until it ends", async () => {
  using stack = new DisposableStack();
  stack.use(keepBrowserStorage());
  const history = threadWithHistory("stuck-stop", 1);
  const run = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const at = DateTime.nowUnsafe();
  const request = {
    id: TurnItemId.make("stop-request"),
    threadId: history.id,
    runId: run.id,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 2,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    type: "run_interrupt_request" as const,
    message: "Stop requested",
  };
  const thread = { ...history, runs: [run], items: [history.items[0]!, request] };
  stack.use(installFakeEnvironment([thread], { capabilities: { threadForceStop: true } }));
  stack.use(
    vi
      .spyOn(primaryAuth, "resolveInitialServerAuthGateState")
      .mockResolvedValue({ status: "authenticated" }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const forced: unknown[] = [];
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.forceStopThread, (input: unknown) => {
      forced.push(input);
      return Effect.never;
    }),
  );

  await page.viewport(1280, 800);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  const stopping = page.getByText("Stopping", { exact: true });
  const stuck = page.getByText(/Agent not responding to Stop/);
  const why = page.getByText(/The turn has not ended\. Force stop kills its processes\./);
  const forceStop = page.getByRole("button", { name: "Force stop", exact: true });

  await expect.element(stopping).toBeVisible();
  await expect.element(forceStop).not.toBeInTheDocument();

  await emitThreadEvent(thread.id, {
    type: "turn-item.updated",
    payload: { ...request, unresponsiveAt: DateTime.nowUnsafe() },
  });
  await expect.element(stuck).toBeVisible();
  await expect.element(why).toBeVisible();
  await expect.element(forceStop).toBeEnabled();
  expect(forced).toEqual([]);

  await forceStop.click();
  await expect.element(page.getByRole("button", { name: "Force stopping..." })).toBeDisabled();
  expect(forced).toEqual([{ threadId: thread.id, runId: run.id }]);

  // The turn ends, and the notice goes with it.
  await emitThreadEvent(thread.id, {
    type: "turn-item.updated",
    payload: {
      ...request,
      id: TurnItemId.make("stop-result"),
      ordinal: 3,
      type: "run_interrupt_result",
      message: "Stopped",
    },
  });
  await expect.element(stuck).not.toBeInTheDocument();
  await expect.element(why).not.toBeInTheDocument();
});
