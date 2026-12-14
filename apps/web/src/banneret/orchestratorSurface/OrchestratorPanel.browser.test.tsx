// Banneret Hub: the Orchestrator surface: its tabs, Needs you rows that only Open their source, open items
// answered from the panel, hidden empty sections, and what it remembers for each person on this device.
import "../../index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ThreadId } from "@t3tools/contracts";
import { relayKey } from "../enrolmentStore";
import { useOrchestrators } from "../orchestratorStore";
import { render } from "../../../test/render";
import { keepBrowserStorage } from "../test/browserStorage";
import { NeedsYouStrip } from "./NeedsYouStrip";
import { OrchestratorPanel } from "./OrchestratorPanel";
import { personKey, useSurfaceState } from "./surfaceState";
import { agent, call, cleanUp, item, places, setUp, shell, thread } from "./surface.testkit";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", () => ({ useConnectedEnvironmentIds: () => ["desk"] }));
vi.mock("../useEnterpriseFeed", () => ({ useEnterpriseFeed: vi.fn(() => null) }));
vi.mock("../CallApprovals", async () => ({
  callApprovalsFeed: (await import("./surface.testkit")).heldAtom,
}));
vi.mock("./inWorkspace", async () => ({
  threadPlace: (await import("./surface.testkit")).placeOf,
}));
vi.mock("../threadMenu", () => ({
  scopeOf: () => ({
    workspaceId: "w1",
    name: "Company workspace",
    target: { environmentId: "desk", relayOrigin: "https://relay.test" },
  }),
}));
vi.mock("./useNeedsWaiting", () => ({
  useNeedsWaiting: (
    _environmentId: string,
    _workspaceId: string,
    _parentThreadId: string,
    children: Array<{ id: string; updatedAt: string; hasPendingUserInput?: boolean }>,
  ) =>
    children
      .filter((shell) => shell.hasPendingUserInput)
      .map(({ id, updatedAt }) => ({
        threadId: id,
        title: `Thread ${id}`,
        // A child named `t-wait…` has a background wait, the rest asked a question.
        kind: id.startsWith("t-wait") ? "wait" : "question",
        updatedAt,
      })),
}));
vi.mock("./role", async (original) => ({
  ...(await original<typeof import("./role")>()),
  useOrchestratorRole: vi.fn(),
}));

function Harness() {
  return <OrchestratorPanel threadRef={thread} />;
}
const router = () => {
  const root = createRootRoute({ component: Harness });
  return createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      createRoute({ getParentRoute: () => root, path: "/channels/$conversationId" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
};
const mount = (r = router()) => render(<RouterProvider router={r as never} />);

it("shows Needs you rows that only open their source, never an approve button", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({
    calls: [call],
    shells: [shell("t-ask", { hasPendingUserInput: true })],
    needs: [
      {
        id: "n1",
        kind: "mention",
        title: "person-a mentioned you in #backend",
        createdAt: "2026-12-06T09:12:00.000Z",
        from: { login: "person-a" },
        chatRead: { conversationId: "c1", threadRootId: "r1", seq: 4 },
      },
    ],
  });
  const r = router();
  await using screen = await mount(r);
  const rows = screen.getByTestId("needs-row");
  await expect.poll(() => rows.elements().length).toBe(3);
  expect(screen.container.querySelectorAll("[data-testid=needs-row] button")).toHaveLength(3);
  for (const button of screen.container.querySelectorAll("[data-testid=needs-row] button"))
    expect(button.textContent?.trim()).toBe("Open");
  await expect.element(page.getByRole("button", { name: /approve/i })).not.toBeInTheDocument();
  await expect.element(screen.getByTestId("needs-badge")).toHaveTextContent("3");
  await expect.element(screen.getByText("Exact call, held · Release")).toBeVisible();
  // The held call opens the thread that made it; the mention opens its conversation and thread.
  await rows.nth(0).getByRole("button", { name: "Open" }).click();
  await expect.poll(() => r.state.location.pathname).toBe("/desk/t-release");
  await rows.nth(2).getByRole("button", { name: "Open" }).click();
  await expect.poll(() => r.state.location.href).toBe("/channels/c1?thread=r1");
});

it("calls a child's background wait Waiting and opens its thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({ shells: [shell("t-wait-signin", { hasPendingUserInput: true })] });
  const r = router();
  await using screen = await mount(r);
  const row = screen.getByTestId("needs-row");
  await expect.element(row.getByText("Thread t-wait-signin is waiting for you")).toBeVisible();
  const text = row.element().textContent;
  expect(text).toContain("Waiting");
  expect(text).toContain("Opens the thread");
  expect(text).not.toMatch(/Question|Opens at the question/);
  await row.getByRole("button", { name: "Open" }).click();
  await expect.poll(() => r.state.location.pathname).toBe("/desk/t-wait-signin");
});

const ID1 = "oi_000000000000000000000001";
const ID2 = "oi_000000000000000000000002";

it("uses the new revision when answering a reopened question", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted } = setUp({
    items: [item(), item({ id: ID2, title: "Old question", status: "dismissed", updated: false })],
  });
  await using _screen = await mount();
  await expect.element(page.getByRole("button", { name: /The retry test fails/ })).toBeVisible();
  await page.getByText(/^Closed/).click();
  const question = page.getByRole("button", { name: /Old question/ });
  await question.click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ id: ID2, action: "reopen", revision: 2 });
  await question.click();
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ id: ID2, action: "answer", revision: 3 });
});

it("expands an open item, reads it in full, and answers with the recommended option", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted } = setUp({ items: [item()] });
  await using screen = await mount();
  await expect.element(screen.getByTestId("open-item-updated")).toBeVisible();
  await page.getByRole("button", { name: /The retry test fails/ }).click();
  await expect.element(page.getByText("The retry test expects two deliveries.")).toBeVisible();
  await expect.element(page.getByText("Recommended")).toBeVisible();
  await expect.element(page.getByText("Paused the merge.")).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Pull request 475" })).toBeVisible();
  // Opening reads the item in full, which marks it read.
  await expect
    .poll(() => acted)
    .toEqual([{ id: ID1, action: "open", option: undefined, revision: 2 }]);
  await expect.element(screen.getByTestId("open-item-updated")).not.toBeInTheDocument();
  await page.getByRole("radio", { name: /Keep the test and rework/ }).click();
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect
    .poll(() => acted.at(-1))
    .toEqual({ id: ID1, action: "answer", option: "o2", revision: 2 });
  await expect.element(page.getByText("Closed items · 1")).toBeVisible();
});

it("resolves an item answered in the chat's Needs you strip in the panel too", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted } = setUp({ items: [item()] });
  await using panel = await mount();
  await using chat = await render(<NeedsYouStrip {...thread} />);
  const rows = () => panel.container.querySelectorAll("[data-open-item]").length;
  await expect.element(chat.getByTestId("needs-you-strip")).toBeVisible();
  await expect.poll(rows).toBe(1);
  await chat.getByRole("button", { name: /The retry test fails/ }).click();
  await chat.getByRole("button", { name: "Answer", exact: true }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ id: ID1, action: "answer" });
  await expect.element(chat.getByTestId("needs-you-strip")).not.toBeInTheDocument();
  await expect.element(page.getByText("Closed items · 1")).toBeVisible();
});

it("refuses a decision on an item that changed, reloads it and says so", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted, store } = setUp({ items: [item()] });
  await using _screen = await mount();
  await page.getByRole("button", { name: /The retry test fails/ }).click();
  await expect.element(page.getByText("Recommended")).toBeVisible();
  // The orchestrator updates the item after the person opened it.
  store.set(ID1, item({ revision: 3, updated: true }));
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect.element(page.getByText("It was updated. Review it again.")).toBeVisible();
  expect(acted.map((entry) => (entry as { action: string }).action)).toEqual([
    "open",
    "answer",
    "open",
  ]);
  // The reloaded item carries the new revision, so the next decision goes through.
  await page.getByRole("button", { name: "Answer", exact: true }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ action: "answer", revision: 3 });
});

it("keeps Decide later open and moves a dismissed item to Closed", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted } = setUp({
    items: [
      item(),
      item({
        id: ID2,
        title: "Second question",
        updated: false,
        updatedAt: "2026-12-06T10:00:00.000Z",
      }),
    ],
  });
  await using screen = await mount();
  await expect.poll(() => screen.container.querySelectorAll("[data-open-item]").length).toBe(2);
  // Newest change first.
  expect(screen.container.querySelector("[data-open-item]")?.getAttribute("data-open-item")).toBe(
    ID1,
  );
  await page.getByRole("button", { name: /Second question/ }).click();
  await page.getByRole("button", { name: "Decide later" }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ id: ID2, action: "decideLater" });
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect.poll(() => acted.at(-1)).toMatchObject({ id: ID2, action: "dismiss" });
  await expect.element(page.getByText("Closed items · 1")).toBeVisible();
});

it("keeps the stopped audit from Default out of company work and its stuck count", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  places.set("audit", "other");
  setUp({ agents: [agent("audit", "interrupted"), agent("here", "running")] });
  await using screen = await mount();
  await expect.element(screen.getByText("Thread here")).toBeVisible();
  await expect.element(screen.getByText("Thread audit")).not.toBeInTheDocument();
  await expect.element(screen.getByText(/1 stuck/)).not.toBeInTheDocument();
});

it("excludes a moved project lead and children working in another workspace", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const previous = useOrchestrators.getState();
  using _restore = { [Symbol.dispose]: () => useOrchestrators.setState(previous) };
  useOrchestrators.setState({
    byRelay: {
      [relayKey({ environmentId: thread.environmentId, relayOrigin: "https://relay.test" })]: {
        main: thread.threadId,
        projects: { local: ThreadId.make("local"), former: ThreadId.make("former") },
      },
    },
  });
  places.set("former", "other");
  places.set("moved", "other");
  setUp({
    shells: [
      shell("local", { title: "Release lead" }),
      shell("former", { title: "Old project lead" }),
      shell("moved", {
        runtime: { status: "running" },
        lineage: { parentThreadId: "local", relationshipToParent: "subagent" },
      }),
    ],
  });
  const r = router();
  await using screen = await mount(r);
  await expect.element(screen.getByText("Release lead")).toBeVisible();

  expect(screen.getByTestId("project-orchestrator-row").elements()).toHaveLength(1);
  await expect.element(screen.getByText("0 working · 1 quiet")).toBeVisible();
  await expect.element(screen.getByText(/0 agents · no report yet/)).toBeVisible();
  places.set("local", "other");
  await screen.getByText("Release lead").click();
  expect(r.state.location.pathname).toBe("/");
  places.set("local", "here");
  await screen.getByText("Release lead").click();
  await expect.poll(() => r.state.location.pathname).toBe("/desk/local");
});

it("lists agents and chats with status words, stuck first, and project orchestrators with their own icon", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({ agents: [agent("run", "running"), agent("stuck", "failed")] });
  await using screen = await mount();
  const rows = screen.getByTestId("agent-row");
  await expect.poll(() => rows.elements().length).toBe(2);
  expect(rows.elements()[0]?.textContent).toContain("Failed");
  expect(rows.elements()[1]?.textContent).toContain("Running");
  await expect.element(screen.getByText("1 running · 1 stuck")).toBeVisible();
});

it("hides empty sections and says so in one line when there is nothing", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({});
  await using screen = await mount();
  await expect.element(screen.getByTestId("work-empty")).toBeVisible();
  await expect.element(page.getByText("Needs you")).not.toBeInTheDocument();
  await page.getByRole("tab", { name: "Memory" }).click();
  await expect.element(screen.getByTestId("memory-tab")).toBeVisible();
  await page.getByRole("tab", { name: "Setup" }).click();
  await expect.element(screen.getByTestId("orchestrator-setup")).toBeVisible();
});

it("remembers the tab and the folded sections for this person, and moves between tabs with the arrow keys", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({ calls: [call] });
  const key = personKey("https://relay.test", undefined);
  {
    await using screen = await mount();
    await page.getByRole("button", { name: /^Needs you/ }).click();
    await expect
      .element(page.getByRole("button", { name: /^Needs you/ }))
      .toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("1 waiting")).toBeVisible();
    await page.getByRole("tab", { name: /^Work/ }).click();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(page.getByRole("tab", { name: "Memory" }))
      .toHaveAttribute("aria-selected", "true");
  }
  expect(useSurfaceState.getState().byPerson[key]).toEqual({ tab: "memory", folded: ["needs"] });
  await using _again = await mount();
  await expect
    .element(page.getByRole("tab", { name: "Memory" }))
    .toHaveAttribute("aria-selected", "true");
});

it("leaves out held calls and questions of another workspace, in the rows and in the badge", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  places.set("t-personal", "other");
  places.set("t-ask-other", "other");
  setUp({
    calls: [
      call,
      { ...call, id: "c-personal", threadId: "t-personal", threadTitle: "Personal chore" },
    ],
    shells: [
      shell("t-ask-other", { hasPendingUserInput: true }),
      shell("t-ask-here", { hasPendingUserInput: true }),
    ],
  });
  await using screen = await mount();
  const rows = screen.getByTestId("needs-row");
  await expect.poll(() => rows.elements().length).toBe(2);
  const listed = rows.elements().map((row) => row.textContent);
  expect(listed.join(" ")).not.toContain("Personal chore");
  expect(listed.join(" ")).not.toContain("Thread t-ask-other");
  await expect.element(screen.getByTestId("needs-badge")).toHaveTextContent("2");
});

it("excludes a relay item whose thread is in another workspace", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  places.set("t-personal", "other");
  setUp({
    needs: [
      {
        id: "n1",
        kind: "thread_question",
        title: "A question",
        createdAt: "2026-12-06T09:00:00.000Z",
        deepLink: { environmentId: "desk", threadId: "t-personal" },
      },
      {
        id: "n2",
        kind: "thread_question",
        title: "Another",
        createdAt: "2026-12-06T09:00:00.000Z",
        deepLink: { environmentId: "desk", threadId: "t-release" },
      },
    ],
  });
  await using screen = await mount();
  const rows = screen.getByTestId("needs-row");
  await expect.poll(() => rows.elements().length).toBe(1);
  await expect.element(screen.getByText("A question", { exact: true })).not.toBeInTheDocument();
  await expect.element(rows.nth(0).getByRole("button", { name: "Open" })).toBeVisible();
});

it("opens the thread at the named card when two held calls share it", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  setUp({ calls: [call, { ...call, id: "c2" }] });
  const r = router();
  await using screen = await mount(r);
  const rows = screen.getByTestId("needs-row");
  await expect.poll(() => rows.elements().length).toBe(2);
  await rows.nth(1).getByRole("button", { name: "Open" }).click();
  await expect.poll(() => r.state.location.pathname).toBe("/desk/t-release");
  expect(r.state.location.hash).toBe("held-call-c2");
});

it("takes a written answer for an item with no options to pick", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { acted } = setUp({ items: [item({ options: [] })] });
  await using _screen = await mount();
  await page.getByRole("button", { name: /The retry test fails/ }).click();
  const answer = page.getByRole("button", { name: "Answer", exact: true });
  await expect.element(answer).toBeDisabled();
  await page.getByRole("textbox", { name: "Your answer" }).fill("Change the test.");
  await answer.click();
  await expect
    .poll(() => acted.at(-1))
    .toMatchObject({ action: "answer", text: "Change the test." });
});

it("reads open items first and closed ones only when that group is opened", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { listed } = setUp({
    items: [item(), item({ id: ID2, title: "Old question", status: "dismissed", updated: false })],
  });
  await using _screen = await mount();
  await expect.element(page.getByRole("button", { name: /The retry test fails/ })).toBeVisible();
  expect(listed).toEqual(["open"]);
  await page.getByText("Closed items", { exact: true }).click();
  await expect.element(page.getByRole("button", { name: /Old question/ })).toBeVisible();
  expect(listed).toEqual(["open", "closed"]);
});

it("finds history after reopening with only closed items and refreshes it on demand", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const { listed, store } = setUp({
    items: [item({ id: ID2, title: "Old question", status: "dismissed", updated: false })],
  });
  await using screen = await mount();
  await expect.element(screen.getByTestId("work-empty")).toBeVisible();
  await expect.poll(() => listed.slice()).toEqual(["open"]);
  await page.getByText("Closed items", { exact: true }).click();
  await expect.element(page.getByRole("button", { name: /Old question/ })).toBeVisible();
  expect(listed).toEqual(["open", "closed"]);
  await page.getByText("Closed items · 1").click();
  store.clear();
  await page.getByText("Closed items · 1").click();
  await expect.element(page.getByText("No closed items yet.")).toBeVisible();
  expect(listed).toEqual(["open", "closed", "closed"]);
});
