import "../index.css";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, TaskLeaseError } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { ToastProvider, toastManager } from "../components/ui/toast";
import { chatRpc } from "./chat/client";
import { HandoffCards } from "./chat/HandoffCards";
import { leaseRpc, runLease } from "./leaseStore";
import { NoModelNavigation } from "./noModel";
import { selectOrchestrator } from "./orchestratorStore";
import { taskRpc } from "./taskStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectClickable, expectNoPageScroll, forEachViewport } from "./test/viewports";
import type { EnterpriseFeed } from "./useEnterpriseFeed";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });

const target = {
  environmentId: EnvironmentId.make("build-server"),
  relayOrigin: "https://relay.example.com",
};

const failWith = (error: TaskLeaseError) =>
  vi.mocked(runAtomCommand).mockResolvedValue(AsyncResult.failure(Cause.fail(error)) as never);

function app(home: ReactNode = null) {
  const root = createRootRoute({
    component: () => (
      <ToastProvider timeout={0}>
        <NoModelNavigation />
        <Outlet />
      </ToastProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => home }),
      createRoute({ getParentRoute: () => root, path: "/settings/threads", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return { router, view: <RouterProvider router={router as never} /> };
}

// Toasts outlive the view: the manager is shared by the whole page.
const closeToasts = (): Disposable => ({ [Symbol.dispose]: () => toastManager.close() });

it("shows another failure's message without its class name", async () => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  await using _screen = await render(app().view);
  failWith(new TaskLeaseError({ reason: "unavailable", detail: "Choose a company workspace." }));

  await selectOrchestrator(target, { action: "create", relayOrigin: target.relayOrigin });

  await expect
    .element(page.getByText("Choose a company workspace.", { exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Could not select the orchestrator")).toBeVisible();
  expect(document.body.textContent).not.toContain("TaskLeaseError");
});

it("offers the same button when a Take finds no model for the orchestrator", async () => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  using take = vi.spyOn(leaseRpc, "take");
  take.mockResolvedValue({
    ok: true,
    value: {
      outcome: "taken",
      handoffFailure: "no_model",
      status: {
        availability: "available",
        viewer: "octocat",
        lease: null,
        lastRelease: null,
        actions: { take: false, release: true, finish: false, withdraw: false },
        busy: false,
      },
    },
  });
  await using _screen = await render(app().view);

  await runLease(
    target,
    "task-7",
    {
      environmentId: target.environmentId,
      label: "build server",
      ref: { tracker: "github" as never, host: "github.com", scope: "example/app", key: "#7" },
    },
    "take",
    undefined,
    { taskId: "task-7", choice: { kind: "send_to_orchestrator" } },
  );

  await expect.element(page.getByRole("button", { name: "Choose a model" })).toBeVisible();
});

it("offers the same button when Take now on a hand-off card finds no model", async () => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  using _task = vi
    .spyOn(taskRpc, "read")
    .mockResolvedValue({ joined: true, fetchedAt: null, notFound: true, value: null });
  using rpc = vi.spyOn(chatRpc, "run");
  const person = (login: string) => ({ id: login, login });
  rpc.mockImplementation(async (_, action) => {
    if (action.kind !== "handoffs")
      throw Object.assign(new Error("No model is available on this machine."), {
        code: "no_model",
      });
    return {
      nextCursor: null,
      items: [
        {
          id: "h1",
          fromMachineId: "desk",
          taskId: "t1",
          from: person("leo"),
          to: person("ana"),
          receipts: [],
          note: { goal: "Fix invites", done: "Unit tests pass", next: "Integration test" },
          state: "accepted",
          step: "waiting_take",
          createdAt: "2026-12-01T00:00:00Z",
          expiresAt: "2026-12-02T00:00:00Z",
        },
      ],
    };
  });
  const enterprise = {
    target,
    environmentId: target.environmentId,
    workspace: { id: "company" },
    enrolment: { me: { id: "ana" } },
    feed: {},
  } as EnterpriseFeed;
  await using _screen = await render(app(<HandoffCards id="h1" enterprise={enterprise} />).view);

  await page.getByRole("button", { name: "Take now" }).click();

  await expect.element(page.getByRole("button", { name: "Choose a model" })).toBeVisible();
  // The toast says it once; the card keeps only its status.
  const card = page.getByRole("article");
  await expect.element(card.getByText("Accepted. Waiting for ana to take the task.")).toBeVisible();
  await expect.element(card.getByRole("button", { name: "Take now" })).toBeEnabled();
  expect(card.element().textContent).not.toContain("No model is available");
});

forEachViewport("no model for a new orchestrator", async (at) => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  const { router, view } = app();
  await using _screen = await render(view);
  failWith(
    new TaskLeaseError({ reason: "no_model", detail: "No model is available on this machine." }),
  );

  await selectOrchestrator(target, { action: "create", relayOrigin: target.relayOrigin });

  const title = page.getByText("No model is available on this machine.");
  const choose = page.getByRole("button", { name: "Choose a model" });
  await expect.element(title).toBeVisible();
  await expect.element(choose).toBeVisible();
  expect(document.body.textContent).not.toContain("TaskLeaseError");
  expect(document.body.textContent).not.toContain("Could not select the orchestrator");
  await vi.waitFor(() => expectClickable(choose.element(), "Choose a model"));
  expectNoPageScroll();
  await at.screenshot();

  await choose.click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/threads"));
  expect(router.state.location.hash).toBe("default-model");
  expect(router.state.location.search).toMatchObject({ machine: "build-server" });
  await expect.element(title).not.toBeInTheDocument();
});
