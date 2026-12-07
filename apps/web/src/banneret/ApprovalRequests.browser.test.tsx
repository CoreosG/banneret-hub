import * as Atom from "effect/reactivity/Atom";
import {
  APPROVAL_REQUEST_NEEDS_KIND,
  APPROVAL_REQUEST_NEEDS_TITLE,
  EnvironmentId,
  type ApprovalRequestResult,
  type ApprovalRequestView,
  type BanneretFeedNeedsItem,
  type BanneretFeedState,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { SidebarProvider } from "../components/ui/sidebar";
import appCss from "../index.css?inline";
import { usePrimaryEnvironmentId } from "../state/environments";
import { approvalRequestCommand, approvalRequestRpc } from "./approvalRequestClient";
import { storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { useFeatureChoices } from "./featuresStore";
import { NeedsPage } from "./NeedsPage";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { TaskDialogHost } from "./TaskDialog";
import { openTaskDialog } from "./taskStore";
import { taskSurface } from "./taskSurface";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectClickable, expectUnclipped, forEachViewport } from "./test/viewports";
import { TodayPage } from "./TodayPage";
import { useWorkspacesStore } from "./workspacesStore";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("../state/environments", { spy: true });

const environmentId = EnvironmentId.make("local");
const relayOrigin = "https://relay.example.test";
const target = { environmentId, relayOrigin };
const workspaceId = "ent-0123456789abcdef";
const now = "2026-12-03T08:00:00Z";
const task = {
  id: "desktop-release",
  title: "Prepare the desktop release",
  ref: {
    tracker: "linear",
    host: "tracker.example.test",
    scope: "releases",
    key: "REL-142",
    url: "https://tracker.example.test/tasks/142",
  },
};
const id = "a".repeat(64);
const request = {
  id,
  fingerprint: id,
  projectKey: `sha256:${"b".repeat(64)}`,
  taskId: task.id,
  taskUrl: task.ref.url,
  changeUrl: "https://forge.example.test/tools/desktop/changes/48",
  head: "b57c3d2918a4c4ae80d3cb5e406c8af756d20275",
  steps: ["Tag this commit for the desktop release.", "Publish the signed builds."],
  stepsDigest: "c".repeat(64),
  evidence: [
    "https://forge.example.test/tools/desktop/changes/48/checks",
    `https://tracker.example.test/tasks/142#${"review-".repeat(30)}`,
  ],
  risks: "Some users may need to restart the app to finish updating.",
  asker: { id: "asker", login: "release-coordinator" },
  askerUrl: "https://tracker.example.test/people/release-coordinator",
  createdAt: now,
  type: "release",
  typeTitle: "Desktop release approval",
  handling: "persona",
  persona: "release",
  nextStep: "The release coordinator prepares the publish step.",
  canDecide: true,
} as const satisfies ApprovalRequestView["request"];
const value = { request, repository: "tools/desktop" };
const ready = { kind: "request", value } as const;
const reviewer = { id: "reviewer", login: "release-reviewer" };
const decision = { outcome: "approved", fingerprint: id, decider: reviewer, at: now } as const;
const decided = {
  kind: "request",
  value: { ...value, request: { ...request, decision } },
} as const;
const needsItem = {
  id,
  kind: APPROVAL_REQUEST_NEEDS_KIND,
  title: APPROVAL_REQUEST_NEEDS_TITLE,
  createdAt: now,
};
const otherItem = {
  id: "install-review",
  kind: "pr_approval",
  title: "Review the install notes",
  createdAt: now,
};

async function open(
  stack: DisposableStack,
  view: "today" | "needs" | "task",
  options: {
    offered?: boolean;
    empty?: boolean;
    dark?: boolean;
    read?: ApprovalRequestResult;
    existingItem?: BanneretFeedNeedsItem;
  } = {},
) {
  stack.use(keepBrowserStorage());
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const dark = document.documentElement.classList.contains("dark");
  document.documentElement.classList.toggle("dark", options.dark === true);
  stack.defer(() => document.documentElement.classList.toggle("dark", dark));

  useWorkspacesStore.setState({
    byEnvironment: {},
    activeId: workspaceId,
    local: [
      {
        id: workspaceId,
        name: "Workspace",
        kind: "enterprise",
        projectKeys: [],
        updatedAt: now,
        relay: { origin: relayOrigin, displayName: "Workspace" },
      },
    ],
  });
  const choices = useFeatureChoices.getState();
  stack.defer(() => useFeatureChoices.setState(choices, true));
  useFeatureChoices.setState({}, true);
  useRelayFeedStore.setState({ feeds: {} });
  useEnrolmentStore.setState({ views: {} });
  storeEnrolmentView(environmentId, {
    state: "configured",
    workspaceId,
    relayOrigin,
    machineId: "machine",
    label: "Laptop",
    me: {
      id: "reader",
      login: "reader",
      role: { id: "reviewer", name: "Reviewer" },
      permissions: ["requests.approve"],
      admission: "member",
    },
  });
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  vi.spyOn(approvalRequestCommand, "permissionAtom").mockReturnValue(Atom.make(true));

  const offered = options.offered !== false;
  const existingItem = options.existingItem ?? otherItem;
  const rows = { items: offered && !options.empty ? [needsItem, existingItem] : [existingItem] };
  const blank = { state: "ok", items: [], notMeasured: [] };
  const state: BanneretFeedState = {
    joined: true,
    live: true,
    since: now,
    sectionsKnown: true,
    sections: ["today", "needs"],
    ...(offered && { approvalRequests: true }),
    needsCount: rows.items.length,
    revision: 1,
    board: null,
    map: null,
    feed: null,
    graveyard: null,
    team: null,
  };
  let send: ((state: BanneretFeedState) => void) | undefined;
  vi.spyOn(feedRpc, "subscribe").mockImplementation((_target, listener) => {
    send = listener;
    listener(state);
    return () => {
      send = undefined;
    };
  });
  vi.spyOn(feedRpc, "today").mockImplementation(async () => ({
    joined: true,
    fetchedAt: now,
    value: {
      generatedAt: now,
      shipped: blank,
      stuck: blank,
      working: blank,
      needsYou: { ...blank, items: rows.items, nextCursor: null },
    },
  }));
  vi.spyOn(feedRpc, "needs").mockImplementation(async () => ({
    joined: true,
    fetchedAt: now,
    value: { items: rows.items, nextCursor: null },
  }));
  let revision = state.revision;
  const answers: {
    read: ApprovalRequestResult | Promise<ApprovalRequestResult>;
    decide: ApprovalRequestResult | Promise<ApprovalRequestResult>;
    list: ApprovalRequestResult | Promise<ApprovalRequestResult>;
  } = {
    read: options.read ?? ready,
    decide: decided,
    list: { kind: "page", items: options.empty ? [] : [value] },
  };
  const call = vi
    .spyOn(approvalRequestRpc, "run")
    .mockImplementation(async (_target, action) =>
      action.kind === "read"
        ? answers.read
        : action.kind === "decide"
          ? answers.decide
          : answers.list,
    );
  stack.defer(() => vi.restoreAllMocks());

  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
        <TaskDialogHost />
      </SidebarProvider>
    ),
  });
  const routes = [
    createRoute({ getParentRoute: () => root, path: "/today", component: TodayPage }),
    createRoute({ getParentRoute: () => root, path: "/needs", component: NeedsPage }),
  ];
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [view === "needs" ? "/needs" : "/today"] }),
    disableGlobalCatchBoundary: true,
  });
  if (view === "task") {
    openTaskDialog(taskSurface(target, task));
    stack.defer(() => openTaskDialog(null));
  }
  const screen = await render(<RouterProvider router={router} />, { router: false });
  return {
    screen,
    answers,
    call,
    refreshFeed: () => act(() => send?.({ ...state, revision: ++revision })),
    removeFromFeed: () =>
      act(() => {
        rows.items = [otherItem];
        send?.({ ...state, needsCount: 1, revision: ++revision });
      }),
  };
}

const approval = () => page.getByRole("article", { name: "Approval request" });
const confirmation = () => page.getByRole("alertdialog");

it("returns focus after approval and retains the receipt only while readable", async () => {
  using stack = new DisposableStack();
  const { screen, answers, call, removeFromFeed, refreshFeed } = await open(stack, "today");
  await using _screen = screen;
  await expect.element(approval().getByRole("heading", { name: request.typeTitle })).toBeVisible();
  await expect
    .element(approval().getByRole("link", { name: request.asker.login }))
    .toHaveAttribute("href", request.askerUrl);
  await expect
    .element(approval().getByRole("link", { name: request.head }))
    .toHaveAttribute("href", request.changeUrl);
  await expect.element(approval().getByText(request.steps[1])).toBeVisible();
  await expect.element(approval().getByText(request.risks)).toBeVisible();
  await expect.element(approval().getByText(request.nextStep)).toBeVisible();
  await expect.element(approval().getByText(value.repository)).toBeVisible();
  await expect.element(approval().getByRole("link", { name: request.evidence[0] })).toBeVisible();

  await approval().getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(confirmation().getByRole("button", { name: "Cancel" })).toHaveFocus();
  await expect.element(confirmation().getByText(request.head)).toBeVisible();
  await confirmation().getByRole("button", { name: "Cancel" }).click();
  await expect
    .element(approval().getByRole("button", { name: "Approve", exact: true }))
    .toHaveFocus();
  expect(call.mock.calls.map(([, action]) => action.kind)).toEqual(["read"]);

  const saving = Promise.withResolvers<ApprovalRequestResult>();
  answers.decide = saving.promise;
  await approval().getByRole("button", { name: "Approve", exact: true }).click();
  await confirmation().getByRole("button", { name: "Approve request" }).click();
  await expect.element(approval().getByText("Saving your decision…")).toBeVisible();
  await act(() => saving.resolve(decided));
  await expect.element(approval().getByText("You approved this request.")).toBeVisible();
  await expect.element(approval().getByRole("heading", { name: request.typeTitle })).toHaveFocus();
  expect(call.mock.calls.filter(([, action]) => action.kind === "decide")).toEqual([
    [target, { kind: "decide", id, decision: { outcome: "approved", fingerprint: id } }],
  ]);

  const receipt = Promise.withResolvers<ApprovalRequestResult>();
  answers.read = receipt.promise;
  await removeFromFeed();
  await expect.element(page.getByText(request.steps[1])).not.toBeInTheDocument();
  await expect.element(page.getByText("Approved by release-reviewer.")).not.toBeInTheDocument();
  await act(() => receipt.resolve(decided));
  await expect.element(page.getByText("Approved by release-reviewer.")).toBeVisible();

  answers.read = { kind: "unavailable" };
  await refreshFeed();
  await expect.element(approval()).not.toBeInTheDocument();
});

it("clears the Today card and its open confirmation when it leaves the feed", async () => {
  using stack = new DisposableStack();
  const { screen, call, removeFromFeed } = await open(stack, "today");
  await using _screen = screen;
  await approval().getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(confirmation()).toBeVisible();
  await removeFromFeed();
  await expect.element(approval()).not.toBeInTheDocument();
  await expect.element(confirmation()).not.toBeInTheDocument();
  expect(call.mock.calls.filter(([, action]) => action.kind === "decide")).toHaveLength(0);
});

it("clears task details and confirmation when the next scoped read is refused", async () => {
  using stack = new DisposableStack();
  const { screen, answers, refreshFeed } = await open(stack, "task");
  await using _screen = screen;
  const dialog = page.getByRole("dialog", { name: "Task", exact: true });
  const card = dialog.getByRole("article", { name: "Approval request" });
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(confirmation().getByText(request.head)).toBeVisible();

  const revoked = Promise.withResolvers<ApprovalRequestResult>();
  answers.list = revoked.promise;
  await refreshFeed();
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(confirmation()).not.toBeInTheDocument();
  await act(() => revoked.resolve({ kind: "unavailable" }));
  await expect.element(dialog.getByText("Approval requests are unavailable.")).toBeVisible();
});

it("dispatches only one decision across Today and the Task panel", async () => {
  using stack = new DisposableStack();
  const { screen, answers, call } = await open(stack, "today");
  stack.defer(() => openTaskDialog(null));
  await using _screen = screen;
  const saving = Promise.withResolvers<ApprovalRequestResult>();
  answers.decide = saving.promise;
  await approval().getByRole("button", { name: "Approve", exact: true }).click();
  await confirmation().getByRole("button", { name: "Approve request" }).click();
  await act(() => openTaskDialog(taskSurface(target, task)));
  const card = page.getByRole("dialog", { name: "Task", exact: true }).getByRole("article", {
    name: "Approval request",
  });
  await expect.element(card).toBeVisible();
  const approve = card.getByRole("button", { name: "Approve", exact: true });
  if (approve.query() !== null) {
    await approve.click();
    await confirmation().getByRole("button", { name: "Approve request" }).click();
  }
  expect(call.mock.calls.filter(([, action]) => action.kind === "decide")).toHaveLength(1);
  await expect.element(card.getByText("Saving your decision…")).toBeVisible();
  await act(() => saving.resolve(decided));
});

it("hides cached approval details in Today and Task after a scope refusal", async () => {
  using stack = new DisposableStack();
  const { screen, answers } = await open(stack, "today");
  stack.defer(() => openTaskDialog(null));
  await using _screen = screen;
  const saving = Promise.withResolvers<ApprovalRequestResult>();
  answers.decide = saving.promise;
  await approval().getByRole("button", { name: "Approve", exact: true }).click();
  await confirmation().getByRole("button", { name: "Approve request" }).click();
  await act(() => openTaskDialog(taskSurface(target, task)));
  const taskCard = page.getByRole("dialog", { name: "Task", exact: true }).getByRole("article", {
    name: "Approval request",
  });
  await expect.element(taskCard.getByRole("link", { name: request.evidence[0] })).toBeVisible();
  await expect.element(taskCard.getByText("Saving your decision…")).toBeVisible();

  await act(() => saving.resolve({ kind: "unavailable" }));
  await expect.element(taskCard.getByText("This approval request is unavailable.")).toBeVisible();
  await expect
    .element(page.getByText(request.evidence[0], { exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(taskCard.getByRole("button", { name: "Approve", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(confirmation()).not.toBeInTheDocument();

  await act(() => openTaskDialog(null));
  await expect.element(approval().getByText("This approval request is unavailable.")).toBeVisible();
  await approval().getByRole("button", { name: "Refresh request" }).click();
  await expect.element(approval().getByRole("link", { name: request.evidence[0] })).toBeVisible();
  await expect
    .element(approval().getByRole("button", { name: "Approve", exact: true }))
    .toBeVisible();
});

it("filters Needs you and confirms a neutral decline", async () => {
  using stack = new DisposableStack();
  const { screen, answers, call } = await open(stack, "needs");
  await using _screen = screen;
  const declined = {
    ...decided,
    value: {
      ...value,
      request: { ...request, decision: { ...decision, outcome: "declined" as const } },
    },
  };
  answers.decide = declined;
  await page.getByRole("button", { name: "Approvals", exact: true }).click();
  await expect.element(page.getByText(otherItem.title)).not.toBeInTheDocument();
  await approval().getByRole("button", { name: "Decline", exact: true }).click();
  await expect.element(confirmation().getByRole("button", { name: "Cancel" })).toHaveFocus();
  await expect.element(confirmation().getByText(request.head)).toBeVisible();
  await confirmation().getByRole("button", { name: "Decline request" }).click();
  await expect.element(approval().getByText("You declined this request.")).toBeVisible();
  expect(call).toHaveBeenLastCalledWith(target, {
    kind: "decide",
    id,
    decision: { outcome: "declined", fingerprint: id },
  });
});

it("keeps a reader's details, omits an unsafe profile link and handles a late permission refusal", async () => {
  using stack = new DisposableStack();
  const { persona: _persona, nextStep: _step, ...details } = request;
  const { screen, answers } = await open(stack, "needs", {
    read: {
      kind: "request",
      value: {
        ...value,
        request: { ...details, askerUrl: "javascript:alert(1)", canDecide: false },
      },
    },
  });
  await using _screen = screen;
  await expect.element(approval().getByText(request.asker.login, { exact: false })).toBeVisible();
  await expect.element(approval().getByText("Next step")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Questions" }).click();
  answers.read = ready;
  await page.getByRole("button", { name: "Approvals", exact: true }).click();
  answers.decide = { kind: "readOnly" };
  await approval().getByRole("button", { name: "Approve", exact: true }).click();
  await confirmation().getByRole("button", { name: "Approve request" }).click();
  await expect
    .element(approval().getByText("You don’t have permission to approve or decline this request."))
    .toBeVisible();
  await expect.element(approval().getByText(request.evidence[0])).not.toBeInTheDocument();
  await expect.element(approval().getByRole("button", { name: "Decline" })).not.toBeInTheDocument();
  await expect
    .element(approval().getByRole("heading", { name: APPROVAL_REQUEST_NEEDS_TITLE }))
    .toHaveFocus();
});

it.each([
  [
    { kind: "alreadyDecided", decider: reviewer, outcome: "approved" },
    "Already decided by release-reviewer. Approved.",
    decided,
    "Approved by release-reviewer.",
  ],
  [
    { kind: "headChanged" },
    "The code changed since this was requested.",
    {
      kind: "request",
      value: { ...value, request: { ...request, staleAt: now, canDecide: false } },
    },
    "A new request is needed for the current commit.",
  ],
] as const)(
  "shows a conflict and refreshes the scoped record",
  async (conflict, text, refreshed, after) => {
    using stack = new DisposableStack();
    const { screen, answers, call } = await open(stack, "needs");
    await using _screen = screen;
    answers.decide = conflict;
    await approval().getByRole("button", { name: "Approve", exact: true }).click();
    await confirmation().getByRole("button", { name: "Approve request" }).click();
    await expect.element(approval().getByText(text)).toBeVisible();
    answers.read = refreshed;
    await approval().getByRole("button", { name: "Refresh request" }).click();
    await expect.element(approval().getByText(after)).toBeVisible();
    expect(call).toHaveBeenLastCalledWith(target, { kind: "read", id });
    await expect
      .element(approval().getByRole("button", { name: "Refresh request" }))
      .not.toBeInTheDocument();
  },
);

it("retries an unavailable request in its row", async () => {
  using stack = new DisposableStack();
  const { screen, answers } = await open(stack, "needs");
  await using _screen = screen;
  await page.getByRole("button", { name: "Questions" }).click();
  const loading = Promise.withResolvers<ApprovalRequestResult>();
  answers.read = loading.promise;
  await page.getByRole("button", { name: "Approvals", exact: true }).click();
  await expect.element(approval().getByText("Loading approval request…")).toBeVisible();
  await act(() => loading.resolve({ kind: "unavailable" }));
  await expect.element(approval().getByText("This approval request is unavailable.")).toBeVisible();
  answers.read = ready;
  await approval().getByRole("button", { name: "Refresh request" }).click();
  await expect
    .element(approval().getByRole("button", { name: "Approve", exact: true }))
    .toBeVisible();
});

it("lists a task's requests and hides them when a workspace switch turns off", async () => {
  using stack = new DisposableStack();
  const { screen, call } = await open(stack, "task");
  await using _screen = screen;
  const dialog = page.getByRole("dialog", { name: "Task", exact: true });
  const card = dialog.getByRole("article", { name: "Approval request" });
  await expect
    .element(card.getByRole("link", { name: task.title }))
    .toHaveAttribute("href", task.ref.url);
  expect(call).toHaveBeenCalledWith(target, { kind: "list", taskId: task.id });
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(confirmation().getByRole("button", { name: "Cancel" })).toHaveFocus();
  await confirmation().getByRole("button", { name: "Cancel" }).click();
  await act(() =>
    useFeatureChoices.setState({
      [environmentId]: [{ workspaceId, feature: "reviewRequests", enabled: false }],
    }),
  );
  await expect.element(card).not.toBeInTheDocument();
  await expect
    .element(dialog.getByText("No approval requests for this task."))
    .not.toBeInTheDocument();
});

it("shows a quiet empty task only when the relay offers approval requests", async () => {
  using stack = new DisposableStack();
  const { screen } = await open(stack, "task", { empty: true });
  await using _screen = screen;
  await expect
    .element(
      page.getByRole("dialog", { name: "Task" }).getByText("No approval requests for this task."),
    )
    .toBeVisible();
});

it("keeps the tracker-comment approval link available with the flag off", async () => {
  using stack = new DisposableStack();
  const existingItem = {
    ...otherItem,
    id: "tracker-approval",
    kind: "thread_approval",
    title: "Approve desktop release",
    url: `${task.ref.url}#comment-48`,
  };
  const { screen, call } = await open(stack, "needs", { offered: false, existingItem });
  await using _screen = screen;
  await page.getByRole("button", { name: "Reviews", exact: true }).click();
  await expect.element(page.getByText(existingItem.title)).toBeVisible();
  await expect.element(page.getByText(/An agent needs your approval/)).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Open", exact: true }))
    .toHaveAttribute("href", existingItem.url);
  await expect
    .element(page.getByRole("button", { name: "Approvals", exact: true }))
    .not.toBeInTheDocument();
  expect(call).not.toHaveBeenCalled();
});

for (const view of ["today", "needs", "task"] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const offered of [false, true]) {
      forEachViewport(`approvals ${view} ${theme} ${offered ? "after" : "before"}`, async (at) => {
        using stack = new DisposableStack();
        const { screen } = await open(stack, view, { offered, dark: theme === "dark" });
        await using _screen = screen;
        const surface =
          view === "task" ? page.getByRole("dialog", { name: "Task" }) : page.getByRole("main");
        if (offered) {
          const card = surface.getByRole("article", { name: "Approval request" });
          const commit = card.getByRole("link", { name: request.head });
          await expect.element(commit).toBeVisible();
          expectUnclipped(commit.element(), "full commit");
          if (view === "task") {
            await card.getByRole("button", { name: "Approve", exact: true }).click();
            const cancel = confirmation().getByRole("button", { name: "Cancel" });
            await expect.element(cancel).toHaveFocus();
            expectClickable(cancel.element(), "Cancel");
            expectUnclipped(confirmation().element(), "approval confirmation");
          }
        } else {
          await expect.element(surface).toBeVisible();
          await expect
            .element(surface.getByRole("article", { name: "Approval request" }))
            .not.toBeInTheDocument();
          if (view !== "task")
            await expect.element(surface.getByText(otherItem.title)).toBeVisible();
        }
        await at.screenshot();
      });
    }
  }
}
