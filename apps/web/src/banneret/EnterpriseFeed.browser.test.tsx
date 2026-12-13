import { item as decision } from "./orchestratorSurface/surface.testkit";
import { workflowNeedsRpc } from "./WorkflowReview";
import { forgetOpenItems, setOpenItemsClient } from "./orchestratorSurface/openItems";
import { RegistryProvider } from "@effect/atom-react";
import { useFeatureChoices } from "./featuresStore";
import { chatRpc } from "./chat/client";
import appCss from "../index.css?inline";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ThreadId,
  type BanneretEnrolmentView,
  type BanneretFeedState,
  type BanneretFeedNeedsItem,
  type BanneretFeedNeedsRead,
  type BanneretFeedToday,
  type BanneretFeedTodayRead,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import relayDefaultsJson from "../../../../docs/banneret/template-pack/relay-defaults.json?raw";
import { act, render } from "../../test/render";
import { SidebarProvider } from "../components/ui/sidebar";
import { useProjects, useQuietThreadShell, useThreadShell } from "../state/entities";
import { threadPlace } from "./orchestratorSurface/inWorkspace";
import { worktreeRpc } from "./WorktreeNeeds";
import {
  useConnectedEnvironmentIds,
  useEnvironment,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { relayKey, storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { EnterpriseSidebarRows } from "./EnterpriseSidebarRows";
import { useHeldCallCount } from "./CallApprovals";
import { getClientSettings, __setClientSettingsForTests } from "../hooks/useSettings";
import { NeedsPage } from "./NeedsPage";
import { useOrchestrators } from "./orchestratorStore";
import { closeSetupCard, useSetupCard } from "./orchestratorSetupStore";
import { feedRpc, refreshToday, useRelayFeedStore } from "./relayFeedStore";
import { FILTER_MEMORY_KEY } from "./filterMemory";
import { TodayPage } from "./TodayPage";
import { useWorkspacesStore } from "./workspacesStore";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  expectCentred,
  expectClickable,
  expectNoOverlap,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
} from "./test/viewports";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("./orchestratorSurface/inWorkspace", () => ({
  threadPlace: vi.fn(() => "here"),
}));
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("./CallApprovals", { spy: true });
const threadShells = vi.hoisted(() => ({ current: [] as ReadonlyArray<unknown> }));
vi.mock(import("../state/threads"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const threads = await original();
  return {
    ...threads,
    environmentThreadShells: {
      ...threads.environmentThreadShells,
      threadShellsAtom: Atom.make(
        () => threadShells.current as ReadonlyArray<EnvironmentThreadShell>,
      ),
    },
  };
});

const LOCAL = EnvironmentId.make("local");
const WORKSPACE_ID = "ent-0123456789abcdef";
const HOSTILE = '<img src=x onerror="window.__pwned=1">';

const enterprise: BanneretWorkspace = {
  id: WORKSPACE_ID,
  name: "Example Company",
  kind: "enterprise",
  projectKeys: [],
  updatedAt: "2026-11-26T10:00:00.000Z",
  relay: { origin: "https://relay.example.com", displayName: "Example Company" },
};

const RELAY = { environmentId: LOCAL, relayOrigin: "https://relay.example.com" };

/** A second company this machine joined, with its own relay. */
const OTHER_ORIGIN = "https://oss-relay.example.org";
const other: BanneretWorkspace = {
  id: "ent-fedcba9876543210",
  name: "OSS Project",
  kind: "enterprise",
  projectKeys: [],
  updatedAt: "2026-11-26T10:00:00.000Z",
  relay: { origin: OTHER_ORIGIN, displayName: "OSS Project" },
};

const configured: BanneretEnrolmentView = {
  state: "configured",
  workspaceId: WORKSPACE_ID,
  relayOrigin: "https://relay.example.com",
  displayName: "Example Company",
  machineId: "m_1",
  label: "Ada laptop",
  me: {
    login: "ada-example",
    id: "p_me",
    permissions: ["relay.admin", "hub.team", "hub.pool", "hub.health"],
    role: { id: "founder", name: "Founder" },
    admission: "member" as const,
  },
};

const item = (
  id: string,
  kind: string,
  title: string,
  extra: Partial<BanneretFeedNeedsItem> = {},
) => ({
  id,
  kind,
  title,
  createdAt: "2026-11-26T09:00:00.000Z",
  ...extra,
});

const NEEDS: ReadonlyArray<BanneretFeedNeedsItem> = [
  item("n1", "thread_question", "Should invites expire?", {
    recommendation: "After 7 days",
    deepLink: { environmentId: "local", threadId: "th_1", machineLabel: "Ada laptop" },
  }),
  item("n2", "review_request", "Run the migration", {
    deepLink: { environmentId: "env-bo", machineLabel: "Bo desktop" },
  }),
  item("n3", "mention", "You were mentioned", {
    url: "https://github.com/example-org/app/issues/1",
  }),
  item("n4", "zz_new_kind", HOSTILE, { url: "javascript:window.__pwned=1" }),
];

const block = { state: "ok", items: [], notMeasured: [] };
const TODAY = {
  generatedAt: "2026-11-26T10:00:00.000Z",
  needsYou: { ...block, items: NEEDS, nextCursor: null },
  shipped: {
    state: "not_measured",
    items: [],
    notMeasured: [
      { source: "work_tracker", reason: "not_configured", since: "2026-11-26T08:00:00.000Z" },
    ],
  },
  working: block,
  stuck: {
    ...block,
    items: [
      {
        rules: ["check_failed", "unreviewed"],
        since: "2026-11-26T03:00:00.000Z",
        task: { title: "Profile blocks" },
      },
    ],
  },
  health: {
    ...block,
    alarms: [
      {
        id: "queue",
        sourceId: "monitor",
        severity: "critical",
        title: "Queue over capacity",
        firedAt: "2026-11-26T10:00:00Z",
      },
    ],
  },
} satisfies BanneretFeedToday;

const snapshot = (
  sections: string[],
  needsCount: number | null = null,
  revision = 1,
): BanneretFeedState => ({
  sectionsKnown: true,
  revision,
  joined: true,
  live: true,
  since: "2026-11-26T09:59:00.000Z",
  sections,
  needsCount,
  board: null,
  map: null,
  feed: null,
  graveyard: null,
  team: null,
});

function setup(
  options: { readonly enrolment?: BanneretEnrolmentView; readonly active?: string | null } = {},
) {
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [enterprise],
    activeId: options.active === undefined ? WORKSPACE_ID : options.active,
    dialog: null,
  });
  useEnrolmentStore.setState({ views: {} });
  useRelayFeedStore.setState({ feeds: {} });
  sessionStorage.removeItem(FILTER_MEMORY_KEY);
  storeEnrolmentView(LOCAL, options.enrolment ?? configured);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(LOCAL);
  vi.mocked(useEnvironment).mockImplementation((id) =>
    id === LOCAL ? ({ environmentId: LOCAL } as never) : null,
  );
  vi.mocked(useThreadShell).mockImplementation((ref) =>
    ref?.environmentId === LOCAL && (ref.threadId === "th_1" || ref.threadId === "th_review")
      ? ({
          environmentId: LOCAL,
          id: ref.threadId,
          title: "Resumable uploads review",
        } as EnvironmentThreadShell)
      : null,
  );
  // Each subscription with the relay it follows.
  const listeners = new Set<{
    readonly relayOrigin: string;
    readonly listener: (event: BanneretFeedState) => void;
  }>();
  const server = {
    today: {
      joined: true,
      value: TODAY,
      fetchedAt: "2026-11-26T10:00:00.000Z",
    } as BanneretFeedTodayRead | null,
    needs: {
      joined: true,
      value: { items: NEEDS, nextCursor: null },
      fetchedAt: "2026-11-26T10:00:00.000Z",
    } as BanneretFeedNeedsRead | null,
  };
  const spies = {
    today: vi.spyOn(feedRpc, "today").mockImplementation(async () => server.today),
    needs: vi.spyOn(feedRpc, "needs").mockImplementation(async () => server.needs),
    subscribe: vi.spyOn(feedRpc, "subscribe").mockImplementation((target, listener) => {
      const entry = { relayOrigin: target.relayOrigin, listener };
      listeners.add(entry);
      return () => listeners.delete(entry);
    }),
  };
  /** Sends a feed state from one relay (the first company's by default). */
  const emit = (event: BanneretFeedState, relayOrigin = RELAY.relayOrigin) =>
    act(() => {
      for (const entry of listeners) if (entry.relayOrigin === relayOrigin) entry.listener(event);
    });
  return { server, spies, emit, listeners };
}

function Shell() {
  return (
    <SidebarProvider>
      <nav aria-label="Sidebar">
        <EnterpriseSidebarRows />
      </nav>
      <Outlet />
    </SidebarProvider>
  );
}

function createFeedRouter(path = "/") {
  const root = createRootRoute({ component: Shell });
  const routes = [
    createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home</p> }),
    createRoute({ getParentRoute: () => root, path: "/today", component: TodayPage }),
    createRoute({ getParentRoute: () => root, path: "/needs", component: NeedsPage }),
    createRoute({
      getParentRoute: () => root,
      path: "/$environmentId/$threadId",
      component: () => <p>Thread page</p>,
    }),
  ];
  return createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [path] }),
    disableGlobalCatchBoundary: true,
  });
}

/** `size: null` keeps the window as it is, for a layout test at its matrix size. */
async function prepareScreen(
  stack: DisposableStack,
  size: { readonly width: number; readonly height: number } | null = { width: 1280, height: 800 },
) {
  if (size) await page.viewport(size.width, size.height);
  forgetOpenItems();
  stack.use(vi.spyOn(workflowNeedsRpc, "read")).mockResolvedValue({ threadId: null });
  setOpenItemsClient({ list: async () => [], act: vi.fn() });
  stack.defer(() => {
    setOpenItemsClient(null);
    forgetOpenItems();
  });
  // Opening Today saves when it was last opened.
  stack.use(keepBrowserStorage());
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
}

const sidebar = () => page.getByRole("navigation", { name: "Sidebar" });

/** Today's relative times and the Stuck cutoff read the clock, so these cases pin it. */
const PINNED_NOW = Date.parse("2026-12-01T12:00:00.000Z");
const relayDefaults = JSON.parse(relayDefaultsJson) as { readonly stuckFoldSeconds: number };
function pinClock(stack: DisposableStack) {
  vi.setSystemTime(PINNED_NOW);
  stack.defer(() => vi.useRealTimers());
}

const minutesAgo = (now: number, minutes: number) => new Date(now - minutes * 60_000).toISOString();
const daysAgo = (now: number, days: number) => minutesAgo(now, days * 24 * 60);

const boardOf = (id: string, title: string, taskIds: ReadonlyArray<string>) => ({
  id,
  title,
  mode: "dev",
  source: { kind: "filter" },
  counts: {},
  board: {
    state: "ok",
    notMeasured: [],
    columns: [],
    cards: taskIds.map((taskId) => ({
      task: {
        id: taskId,
        title: `Task ${taskId}`,
        ref: {
          tracker: "github",
          host: "github.com",
          scope: "example-org/app",
          key: taskId,
          url: `https://github.com/example-org/app/issues/${taskId.slice(1)}`,
        },
        openedAt: "2026-11-01T09:00:00.000Z",
        closedAt: null,
      },
      kind: "issue",
      column: "taken",
      status: "taken",
      statusWhy: "",
      assignees: [],
      prs: [],
      restsOn: [],
    })),
  },
});

/** Two boards, so Stuck offers a filter. */
const TWO_BOARDS = {
  value: {
    boards: [boardOf("product", "Product", ["t1", "t2"]), boardOf("platform", "Platform", ["t3"])],
  },
  fetchedAt: "2026-11-26T10:00:00.000Z",
  atWork: [],
  leases: false,
  checked: false,
};

/**
 * Today as a relay that sends the data gaps' fields serves it: sessions in every state (one per
 * machine), a branch-only session, source ids, and stuck items of every age on two boards.
 */
function todayWithGaps(now: number): BanneretFeedToday {
  const other = { environmentId: "env-bo", threadId: "th_9", machineLabel: "Bo desktop" };
  return {
    ...TODAY,
    generatedAt: new Date(now).toISOString(),
    working: {
      ...block,
      items: [
        {
          person: { login: "ada-example" },
          task: {
            title: "Ship resumable uploads",
            url: "https://github.com/example-org/app/issues/7",
          },
          branch: "master",
          state: "working",
          since: minutesAgo(now, 4),
          sessions: 2,
          deepLink: { environmentId: "local", threadId: "th_1", machineLabel: "Ada laptop" },
        },
        {
          person: { login: "ada-example" },
          branch: "master",
          state: "waiting",
          since: minutesAgo(now, 12),
          deepLink: { environmentId: "local", threadId: "th_review", machineLabel: "Local" },
        },
        {
          person: { login: "bo-example" },
          branch: "master",
          state: "working",
          since: minutesAgo(now, 95),
          deepLink: other,
        },
        // A held claim with no running agent: the relay sends the row with no state and no sessions.
        {
          person: { login: "fay-example" },
          task: { title: "Claimed, nobody running" },
          branch: "main",
          deepLink: other,
        },
        { person: { login: "cy-example" }, branch: "main", state: "idle", deepLink: other },
        { person: { login: "di-example" }, branch: "main", state: "stopped", deepLink: other },
        {
          person: { login: "ed-example" },
          branch: "main",
          state: "not_heard_from",
          deepLink: other,
        },
      ],
    },
    stuck: {
      ...block,
      foldAfterSeconds: relayDefaults.stuckFoldSeconds,
      items: [
        {
          rules: ["check_failed"],
          since: minutesAgo(now, 180),
          task: { id: "t1", title: "Fix upload retries" },
        },
        {
          rules: ["unreviewed"],
          since: daysAgo(now, 10),
          task: { id: "t2", title: "Migrate the sessions table" },
        },
        {
          rules: ["claim_quiet"],
          since: daysAgo(now, 12),
          task: { id: "t3", title: "Rename the channels" },
        },
        {
          rules: ["dev_red"],
          since: daysAgo(now, 9),
          subject: { repo: "example-org/app" },
        },
      ],
    },
    health: {
      state: "partial",
      items: [
        {
          source: "github_checks",
          kind: "relay",
          id: "ci_queue",
          label: "CI queue",
          state: "warning",
          summary: "3 checks have waited more than 10 minutes.",
          observedAt: minutesAgo(now, 2),
        },
        {
          source: "host_snapshot",
          kind: "relay",
          id: "host_disk",
          label: "Host disk",
          state: "good",
          summary: "61% used.",
          observedAt: null,
        },
      ],
      alarms: [
        {
          id: "queue",
          sourceId: "alerts_hook",
          sourceLabel: "Build alerts",
          severity: "warning",
          title: "Queue is long",
          firedAt: minutesAgo(now, 20),
        },
      ],
      notMeasured: [
        {
          source: "github_billing",
          kind: "relay",
          reason: "auth_failed",
          since: minutesAgo(now, 300),
        },
      ],
    },
  };
}

/** Chat items as a relay serves them: neutral titles, and a question's text only in its ask. */
const CHAT_NEEDS: ReadonlyArray<BanneretFeedNeedsItem> = [
  item("c1", "chat_ask", "Question from ada-example/release-builder", {
    chatRead: { conversationId: "c_1", threadRootId: "m_1", seq: 3 },
    ask: {
      id: "a_1",
      from: { handle: "h_1", owner: { id: "p_me", login: "ada-example" } },
      onBehalfOf: { id: "p_me", login: "ada-example" },
      to: { kind: "person", person: { id: "p_me", login: "ada-example" } },
      kind: "question",
      question:
        "The migration check passed on the second run only. Should I ship the release now, or wait until the first failure is explained and the check has passed twice in a row?",
      choices: ["Ship now", "Wait"],
      depth: 1,
      receipts: [],
      state: "open",
      createdAt: "2026-11-26T09:00:00Z",
      expiresAt: "2026-11-26T13:00:00Z",
    },
  }),
  item("c2", "mention", "New message in #release-room", {
    chatRead: { conversationId: "c_1", seq: 4 },
  }),
  item("c3", "agent_message", "New direct message from bo-example/reviewer", {
    chatRead: { conversationId: "c_2", seq: 1 },
  }),
];

/** Review and hand-off items as a relay serves them: neutral titles, the text in `ask` or `goal`. */
const WORK_NEEDS: ReadonlyArray<BanneretFeedNeedsItem> = [
  item("w1", "review_request", "Review requested by bo-example/release-builder", {
    askId: "a_review",
    ask: {
      id: "a_review",
      from: { handle: "h_1", owner: { id: "p_bo", login: "bo-example" } },
      onBehalfOf: { id: "p_bo", login: "bo-example" },
      to: { kind: "agent", handle: "h_2", owner: { id: "p_me", login: "ada-example" } },
      kind: "review",
      question:
        "Does the retry path keep the upload order when the second request finishes before the first one, and does a cancelled upload leave no partial file behind?",
      choices: [],
      depth: 1,
      receipts: [],
      state: "waiting_owner",
      createdAt: "2026-11-26T09:00:00Z",
      expiresAt: "2026-11-26T13:00:00Z",
    },
  }),
  item("w2", "handoff_offer", "Hand-off offered by bo-example", {
    handoffId: "ho_1",
    goal: "Ship the upload release with resumable uploads and a clear error for a file that is too large",
  }),
  item("w3", "handoff_stalled", "Hand-off waiting on ada-example", {
    handoffId: "ho_2",
    step: "waiting_take",
    goal: "Finish the search filters",
  }),
];

describe("Enterprise Today and Needs you", () => {
  it("presents live chat notices through the desktop renderer", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, spies } = setup();
    const router = createFeedRouter();
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await vi.waitFor(() => expect(spies.subscribe).toHaveBeenCalled());
    const settings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(settings));
    __setClientSettingsForTests({ ...settings, notificationMode: "notifications" });
    const show = vi.fn();
    vi.stubGlobal(
      "Notification",
      class {
        static permission = "granted";
        constructor(title: string, options: NotificationOptions) {
          show(title, options);
        }
      },
    );
    vi.stubGlobal("desktopBridge", { revealWindow: vi.fn() });
    stack.defer(() => vi.unstubAllGlobals());
    using _chat = vi.spyOn(chatRpc, "run").mockResolvedValue({ items: [], nextCursor: null });
    const state = snapshot(["today", "needs", "chat"]);
    await emit({
      ...state,
      chatNotice: { author: "leo", text: "@ada review this", messageId: "m_1" },
    });
    await emit(state);
    expect(show).toHaveBeenCalledExactlyOnceWith("leo", {
      body: "@ada review this",
      tag: "m_1",
      silent: true,
    });
  });
  it("shows the rows only for a configured Enterprise workspace, for sections the relay offers", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, spies } = setup({ active: null });
    const router = createFeedRouter();
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    // Personal shows its orchestrator and Pool. The company feed stays disconnected.
    await expect.element(page.getByText("Home")).toBeVisible();
    expect(
      sidebar()
        .getByRole("button")
        .elements()
        .map((row) => row.textContent),
    ).toEqual(["Orchestrator", "Pool"]);
    expect(spies.subscribe).not.toHaveBeenCalled();

    // The Enterprise workspace before this machine has finished joining: still nothing.
    await act(() => {
      storeEnrolmentView(LOCAL, { ...configured, state: "approved" });
      useWorkspacesStore.setState({ activeId: WORKSPACE_ID });
    });
    expect(sidebar().getByRole("button").elements()).toHaveLength(0);
    expect(spies.subscribe).not.toHaveBeenCalled();

    // Configured: the feed follows, and the relay offers only Today.
    await act(() => storeEnrolmentView(LOCAL, configured));
    await vi.waitFor(() => expect(spies.subscribe).toHaveBeenCalledTimes(1));
    await emit(snapshot(["today"]));
    await expect.element(sidebar().getByRole("button", { name: "Today" })).toBeVisible();
    expect(
      sidebar()
        .getByRole("button", { name: /Needs you/ })
        .elements(),
    ).toHaveLength(0);

    await emit(snapshot(["today", "needs"], 4));
    await expect.element(sidebar().getByRole("button", { name: /Needs you/ })).toBeVisible();
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("4");

    // Switching back restores the Personal rows and disconnects the company feed.
    await act(() => useWorkspacesStore.setState({ activeId: null }));
    expect(
      sidebar()
        .getByRole("button")
        .elements()
        .map((row) => row.textContent),
    ).toEqual(["Orchestrator", "Pool"]);
  });

  it("shows configured dashboards independently and hides alarms when health is withdrawn", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { server, emit } = setup();
    server.today = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: {
        ...TODAY,
        health: {
          ...TODAY.health,
          items: [
            {
              id: "host_disk",
              source: "host_snapshot",
              kind: "relay",
              label: "host_disk",
              state: "good",
              observedAt: null,
            },
            {
              id: "host_read",
              source: "host_snapshot",
              kind: "relay",
              label: "Host snapshot",
              state: "not_measured",
              observedAt: null,
            },
          ],
          notMeasured: [
            {
              source: "host_snapshot",
              reason: "unreachable",
              since: "2026-11-26T08:00:00.000Z",
            },
          ],
          alarms: TODAY.health.alarms.map((alarm) => ({ ...alarm, sourceId: "host_snapshot" })),
        },
      },
    };
    const router = createFeedRouter("/today");
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await emit({
      ...snapshot(["today", "health"]),
      dashboards: [{ id: "metrics", title: "Metrics", url: "https://metrics.example.org" }],
    });
    await expect.element(screen.getByText("Queue over capacity")).toBeVisible();
    await expect.element(screen.getByText("Critical", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Host snapshot ·", { exact: false })).toBeVisible();
    await expect.element(screen.getByText("Host snapshot", { exact: true })).toBeVisible();
    expect(document.querySelectorAll('[data-slot="health-tile"]')).toHaveLength(1);
    expect(screen.getByText("Not checked yet").elements()).toHaveLength(0);
    await expect.element(screen.getByRole("button", { name: "Metrics" })).toBeVisible();
    await emit(snapshot(["today"]));
    expect(screen.getByText("Queue over capacity").elements()).toHaveLength(0);
    expect(screen.getByText("Health", { exact: true }).elements()).toHaveLength(0);
  });

  it("switching to another company's workspace swaps the rows and pages to its relay", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, spies } = setup();
    useWorkspacesStore.setState({ local: [enterprise, other] });
    storeEnrolmentView(LOCAL, {
      ...configured,
      workspaceId: other.id,
      relayOrigin: OTHER_ORIGIN,
      displayName: "OSS Project",
      machineId: "m_9",
    });
    const otherToday: BanneretFeedToday = {
      ...TODAY,
      needsYou: {
        ...block,
        items: [item("o1", "mention", "Review the OSS release")],
        nextCursor: null,
      },
      stuck: block,
    };
    spies.today.mockImplementation(async (target) =>
      target.relayOrigin === OTHER_ORIGIN
        ? { joined: true, value: otherToday, fetchedAt: "2026-11-26T10:00:00.000Z" }
        : { joined: true, value: TODAY, fetchedAt: "2026-11-26T10:00:00.000Z" },
    );
    const router = createFeedRouter("/today");
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"], 4));
    await expect.element(page.getByText("Should invites expire?")).toBeVisible();
    await expect.element(page.getByTestId("needs-count")).toHaveTextContent("4");

    await act(() => useWorkspacesStore.setState({ activeId: other.id }));
    await vi.waitFor(() =>
      expect(spies.today).toHaveBeenCalledWith(
        { environmentId: LOCAL, relayOrigin: OTHER_ORIGIN },
        undefined,
      ),
    );
    await emit(snapshot(["today", "needs"], 1), OTHER_ORIGIN);
    await expect.element(page.getByText("Review the OSS release")).toBeVisible();
    expect(page.getByText("Should invites expire?").query()).toBeNull();
    await expect.element(page.getByTestId("needs-count")).toHaveTextContent("1");
    // The first company's feed still says 4; it no longer reaches these rows.
    await emit(snapshot(["today", "needs"], 7));
    await expect.element(page.getByTestId("needs-count")).toHaveTextContent("1");
  });

  it("counts Needs you from the relay, refetches on a change and keeps the relay's order", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, spies } = setup();
    const router = createFeedRouter();
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await vi.waitFor(() => expect(spies.subscribe).toHaveBeenCalled());
    await emit(snapshot(["today", "needs"]));

    // No needs.changed yet: the loaded page is the count.
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("4");
    const needsCalls = spies.needs.mock.calls.length;
    await emit(snapshot(["today", "needs"], 7, 2));
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("7");
    await vi.waitFor(() => expect(spies.needs.mock.calls.length).toBeGreaterThan(needsCalls));
    // A refetch is never a visit.
    expect(spies.today.mock.calls.every(([, since]) => since === undefined)).toBe(true);

    await sidebar()
      .getByRole("button", { name: /^Needs you/ })
      .click();
    const list = page.getByRole("list", { name: "Needs you items" });
    await expect.element(list).toBeVisible();
    const rows = [...list.element().querySelectorAll("li")].map((row) => row.dataset.kind);
    expect(rows).toEqual(["thread_question", "review_request", "mention", "zz_new_kind"]);
    for (const [name, kind] of [
      ["Mentions", "mention"],
      ["Reviews", "review_request"],
      ["Questions", "thread_question"],
    ] as const) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect.element(list.getByRole("listitem")).toHaveAttribute("data-kind", kind);
    }
  });

  it("opens Needs you in the current company when a stale thread belongs to Personal", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { server, emit } = setup();
    closeSetupCard();
    stack.defer(closeSetupCard);
    const personal = ThreadId.make("personal-thread");
    const designations = useOrchestrators.getState().byRelay;
    stack.defer(() => useOrchestrators.setState({ byRelay: designations }));
    useOrchestrators.setState({ byRelay: { [relayKey(RELAY)]: { main: personal, projects: {} } } });
    vi.mocked(useQuietThreadShell).mockReturnValue({
      id: personal,
      archivedAt: null,
    } as EnvironmentThreadShell);
    stack.defer(() => vi.mocked(useQuietThreadShell).mockRestore());
    vi.mocked(threadPlace).mockImplementation((_environmentId, threadId) =>
      threadId === personal ? "other" : "here",
    );
    stack.defer(() => vi.mocked(threadPlace).mockReturnValue("here"));
    server.needs = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: {
        items: [
          item("stale", "thread_question", "Personal question", {
            deepLink: { environmentId: LOCAL, threadId: personal },
          }),
          item("current", "mention", "Company question"),
          item("remote", "thread_question", "Unverified remote question", {
            deepLink: { environmentId: "other-machine", threadId: "thread-remote" },
          }),
        ],
        nextCursor: null,
      },
    };
    const router = createFeedRouter("/local/th_1");
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"], 3));

    const entry = sidebar().getByRole("button", { name: "Needs you 1", exact: true });
    await entry.click();
    await expect.element(page.getByRole("heading", { name: "Needs you" }).first()).toBeVisible();
    await expect
      .element(page.getByRole("list", { name: "Needs you items" }).getByText("Company question"))
      .toBeVisible();
    await expect.element(page.getByText("Personal question")).not.toBeInTheDocument();
    await expect.element(page.getByText("Unverified remote question")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Set up orchestrator" })).toBeVisible();
    expect(useSetupCard.getState().card).toBeNull();
    await page.getByRole("button", { name: "Set up orchestrator" }).click();
    expect(useSetupCard.getState().card).toMatchObject({
      kind: "setup",
      scope: { workspaceId: WORKSPACE_ID },
    });
    expect(router.state.location.pathname).toBe("/needs");
    expect(useWorkspacesStore.getState().activeId).toBe(WORKSPACE_ID);
  });

  it("retries a stale empty inbox without promising nobody needs you", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    const healthy = server.needs!;
    server.needs = {
      ...healthy,
      value: { items: [], nextCursor: null },
      problem: { message: "Cannot reach Example Company.", since: "2026-11-26T10:05:00.000Z" },
    };
    await using screen = await render(<RouterProvider router={createFeedRouter("/needs")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 0));
    await expect.element(screen.getByText(/Cannot reach Example Company/)).toBeVisible();
    expect(screen.getByText("Nobody needs you right now.").elements()).toHaveLength(0);
    server.needs = healthy;
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await expect.element(screen.getByText("Should invites expire?")).toBeVisible();
    expect(screen.getByText(/Cannot reach Example Company/).elements()).toHaveLength(0);
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("4");
  });

  it("keeps cached requests and ignores a retry overtaken by a newer inbox", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server, spies } = setup();
    const healthy = server.needs!;
    server.needs = {
      ...healthy,
      problem: { message: "Cannot reach Example Company.", since: "2026-11-26T10:05:00.000Z" },
    };
    await using screen = await render(<RouterProvider router={createFeedRouter("/needs")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 4));
    await expect.element(screen.getByText("Should invites expire?")).toBeVisible();
    const slow = Promise.withResolvers<BanneretFeedNeedsRead | null>();
    spies.needs.mockImplementationOnce(() => slow.promise);
    const calls = spies.needs.mock.calls.length;
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await vi.waitFor(() => expect(spies.needs.mock.calls.length).toBeGreaterThan(calls));
    server.needs = {
      ...healthy,
      value: {
        items: [
          item("new", "thread_question", "New request", {
            deepLink: { environmentId: "local", threadId: "th_1", machineLabel: "Ada laptop" },
          }),
        ],
        nextCursor: null,
      },
    };
    await emit(snapshot(["today", "needs"], 1, 2));
    await expect.element(screen.getByText("New request")).toBeVisible();
    await act(async () => {
      slow.resolve(healthy);
      await slow.promise;
    });
    await expect.element(screen.getByText("New request")).toBeVisible();
    expect(screen.getByText("Should invites expire?").elements()).toHaveLength(0);
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("1");
  });

  it("counts local orchestrator decisions and resolves them from Needs you", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };
    const question = decision({
      workspace: WORKSPACE_ID,
      thread: "th_1",
      title: "How should we fix the retry test?",
    });
    const list = vi.fn(async () => [
      question,
      decision({ workspace: "personal", title: "Private item", id: "oi_000000000000000000000002" }),
    ]);
    const actOnItem = vi.fn(async ({ action }: { action: string }) =>
      action === "dismiss" ? decision({ ...question, status: "dismissed" }) : question,
    );
    forgetOpenItems();
    setOpenItemsClient({ list, act: actOnItem });
    stack.defer(() => {
      setOpenItemsClient(null);
      forgetOpenItems();
    });
    await using screen = await render(<RouterProvider router={createFeedRouter("/needs")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 0));
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("1");
    expect(list).toHaveBeenCalledWith(LOCAL, WORKSPACE_ID, "open");
    expect(screen.getByText("How should we fix the retry test?").elements()).toHaveLength(0);
    await screen.getByRole("button", { name: "Questions", exact: true }).click();
    await screen.getByRole("button", { name: /Orchestrator decisions/ }).click();
    expect(screen.getByText("Private item").elements()).toHaveLength(0);
    await screen.getByText("How should we fix the retry test?").click();
    await screen.getByRole("button", { name: "Dismiss", exact: true }).click();
    await screen.getByRole("button", { name: "All", exact: true }).click();
    await expect.element(screen.getByText("Nobody needs you right now.")).toBeVisible();
    expect(screen.getByTestId("needs-count").elements()).toHaveLength(0);
    expect(actOnItem).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        environmentId: LOCAL,
        id: question.id,
        action: "dismiss",
        revision: question.revision,
      }),
    );
  });
  it("shares the decision count with Today and drops it when orchestrators are switched off", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const saved = useFeatureChoices.getState();
    stack.defer(() => useFeatureChoices.setState(saved, true));
    useFeatureChoices.setState({ [LOCAL]: [] });
    const { emit, server } = setup();
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };
    server.today = {
      ...server.today!,
      value: { ...TODAY, needsYou: { ...TODAY.needsYou, items: [] } },
    };
    const list = vi.fn(async () => [decision({ workspace: WORKSPACE_ID, kind: "approve" })]);
    setOpenItemsClient({ list, act: vi.fn() });
    await using screen = await render(<RouterProvider router={createFeedRouter("/today")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 0));
    await expect
      .element(screen.getByText("1 orchestrator decision needs your review."))
      .toBeVisible();
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("1");
    expect(list).toHaveBeenCalledTimes(1);
    await act(() =>
      useFeatureChoices.setState({
        [LOCAL]: [{ workspaceId: WORKSPACE_ID, feature: "orchestrators", enabled: false }],
      }),
    );
    await expect.element(screen.getByTestId("needs-count")).not.toBeInTheDocument();
    expect(screen.getByText("1 orchestrator decision needs your review.").elements()).toHaveLength(
      0,
    );
  });

  it("shows a workflow outage instead of an all-clear until retry", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };
    vi.mocked(workflowNeedsRpc.read).mockResolvedValueOnce({ failed: true });
    await using screen = await render(<RouterProvider router={createFeedRouter("/needs")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 0));
    const retry = screen.getByRole("button", { name: "Retry workflow review" });
    await expect.element(retry).toBeVisible();
    const empty = screen.getByText("Nobody needs you right now.");
    await expect.element(empty).not.toBeVisible();
    await retry.click();
    await expect.element(empty).toBeVisible();
  });

  it("does not declare an empty inbox while local decisions are unavailable", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };
    setOpenItemsClient({
      list: async () => {
        throw new Error("offline");
      },
      act: vi.fn(),
    });
    await using screen = await render(<RouterProvider router={createFeedRouter("/needs")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 0));
    await expect.element(screen.getByText(/Could not check orchestrator decisions/)).toBeVisible();
    await expect.element(screen.getByText("Nobody needs you right now.")).not.toBeVisible();
  });
  it("explains the two repository approval items", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { server, emit } = setup();
    server.needs = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00Z",
      value: {
        nextCursor: null,
        items: [
          item("r", "pr_approval", "Review #1"),
          item("a", "waiting_for_approver", "Your PR #2"),
        ],
      },
    };
    const router = createFeedRouter("/needs");
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"]));
    const list = page.getByRole("list", { name: "Needs you items" });
    await expect.element(list.getByText("You can approve", { exact: false })).toBeVisible();
    await expect.element(list.getByText("Waiting for an approver", { exact: false })).toBeVisible();
  });

  it("renders an unknown kind generically and a hostile string as inert text", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit } = setup();
    const router = createFeedRouter("/needs");
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"]));

    const hostile = page.getByText(HOSTILE, { exact: true });
    await expect.element(hostile).toBeVisible();
    const row = hostile.element().closest("li")!;
    expect(row.textContent).toContain("Item");
    // Neither the title nor the javascript: link became markup.
    expect(row.querySelector("img")).toBeNull();
    expect(row.querySelector("a")).toBeNull();
    expect((window as { __pwned?: unknown }).__pwned).toBeUndefined();

    // A known link out is a real link that opens elsewhere.
    const mention = page.getByText("You were mentioned").element().closest("li")!;
    const link = mention.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://github.com/example-org/app/issues/1");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("sends the previous local open on a new visit and reuses the cutoff on refresh", async () => {
    const { spies } = setup();
    const key = `banneret.today.visit.${relayKey(RELAY)}`;
    const opened = Date.parse("2020-01-01T00:00:00Z");
    localStorage.setItem(key, JSON.stringify({ opened, since: null }));
    try {
      await refreshToday(RELAY, true);
      const saved = localStorage.getItem(key);
      await refreshToday(RELAY);
      expect(spies.today.mock.calls.slice(-2)).toEqual([
        [RELAY, new Date(opened).toISOString()],
        [RELAY, new Date(opened).toISOString()],
      ]);
      expect(localStorage.getItem(key)).toBe(saved);
    } finally {
      localStorage.removeItem(key);
    }
  });

  it("opens a known thread here, and names the machine for one elsewhere", async () => {
    using stack = new DisposableStack();
    pinClock(stack);
    await prepareScreen(stack);
    const { emit, spies } = setup();
    const router = createFeedRouter("/today");
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"]));

    // Opening Today is the one read that counts as a visit.
    await vi.waitFor(() => expect(spies.today).toHaveBeenCalledWith(RELAY, undefined));

    await expect.element(page.getByText("Should invites expire?")).toBeVisible();
    await expect.element(page.getByText("Recommended: After 7 days")).toBeVisible();
    await expect.element(page.getByText("on Bo desktop")).toBeVisible();
    // One row per stuck item, with every reason as a chip in the relay's order.
    await expect.element(page.getByText("Profile blocks")).toBeVisible();
    const stuckRow = page.getByText("Profile blocks").element().closest("li")!;
    expect(
      [...stuckRow.querySelectorAll<HTMLElement>("[data-slot=reason-chip]")].map(
        (chip) => chip.textContent,
      ),
    ).toEqual(["Checks failing", "Not reviewed"]);
    // Missing data gets one retry and no fabricated empty or zero state.
    await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect.element(page.getByText("Work tracker · not set up on this relay.")).toBeVisible();
    expect(page.getByText("Nothing shipped yet.").elements()).toHaveLength(0);
    expect(page.getByText("0 shipped", { exact: false }).elements()).toHaveLength(0);
    // Empty blocks collapse into one quiet line each.
    await expect.element(page.getByText("No agent is working right now.")).toBeVisible();
    expect(page.getByRole("region", { name: "Working now" }).elements()).toHaveLength(0);
    // The header counts what needs you, what is stuck and what shipped.
    await expect.element(page.getByText("4 need you", { exact: true })).toBeVisible();
    // Dates are relative English with the exact time kept in the markup.
    expect(stuckRow.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-11-26T03:00:00.000Z",
    );
    expect(stuckRow.textContent).toMatch(
      /stuck (for \d+ (min|hours?|days?)|for under a minute|since [A-Z][a-z]{2} \d+)/,
    );

    const open = page.getByRole("button", { name: "Open thread" });
    vi.mocked(threadPlace).mockReturnValueOnce("other");
    await userEvent.click(open);
    expect(router.state.location.pathname).toBe("/today");
    await userEvent.click(open);
    await expect.element(page.getByText("Thread page")).toBeVisible();
    expect(router.state.location.pathname).toBe("/local/th_1");
  });

  it("waits for the unavailable machine before giving the all-clear on Today", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    const peer = EnvironmentId.make("peer");
    stack.use(vi.mocked(useConnectedEnvironmentIds).mockReturnValue([LOCAL, peer]));
    let available = false;
    const reads = stack
      .use(vi.spyOn(worktreeRpc, "needs"))
      .mockImplementation(async (id) => (id === peer && !available ? null : []));
    server.today = {
      ...server.today!,
      value: { ...TODAY, needsYou: { ...TODAY.needsYou, items: [] } },
    };
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };
    const router = createFeedRouter("/today");
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"], 0));
    await expect.element(screen.getByText("Could not check all worktrees.")).toBeVisible();
    expect(screen.getByText("No company requests right now.").elements()).toHaveLength(0);
    await screen.getByRole("link", { name: "Open inbox" }).click();
    const retry = screen.getByRole("button", { name: /Retry worktree check/ });
    await expect.element(retry).toBeVisible();
    available = true;
    await retry.click();
    await expect.element(retry).not.toBeInTheDocument();
    await router.navigate({ to: "/today" });
    await expect.element(screen.getByText("No company requests right now.")).toBeVisible();
    expect(reads.mock.calls.map(([machine]) => machine)).toEqual([LOCAL, peer, peer]);
  });

  it("keeps the full inbox reachable when Today has no company requests", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    server.today = {
      ...server.today!,
      value: { ...TODAY, needsYou: { ...TODAY.needsYou, items: [] } },
    };
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };
    const router = createFeedRouter("/today");
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"], 0));
    await expect.element(screen.getByText("No company requests right now.")).toBeVisible();
    await screen.getByRole("link", { name: "Open inbox" }).click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/needs"));
  });

  it("uses the same count in the sidebar and Today when only held calls need attention", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const savedChoices = useFeatureChoices.getState();
    stack.defer(() => useFeatureChoices.setState(savedChoices, true));
    useFeatureChoices.setState({ [LOCAL]: [] });
    vi.mocked(useHeldCallCount).mockReturnValue(20);
    stack.defer(() => vi.mocked(useHeldCallCount).mockRestore());
    const { emit, server } = setup();
    server.today = {
      ...server.today!,
      value: { ...TODAY, needsYou: { ...TODAY.needsYou, items: [] } },
    };
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };

    await using screen = await render(<RouterProvider router={createFeedRouter("/today")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 0));
    await expect.element(screen.getByTestId("needs-count")).toHaveTextContent("20");
    await expect.element(screen.getByText("20 need you", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "See all" })).toBeVisible();
    expect(screen.getByText("Nobody needs you right now.").elements()).toHaveLength(0);

    await act(() =>
      useFeatureChoices.setState({
        [LOCAL]: [{ workspaceId: WORKSPACE_ID, feature: "needsYou", enabled: false }],
      }),
    );
    expect(screen.getByTestId("needs-count").elements()).toHaveLength(0);
    expect(screen.getByText("20 need you", { exact: true }).elements()).toHaveLength(0);
    expect(screen.getByRole("link", { name: "See all" }).elements()).toHaveLength(0);
  });

  it("shows a shipped row's repo and pull request once, and names a stuck row's missing subject", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    const title = "feat(relay): stuck items carry ordered rules";
    server.today = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: {
        ...TODAY,
        shipped: {
          ...block,
          items: [
            {
              // The task links its issue; the row names and links the item's own pull request.
              task: { title, url: "https://github.com/example-org/example-app/issues/12" },
              pr: {
                number: 38,
                url: "https://github.com/example-org/example-app/pull/38",
                repo: "example-org/example-app",
              },
              ref: {
                tracker: "github",
                host: "github.com",
                scope: "example-org/example-app",
                key: "12",
                url: "https://github.com/example-org/example-app/issues/12",
              },
              summary: title,
              mergedAt: "2026-11-26T09:47:00.000Z",
              live: "no_deploy",
            },
          ],
        },
        stuck: {
          ...block,
          items: [
            { rules: ["checks_queued"], since: "2026-11-11T03:00:00.000Z" },
            {
              rules: ["claim_quiet"],
              since: "2026-11-26T03:00:00.000Z",
              task: { title: " ", url: "https://github.com/example-org/example-app/issues/12" },
            },
            {
              rules: ["dev_red"],
              since: "2026-11-26T08:00:00.000Z",
              subject: {
                repo: "example-org/example-app",
                run: {
                  name: "ci / test",
                  url: "https://github.com/example-org/example-app/actions/runs/9",
                },
              },
            },
            {
              rules: ["watched_job_down"],
              since: "2026-11-26T09:00:00.000Z",
              subject: {
                job: { name: "nightly-backup", url: "https://jobs.example.com/nightly-backup" },
              },
            },
          ],
        },
      },
    };
    const router = createFeedRouter("/today");
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"]));

    await expect.element(page.getByText(title)).toBeVisible();
    const shipped = page.getByText(title).element().closest("li")!;
    // The subtitle is repo · #PR · merged · age; the title is not repeated in it.
    expect(shipped.textContent?.split(title).length).toBe(2);
    expect(shipped.textContent).toContain("example-app \u00b7 #38 \u00b7 merged \u00b7 ");
    expect(shipped.querySelector("a")?.getAttribute("href")).toBe(
      "https://github.com/example-org/example-app/pull/38",
    );

    // A stuck item with no task never renders without a subject.
    const none = page.getByText("No task or pull request named");
    await expect.element(none).toBeVisible();
    expect(
      none.element().closest("li")?.querySelector("[data-reason=checks_queued]"),
    ).not.toBeNull();
    // A task-less item with a subject shows "repo · run name", linked to the run.
    await expect.element(page.getByText("example-org/example-app \u00b7 ci / test")).toBeVisible();
    expect(
      page
        .getByText("example-org/example-app \u00b7 ci / test")
        .element()
        .closest("a")
        ?.getAttribute("href"),
    ).toBe("https://github.com/example-org/example-app/actions/runs/9");
    // A watched job with no repository shows the job name, linked.
    await expect.element(page.getByText("nightly-backup")).toBeVisible();
    expect(page.getByText("nightly-backup").element().closest("a")?.getAttribute("href")).toBe(
      "https://jobs.example.com/nightly-backup",
    );
    // A task with a blank title falls back to its number and repository.
    const blank = page.getByText("#12 in example-app", { exact: true });
    await expect.element(blank).toBeVisible();
    expect(
      blank.element().closest("li")?.querySelector("[data-reason=claim_quiet]"),
    ).not.toBeNull();
  });

  it("folds stuck items older than seven days with the shipped relay configuration", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    pinClock(stack);
    const { server, emit } = setup();
    const today = todayWithGaps(PINNED_NOW);
    const [first, ...older] = today.stuck.items;
    const atCutoff = { ...first!, since: daysAgo(PINNED_NOW, 7) };
    const justOlder = {
      ...atCutoff,
      since: new Date(Date.parse(atCutoff.since) - 1000).toISOString(),
      task: { title: "Repair the export job" },
    };
    const stuckAtBoundary = { ...today.stuck, items: [atCutoff, justOlder, ...older] };
    server.today = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: { ...today, stuck: stuckAtBoundary },
    };
    const router = createFeedRouter("/today");
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs", "health"]));
    const fold = screen.getByRole("button", { name: "4 older items" });
    await expect.element(fold).toHaveAttribute("aria-expanded", "false");
    const stuck = () => screen.getByRole("region", { name: "Stuck" }).element().textContent ?? "";
    expect(stuck()).toContain("Fix upload retries");
    expect(stuck()).not.toContain("Repair the export job");
    await userEvent.click(fold);
    expect(stuck()).toContain("Repair the export job");
    expect(stuck()).toContain("Migrate the sessions table");
    expect(stuck()).toContain("Rename the channels");
    const hide = screen.getByRole("button", { name: "Hide older items" });
    await expect.element(hide).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(hide);
    await expect.element(fold).toHaveAttribute("aria-expanded", "false");
    expect(stuck()).not.toContain("Migrate the sessions table");

    // The cutoff is the relay's setting: without one, every item is listed.
    const { foldAfterSeconds: _cutoff, ...uncut } = stuckAtBoundary;
    server.today = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: { ...today, stuck: uncut },
    };
    await emit(snapshot(["today", "needs", "health"], null, 2));
    await vi.waitFor(() => expect(stuck()).toContain("Repair the export job"));
    expect(stuck()).toContain("Migrate the sessions table");
    expect(screen.getByRole("button", { name: /older item/ }).elements()).toHaveLength(0);
  });

  it("filters Stuck by board only when the company has several, and lets go of a board that goes away", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    pinClock(stack);
    const { server, emit } = setup();
    server.today = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: todayWithGaps(PINNED_NOW),
    };
    const router = createFeedRouter("/today");
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await emit({ ...snapshot(["today", "needs", "health"]), board: TWO_BOARDS });
    const filter = screen.getByRole("combobox", { name: "Board" });
    await expect.element(filter).toBeVisible();
    const options = [...(filter.element() as HTMLSelectElement).options].map((o) => o.text);
    expect(options).toEqual(["All boards", "Product", "Platform"]);
    const stuck = () => screen.getByRole("region", { name: "Stuck" }).element().textContent ?? "";

    // The Platform board holds one old task: the recent item and the subject-only item leave.
    await userEvent.selectOptions(filter, "Platform");
    await expect.element(screen.getByRole("button", { name: "1 older item" })).toBeVisible();
    expect(stuck()).not.toContain("Fix upload retries");
    expect(stuck()).not.toContain("example-org/app");

    // A board with nothing stuck keeps the filter, so the person can go back.
    await emit({
      ...snapshot(["today", "needs", "health"], null, 2),
      board: {
        ...TWO_BOARDS,
        value: {
          boards: [
            boardOf("product", "Product", ["t1", "t2"]),
            boardOf("platform", "Platform", []),
          ],
        },
      },
    });
    await expect.element(screen.getByText("Nothing is stuck on this board.")).toBeVisible();
    await expect.element(filter).toBeVisible();

    // One board left: the filter goes, and Platform's choice is not kept.
    await emit({
      ...snapshot(["today", "needs", "health"], null, 3),
      board: { ...TWO_BOARDS, value: { boards: [boardOf("product", "Product", ["t1", "t2"])] } },
    });
    await vi.waitFor(() => expect(screen.getByRole("combobox").elements()).toHaveLength(0));
    expect(stuck()).toContain("Fix upload retries");
    expect(stuck()).toContain("3 older items");

    const today = todayWithGaps(PINNED_NOW);
    server.today = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: { ...today, stuck: { ...today.stuck, items: [] } },
    };
    await emit({ ...snapshot(["today", "needs", "health"], null, 4), board: TWO_BOARDS });
    const empty = screen.getByText("Nothing is stuck.", { exact: true });
    await expect.element(empty).toBeVisible();
    await expect.element(filter).toBeVisible();
    expect(filter.element().closest('[data-slot="quiet-line"]')?.contains(empty.element())).toBe(
      true,
    );
    await userEvent.selectOptions(filter, "Product");
    await expect.element(filter).toHaveValue("product");
  });

  it("avoids live all-clears on a cached Today and restores them after retry", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    const emptyToday = {
      ...TODAY,
      needsYou: { ...TODAY.needsYou, items: [] },
      stuck: { ...TODAY.stuck, items: [] },
      shipped: { ...TODAY.shipped, state: "ok", notMeasured: [] },
    };
    const healthy = { ...server.today!, value: emptyToday };
    server.today = {
      ...healthy,
      problem: { message: "Cannot reach Example Company.", since: "2026-11-26T10:05:00.000Z" },
    };
    server.needs = { ...server.needs!, value: { items: [], nextCursor: null } };
    const retrySnapshot = vi.spyOn(feedRpc, "retrySnapshot").mockResolvedValue({ refreshed: true });
    stack.defer(() => retrySnapshot.mockRestore());
    await using screen = await render(<RouterProvider router={createFeedRouter("/today")} />, {
      router: false,
    });
    await emit(snapshot(["today", "needs"], 0));
    const retry = screen.getByRole("button", { name: "Retry", exact: true });
    await expect.element(retry).toBeVisible();
    await expect.element(screen.getByText("No requests in the last update.")).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Open inbox" })).toBeVisible();
    const claims = [
      "No company requests right now.",
      "No agent is working right now.",
      "Nothing is stuck.",
      "Nothing shipped yet.",
    ];
    for (const claim of claims) expect(screen.getByText(claim).elements()).toHaveLength(0);
    server.today = healthy;
    await retry.click();
    for (const claim of claims) await expect.element(screen.getByText(claim)).toBeVisible();
  });
  it("keeps showing the last-known data with its age when the relay is away", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const { emit, server } = setup();
    const router = createFeedRouter("/today");
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await emit(snapshot(["today", "needs"]));
    await expect.element(page.getByText("Should invites expire?")).toBeVisible();

    // The server answers with its last good copy and why it could not ask the relay.
    server.today = {
      joined: true,
      value: TODAY,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      problem: { message: "Cannot reach Example Company.", since: "2026-11-26T10:05:00.000Z" },
    };
    await emit(snapshot(["today", "needs"], null, 2));
    const statusText = () => document.querySelector('[role="status"]')?.textContent ?? "";
    await vi.waitFor(() => expect(statusText()).toContain("Cannot reach Example Company."));
    expect(statusText()).toContain("Showing what Example Company said");
    await expect.element(page.getByText("Should invites expire?")).toBeVisible();

    // This machine's own server cannot be reached either: the page still shows what it had.
    server.today = null;
    server.needs = null;
    await emit(snapshot(["today", "needs"], null, 3));
    await vi.waitFor(() =>
      expect(useRelayFeedStore.getState().feeds[relayKey(RELAY)]?.unreachable).toBe(true),
    );
    expect(statusText()).toContain("Showing what Example Company said");
    await expect.element(page.getByText("Should invites expire?")).toBeVisible();
  });
});

it.each([
  ["today", "Today"],
  ["teamOffice", "Team"],
] as const)("hides and restores the workspace sidebar entry for %s", async (feature, label) => {
  using stack = new DisposableStack();
  await prepareScreen(stack);
  const { emit, spies } = setup();
  const before = useFeatureChoices.getState();
  stack.defer(() => useFeatureChoices.setState(before, true));
  const off = { workspaceId: WORKSPACE_ID, feature, enabled: false };
  useFeatureChoices.setState({ [LOCAL]: [off] });
  const router = createFeedRouter();
  await using _screen = await render(<RouterProvider router={router} />, { router: false });
  const row = sidebar().getByRole("button", { name: label, exact: true });
  // The other row uses the capability-loading fallback while this one stays hidden.
  await expect
    .element(
      sidebar().getByRole("button", { name: label === "Today" ? "Team" : "Today", exact: true }),
    )
    .toBeVisible();
  await expect.element(row).not.toBeInTheDocument();
  await emit(snapshot(["today", "team"]));
  await expect.element(row).not.toBeInTheDocument();
  await act(() => useFeatureChoices.setState({ [LOCAL]: [] }));
  await expect.element(row).toBeVisible();
  await act(() => useFeatureChoices.setState({ [LOCAL]: [off] }));
  await expect.element(row).not.toBeInTheDocument();
  if (feature === "today") {
    const reads = spies.today.mock.calls.length;
    await emit({ ...snapshot(["today", "team"]), revision: 99 });
    expect(spies.today).toHaveBeenCalledTimes(reads);
  }
  await act(() => useFeatureChoices.setState({ [LOCAL]: [] }));
  await expect.element(row).toBeVisible();
});

it("shows the threads the sidebar shows as working when the relay has no activity", async () => {
  using stack = new DisposableStack();
  await prepareScreen(stack);
  const { emit, server } = setup();
  server.today = {
    joined: true,
    fetchedAt: "2026-11-26T10:00:00.000Z",
    value: { ...TODAY, working: { ...TODAY.working, items: [] } },
  };
  const shell = (
    environmentId: string,
    id: string,
    title: string,
    run: string | null,
    remoteWorking = false,
    workspaceId: string | null = WORKSPACE_ID,
  ) => ({
    environmentId,
    id,
    projectId: "scratch",
    title,
    connectionPhase: "connected",
    remoteWorking,
    archivedAt: null,
    source: {
      scratchWorkspaceId: workspaceId,
      id,
      title,
      activeRunId: run,
      pendingRuntimeRequest: null,
      archivedAt: null,
      deletedAt: null,
    },
  });
  const delegated = (id: string, title: string, parent: string) => {
    const child = shell("linked", id, title, "run", false, "personal");
    const delegatedFrom = { environmentId: LOCAL, threadId: parent, title: parent };
    return { ...child, source: { ...child.source, delegatedFrom } };
  };
  threadShells.current = [
    // Its own run ended; its task still runs on the linked environment.
    shell(LOCAL, "orchestrator", "Plan the release", null, true),
    shell("linked", "builder", "Build the release", "run"),
    // Delegated to the linked environment's No project, which files them under Personal.
    delegated("tester", "Test the release", "orchestrator"),
    delegated("shopper", "Buy supplies", "private"),
    shell(LOCAL, "idle", "Old notes", null),
    shell(LOCAL, "private", "Personal errand", "run", false, null),
    shell(LOCAL, "main", "Company orchestrator", "run", false, null),
  ];
  vi.mocked(useProjects).mockReturnValue(
    [LOCAL, "linked"].map((environmentId) => ({
      environmentId,
      id: "scratch",
      workspaceRoot: "/scratch",
      isScratch: true,
    })) as never,
  );
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  const designations = useOrchestrators.getState().byRelay;
  stack.defer(() => useOrchestrators.setState({ byRelay: designations }));
  useOrchestrators.setState({
    byRelay: { [relayKey(RELAY)]: { main: ThreadId.make("main"), projects: {} } },
  });
  stack.defer(() => void (threadShells.current = []));
  const router = createFeedRouter("/today");
  // A fresh registry, so the shells above are read rather than an earlier test's cached list.
  await using screen = await render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
    { router: false },
  );
  await emit(snapshot(["today"], 4));
  const rows = screen.getByRole("list", { name: "Working now items" });
  await expect.element(rows.getByText("Plan the release")).toBeVisible();
  await expect.element(rows.getByText("Build the release")).toBeVisible();
  await expect.element(rows.getByText("Company orchestrator")).toBeVisible();
  await expect.element(rows.getByText("Test the release")).toBeVisible();
  // The Personal thread, its delegated task and the idle one add no row.
  expect(rows.element().children).toHaveLength(4);
});

forEachViewport("Today lays out its two columns", async (at) => {
  using stack = new DisposableStack();
  await prepareScreen(stack, null);
  const { emit } = setup();
  const router = createFeedRouter("/today");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await emit(snapshot(["today", "needs", "health"], 4));
  await expect.element(screen.getByText("Queue over capacity")).toBeVisible();
  const main = document.querySelector('[role="main"]')!;
  const content = main.querySelector('[data-layout="page"]')!;
  expectCentred(content, main, "Today");
  expect(content.getBoundingClientRect().width).toBeLessThanOrEqual(1200);
  const grid = content.querySelector('[data-layout="today-columns"]')!;
  const [first, second] = [...grid.children];
  expectNoOverlap({ "the first column": first!, "the second column": second! });
  const [left, right] = [first!.getBoundingClientRect(), second!.getBoundingClientRect()];
  // Two columns side by side on a desktop; stacked, never squeezed, in a narrow window.
  if (at.width >= 1920) expect(right.top).toBe(left.top);
  else expect(right.top).toBeGreaterThanOrEqual(left.bottom);
  for (const section of [...first!.children, ...second!.children]) {
    expectUnclipped(section, `section ${section.textContent?.slice(0, 30)}`, "x");
  }
  expectReadableLines(content, "Today");
  await at.screenshot();
});

forEachViewport("Today shows its data in plain words", async (at) => {
  using stack = new DisposableStack();
  await prepareScreen(stack, null);
  pinClock(stack);
  const { server, emit } = setup();
  server.today = {
    joined: true,
    fetchedAt: "2026-11-26T10:00:00.000Z",
    value: todayWithGaps(PINNED_NOW),
  };
  const router = createFeedRouter("/today");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await emit({ ...snapshot(["today", "needs", "health"], 4), board: TWO_BOARDS });
  await expect.element(screen.getByText("Queue is long")).toBeVisible();
  const rows = [...screen.getByRole("list", { name: "Working now items" }).element().children];
  expect(rows.map((row) => row.querySelector("span.truncate")?.textContent)).toEqual([
    "Ship resumable uploads",
    "Resumable uploads review",
    "Agent session on Bo desktop",
  ]);
  for (const row of rows) expectUnclipped(row, `row ${row.textContent?.slice(0, 30)}`, "x");
  const main = document.querySelector('[role="main"]')!;
  expect(main.textContent).not.toMatch(
    /master|github_checks|host_snapshot|alerts_hook|github_billing|· relay/,
  );
  await expect.element(screen.getByRole("button", { name: "3 older items" })).toBeVisible();
  screen.getByRole("region", { name: "Stuck" }).element().scrollIntoView({ block: "nearest" });
  for (const section of main.querySelectorAll("section")) {
    expectUnclipped(section, `section ${section.getAttribute("aria-label")}`, "x");
  }
  expectReadableLines(main.querySelector('[data-layout="page"]')!, "Today");
  await at.screenshot();
});

forEachViewport("Today's Stuck opens its older items and narrows to a board", async (at) => {
  using stack = new DisposableStack();
  await prepareScreen(stack, null);
  pinClock(stack);
  const { server, emit } = setup();
  const today = todayWithGaps(PINNED_NOW);
  server.today = {
    joined: true,
    fetchedAt: "2026-11-26T10:00:00.000Z",
    // Nobody is working: the block collapses to one quiet line.
    value: { ...today, working: { ...today.working, items: [] } },
  };
  const router = createFeedRouter("/today");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await emit({ ...snapshot(["today", "needs", "health"], 4), board: TWO_BOARDS });
  await expect.element(screen.getByText("No agent is working right now.")).toBeVisible();
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Board" }), "Product");
  await userEvent.click(screen.getByRole("button", { name: "1 older item" }));
  const stuck = screen.getByRole("region", { name: "Stuck" });
  await expect.element(stuck.getByText("Migrate the sessions table")).toBeVisible();
  await expect.element(stuck.getByRole("button", { name: "Hide older items" })).toBeVisible();
  expectUnclipped(stuck.element(), "section Stuck", "x");
  expectClickable(screen.getByRole("combobox", { name: "Board" }).element(), "the board filter");
  await at.screenshot();
});

forEachViewport("Needs you shows chat items with neutral titles", async (at) => {
  using stack = new DisposableStack();
  await prepareScreen(stack, null);
  const { server, emit } = setup();
  server.needs = {
    joined: true,
    fetchedAt: "2026-11-26T10:00:00.000Z",
    value: { items: CHAT_NEEDS, nextCursor: null },
  };
  const router = createFeedRouter("/needs");
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  await emit({ ...snapshot(["today", "needs"]), chatFlags: ["asks"] });
  // The title says who asks; the question itself comes from the ask.
  await expect.element(screen.getByText("Question from ada-example/release-builder")).toBeVisible();
  await expect
    .element(screen.getByText("Should I ship the release now", { exact: false }))
    .toBeVisible();
  const rows = [...screen.getByRole("list", { name: "Needs you items" }).element().children];
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expectUnclipped(row, `row ${row.textContent?.slice(0, 30)}`, "x");
    await expect
      .element(page.elementLocator(row).getByRole("button", { name: "Open conversation" }))
      .toBeVisible();
  }
  const content = document.querySelector('[role="main"] [data-layout="page"]')!;
  expectCentred(content, document.querySelector('[role="main"]')!, "Needs you");
  await at.screenshot();
});

for (const [screenName, path] of [
  ["Today", "/today"],
  ["Needs you", "/needs"],
] as const) {
  forEachViewport(`${screenName} shows a review's question and a hand-off's goal`, async (at) => {
    using stack = new DisposableStack();
    await prepareScreen(stack, null);
    const { server, emit } = setup();
    server.needs = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: { items: WORK_NEEDS, nextCursor: null },
    };
    server.today = {
      joined: true,
      fetchedAt: "2026-11-26T10:00:00.000Z",
      value: { ...TODAY, needsYou: { ...TODAY.needsYou, items: WORK_NEEDS } },
    };
    const router = createFeedRouter(path);
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    // No ask or hand-off cards on this relay, so each row shows the detail from its own fields.
    await emit({ ...snapshot(["today", "needs"]), chatFlags: [] });
    for (const entry of WORK_NEEDS) {
      await expect.element(screen.getByText(entry.title)).toBeVisible();
      await expect
        .element(screen.getByText(entry.ask?.question ?? entry.goal!, { exact: true }))
        .toBeVisible();
    }
    await expect.element(screen.getByText("Review request ·", { exact: false })).toBeVisible();
    const rows = [...screen.getByRole("list", { name: "Needs you items" }).element().children];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expectUnclipped(row, `row ${row.textContent?.slice(0, 30)}`, "x");
      // A review that waits for its owner has no answer form here.
      expect(row.querySelector("form")).toBeNull();
    }
    await at.screenshot();
  });
}
