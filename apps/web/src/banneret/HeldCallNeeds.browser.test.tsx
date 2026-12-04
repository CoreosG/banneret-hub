// Banneret Hub: a call held for a person also waits in Needs you, so it is never stranded behind a
// thread pane. Either place decides it, and the first decision clears both.
import { createMemoryHistory } from "@tanstack/react-router";
import type { CallApproval } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { answerRpc, ENVIRONMENT_ID, type FakeDriver } from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { callApprovalsFeed } from "./CallApprovals";
import { workspaceRelayFeed } from "./composerAccess";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectUnclipped, forEachViewport } from "./test/viewports";

// App imports start primary discovery, so its HTTP fixture must already be installed.
const { thread } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } = await import("../../test/fakeEnvironment");
  const thread = threadWithHistory("held-needs", 1);
  installFakeEnvironment([thread]);
  return { thread };
});

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const heldMove: CallApproval = {
  id: "held-move",
  threadId: thread.id,
  threadTitle: thread.title,
  turn: "run",
  sensitive: false,
  source: "banneret",
  name: "banneret_thread_move",
  args: '{"action":"move","projectId":null}',
  allowAlways: true,
  state: "pending",
  actor: "",
  reason: "",
};

type Decision = { id: string; choice: "once" | "always" | "refuse"; reason: string };

/** One machine's held calls, answered like the server: Needs you sees only pending rows. */
function serveHeld(resources: AsyncDisposableStack) {
  let calls = [heldMove];
  const decided: Decision[] = [];
  const watchers = new Set<{ queue: Queue.Enqueue<readonly CallApproval[]>; threadId?: string }>();
  const view = (threadId?: string) =>
    threadId
      ? calls.filter((call) => call.threadId === threadId)
      : calls.filter((call) => call.state === "pending");
  resources.use(
    answerRpc("plugins.approvals", (input: { threadId?: string }) =>
      Stream.callback<readonly CallApproval[]>((queue) =>
        Effect.sync(() => {
          watchers.add({ queue, ...(input.threadId ? { threadId: input.threadId } : {}) });
          Queue.offerUnsafe(queue, view(input.threadId));
        }),
      ),
    ),
  );
  resources.use(
    answerRpc("plugins.decide", (input: Decision) =>
      Effect.sync(() => {
        decided.push(input);
        calls = calls.map((call) =>
          call.id === input.id && call.state === "pending"
            ? {
                ...call,
                state: input.choice === "refuse" ? "refused" : "ran",
                actor: "This browser",
                reason: input.reason,
              }
            : call,
        );
        for (const { queue, threadId } of watchers) Queue.offerUnsafe(queue, view(threadId));
        return calls.find((call) => call.id === input.id)!;
      }),
    ),
  );
  return decided;
}

async function start(resources: AsyncDisposableStack, path: string, desktop = true) {
  if (desktop) {
    // The sidebar shows its rows only at desktop width; a narrow window keeps it in a closed sheet.
    const before = { width: window.innerWidth, height: window.innerHeight };
    resources.defer(() => page.viewport(before.width, before.height));
    await page.viewport(1280, 800);
  }
  resources.use(keepBrowserStorage());
  const settings = getClientSettings();
  resources.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const decided = serveHeld(resources);
  // A feed another test left mounted would answer from its own fake server.
  for (const input of [{}, { threadId: thread.id }])
    appAtomRegistry.refresh(callApprovalsFeed({ environmentId: ENVIRONMENT_ID, input }));
  appAtomRegistry.refresh(
    workspaceRelayFeed({
      environmentId: ENVIRONMENT_ID,
      input: { target: { threadId: thread.id } },
    }),
  );
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return { decided, router, app: await render(<AppRoot router={router} />, { router: false }) };
}

const question = () => page.getByText("Move this thread to another workspace?");
const sidebarNeeds = () => page.getByLabelText("Held calls");

it("lists a held move in Needs you, and approving there runs it and clears the thread card", async () => {
  await using resources = new AsyncDisposableStack();
  const { decided, router, app } = await start(resources, "/needs");
  await using _app = app;
  await expect.element(question()).toBeVisible();
  await expect.element(sidebarNeeds().getByTestId("needs-count")).toHaveTextContent("1");
  await expect.element(page.getByText("No project", { exact: true })).toBeVisible();
  await expect.element(page.getByText("banneret_thread_move")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /Always allow/ })).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: "Approve once" }));
  expect(decided).toEqual([{ id: heldMove.id, choice: "once", reason: "" }]);
  await expect.element(question()).not.toBeInTheDocument();
  await expect.element(sidebarNeeds()).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("link", { name: thread.title, exact: true }))
    .not.toBeInTheDocument();

  await router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: ENVIRONMENT_ID, threadId: thread.id },
  });
  // The sidebar already shows the title, so wait for the thread pane itself.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-chat-composer-footer]")).not.toBeNull(),
  );
  await expect
    .element(page.getByRole("button", { name: "Review decisions" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Approve once" })).not.toBeInTheDocument();
});

it("denies a held move from Needs you with a reason for the agent", async () => {
  await using resources = new AsyncDisposableStack();
  const { decided, app } = await start(resources, "/needs");
  await using _app = app;
  await expect.element(question()).toBeVisible();
  await userEvent.fill(page.getByLabelText("Reason for the agent (optional)"), "Keep it here.");
  await userEvent.click(page.getByRole("button", { name: "Deny" }));
  expect(decided).toEqual([{ id: heldMove.id, choice: "refuse", reason: "Keep it here." }]);
  await expect.element(question()).not.toBeInTheDocument();
});

it("opens the thread from the item, and a decision on the thread card removes the item", async () => {
  await using resources = new AsyncDisposableStack();
  const { decided, router, app } = await start(resources, "/needs");
  await using _app = app;
  await expect.element(question()).toBeVisible();
  await userEvent.click(page.getByRole("link", { name: thread.title, exact: true }));
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe("/" + ENVIRONMENT_ID + "/" + thread.id),
  );
  await userEvent.click(page.getByRole("button", { name: "Review decisions" }));
  await userEvent.click(page.getByRole("button", { name: "Approve once" }));
  expect(decided).toEqual([{ id: heldMove.id, choice: "once", reason: "" }]);

  await router.navigate({ to: "/needs" });
  await expect.element(page.getByRole("heading", { name: "Needs you" }).first()).toBeVisible();
  await expect.element(question()).not.toBeInTheDocument();
  await expect.element(sidebarNeeds()).not.toBeInTheDocument();
});

forEachViewport("Needs you with one held move", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { app } = await start(resources, "/needs", false);
  await using _app = app;
  await expect.element(question()).toBeVisible();
  for (const name of ["Approve once", "Deny"])
    expectUnclipped(page.getByRole("button", { name }).element(), name);
  expectUnclipped(page.getByRole("link", { name: thread.title, exact: true }).element(), "thread");
  expectUnclipped(page.getByLabelText("Reason for the agent (optional)").element(), "reason");
  await at.screenshot();
});
