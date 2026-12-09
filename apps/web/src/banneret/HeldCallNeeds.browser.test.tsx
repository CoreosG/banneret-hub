// Banneret Hub: a call held for a person also waits in Needs you, so it is never stranded behind a
// thread pane. Either place decides it, and the first decision clears both.
import { createMemoryHistory } from "@tanstack/react-router";
import type { BanneretWorkspace, CallApproval } from "@t3tools/contracts";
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
import { act, render } from "../../test/render";
import { callApprovalsFeed } from "./CallApprovals";
import { storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { useWorkspacesStore } from "./workspacesStore";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectUnclipped, forEachViewport } from "./test/viewports";

// App imports start primary discovery, so its HTTP fixture must already be installed.
const { thread, companyThread } = await vi.hoisted(async () => {
  const { installFakeEnvironment, threadWithHistory } = await import("../../test/fakeEnvironment");
  const thread = threadWithHistory("held-needs", 1);
  const { ProjectId } = await import("@t3tools/contracts");
  const projectId = ProjectId.make("company-project");
  const companyThread = { ...threadWithHistory("held-company", 1), projectId };
  installFakeEnvironment([thread, companyThread], {
    extraProjects: [{ id: projectId, title: "company-project" }],
  });
  return { thread, companyThread };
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
  id: "held-post",
  threadId: thread.id,
  threadTitle: thread.title,
  turn: "run",
  sensitive: false,
  source: "banneret",
  name: "banneret_chat_post",
  args: '{"channel":"general","text":"Done"}',
  allowAlways: false,
  created: Date.parse("2026-12-04T09:00:00.000Z"),
  state: "pending",
  actor: "",
  reason: "",
};

const company = {
  id: "company",
  name: "Example Company",
  kind: "enterprise",
  updatedAt: "2026-01-01T00:00:00.000Z",
  projectKeys: [`path:${ENVIRONMENT_ID}:/workspace/company-project`],
  relay: { origin: "https://company.example.test", displayName: "Example Company" },
} satisfies BanneretWorkspace;
type Decision = { id: string; choice: "once" | "always" | "refuse" | "dismiss"; reason: string };

/**
 * One machine's held calls, answered like the server: Needs you sees pending rows only, a thread also
 * sees a call whose turn ended (expired) until it is dismissed, and a dismissed row leaves the thread.
 */
function serveHeld(resources: AsyncDisposableStack, initial: readonly CallApproval[]) {
  let calls = [...initial];
  const decided: Decision[] = [];
  type Read = { threadId: string } | { workspaceId?: string };
  const watchers = new Set<{ queue: Queue.Enqueue<readonly CallApproval[]>; input: Read }>();
  const view = (input: Read) =>
    calls.filter((call) =>
      "threadId" in input
        ? call.threadId === input.threadId
        : call.state === "pending" &&
          (input.workspaceId === undefined ||
            input.workspaceId === (call.threadId === companyThread.id ? company.id : "personal")),
    );
  const publish = () => {
    for (const { queue, input } of watchers) Queue.offerUnsafe(queue, view(input));
  };
  resources.use(
    answerRpc("plugins.approvals", (input: Read) =>
      Stream.callback<readonly CallApproval[]>((queue) =>
        Effect.sync(() => {
          watchers.add({ queue, input });
          Queue.offerUnsafe(queue, view(input));
        }),
      ),
    ),
  );
  resources.use(
    answerRpc("plugins.decide", (input: Decision) =>
      Effect.sync(() => {
        decided.push(input);
        const found = calls.find((call) => call.id === input.id)!;
        if (input.choice === "dismiss") {
          calls = calls.filter((call) => call !== found);
          publish();
          return found;
        }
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
        publish();
        return calls.find((call) => call.id === input.id)!;
      }),
    ),
  );
  const expireAll = () => {
    calls = calls.map((call) => (call.state === "pending" ? { ...call, state: "expired" } : call));
    publish();
  };
  return { decided, expireAll };
}

async function start(
  resources: AsyncDisposableStack,
  path: string,
  desktop = true,
  calls: readonly CallApproval[] = [heldMove],
) {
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
  const { decided, expireAll } = serveHeld(resources, calls);
  // A feed another test left mounted would answer from its own fake server.
  for (const input of [
    { workspaceId: "personal" },
    { workspaceId: company.id },
    { threadId: thread.id },
  ])
    appAtomRegistry.refresh(callApprovalsFeed({ environmentId: ENVIRONMENT_ID, input }));
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return {
    decided,
    expireAll,
    router,
    app: await render(<AppRoot router={router} />, { router: false }),
  };
}

const approvals = () => page.getByRole("region", { name: "Exact call approval" });
const question = () => approvals().getByText("Waiting for you");
const sidebarNeeds = () => page.getByLabelText("Held calls");

it("lists a held call in Needs you, and approving there runs it and clears the thread card", async () => {
  await using resources = new AsyncDisposableStack();
  const { decided, router, app } = await start(resources, "/needs");
  await using _app = app;
  await expect.element(question()).toBeVisible();
  await expect.element(sidebarNeeds().getByTestId("needs-count")).toHaveTextContent("1");
  await expect.element(approvals().getByText("Post a chat message")).toBeVisible();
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

it("describes thread actions with the target title and machine before revealing arguments", async () => {
  await using resources = new AsyncDisposableStack();
  const { app } = await start(resources, "/needs", true, [
    {
      ...heldMove,
      id: "held-stop",
      source: "banneret-local",
      name: "t3_thread_interrupt",
      args: JSON.stringify({
        environmentId: ENVIRONMENT_ID,
        arguments: { threadId: thread.id, stop: true },
      }),
    },
    {
      ...heldMove,
      name: "t3_thread_send",
      args: JSON.stringify({ threadId: thread.id, message: "A private hand-off" }),
    },
  ]);
  await using _app = app;
  await expect
    .element(page.getByText(`Stop thread “${thread.title}” on Render scenarios`))
    .toBeVisible();
  await expect
    .element(page.getByText(`Send a message to thread “${thread.title}” on Render scenarios`))
    .toBeVisible();
  await expect.element(page.getByText(/A private hand-off/)).not.toBeVisible();
});

it("keeps held items and their sidebar counts in their own workspace", async () => {
  await using resources = new AsyncDisposableStack();
  const workspaces = useWorkspacesStore.getState();
  const enrolments = useEnrolmentStore.getState();
  resources.defer(() => {
    useWorkspacesStore.setState(workspaces, true);
    useEnrolmentStore.setState(enrolments, true);
  });
  useWorkspacesStore.setState({ local: [company], activeId: company.id });
  storeEnrolmentView(ENVIRONMENT_ID, {
    state: "configured",
    workspaceId: company.id,
    relayOrigin: company.relay.origin,
  });
  const heldCompany: CallApproval = {
    ...heldMove,
    id: "company-call",
    threadId: companyThread.id,
    threadTitle: companyThread.title,
  };
  const { app } = await start(resources, "/needs", true, [heldMove, heldCompany]);
  await using _app = app;
  const personal = page.getByRole("link", { name: thread.title, exact: true });
  const work = page.getByRole("link", { name: companyThread.title, exact: true });
  const count = page.getByTestId("needs-count");
  await expect.element(work).toBeVisible();
  await expect.element(personal).not.toBeInTheDocument();
  await expect.element(count).toHaveTextContent("1");
  await act(() => useWorkspacesStore.setState({ activeId: null }));
  await expect.element(personal).toBeVisible();
  await expect.element(work).not.toBeInTheDocument();
  await expect.element(count).toHaveTextContent("1");
});

it("denies a held call from Needs you with a reason for the agent", async () => {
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

forEachViewport("Needs you with one held call", async (at) => {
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

const HELD = Date.parse("2026-12-04T09:00:00.000Z");
const lapsing: CallApproval = {
  ...heldMove,
  id: "lapsing",
  turn: thread.runs.at(-1)!.id,
  created: HELD,
};
const expiredLine = () => page.getByText("Expired, ask again");
const threadRoute = {
  to: "/$environmentId/$threadId",
  params: { environmentId: ENVIRONMENT_ID, threadId: thread.id },
} as const;

it("removes a held call from Needs you on expiry and keeps its receipt in the thread", async () => {
  await using resources = new AsyncDisposableStack();
  const { decided, expireAll, router, app } = await start(resources, "/needs", true, [lapsing]);
  await using _app = app;
  await expect.element(question()).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Approve once" })).toBeEnabled();

  await router.navigate(threadRoute);
  await userEvent.click(page.getByRole("button", { name: "Review decisions" }));
  await expect.element(page.getByRole("button", { name: "Approve once" })).toBeEnabled();

  expireAll();
  await expect.element(expiredLine()).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Approve once" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Deny" })).not.toBeInTheDocument();

  await router.navigate({ to: "/needs" });
  await expect.element(expiredLine()).not.toBeInTheDocument();
  await expect.element(sidebarNeeds()).not.toBeInTheDocument();

  await router.navigate(threadRoute);
  await userEvent.click(page.getByRole("button", { name: "Dismiss" }));
  expect(decided).toEqual([{ id: lapsing.id, choice: "dismiss", reason: "" }]);
  await expect.element(expiredLine()).not.toBeInTheDocument();
});

const expired: CallApproval = { ...lapsing, state: "expired" };

forEachViewport("A thread with an expired held call", async (at) => {
  await using resources = new AsyncDisposableStack();
  const { app } = await start(resources, `/${ENVIRONMENT_ID}/${thread.id}`, false, [expired]);
  await using _app = app;
  await expect.element(expiredLine()).toBeVisible();
  expectUnclipped(expiredLine().element(), "expired line");
  expectUnclipped(page.getByRole("button", { name: "Dismiss" }).element(), "Dismiss");
  await at.screenshot();
});
