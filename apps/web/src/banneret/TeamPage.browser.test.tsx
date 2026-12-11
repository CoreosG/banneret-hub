import { selectOrchestrator } from "./orchestratorStore";
import company from "./offices/fixtures/company.csv?raw";
import { chatRpc } from "./chat/client";
import { restoredSearch } from "./filterMemory";
import appCss from "../index.css?inline";
import { minuteTick } from "@t3tools/client-runtime/clock";
import {
  CHAT_SECRET_NOTICE,
  EnvironmentId,
  PoolResources,
  PoolFounderView,
  type BanneretBoardCard,
  type BanneretEnrolmentView,
  type BanneretFeedBoardRead,
  type BanneretFeedState,
  type BanneretTeam,
  type BanneretTeamRead,
  type BanneretWorkspace,
  type TeamPersonAction,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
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

import { act, fakeTimers, render } from "../../test/render";
import { SidebarProvider } from "../components/ui/sidebar";
import * as Schema from "effect/Schema";
import rawFounder from "../../../../docs/banneret/relay-v1/examples/pool-founder-view.json";
import { PoolFounderPage } from "./PoolFounderPage";
import { PoolPage } from "./PoolPage";
import { useSandboxControlDefault, useSandboxControlPerson } from "./SandboxControlSettings";
import rawPool from "../../../../docs/banneret/relay-v1/examples/pool.json";
import ownExample from "../../../../docs/banneret/relay-v1/examples/pool-resources-local.json";
import { useEnvironmentScope } from "../state/session";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { CompanySearchHost } from "./CompanySearch";
import { enrolmentRpc, storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { EnterpriseSidebarRows } from "./EnterpriseSidebarRows";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { TaskDialogHost } from "./TaskDialog";
import { openTaskDialog } from "./taskStore";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { TeamPage } from "./TeamPage";
// The page loads the office lazily; importing it here keeps its first transform out of a wait.
import "./offices/office/TeamOffice";
import { useWorkspacesStore } from "./workspacesStore";
import { useRightPanelStore } from "../rightPanelStore";
import {
  expectCentred,
  expectClickable,
  expectNoOverlap,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
  numbered,
} from "./test/viewports";
import { keepBrowserStorage } from "./test/browserStorage";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../state/session", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("./SandboxControlSettings", { spy: true });

/** What the machine answers for the person panel's own command. Every other command is real. */
const personMachine = vi.hoisted(() => ({
  controls: {} as Record<string, object>,
  woken: [] as Array<{ personId: string; key: string }>,
  refusal: null as string | null,
}));
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => {
  const real = await original();
  return {
    ...real,
    createEnvironmentRpcCommand: ((runtime: never, options: { readonly label: string }) =>
      options.label === "environment-data:company-team-person"
        ? { teamPerson: true }
        : real.createEnvironmentRpcCommand(runtime, options as never)) as never,
    runAtomCommand: (async (...args: Parameters<typeof real.runAtomCommand>) => {
      if (!(args[1] as { teamPerson?: boolean }).teamPerson) return real.runAtomCommand(...args);
      const { action } = (args[2] as { readonly input: { readonly action: TeamPersonAction } })
        .input;
      if (action.kind === "read")
        return AsyncResult.success({
          kind: "controls",
          canWake: false,
          ...personMachine.controls[action.personId],
        });
      personMachine.woken.push({ personId: action.personId, key: action.key });
      return AsyncResult.success(
        personMachine.refusal
          ? { kind: "refused", message: personMachine.refusal }
          : { kind: "sent" },
      );
    }) as never,
  };
});

const LOCAL = EnvironmentId.make("local");
const WORKSPACE_ID = "ent-0123456789abcdef";
// The page's own minute clock, so ages read the same in the fixture and on the page.
const minuteStart = () => Date.parse(`${minuteTick.getSnapshot()}:00.000Z`);
const ago = (minutes: number) => new Date(minuteStart() - minutes * 60_000).toISOString();

const enterprise: BanneretWorkspace = {
  id: WORKSPACE_ID,
  name: "Example Company",
  kind: "enterprise",
  projectKeys: [],
  updatedAt: "2026-11-26T10:00:00.000Z",
  relay: { origin: "https://relay.example.com", displayName: "Example Company" },
};

const configured: BanneretEnrolmentView = {
  state: "configured",
  workspaceId: WORKSPACE_ID,
  relayOrigin: "https://relay.example.com",
  displayName: "Example Company",
  machineId: "m_ada_server",
  label: "Ada server",
  me: {
    login: "ada-example",
    id: "p_me",
    permissions: ["relay.admin", "hub.team", "hub.pool", "hub.health", "dm.start:anyone"],
    role: { id: "founder", name: "Founder" },
    admission: "member" as const,
  },
};

const card = (id: string, key: string, title: string, holder?: string): BanneretBoardCard => ({
  task: {
    id,
    title,
    ref: {
      tracker: "github",
      host: "github.com",
      scope: "example-org/example-app",
      key,
      url: `https://github.com/example-org/example-app/issues/${key}`,
    },
    openedAt: "2026-11-20T09:00:00.000Z",
    closedAt: null,
  },
  kind: "issue",
  column: holder === undefined ? "free" : "taken",
  status: "planned",
  statusWhy: "Open, none of the above.",
  ...(holder === undefined
    ? {}
    : {
        lease: {
          holder: { login: holder },
          state: "active",
          since: ago(120),
          lastSignalAt: ago(4),
          staleAt: ago(-356),
          expiresAt: ago(-1436),
        },
      }),
  assignees: holder === undefined ? [] : [{ login: holder }],
  prs: [],
  restsOn: [],
});

const BOARD = (extraCards: ReadonlyArray<BanneretBoardCard> = []): BanneretFeedBoardRead => ({
  value: {
    boards: [
      {
        id: "platform",
        title: "Platform",
        mode: "dev",
        source: { kind: "filter" },
        counts: { free: 1, taken: 3 },
        board: {
          state: "ok",
          notMeasured: [],
          columns: [],
          cards: [
            card("t_invites", "42", "Guild invites", "ada-example"),
            card("t_profile", "47", "Profile blocks", "bo-example"),
            card("t_limits", "51", "Rate limits for invites", "ada-example"),
            card("t_docs", "53", "Write the hub docs"),
            ...extraCards,
          ],
        },
      },
    ],
  },
  fetchedAt: ago(0),
  atWork: [],
  leases: true,
  checked: false,
});

/** Banneret's shape: two people, several machines each, a lead with helpers. */
const TEAM = (): BanneretTeam => ({
  people: [
    {
      id: "p_ada",
      login: "ada-example",
      role: { id: "founder", name: "Founder" },
      admission: "member" as const,
      machines: [
        { id: "m_ada_server", label: "Ada server", kind: "server", connected: true },
        { id: "m_ada_laptop", label: "Ada laptop", kind: "laptop", connected: true },
        { id: "m_ada_pc", label: "Ada PC", kind: "desktop", connected: false },
      ],
      sessions: [
        {
          id: "s_lead",
          machineId: "m_ada_server",
          provider: "claude",
          state: "working",
          taskId: "t_invites",
          since: ago(25),
        },
        {
          id: "s_helper_1",
          parentId: "s_lead",
          machineId: "m_ada_server",
          provider: "claude",
          state: "waiting",
          waiting: "permission",
          taskId: "t_invites",
          since: ago(3),
        },
        {
          id: "s_helper_2",
          parentId: "s_lead",
          machineId: "m_ada_server",
          provider: "codex",
          state: "working",
          taskId: "t_invites",
          since: ago(12),
        },
        {
          id: "s_limits",
          machineId: "m_ada_laptop",
          provider: "codex",
          state: "working",
          taskId: "t_limits",
          since: ago(40),
        },
        {
          id: "s_idle",
          machineId: "m_ada_laptop",
          provider: "claude",
          state: "idle",
          since: ago(90),
        },
      ],
    },
    {
      id: "p_bo",
      login: "bo-example",
      role: { id: "staff", name: "Staff" },
      admission: "member" as const,
      machines: [
        { id: "m_bo_laptop", label: "Bo laptop", kind: "laptop", connected: true },
        { id: "m_bo_server", label: "Bo server", kind: "server", connected: false },
      ],
      sessions: [
        {
          id: "s_bo_ask",
          machineId: "m_bo_laptop",
          provider: "claude",
          state: "waiting",
          waiting: "question",
          taskId: "t_profile",
          since: ago(6),
        },
        {
          id: "s_bo_gone",
          machineId: "m_bo_server",
          provider: "codex",
          state: "not_heard_from",
          taskId: "t_elsewhere",
          since: ago(14),
        },
      ],
    },
    {
      id: "p_cy",
      login: "cy-example",
      role: { id: "staff", name: "Staff" },
      admission: "member" as const,
      machines: [],
      sessions: [],
    },
  ],
});

const counts = { working: 1, waiting: 0, notHeardFrom: 0, stopped: 0, idle: 0 };
const office = {
  preset: "company" as const,
  revision: "one",
  files: { "team.room.platform": "platform-file" },
  flags: ["status", "presence", "sharing", "meeting_links"],
  summary: {
    rooms: [
      { board: "platform", active: 2, desks: 2, counts },
      { board: "other", active: 0, desks: 0, counts: { ...counts, working: 0 } },
    ],
    agents: [],
    agentsNextCursor: null,
    people: { total: 3 },
    office: {},
    hallway: { counts },
  },
};
const teamRead = (
  value: BanneretTeam | null,
  extra: Partial<BanneretTeamRead> = {},
): BanneretTeamRead => ({
  value: value ? { ...value, office: value.office ?? office } : null,
  fetchedAt: ago(0),
  ...extra,
});

const state = (sections: string[], team: BanneretTeamRead | null): BanneretFeedState => ({
  joined: true,
  live: true,
  since: ago(1),
  sectionsKnown: true,
  sections,
  needsCount: null,
  revision: 1,
  board: sections.includes("board") ? BOARD() : null,
  map: null,
  feed: null,
  graveyard: null,
  team,
});

vi.mock("./orchestratorStore", { spy: true });

function setup() {
  vi.mocked(selectOrchestrator).mockResolvedValue(null);
  useRightPanelStore.setState({ byThreadKey: {} });
  localStorage.removeItem("banneret.team.view." + WORKSPACE_ID);
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [enterprise],
    activeId: WORKSPACE_ID,
    dialog: null,
  });
  useEnrolmentStore.setState({ views: {} });
  useRelayFeedStore.setState({ feeds: {} });
  openTaskDialog(null);
  storeEnrolmentView(LOCAL, configured);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(LOCAL);
  vi.spyOn(feedRpc, "room").mockResolvedValue({ sessions: [], nextCursor: null });
  const listeners = new Set<(event: BanneretFeedState) => void>();
  const nothing = { joined: true, value: null, fetchedAt: null };
  vi.spyOn(feedRpc, "today").mockResolvedValue(nothing);
  vi.spyOn(feedRpc, "needs").mockResolvedValue(nothing);
  const subscribe = vi.spyOn(feedRpc, "subscribe").mockImplementation((_id, listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const emit = (event: BanneretFeedState) =>
    act(() => {
      for (const listener of listeners) listener(event);
    });
  return { emit, subscribe };
}

function Shell() {
  return (
    <SidebarProvider>
      <nav aria-label="Sidebar">
        <WorkspaceSwitcher homeLabel="Home" onBackdrop={false}>
          Workspace
        </WorkspaceSwitcher>
        <EnterpriseSidebarRows />
      </nav>
      <Outlet />
      <TaskDialogHost />
      <CompanySearchHost />
    </SidebarProvider>
  );
}

/** `size: null` keeps the window as it is, for a layout test at its matrix size. */
async function openTeam(
  stack: DisposableStack,
  path = "/team",
  size: { readonly width: number; readonly height: number } | null = { width: 1280, height: 800 },
) {
  if (size) await page.viewport(size.width, size.height);
  // The page saves its view and filters.
  stack.use(keepBrowserStorage());
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const harness = setup();
  const root = createRootRoute({ component: Shell });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home</p> }),
      createRoute({
        getParentRoute: () => root,
        path: "/offer-machine",
        component: PoolFounderPage,
      }),
      createRoute({ getParentRoute: () => root, path: "/pool", component: PoolPage }),
      createRoute({ getParentRoute: () => root, path: "/team", component: TeamPage }),
      createRoute({
        getParentRoute: () => root,
        path: "/channels/$channelId",
        component: () => <p>Chat</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    disableGlobalCatchBoundary: true,
  });
  const screen = await render(<RouterProvider router={router} />, { router: false });
  await vi.waitFor(() => expect(harness.subscribe).toHaveBeenCalled());
  return { ...harness, router, screen };
}

const decodePoolResources = Schema.decodeUnknownSync(PoolResources);
const poolExample = decodePoolResources(rawPool);
const founderExample = Schema.decodeUnknownSync(PoolFounderView)(rawFounder);
const ALL = ["today", "board", "team"];
const sidebar = () => page.getByRole("navigation", { name: "Sidebar" });
const personRow = (login: string) =>
  document.querySelector<HTMLElement>(`[data-person="${login}"]`);
const extra = (id: string): BanneretTeam["people"][number] => ({
  id: "p_" + id,
  login: id + "-example",
  role: { id: "staff", name: "Staff" },
  admission: "member" as const,
  machines: [],
  sessions: [],
});
const FIRST = [
  "Ada",
  "Bo",
  "Cleo",
  "Dara",
  "Emil",
  "Fay",
  "Gus",
  "Hana",
  "Ivo",
  "June",
  "Kai",
  "Lena",
];
const LAST = ["Brandt", "Okafor", "Silva", "Tanaka", "Moreau", "Novak", "Haddad", "Lindqvist"];
/** Distinct names, so a capture shows whether a label tells one person from the next. */
const crowdName = (i: number) =>
  `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`;
/** `n` people in the Platform room, person i running i % 7 agents (five, six and none among them). */
function crowd(n: number) {
  const people = Array.from({ length: n }, (_, i) => ({
    ...extra("w" + String(i).padStart(2, "0")),
    displayName: crowdName(i),
    presence: "available",
  }));
  const sessions = people.flatMap((p, i) =>
    Array.from({ length: i % 7 }, (_, k) => ({
      id: p.id + "/" + k,
      personId: p.id,
      provider: "codex",
      state: k === 5 ? "idle" : "working",
      since: ago(2),
    })),
  );
  const agents = people.map((p) => ({
    personId: p.id,
    counts: {
      ...counts,
      working: sessions.filter((s) => s.personId === p.id && s.state === "working").length,
    },
    rooms: sessions.some((s) => s.personId === p.id) ? [{ board: "platform", waiting: 0 }] : [],
  }));
  return { people, sessions, agents };
}
const deskLabels = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLElement>('[data-office-target*="/desk/"]'));
/** A person's keyboard target on the map: their desk label, or their sprite below the label zoom. */
const personTargets = (root: ParentNode) =>
  Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-office-target*="/desk/"], [data-office-target*="/person/"]',
    ),
  );
const chipsOf = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLElement>("[data-office-room]"));
const spritesOf = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLElement>("[data-office-sprite]"));

describe("Team page", () => {
  it("opens founder approvals on an older relay and prepares the manual seat command", async () => {
    using stack = new DisposableStack();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    const view = founderExample;
    const rpc = vi.spyOn(enrolmentRpc, "poolFounder").mockResolvedValue({ ok: true, value: view });
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({ ok: true, value: poolExample });
    const { emit, screen } = await openTeam(stack, "/pool");
    await using _screen = screen;
    await act(() =>
      storeEnrolmentView(LOCAL, {
        ...configured,
        me: {
          ...configured.me!,
          permissions: [...configured.me!.permissions, "pool.manage"],
        },
      }),
    );
    await emit(state(["pool"], null));
    await expect.element(page.getByText("Your workspace: Active")).toBeVisible();
    if (import.meta.env.VITE_POOL_SCREENSHOTS)
      await page.screenshot({ path: import.meta.env.VITE_POOL_SCREENSHOTS + "/pool.png" });
    await sidebar().getByRole("button", { name: "Offer a machine" }).click();
    await expect.element(page.getByLabelText("Workspace seats")).toHaveValue(4);
    if (import.meta.env.VITE_POOL_SCREENSHOTS)
      await page.screenshot({ path: import.meta.env.VITE_POOL_SCREENSHOTS + "/founder.png" });
    const showNames = page.getByRole("checkbox", { name: "Show holder and queue names" });
    await expect.element(showNames).toBeChecked();
    await userEvent.click(showNames);
    await page.getByLabelText("Sandbox gpu slots").fill("1");
    await userEvent.click(page.getByRole("button", { name: "Save limits" }));
    expect(rpc).toHaveBeenLastCalledWith(
      { environmentId: LOCAL, relayOrigin: configured.relayOrigin },
      expect.objectContaining({
        action: "limits",
        requested: expect.objectContaining({
          limits: expect.objectContaining({
            showNames: "off",
            sandbox_slots: { gpu: 1, large: 1 },
          }),
        }),
      }),
    );
    rpc.mockResolvedValue({
      ok: true,
      value: { ...view, requests: view.requests.map((w) => ({ ...w, state: "approved" })) },
    });
    await userEvent.click(page.getByRole("button", { name: "Approve workspace" }));
    expect(rpc).toHaveBeenLastCalledWith(
      { environmentId: LOCAL, relayOrigin: configured.relayOrigin },
      { action: "approve", requestId: "req_1" },
    );
    await page.getByLabelText("Login", { exact: true }).fill("alice");
    await page.getByLabelText("UID", { exact: true }).fill("24001");
    await page.getByLabelText("Seat port").fill("24101");
    await userEvent.click(page.getByRole("button", { name: "Show admin command" }));
    await expect
      .element(
        page.getByText("/opt/banneret-pool/banneret pool seat p_alice alice 24001 24101 --apply"),
      )
      .toBeVisible();
    await act(() =>
      storeEnrolmentView(LOCAL, {
        ...configured,
        me: {
          login: "member",
          id: "p_me",
          permissions: [],
          role: { id: "staff", name: "Staff" },
          admission: "member" as const,
        },
      }),
    );
    await expect
      .element(page.getByRole("button", { name: "Offer a machine" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByLabelText("Workspace seats")).not.toBeInTheDocument();
  });
  it("opens pool controls for a manager without Pool browsing", async () => {
    using stack = new DisposableStack();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.spyOn(enrolmentRpc, "poolFounder").mockResolvedValue({ ok: true, value: founderExample });
    const { emit, screen } = await openTeam(stack, "/");
    await using _screen = screen;
    const setPermissions = (permissions: string[]) =>
      act(() =>
        storeEnrolmentView(LOCAL, {
          ...configured,
          me: {
            ...configured.me!,
            role: { id: "delegate", name: "Delegate" },
            permissions,
            namedPermissions: ["pool.manage"],
          },
        }),
      );
    await setPermissions(["relay.admin", "hub.pool"]);
    await emit(state(["pool"], null));
    const offer = sidebar().getByRole("button", { name: "Offer a machine" });
    await expect.element(offer).not.toBeInTheDocument();

    await setPermissions(["pool.manage"]);
    await expect.element(offer).not.toBeInTheDocument();
    await emit(state(["pool_manage"], null));
    await expect
      .element(sidebar().getByRole("button", { name: "Pool", exact: true }))
      .not.toBeInTheDocument();
    await offer.click();
    await expect.element(page.getByLabelText("Workspace seats")).toHaveValue(4);

    await setPermissions([]);
    await expect.element(offer).not.toBeInTheDocument();
    await expect.element(page.getByLabelText("Workspace seats")).not.toBeInTheDocument();
  });

  it("shows the pool and pairing guidance only when advertised", async () => {
    using stack = new DisposableStack();
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({ ok: true, value: poolExample });
    const { emit, screen } = await openTeam(stack, "/pool");
    await using _screen = screen;
    await emit(state(["team"], null));
    await expect
      .element(sidebar().getByRole("button", { name: "Pool", exact: true }))
      .not.toBeInTheDocument();
    await emit(state(["pool"], null));
    await expect.element(page.getByText("Your workspace: Active")).toBeVisible();
    await expect.element(page.getByText("banneret pair", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Storage quota", { exact: true })).toBeVisible();
  });

  it("shows the person's seat warnings on the Pool card until a direct reading arrives", async () => {
    using stack = new DisposableStack();
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([]);
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({
      ok: true,
      value: {
        ...poolExample,
        me: {
          workspaces: poolExample.me.workspaces.map((seat) => ({
            ...seat,
            resources: {
              disk: null,
              inodes: null,
              ...seat.resources,
              warnings: { memory: true, cpu: false, pids: false, pressure: true, oomKill: true },
            },
          })),
        },
      },
    });
    const direct = vi.spyOn(enrolmentRpc, "resources").mockResolvedValue({
      ok: true,
      value: {
        own: ownExample,
        host: rawPool.hosts[0]!.contention,
        cpuCores: 1.25,
        coreLimit: 4,
        recentOomKill: false,
      },
    });
    const { emit, screen } = await openTeam(stack, "/pool");
    await using _screen = screen;
    await emit(state(["pool"], null));
    const warnings = page.getByText("Memory near limit · Out-of-memory kill · Under pressure");
    await expect.element(warnings).toBeVisible();
    expect(direct).not.toHaveBeenCalled();
    const machines = useEnrolmentStore.getState().machines;
    stack.defer(() => useEnrolmentStore.setState({ machines }));
    await act(() => {
      vi.mocked(useConnectedEnvironmentIds).mockReturnValue([LOCAL]);
      useEnrolmentStore.setState({
        machines: {
          ...machines,
          [LOCAL]: {
            environmentId: LOCAL,
            hostname: "Ada server",
            hubVersion: "0.1.0",
            poolHostId: "dev",
          },
        },
      });
    });
    await expect.element(page.getByText("1.25 / 4.00")).toBeVisible();
    await expect.element(warnings).not.toBeInTheDocument();
    await expect.element(page.getByText(/Your pressure ·/)).toBeVisible();
  });

  it("launches, follows and cancels the owner's booking", async () => {
    using stack = new DisposableStack();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({ ok: true, value: poolExample });
    const waiting = {
      id: "sb1",
      taskId: null,
      state: "waiting" as const,
      place: 2,
      waitSeconds: 60,
      endsAt: null,
      machineId: null,
      reason: null,
    };
    let cancelled = false;
    const sandbox = vi
      .spyOn(enrolmentRpc, "sandbox")
      .mockImplementation(async (_target, action) => {
        if (action.kind === "cancel") cancelled = true;
        return {
          ok: true,
          value: cancelled
            ? { ...waiting, state: "ended", place: null, reason: "cancelled" }
            : waiting,
        };
      });
    const { emit, screen } = await openTeam(stack, "/pool");
    await using _screen = screen;
    await emit(state(["pool"], null));
    await expect
      .element(page.getByRole("combobox", { name: "Sandbox size" }))
      .toHaveTextContent("Size: gpu");
    await userEvent.click(page.getByRole("button", { name: "Book sandbox" }));
    expect(sandbox).toHaveBeenCalledWith(
      { environmentId: LOCAL, relayOrigin: configured.relayOrigin },
      {
        kind: "launch",
        size: "gpu",
        hostId: "dev",
        image: poolExample.sandboxes!.images[0]!.digest,
      },
    );
    await expect.element(page.getByText(/Place in line: 2/)).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel sandbox" }));
    await expect.element(page.getByText("Sandbox sb1: ended")).toBeVisible();
  });

  it("shows the proposed extension separately from the confirmed end time", async () => {
    using stack = new DisposableStack();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({
      ok: true,
      value: {
        ...poolExample,
        sandboxes: { ...poolExample.sandboxes!, extension: "always", extend: "30m" },
        bookings: [{ id: "sb1", hostId: "dev" }],
      },
    });
    const endsAt = "2030-01-01T22:00:00Z";
    const proposedEndsAt = "2030-01-01T22:30:00Z";
    let extending = false;
    vi.spyOn(enrolmentRpc, "sandbox").mockImplementation(async (_target, action) => {
      if (action.kind === "extend") extending = true;
      return {
        ok: true,
        value: {
          id: "sb1",
          taskId: null,
          state: "running",
          place: null,
          waitSeconds: null,
          machineId: "sandbox-machine",
          missingSignIns: ["claudeAgent", "codex"],
          endsAt,
          reason: null,
          ...(extending && { proposedEndsAt }),
        },
      };
    });
    const { emit, screen } = await openTeam(stack, "/pool");
    await using _screen = screen;
    await emit(state(["pool"], null));
    const confirmed = page.getByText("End time: " + new Date(endsAt).toLocaleString());
    await expect.element(confirmed).toBeVisible();
    await expect.element(page.getByText("Missing sign-ins: Claude, Codex.")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Extend sandbox" }));
    await expect
      .element(page.getByText("Pending extension: " + new Date(proposedEndsAt).toLocaleString()))
      .toBeVisible();
    await expect.element(confirmed).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Extend sandbox" })).toBeDisabled();
  });

  it("shows host queue counts while names are off", async () => {
    using stack = new DisposableStack();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    const pool = decodePoolResources({
      ...rawPool,
      hosts: rawPool.hosts.map((host) => ({
        ...host,
        showNames: "off",
        heldCount: 2,
        waitingCount: 3,
      })),
    });
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({ ok: true, value: pool });
    const { emit, screen } = await openTeam(stack, "/pool");
    await using _screen = screen;
    await emit(state(["pool"], null));
    await expect.element(page.getByText("2 sandbox slots held · 3 waiting")).toBeVisible();
  });

  it("requests a seat on the selected company host and shows the receipt", async () => {
    using stack = new DisposableStack();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    const workspaceHost = poolExample.hosts[0]!;
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({
      ok: true,
      value: {
        ...poolExample,
        hosts: [workspaceHost, { ...workspaceHost, hostId: "sandbox-only", workspaces: "off" }],
        me: { workspaces: [] },
      },
    });
    const request = vi
      .spyOn(enrolmentRpc, "requestWorkspace")
      .mockResolvedValue({ ok: true, value: { hostId: "dev", state: "asked" } });
    const { emit, screen } = await openTeam(stack, "/pool");
    await using _screen = screen;
    await emit(state(["pool"], null));
    await userEvent.click(
      page.getByRole("button", { name: "Request a workspace on a shared machine" }),
    );
    expect(request).toHaveBeenCalledWith(
      { environmentId: LOCAL, relayOrigin: configured.relayOrigin },
      "dev",
    );
    await expect.element(page.getByText("Your workspace: Requested")).toBeVisible();
  });

  it("keeps quota bars on the owner's panel and shares only host pressure with a colleague", async () => {
    using stack = new DisposableStack();
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([LOCAL]);
    const { emit, screen } = await openTeam(stack, "/team?view=list");
    await using _screen = screen;
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({
      ok: true,
      value: {
        ...poolExample,
        me: {
          workspaces: poolExample.me.workspaces.map((w) => ({
            ...w,
            resources: {
              inodes: null,
              ...w.resources,
              disk: { used: 51 * 2 ** 30, limit: 60 * 2 ** 30, warn: true },
              warnings: { memory: true, cpu: false, pids: false, pressure: false, oomKill: true },
            },
          })),
        },
      },
    });
    const read = vi.spyOn(enrolmentRpc, "resources").mockResolvedValue({
      ok: true,
      value: {
        own: {
          ...ownExample,
          memory: {
            used: 14 * 2 ** 30,
            limit: 16 * 2 ** 30,
            floor: 2 ** 30,
            oomKills: 0,
            warn: true,
          },
        },
        host: rawPool.hosts[0]!.contention,
        recentOomKill: false,
        cpuCores: 1.25,
        coreLimit: 4,
      },
    });
    const team = TEAM();
    const people = team.people.map((p) => ({
      ...p,
      presence: "available",
      machines: p.machines.slice(0, 1).map((m) => ({ ...m, poolHostId: "dev" })),
    }));
    await emit(state([...ALL, "pool"], teamRead({ people })));
    await userEvent.click(personRow("ada-example")!.querySelector("button")!);
    const panel = page.getByTestId("person-panel");
    await userEvent.click(panel.getByText("Ada server", { exact: true }));
    await vi.waitFor(() => expect(panel.element().textContent).toContain("14.0 GiB"));
    expect(panel.element().textContent).not.toContain("Out-of-memory kill");
    await userEvent.click(personRow("bo-example")!.querySelector("button")!);
    await userEvent.click(panel.getByText("Bo laptop", { exact: true }));
    await vi.waitFor(() => expect(panel.element().textContent).toContain("Host available"));
    expect(panel.element().textContent).not.toContain("Storage quota");
    expect(panel.element().textContent).not.toContain("CPU cores");
    expect(panel.element().textContent).not.toContain("Out-of-memory kill");
    expect(read.mock.calls.every(([id]) => id === LOCAL)).toBe(true);
  });
  it("reads each room's file, draws twelve desks of 500 and windows the list", async () => {
    using stack = new DisposableStack();
    const { emit, screen, router } = await openTeam(stack);
    await using _screen = screen;
    // Directory IDs and logins from the fake relay's 500-owner conformance case.
    const people = company
      .trim()
      .split("\n")
      .map((line, i) => ({
        id: line.split(",")[0]!,
        login: line.split(",")[1]!,
        role: { id: "staff", name: "Staff" },
        admission: "member" as const,
        presence: i === 0 ? "away" : "off",
        machines: [],
        sessions: [],
      }));
    vi.mocked(feedRpc.room).mockImplementation(async (_target, room, cursor) => ({
      sessions: (room !== "platform"
        ? []
        : cursor
          ? people.slice(Number(cursor), Number(cursor) + 100)
          : people.slice(0, 300)
      ).map((p) => ({
        id: "s" + p.id,
        personId: p.id,
        state: "working",
        since: ago(2),
        provider: "codex",
      })),
      nextCursor: room !== "platform" || cursor === "400" ? null : cursor ? "400" : "300",
    }));
    const agents = people
      .map((p) => ({ personId: p.id, counts, rooms: [{ board: "platform", waiting: 0 }] }))
      .sort((a, b) => a.personId.localeCompare(b.personId));
    const largeOffice = {
      ...office,
      summary: {
        ...office.summary,
        people: { total: 500 },
        rooms: [
          { board: "platform", desks: 500, active: 500, counts: { ...counts, working: 500 } },
        ],
        agents: agents.slice(0, 400),
        agentsNextCursor: "opaque",
      },
    };
    const next = vi
      .spyOn(feedRpc, "agents")
      .mockResolvedValue({ agents: agents.slice(400), nextCursor: null });
    await emit(state(ALL, teamRead({ people, office: largeOffice })));
    const map = page.getByRole("group", { name: /Office map/ });
    await vi.waitFor(() => expect(deskLabels(map.element())).toHaveLength(12));
    await expect.element(page.getByRole("button", { name: "488 more" })).toBeVisible();
    // Platform's three pages, then the Hallway, which the relay counts an agent in.
    expect(vi.mocked(feedRpc.room).mock.calls.map((c) => c[1])).toEqual([
      "platform",
      "platform",
      "platform",
      null,
    ]);
    await page.getByRole("button", { name: "List", exact: true }).click();
    const list = page.getByRole("list", { name: "Team members" });
    await vi.waitFor(() => expect(list.getByRole("listitem").elements()).toHaveLength(25));
    list.element().scrollTop = 4800;
    await vi.waitFor(() => expect(list.getByText(people[100]!.login).elements()).toHaveLength(1));
    expect(list.getByRole("listitem").elements()).toHaveLength(25);
    await userEvent.selectOptions(page.getByLabelText("Presence"), "away");
    await vi.waitFor(() => expect(list.getByRole("listitem").elements()).toHaveLength(1));
    expect(router.state.location.search).toMatchObject({ presence: "away" });
    expect(next).toHaveBeenCalled();
  });

  it("pages agent counts only when List needs an uncovered row and restores Team filters", async () => {
    using stack = new DisposableStack();
    const { emit, screen, router } = await openTeam(stack, "/team?view=list");
    await using _screen = screen;
    const people = Array.from({ length: 100 }, (_, i) => ({
      id: "p" + String(i).padStart(3, "0"),
      login: "worker" + i,
      role: { id: "staff", name: "Staff" },
      admission: "member" as const,
      presence: "available",
      machines: [],
      sessions: [],
    }));
    const agents = people.map((p) => ({
      personId: p.id,
      counts,
      rooms: [{ board: "other", waiting: 0 }],
    }));
    const next = vi
      .spyOn(feedRpc, "agents")
      .mockResolvedValue({ agents: agents.slice(30), nextCursor: null });
    await emit(
      state(
        ALL,
        teamRead({
          people,
          office: {
            ...office,
            summary: { ...office.summary, agents: agents.slice(0, 30), agentsNextCursor: "opaque" },
          },
        }),
      ),
    );
    const list = page.getByRole("list", { name: "Team members" });
    await vi.waitFor(() => expect(list.getByRole("listitem").elements()).toHaveLength(25));
    expect(next).not.toHaveBeenCalled();
    list.element().scrollTop = 48 * 35;
    await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
    expect(next.mock.calls[0]?.[1]).toBe("opaque");
    await userEvent.fill(page.getByRole("searchbox", { name: "Find a person" }), "worker77");
    await userEvent.selectOptions(page.getByLabelText("Agent states"), "working");
    await userEvent.selectOptions(page.getByLabelText("Rooms"), "other");
    await vi.waitFor(() => expect(list.getByRole("listitem").elements()).toHaveLength(1));
    expect(router.state.location.search).toMatchObject({
      q: "worker77",
      state: "working",
      board: "other",
    });
    expect(restoredSearch(WORKSPACE_ID, "/team", null)).toEqual({
      q: "worker77",
      state: "working",
      board: "other",
    });
  });
  it("finds a person from / search and opens them on the Team page", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openTeam(stack, "/");
    await using _screen = screen;
    await emit({
      ...state([...ALL, "feed"], teamRead(TEAM())),
      board: BOARD([card("t_bo", "59", "bo-example")]),
      feed: {
        fetchedAt: ago(0),
        value: {
          entries: [
            {
              id: "feed-bo",
              summary: "bo-example",
              type: "built",
              at: ago(1),
              importance: "normal",
            },
          ],
          nextCursor: null,
        },
      },
    });
    await expect.element(sidebar().getByRole("button", { name: "Team" })).toBeVisible();
    await userEvent.keyboard("/");
    const search = page.getByTestId("company-search");
    await expect.element(search).toBeVisible();
    await userEvent.keyboard("bo laptop");
    const people = search.getByRole("group", { name: "People" });
    await expect.element(people.getByText("bo-example")).toBeVisible();
    await userEvent.fill(search.getByRole("combobox"), "bo-ex");
    await expect
      .element(search.getByRole("option").first())
      .toHaveAttribute("data-hit", "person:p_bo");
    await userEvent.fill(search.getByRole("combobox"), "BO-EXAMPLE");
    await expect.element(search.getByRole("group", { name: "Board cards" })).toBeVisible();
    await expect.element(search.getByRole("group", { name: "Feed" })).toBeVisible();
    await expect
      .element(search.getByRole("option").first())
      .toHaveAttribute("data-hit", "person:p_bo");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/team"));
    // The person's panel opens, and nothing is left in the address that filters the team.
    const panel = page.getByTestId("person-panel");
    await expect.element(panel.getByRole("heading", { name: "bo-example" })).toBeVisible();
    await vi.waitFor(() => expect(router.state.location.search).not.toHaveProperty("person"));
    expect(router.state.location.search).not.toHaveProperty("q");
    // All three people stay in both views, and closing the panel does not open it again.
    await page.getByRole("button", { name: "List", exact: true }).click();
    await vi.waitFor(() =>
      expect(
        page.getByRole("list", { name: "Team members" }).getByRole("listitem").elements(),
      ).toHaveLength(3),
    );
    await page.getByRole("button", { name: "Close panel" }).click();
    await expect.element(panel).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Office", exact: true }).click();
    const map = page.getByRole("group", { name: /Office map/ });
    await vi.waitFor(() => expect(deskLabels(map.element()).length).toBe(3));
    expect(page.getByTestId("person-panel").elements()).toHaveLength(0);
  });

  it("is hidden when the relay does not advertise a team", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    await emit(state(["today", "board"], null));
    await expect.element(sidebar().getByRole("button", { name: "Board" })).toBeVisible();
    expect(sidebar().getByRole("button", { name: "Team" }).elements()).toHaveLength(0);
    await expect
      .element(page.getByText("Example Company does not offer a team view."))
      .toBeVisible();
  });

  it("keeps what the relay last said, with its age, while it cannot be reached", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    await emit(
      state(
        ALL,
        teamRead(TEAM(), {
          fetchedAt: ago(7),
          problem: { message: "Cannot reach Example Company.", since: ago(5) },
        }),
      ),
    );
    await vi.waitFor(() => {
      const status = document.querySelector('[role="status"]')?.textContent ?? "";
      expect(status).toContain("Cannot reach Example Company.");
      expect(status).toMatch(/Showing what Example Company said [67] min ago/);
    });
    await expect.element(page.getByRole("group", { name: "Platform" })).toBeVisible();
  });

  it("opens on the Office view, drops Floor, and keeps the header to the title, the toggle and Search", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    localStorage.setItem("banneret.team.view." + WORKSPACE_ID, '"Floor"');
    await emit(state(ALL, teamRead(TEAM())));
    const toggle = page.getByRole("group", { name: "Team view" });
    await expect.element(toggle.getByRole("button", { name: "Office" })).toBeVisible();
    expect(
      toggle
        .getByRole("button")
        .elements()
        .map((e) => e.textContent),
    ).toEqual(["Office", "List", "Setup"]);
    expect(page.getByRole("button", { name: "Floor", exact: true }).elements()).toHaveLength(0);
    await expect.element(page.getByRole("group", { name: /Office map/ })).toBeVisible();
    const header = document.querySelector('[data-layout="team-wide"] header')!;
    expect(Array.from(header.querySelectorAll("button")).map((b) => b.textContent?.trim())).toEqual(
      ["Office", "List", "Setup", expect.stringContaining("Search")],
    );
    expect(document.body.textContent).not.toMatch(/0 desks|My office|Use Floor|Showing \d+ of/);
    await toggle.getByRole("button", { name: "List" }).click();
    expect(JSON.parse(localStorage.getItem("banneret.team.view." + WORKSPACE_ID)!)).toBe("List");
  });

  it("shows filters only with five or more people, and says so when none match", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    await emit(state(ALL, teamRead(TEAM())));
    await expect.element(page.getByRole("group", { name: /Office map/ })).toBeVisible();
    expect(page.getByRole("searchbox", { name: "Find a person" }).elements()).toHaveLength(0);
    expect(page.getByLabelText("Rooms").elements()).toHaveLength(0);
    const five = { people: [...TEAM().people, extra("dee"), extra("eve")] };
    await emit(state(ALL, teamRead(five)));
    await expect.element(page.getByRole("searchbox", { name: "Find a person" })).toBeVisible();
    await userEvent.fill(
      page.getByRole("searchbox", { name: "Find a person" }),
      "nobody-like-this",
    );
    await expect.element(page.getByText("No one matches these filters.")).toBeVisible();
    expect(page.getByRole("group", { name: /Office map/ }).elements()).toHaveLength(0);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect.element(page.getByRole("group", { name: /Office map/ })).toBeVisible();
  });

  it("gives each empty state one sentence and one action", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    const me = { ...TEAM().people[0]!, machines: [], sessions: [] };
    const alone = { ...office, summary: { ...office.summary, people: { total: 1 } } };
    await emit(state(ALL, teamRead({ people: [me], office: alone })));
    await expect.element(page.getByText("Only you so far.")).toBeVisible();
    await page.getByRole("button", { name: "Invite people" }).click();
    await expect.element(page.getByText(configured.relayOrigin, { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Copy" })).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: /How joining works/ }))
      .toHaveAttribute("href", expect.stringContaining("#joining-a-relay"));
    await userEvent.keyboard("{Escape}");
    const noRooms = { ...office, summary: { ...office.summary, rooms: [] } };
    await emit(state(ALL, teamRead({ people: TEAM().people, office: noRooms })));
    await expect.element(page.getByText("No rooms yet.")).toBeVisible();
    expect(page.getByText("No rooms yet.").element().closest("p")?.textContent).toContain(
      "Rooms come from boards.",
    );
    await expect.element(page.getByRole("link", { name: "Add a board" })).toBeVisible();
    // Only you and no boards: the rooms line wins, and the canvas shows you alone.
    await emit(state(ALL, teamRead({ people: [me], office: noRooms })));
    await expect.element(page.getByText("No rooms yet.")).toBeVisible();
    expect(page.getByText("Only you so far.").elements()).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/0 desks|0 active/);
  });

  it("shows no presence, status, sharing or meeting control until the company turns a feature on", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    const people = TEAM().people.map((p) => ({ ...p, presence: "away", status: { text: "Out" } }));
    await emit(state(ALL, teamRead({ people, office: { ...office, flags: [] } })));
    const map = page.getByRole("group", { name: /Office map/ });
    await vi.waitFor(() => expect(deskLabels(map.element()).length).toBeGreaterThan(0));
    // With presence off everyone with a desk is seated, and no label carries presence.
    expect(map.element().textContent).not.toMatch(/Away|away|Out/);
    expect(page.getByRole("button", { name: /Platform menu/ }).elements()).toHaveLength(0);
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(page.getByRole("menuitem", { name: "My presence…" }).elements()).toHaveLength(0);
  });

  it("shows only the My presence parts whose feature is on", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    const people = TEAM().people.map((p) => ({ ...p, presence: "available" }));
    await emit(state(ALL, teamRead({ people, office: { ...office, flags: ["presence"] } })));
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page.getByRole("menuitem", { name: "My presence…" }).click();
    const dialog = page.getByRole("dialog", { name: "My presence" });
    await expect.element(dialog.getByRole("combobox", { name: "My presence" })).toBeVisible();
    expect(dialog.getByLabelText("Status line").elements()).toHaveLength(0);
    expect(dialog.getByLabelText("Machine sharing").elements()).toHaveLength(0);
  });

  it("puts the meeting link once in each room's menu, and only a relay admin adds or edits one", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    const edit = vi
      .spyOn(enrolmentRpc, "officeEdit")
      .mockResolvedValue({ ok: true, value: undefined });
    const rooms = office.summary.rooms.map((r) =>
      r.board === "platform" ? { ...r, meetingUrl: "https://example.com/meet" } : r,
    );
    const withLink = { ...office, summary: { ...office.summary, rooms } };
    await emit(state(ALL, teamRead({ people: TEAM().people, office: withLink })));
    await expect.element(page.getByRole("group", { name: "Platform" })).toBeVisible();
    expect(page.getByRole("link", { name: "Meeting link" }).elements()).toHaveLength(0);
    await page.getByRole("button", { name: "Platform menu" }).click();
    await expect
      .element(page.getByRole("menuitem", { name: /Open meeting link/ }))
      .toHaveAttribute("href", "https://example.com/meet");
    expect(page.getByRole("menuitem", { name: /Open meeting link/ }).elements()).toHaveLength(1);
    await page.getByRole("menuitem", { name: /Edit meeting link/ }).click();
    await userEvent.fill(page.getByLabelText("Meeting URL"), "https://example.com/other");
    await page.getByRole("button", { name: "Save link" }).click();
    expect(edit.mock.lastCall?.[1]).toEqual({
      kind: "meeting",
      board: "platform",
      meetingUrl: "https://example.com/other",
    });
    // A room with no link offers Add.
    await page.getByRole("button", { name: "other menu" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Add meeting link…" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    // Someone who is not a relay admin sees the link, never Add or Edit.
    await act(() =>
      storeEnrolmentView(LOCAL, {
        ...configured,
        me: { ...configured.me!, permissions: ["hub.team"] },
      }),
    );
    await page.getByRole("button", { name: "Platform menu" }).click();
    await expect.element(page.getByRole("menuitem", { name: /Open meeting link/ })).toBeVisible();
    expect(page.getByRole("menuitem", { name: /(Add|Edit) meeting link/ }).elements()).toHaveLength(
      0,
    );
  });

  it("opens only advertised board channels from the room menu, preferring a configured channel", async () => {
    using stack = new DisposableStack();
    const { emit, screen, router } = await openTeam(stack);
    await using _screen = screen;
    const items = ["platform", "releases"].map((name) => ({
      kind: "channel",
      name,
      id: "c_" + name,
      purpose: "",
      agents: "off",
      memberCount: { people: 1, agents: 0 },
      archived: false,
      access: {
        visibility: "public",
        join: "open",
        outsiders: "none",
        post: "everyone",
        invite: "members",
        replies: "everyone",
      },
      managers: [],
      lastSeq: 0,
      me: {
        can: {
          read: true,
          post: true,
          reply: true,
          join: false,
          request: false,
          manage: false,
          invite: true,
          openToOutside: false,
        },
        member: true,
        notify: "all",
        muted: false,
        readSeq: 0,
        unread: 0,
        mentions: 0,
      },
    }));
    vi.spyOn(chatRpc, "run").mockResolvedValue({ items, nextCursor: null });
    const base = state(
      [...ALL, "chat"],
      teamRead({ people: TEAM().people, office: { ...office, flags: [] } }),
    );
    const link = page.getByRole("menuitem", { name: "Open room chat" });
    const menu = page.getByRole("button", { name: "Platform menu" });
    await emit({ ...base, chatFlags: ["channels"] });
    await menu.click();
    await expect.element(link).toHaveAttribute("href", "/channels/c_platform");
    await userEvent.keyboard("{Escape}");
    await emit({ ...base, chatFlags: ["channels"], boardChannels: { platform: "releases" } });
    await menu.click();
    await expect.element(link).toHaveAttribute("href", "/channels/c_releases");
    await userEvent.keyboard("{Escape}");
    // A mapped channel this person cannot find gets no link, and none guessed from the room's name.
    await emit({ ...base, chatFlags: ["channels"], boardChannels: { platform: null } });
    await menu.click();
    await expect.element(page.getByText("A private channel").first()).toBeVisible();
    await expect.element(link).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await emit({ ...base, chatFlags: ["dms"] });
    expect(menu.elements()).toHaveLength(0);
    const me = items[0]!.me;
    vi.mocked(chatRpc.run).mockResolvedValue({
      kind: "dm",
      id: "dm_bo",
      private: true,
      members: [],
      agentReaders: [],
      purpose: "",
      agents: "off",
      memberCount: { people: 2, agents: 0 },
      archived: false,
      lastSeq: 0,
      me,
    });
    const map = page.getByRole("group", { name: /Office map/ });
    await vi.waitFor(() => expect(deskLabels(map.element()).length).toBeGreaterThan(0));
    await userEvent.click(map.getByRole("button", { name: /^bo-example/ }));
    await page.getByRole("button", { name: "Direct message bo-example" }).click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/channels/dm_bo"));
    expect(chatRpc.run).toHaveBeenCalledWith(
      expect.objectContaining({ relayOrigin: configured.relayOrigin }),
      { kind: "dm", members: ["p_bo"] },
    );
  });

  it("reminds only the signed-in person and writes only on Save", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    const edit = vi
      .spyOn(enrolmentRpc, "officeEdit")
      .mockResolvedValue({ ok: true, value: undefined });
    const people = TEAM().people.map((p) => ({
      ...p,
      presence: p.login === "ada-example" ? "away" : "off",
    }));
    await emit(state(ALL, teamRead({ people })));
    await expect.element(page.getByText("You're shown as Away. Change?")).toBeVisible();
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await userEvent.selectOptions(page.getByRole("combobox", { name: "My presence" }), "focusing");
    await userEvent.fill(page.getByLabelText("Status line"), "Design review");
    expect(edit).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Save presence" }).click();
    expect(edit.mock.lastCall?.[1]).toEqual({
      kind: "presence",
      presence: "focusing",
      status: { text: "Design review" },
    });
    await userEvent.fill(page.getByLabelText("Status line"), "");
    await page.getByRole("button", { name: "Save presence" }).click();
    expect(edit.mock.lastCall?.[1]).toMatchObject({ status: null });
  });

  it("keeps the office status editable after a secret refusal", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    using _edit = vi
      .spyOn(enrolmentRpc, "officeEdit")
      .mockResolvedValue({ ok: false, message: CHAT_SECRET_NOTICE });
    await emit(state(ALL, teamRead(TEAM())));
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page.getByRole("menuitem", { name: "My presence…" }).click();
    const status = page.getByLabelText("Status line");
    await userEvent.fill(status, "fixture-0000");
    await page.getByRole("button", { name: "Save presence" }).click();
    await expect.element(page.getByText(CHAT_SECRET_NOTICE)).toBeVisible();
    await expect.element(status).toHaveValue("fixture-0000");
    await expect.element(status).toBeEnabled();
  });

  it("previews all machine sharing choices in My presence before saving and omits person ages", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    const edit = vi
      .spyOn(enrolmentRpc, "officeEdit")
      .mockResolvedValue({ ok: true, value: undefined });
    await emit(state(ALL, teamRead(TEAM())));
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page.getByRole("menuitem", { name: "My presence…" }).click();
    const sharing = page.getByLabelText("Machine sharing");
    await expect.element(sharing).toHaveValue("agents_only");
    await expect.element(page.getByText("Agents without the machine name")).toBeVisible();
    await userEvent.selectOptions(sharing, "agents_and_name");
    await expect.element(page.getByText("Agents and machine name: Ada server")).toBeVisible();
    await userEvent.selectOptions(sharing, "hidden");
    await expect.element(page.getByText("No agents or machine name")).toBeVisible();
    await expect.element(page.getByText("Claims: ada-example/private")).toBeVisible();
    expect(edit).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Save sharing" }).click();
    expect(edit.mock.lastCall?.[1]).toEqual({
      kind: "sharing",
      share: "hidden",
      shareUsage: false,
    });
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "List", exact: true }).click();
    for (const row of page.getByRole("listitem").elements())
      expect(row.textContent).not.toMatch(/ago|last seen|heard/i);
  });
  it("says when nobody is here yet", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openTeam(stack);
    await using _screen = screen;
    await emit(state(ALL, teamRead({ people: [] })));
    await expect.element(page.getByText("Nobody is here yet.")).toBeVisible();
  });
});

it("opens a 500-person, 50-room office with no desk labels at the fit, and makes zero frame requests or paints in two idle seconds", async () => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office");
  await using _screen = screen;
  const people = Array.from({ length: 500 }, (_, i) => ({
    id: "p" + String(i).padStart(3, "0"),
    login: "builder-" + String(i).padStart(3, "0"),
    role: { id: "staff", name: "Staff" },
    admission: "member" as const,
    presence: "available",
    machines: [],
    sessions: [],
  }));
  const rooms = Array.from({ length: 50 }, (_, i) => ({
    board: ["Platform", "Design", "Operations"][i] ?? "Board " + i,
    active: 10,
    desks: 10,
    counts: { ...counts, working: 30 },
  }));
  const agents = people.map((p, i) => ({
    personId: p.id,
    counts: { ...counts, working: 3 },
    rooms: [{ board: rooms[Math.floor(i / 10)]!.board, waiting: 0 }],
  }));
  vi.mocked(feedRpc.room).mockImplementation(async (_target, board) => {
    const index = rooms.findIndex((r) => r.board === board);
    return {
      sessions: people.slice(index * 10, index * 10 + 10).flatMap((p) =>
        ["codex", "claude", "cursor"].map((provider) => ({
          id: p.id + provider,
          personId: p.id,
          state: "working",
          since: ago(1),
          provider,
        })),
      ),
      nextCursor: null,
    };
  });
  localStorage.removeItem("banneret.team.view." + WORKSPACE_ID);
  const map = page.getByRole("group", { name: /Office map/ });
  await emit(
    state(
      ALL,
      teamRead({
        people,
        office: {
          ...office,
          preset: "company",
          summary: {
            ...office.summary,
            people: { total: 500 },
            rooms,
            agents,
            agentsNextCursor: null,
          },
        },
      }),
    ),
  );
  await vi.waitFor(
    () => expect(map.element().querySelectorAll("[data-office-room]").length).toBe(51),
    { timeout: 8000 },
  );
  await vi.waitFor(
    () => expect(vi.mocked(feedRpc.room).mock.calls.length).toBeGreaterThanOrEqual(51),
    {
      timeout: 8000,
    },
  );
  const surface = map.element().querySelector("canvas")!;
  const context = surface.getContext("2d")!;
  await vi.waitFor(() =>
    expect(context.getImageData(0, 0, surface.width, surface.height).data.some((v) => v > 0)).toBe(
      true,
    ),
  );
  expect(Math.max(surface.width, surface.height)).toBeLessThanOrEqual(4096);
  // At this zoom a room is too small to carry names: the rooms stay, the labels go. The people stay
  // clickable, and a click opens the panel.
  expect(deskLabels(map.element())).toHaveLength(0);
  expect(map.element().querySelectorAll("button").length).toBeLessThanOrEqual(250);
  const hit = map.element().querySelector<HTMLElement>('[data-office-sprite="person"]');
  expect(hit, "a person's click target at the smallest zoom").not.toBeNull();
  {
    using _frames = fakeTimers();
    using requests = vi.spyOn(window, "requestAnimationFrame");
    using paints = vi.spyOn(context, "drawImage");
    await vi.advanceTimersByTimeAsync(2000);
    expect(requests).toHaveBeenCalledTimes(0);
    expect(paints).toHaveBeenCalledTimes(0);
  }
  hit!.click();
  await expect.element(page.getByTestId("person-panel")).toBeVisible();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect.element(page.getByRole("list", { name: "Team members" })).toBeVisible();
});

it("zooms by hand and stays there until Fit, and refits while fitted", async () => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office");
  await using _screen = screen;
  const { people, sessions, agents } = crowd(8);
  const feed = (revision: string) =>
    state(
      ALL,
      teamRead({
        people,
        office: {
          ...office,
          revision,
          summary: {
            ...office.summary,
            rooms: [{ board: "platform", active: 8, desks: 8, counts }],
            agents,
          },
        },
      }),
    );
  vi.mocked(feedRpc.room).mockImplementation(async (_target, board) => ({
    sessions: board === "platform" ? sessions : [],
    nextCursor: null,
  }));
  await emit(feed("one"));
  const map = page.getByRole("group", { name: /Office map/ });
  const fit = page.getByRole("button", { name: "Fit" });
  await vi.waitFor(() => expect(deskLabels(map.element()).length).toBeGreaterThan(0));
  await expect.element(fit).toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByRole("button", { name: "Zoom out" })).toBeDisabled();
  const chipWidth = () => chipsOf(map.element())[0]!.getBoundingClientRect().width;
  const room = () => map.element().querySelector<HTMLElement>("[data-room-layer]")!;
  const before = deskLabels(map.element())[0]!.getBoundingClientRect();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.element(fit).toHaveAttribute("aria-pressed", "false");
  const zoomed = deskLabels(map.element())[0]?.getBoundingClientRect();
  expect(
    zoomed ? Math.abs(zoomed.left - before.left) + Math.abs(zoomed.top - before.top) : 1,
  ).toBeGreaterThan(1);
  // A changed team does not undo the zoom.
  await emit(feed("two"));
  await expect.element(fit).toHaveAttribute("aria-pressed", "false");
  expect(chipWidth()).toBeGreaterThan(0);
  expect(room()).toBeTruthy();
  await fit.click();
  await expect.element(fit).toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => {
    const now = deskLabels(map.element())[0]!.getBoundingClientRect();
    expect(Math.abs(now.left - before.left)).toBeLessThan(1);
  });
});

it("explores desks with the keyboard, opens the person's panel, and returns focus to them on Escape", async () => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office");
  await using _screen = screen;
  const people = TEAM().people.map((p) => ({
    ...p,
    presence: p.id === "p_ada" ? "focusing" : "available",
    status: p.id === "p_ada" ? { text: "On the invites" } : undefined,
    seatBoard: "platform",
    machines: p.id === "p_bo" ? [] : p.machines,
  }));
  vi.mocked(feedRpc.room).mockImplementation(async (_target, board) => ({
    sessions:
      board === "platform"
        ? people.flatMap((p) => p.sessions.slice(0, 2).map((s) => ({ ...s, personId: p.id })))
        : [],
    nextCursor: null,
  }));
  const agents = people.map((p) => ({
    personId: p.id,
    counts: { ...counts, working: p.sessions.filter((s) => s.state === "working").length },
    rooms: p.sessions.length ? [{ board: "platform", waiting: 0 }] : [],
  }));
  await emit(
    state(ALL, teamRead({ people, office: { ...office, summary: { ...office.summary, agents } } })),
  );
  const map = page.getByRole("group", { name: /Office map/ });
  await vi.waitFor(() => expect(deskLabels(map.element()).length).toBeGreaterThanOrEqual(2));
  const ada = map.getByRole("button", { name: /^ada-example/ });
  await expect.element(ada).toBeVisible();
  map.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement?.hasAttribute("data-office-target")).toBe(true);
  ada.element().focus();
  await userEvent.keyboard("{Enter}");
  const panel = page.getByTestId("person-panel");
  await expect.element(panel.getByRole("heading", { name: "ada-example" })).toBeVisible();
  await expect.element(panel.getByText("On the invites")).toBeVisible();
  await expect.element(panel.getByText("Focusing", { exact: true })).toBeVisible();
  // Agents with their state and task, and the tasks this person holds.
  expect(panel.element().textContent).toContain("Guild invites");
  await expect.element(panel.getByRole("heading", { name: /^Claimed tasks/ })).toBeVisible();
  expect(panel.element().textContent).toContain("Rate limits for invites");
  expect(panel.getByRole("button", { name: /Wake/ }).elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
  await expect.element(panel.getByRole("heading", { name: "ada-example" })).not.toBeInTheDocument();
  expect(document.activeElement).toBe(ada.element());
  // Choosing another person replaces the tab.
  await userEvent.click(map.getByRole("button", { name: /^bo-example/ }));
  await expect.element(panel.getByRole("heading", { name: "bo-example" })).toBeVisible();
  await userEvent.click(ada);
  await expect.element(panel.getByRole("heading", { name: "ada-example" })).toBeVisible();
  expect(page.getByTestId("person-panel").elements()).toHaveLength(1);
  // A claimed task opens the Task tab.
  await panel.getByRole("button", { name: /Rate limits for invites/ }).click();
  await expect.element(page.getByRole("dialog", { name: "Task" })).toBeVisible();
});

/** Three people seated in Platform; ada and bo run agents, cy none. */
async function openSeated(
  stack: DisposableStack,
  path: string,
  mark: (p: BanneretTeam["people"][number]) => Partial<BanneretTeam["people"][number]>,
  flags = office.flags,
) {
  const { emit, screen } = await openTeam(stack, path);
  const people = TEAM().people.map((p) => ({ ...p, seatBoard: "platform", ...mark(p) }));
  vi.mocked(feedRpc.room).mockImplementation(async (_target, board) => ({
    sessions:
      board === "platform"
        ? people.flatMap((p) => p.sessions.slice(0, 2).map((x) => ({ ...x, personId: p.id })))
        : [],
    nextCursor: null,
  }));
  const agents = people.map((p) => ({
    personId: p.id,
    counts: { ...counts, working: p.sessions.length ? 1 : 0 },
    rooms: p.sessions.length ? [{ board: "platform", waiting: 0 }] : [],
  }));
  await emit(
    state(
      ALL,
      teamRead({
        people,
        office: { ...office, flags, summary: { ...office.summary, agents } },
      }),
    ),
  );
  return { emit, screen, people };
}

it("shows a person who never set presence as nothing, and a chosen Off as Off, the same in Office, List and the panel", async () => {
  using stack = new DisposableStack();
  const { screen } = await openSeated(stack, "/team?view=office", (p) => ({
    ...(p.id === "p_bo" && { presence: "off" }),
    ...(p.id === "p_cy" && { presence: "away" }),
  }));
  await using _screen = screen;
  const map = page.getByRole("group", { name: /Office map/ });
  await vi.waitFor(() => expect(deskLabels(map.element()).length).toBe(3));
  const dotOf = (login: string) =>
    deskLabels(map.element())
      .find((l) => l.getAttribute("aria-label")?.startsWith(login))
      ?.querySelector("span.rounded-full") ?? null;
  expect(dotOf("ada-example"), "never set: no dot").toBeNull();
  expect(dotOf("bo-example")?.className, "chosen Off: a hollow dot").toContain("border");
  expect(dotOf("cy-example")?.className, "Away: a filled dot").toContain("bg-current");
  // The panel: nothing for never set, the word for a choice.
  await userEvent.click(map.getByRole("button", { name: /^ada-example/ }));
  const panel = page.getByTestId("person-panel");
  await expect.element(panel.getByRole("heading", { name: "ada-example" })).toBeVisible();
  expect(panel.element().textContent).not.toMatch(/\b(Off|Away|Available|Focusing)\b/);
  await userEvent.click(map.getByRole("button", { name: /^bo-example/ }));
  await expect.element(panel.getByText("Off", { exact: true })).toBeVisible();
  // The List: the same words, capitalised.
  await page.getByRole("button", { name: "List", exact: true }).click();
  await vi.waitFor(() => expect(personRow("cy-example")?.textContent).toContain("Away"));
  expect(personRow("bo-example")?.textContent).toContain("Off");
  expect(personRow("ada-example")?.textContent).not.toMatch(/Off|Away|Available|Focusing/i);
  expect(personRow("ada-example")?.querySelector('span[class*="size-1.5"]')).toBeNull();
});

/** bo may be woken and shares usage; nobody else does either. */
async function openPeople(stack: DisposableStack, refusal: string | null = null) {
  personMachine.controls = {
    p_bo: {
      canWake: true,
      usage: [
        { provider: "claude", window: "5h", usedPercent: 42.4, resetsAt: "2026-12-12T13:45:00Z" },
        { provider: "codex", window: "weekly", usedPercent: 7, resetsAt: null },
      ],
    },
  };
  personMachine.woken = [];
  personMachine.refusal = refusal;
  const opened = await openSeated(stack, "/team?view=list", () => ({}), [
    ...office.flags,
    "wake",
    "usage",
  ]);
  await vi.waitFor(() => expect(personRow("cy-example")).not.toBeNull());
  return opened;
}
const openPanel = (login: string) => userEvent.click(personRow(login)!.querySelector("button")!);

it("offers Wake and shows usage only for a person the relay allows it for, with no reset time", async () => {
  using stack = new DisposableStack();
  const { screen } = await openPeople(stack);
  await using _screen = screen;
  await openPanel("bo-example");
  const panel = page.getByTestId("person-panel");
  const wake = panel.getByRole("button", { name: "Wake bo-example's orchestrator" });
  await expect.element(wake).toBeVisible();
  await expect.element(panel.getByRole("heading", { name: "Usage" })).toBeVisible();
  await expect
    .element(panel.getByRole("meter", { name: "Claude · 5-hour usage" }))
    .toHaveAttribute("aria-valuenow", "42");
  await expect
    .element(panel.getByRole("meter", { name: "Codex · Weekly usage" }))
    .toHaveAttribute("aria-valuenow", "7");
  expect(panel.element().textContent).not.toMatch(/reset|13:45|Dec 12/i);

  await openPanel("cy-example");
  await expect.element(panel.getByRole("heading", { name: "cy-example" })).toBeVisible();
  await expect.element(panel.getByRole("heading", { name: "Usage" })).not.toBeInTheDocument();
  await expect.element(panel.getByRole("button", { name: /^Wake / })).not.toBeInTheDocument();
});

it("shows usage a person starts sharing once the window is back, without a reload", async () => {
  using stack = new DisposableStack();
  const { screen } = await openPeople(stack);
  await using _screen = screen;
  personMachine.controls = { ...personMachine.controls, p_cy: { canWake: false } };
  await openPanel("cy-example");
  const panel = page.getByTestId("person-panel");
  await expect.element(panel.getByRole("heading", { name: "cy-example" })).toBeVisible();
  await expect.element(panel.getByRole("heading", { name: "Usage" })).not.toBeInTheDocument();

  // cy-example turns sharing on; their next heartbeat carries the usage.
  personMachine.controls = {
    ...personMachine.controls,
    p_cy: {
      canWake: false,
      usage: [{ provider: "claude", window: "5h", usedPercent: 12, resetsAt: null }],
    },
  };
  window.dispatchEvent(new Event("focus"));
  await expect
    .element(panel.getByRole("meter", { name: "Claude · 5-hour usage" }))
    .toHaveAttribute("aria-valuenow", "12");
});

it("says why a wake was refused, and a retry is the same message", async () => {
  using stack = new DisposableStack();
  const { screen } = await openPeople(stack, "Their agent is not connected.");
  await using _screen = screen;
  await openPanel("bo-example");
  const panel = page.getByTestId("person-panel");
  const wake = panel.getByRole("button", { name: "Wake bo-example's orchestrator" });
  await wake.click();
  await expect
    .element(panel.getByText("Their agent is not connected.", { exact: true }))
    .toBeVisible();

  personMachine.refusal = null;
  await wake.click();
  await expect.element(wake).toBeDisabled();
  expect(wake.element().textContent).toBe("Wake sent");
  await expect
    .element(panel.getByText("Their agent is not connected.", { exact: true }))
    .not.toBeInTheDocument();
  expect(personMachine.woken.map((w) => w.personId)).toEqual(["p_bo", "p_bo"]);
  expect(personMachine.woken[1]!.key).toBe(personMachine.woken[0]!.key);
});

it("ignores a presence filter in the address while the company has presence off", async () => {
  using stack = new DisposableStack();
  const { screen } = await openSeated(stack, "/team?view=list&presence=away", () => ({}), []);
  await using _screen = screen;
  await vi.waitFor(() =>
    expect(
      page.getByRole("list", { name: "Team members" }).getByRole("listitem").elements(),
    ).toHaveLength(3),
  );
});

it("opens the person's panel from a link, and closing it from inside returns focus to the person", async () => {
  using stack = new DisposableStack();
  const { screen } = await openSeated(stack, "/team?view=office&person=ada-example", () => ({}));
  await using _screen = screen;
  const panel = page.getByTestId("person-panel");
  await expect.element(panel.getByRole("heading", { name: "ada-example" })).toBeVisible();
  const map = page.getByRole("group", { name: /Office map/ });
  const label = () => map.getByRole("button", { name: /^ada-example/ });
  // Close with the panel's own button, then with the tab's ×, then in List.
  await page.getByRole("button", { name: "Close panel" }).click();
  await expect.element(panel).not.toBeInTheDocument();
  await vi.waitFor(() => expect(document.activeElement).toBe(label().element()));
  await userEvent.click(label());
  await expect.element(panel.getByRole("heading", { name: "ada-example" })).toBeVisible();
  const tab = page.getByRole("button", { name: /^Close / }).first();
  await tab.click();
  await expect.element(panel).not.toBeInTheDocument();
  await vi.waitFor(() => expect(document.activeElement).toBe(label().element()));
  await page.getByRole("button", { name: "List", exact: true }).click();
  const row = () => personRow("ada-example")!.querySelector("button")!;
  await vi.waitFor(() => expect(personRow("ada-example")).not.toBeNull());
  await userEvent.click(row());
  await expect.element(panel.getByRole("heading", { name: "ada-example" })).toBeVisible();
  await page.getByRole("button", { name: "Close panel" }).click();
  await vi.waitFor(() => expect(document.activeElement).toBe(row()));
});

it("says in one quiet line when a person has no agents or tasks, and when a room cannot be read", async () => {
  using stack = new DisposableStack();
  const { screen } = await openSeated(stack, "/team?view=list", () => ({}));
  await using _screen = screen;
  await vi.waitFor(() => expect(personRow("cy-example")).not.toBeNull());
  // Nothing to count: one line each, no headings, no zeros.
  await userEvent.click(personRow("cy-example")!.querySelector("button")!);
  const panel = page.getByTestId("person-panel");
  await expect.element(panel.getByText("No agents running.")).toBeVisible();
  await expect.element(panel.getByText("No tasks claimed.")).toBeVisible();
  expect(panel.getByRole("heading", { name: /^(Agents|Claimed tasks)/ }).elements()).toHaveLength(
    0,
  );
  expect(panel.element().textContent).not.toMatch(/\b0\b/);
  // A room that cannot be read says so, with Retry, instead of an empty list under a count.
  vi.mocked(feedRpc.room).mockResolvedValue(null as never);
  await userEvent.click(personRow("bo-example")!.querySelector("button")!);
  await expect.element(panel.getByRole("heading", { name: "bo-example" })).toBeVisible();
  await expect.element(panel.getByText("Could not read Platform.")).toBeVisible();
  vi.mocked(feedRpc.room).mockImplementation(async (_target, board) => ({
    sessions: board === "platform" ? [{ ...TEAM().people[1]!.sessions[0]!, personId: "p_bo" }] : [],
    nextCursor: null,
  }));
  await panel.getByRole("button", { name: "Retry" }).first().click();
  await expect.element(panel.getByText("Could not read Platform.")).not.toBeInTheDocument();
  await expect.element(panel.getByText("Profile blocks").first()).toBeVisible();
});

it("puts an agent whose task is on no board in the Hallway beside its owner, and counts match the relay", async () => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office");
  await using _screen = screen;
  const [ada, bo, cy] = TEAM().people.map((p) => ({ ...p, presence: "available" }));
  const loose = {
    id: "s_loose",
    personId: "p_ada",
    provider: "codex",
    state: "working",
    since: ago(1),
  };
  vi.mocked(feedRpc.room).mockImplementation(async (_t, board) => ({
    nextCursor: null,
    sessions:
      board === "platform"
        ? [
            {
              id: "s_on",
              personId: "p_ada",
              provider: "claude",
              state: "working",
              since: ago(2),
              taskId: "t_invites",
            },
          ]
        : board === null
          ? [loose]
          : [],
  }));
  const agents = [
    {
      personId: "p_ada",
      counts: { ...counts, working: 2 },
      rooms: [{ board: "platform", waiting: 0 }],
    },
  ];
  await emit(
    state(
      ALL,
      teamRead({
        people: [ada!, bo!, cy!],
        office: {
          ...office,
          summary: {
            ...office.summary,
            agents,
            hallway: { counts: { ...counts, working: 1 } },
          },
          files: { ...office.files, "team.hallway": "hall-file" },
        },
      }),
    ),
  );
  const map = page.getByRole("group", { name: /Office map/ });
  await expect.element(page.getByRole("group", { name: "Hallway" })).toBeVisible();
  await vi.waitFor(() => {
    const owners = new Set(
      spritesOf(map.element())
        .filter((s) => s.dataset.officeSprite === "agent" && s.dataset.officeOwner === "p_ada")
        .map((s) => s.closest("[data-room-layer]")?.getAttribute("data-room-layer")),
    );
    expect(owners).toEqual(new Set(["team.room.platform", "team.hallway"]));
  });
  await userEvent.click(map.getByRole("button", { name: /^ada-example, 1 agents/ }).first());
  const panel = page.getByTestId("person-panel");
  await expect.element(panel.getByRole("heading", { name: /^Agents/ })).toBeVisible();
  // The page's count is the relay's count for this person.
  await expect.element(panel.getByRole("heading", { name: /Agents\s*2/ })).toBeVisible();
  await vi.waitFor(() => expect(panel.element().textContent).toContain("Hallway"));
  await expect.element(panel.getByText("No task", { exact: true })).toBeVisible();
});

it("shows the same people, presence, claims and agent counts in List and in the person panel", async () => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=list");
  await using _screen = screen;
  const people = TEAM().people.map((p, i) => ({ ...p, presence: i ? "away" : "focusing" }));
  const agents = people.slice(0, 2).map((p, i) => ({
    personId: p.id,
    counts: { ...counts, working: 1 - i, waiting: i },
    rooms: [{ board: "platform", waiting: i }],
  }));
  vi.mocked(feedRpc.room).mockImplementation(async (_, board) => ({
    nextCursor: null,
    sessions:
      board === "platform"
        ? people.slice(0, 2).map((p) => ({ ...p.sessions[0]!, personId: p.id }))
        : [],
  }));
  await emit(
    state(
      ALL,
      teamRead({
        people,
        office: { ...office, preset: "company", summary: { ...office.summary, agents } },
      }),
    ),
  );
  const expected = [
    ["ada-example", "focusing", "1 working", "Guild invites", "Rate limits for invites"],
    ["bo-example", "away", "1 waiting", "Profile blocks"],
    ["cy-example", "away"],
  ] as const;
  for (const [login, ...facts] of expected) {
    await vi.waitFor(() => {
      const row = personRow(login);
      for (const fact of [login, ...facts.filter((f) => !/^[A-Z]/.test(f))])
        expect(row?.textContent?.toLowerCase()).toContain(fact);
      const chips = Array.from(
        row!.querySelectorAll('[data-slot="lease-chip"]'),
        (c) => c.textContent,
      );
      expect(chips).toEqual(facts.slice(2).map(() => login + "/privatelive"));
    });
    await userEvent.click(personRow(login)!.querySelector("button")!);
    const panel = page.getByTestId("person-panel");
    await vi.waitFor(() => {
      for (const fact of [
        login,
        ...facts.filter((f) => /^[A-Z]/.test(f) || f === "away" || f === "focusing"),
      ])
        expect(panel.element().textContent?.toLowerCase()).toContain(fact.toLowerCase());
    });
  }
});

it("shows relay work on the matching robots and clears it when chat is disabled", async () => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office");
  await using _screen = screen;
  const team = TEAM();
  const [ada, bo] = team.people;
  const handles = [ada!, bo!].map((p, i) => ({
    id: "h" + i,
    owner: { id: p.id, login: p.login },
    shortName: i ? "reviewer" : "builder",
    claimName: "codex-" + i,
    provider: "codex",
    reachable: true,
    wake: "everyone",
    machine: { id: p.machines[0]!.id, label: "Hub" },
    paused: i === 1,
  }));
  vi.mocked(feedRpc.room).mockImplementation(async (_, board) => ({
    sessions:
      board !== "platform"
        ? []
        : handles.map((h) => ({
            id: h.id,
            handle: h.owner.login + "/" + h.shortName,
            personId: h.owner.id,
            provider: h.provider,
            state: "working",
            since: ago(1),
          })),
    nextCursor: null,
  }));
  const ask = {
    id: "question",
    state: "open",
    kind: "question",
    question: "Which build?",
    choices: [],
    depth: 1,
    receipts: [],
    createdAt: ago(1),
    expiresAt: ago(-10),
    onBehalfOf: handles[0]!.owner,
    from: { handle: "h0", owner: handles[0]!.owner },
    to: { kind: "agent", handle: "h1", owner: handles[1]!.owner },
  };
  const handoff = {
    id: "offer",
    taskId: "task",
    from: ask.from.owner,
    fromHandle: "h0",
    fromMachineId: "machine",
    to: ask.to.owner,
    receipts: [],
    state: "offered",
    createdAt: ago(1),
    expiresAt: ago(-10),
    note: { goal: "Ship", done: "Built", next: "Test" },
  };
  using rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => ({
    items:
      action.kind === "handles"
        ? handles
        : action.kind === "handoffs"
          ? [handoff]
          : action.kind === "officeAsks" && action.state === "open"
            ? [ask]
            : [],
    nextCursor: null,
  }));
  const feed = state([...ALL, "chat"], teamRead(team));
  await emit(feed);
  const robot = page.getByRole("button", { name: "codex · working" }).first();
  await expect.element(robot).toBeVisible();
  {
    using _timers = fakeTimers();
    await emit({ ...feed, chatFlags: ["agents", "agent_asks", "handoffs", "agent_pause"] });
    await expect
      .element(page.getByText("asking bo-example/reviewer", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByText("answering ada-example/builder", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByText("pending hand-off", { exact: true })).toBeVisible();
    await expect.element(page.getByText("paused", { exact: true })).toBeVisible();
    vi.advanceTimersToNextFrame();
    using frames = vi.spyOn(window, "requestAnimationFrame");
    const surface = page
      .getByRole("group", { name: /Office map/ })
      .element()
      .querySelector("canvas")!;
    using paints = vi.spyOn(surface.getContext("2d")!, "drawImage");
    await vi.advanceTimersByTimeAsync(2000);
    expect(frames).not.toHaveBeenCalled();
    expect(paints).not.toHaveBeenCalled();
  }
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect.element(page.getByText(/bo-example\/reviewer.*paused/)).toBeVisible();
  rpc.mockImplementation(async (_, action) => ({
    items: action.kind === "handles" ? handles : [],
    nextCursor: null,
  }));
  await emit({
    ...feed,
    chatFlags: ["agents", "agent_asks", "handoffs", "agent_pause"],
    chatRevision: 2,
  });
  await expect
    .element(page.getByText("bo-example/reviewer · paused", { exact: true }))
    .toBeVisible();
  expect(page.getByText(/pending hand-off/).elements()).toHaveLength(0);
  await emit({ ...feed, chatFlags: [] });
  await vi.waitFor(() =>
    expect(page.getByText(/bo-example\/reviewer · paused/).elements()).toHaveLength(0),
  );
  expect(rpc).toHaveBeenCalled();
});

/** Seats `n` people with a task each in the Platform room and opens the first of them. */
async function openCrowd(stack: DisposableStack, path: string, n: number, viewer = "w01-example") {
  const { emit, screen } = await openTeam(stack, path, null);
  const { people, sessions, agents } = crowd(n);
  vi.mocked(feedRpc.room).mockImplementation(async (_target, board) => ({
    sessions: board === "platform" ? sessions : [],
    nextCursor: null,
  }));
  storeEnrolmentView(LOCAL, {
    ...configured,
    me: { ...configured.me!, login: viewer, id: "p_" + viewer.replace("-example", "") },
  });
  const board = BOARD();
  await emit({
    ...state(
      ALL,
      teamRead({
        people: people.map((p, i) => ({
          ...p,
          presence: i % 4 === 3 ? "away" : "available",
          status: i === 1 ? { text: "Reviewing the invites" } : undefined,
        })),
        office: {
          ...office,
          summary: {
            ...office.summary,
            rooms: [
              { board: "platform", active: n, desks: n, counts },
              { board: "other", active: 0, desks: 0, counts },
            ],
            agents,
          },
        },
      }),
    ),
    board,
  });
  return { emit, screen, people };
}

it("lays out the office in a phone-width window", async () => {
  using stack = new DisposableStack();
  stack.defer(() => void page.viewport(1280, 800));
  await page.viewport(390, 844);
  const { screen } = await openCrowd(stack, "/team", 6);
  await using _screen = screen;
  // A narrow window opens List, and nothing scrolls sideways.
  const list = page.getByRole("list", { name: "Team members" });
  await vi.waitFor(() => expect(list.getByRole("listitem").elements().length).toBe(6));
  expectNoPageScroll();
  await page.getByRole("button", { name: "Office", exact: true }).click();
  const map = page.getByRole("group", { name: /Office map/ });
  await vi.waitFor(() => expect(chipsOf(map.element()).length).toBeGreaterThan(0), {
    timeout: 5000,
  });
  expectUnclipped(map.element(), "the office map");
  expectNoPageScroll();
  expectNoOverlap({
    ...numbered("a room name", chipsOf(map.element())),
    "the zoom group": page.getByRole("group", { name: "Zoom" }).element(),
  });
  // A small window may fit the office below the label zoom: people are then named sprites, not labels.
  await vi.waitFor(() => expect(personTargets(map.element()).length).toBeGreaterThanOrEqual(5));
  for (const target of personTargets(map.element()))
    expect(target.getAttribute("aria-label"), "a person identifiable by name").toMatch(/\S/);
  await userEvent.click(personTargets(map.element())[0]!);
  const panel = page.getByTestId("person-panel");
  await expect.element(panel).toBeVisible();
  expectUnclipped(panel.element(), "the person sheet", "x");
  expectNoPageScroll();
});

it("names each person on the office map in a window too small for labels", async () => {
  using stack = new DisposableStack();
  stack.defer(() => void page.viewport(1280, 800));
  await page.viewport(320, 600);
  const { screen } = await openCrowd(stack, "/team", 6);
  await using _screen = screen;
  await page.getByRole("button", { name: "Office", exact: true }).click();
  const map = page.getByRole("group", { name: /Office map/ });
  // The fourth of six is away: an empty chair has no sprite, so the map names the five who sit.
  await vi.waitFor(() => expect(personTargets(map.element()).length).toBe(5), { timeout: 5000 });
  expect(deskLabels(map.element())).toHaveLength(0);
  for (const target of personTargets(map.element())) {
    expect(target.getAttribute("aria-label"), "a person identifiable by name").toMatch(/\S/);
  }
  // The sprites are a pixel or two across at this fit, too small for a pointer: click through the DOM.
  personTargets(map.element())[0]!.click();
  await expect.element(page.getByTestId("person-panel")).toBeVisible();
});

async function openOutsidePool(stack: DisposableStack, verified: boolean) {
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useSandboxControlPerson).mockReturnValue(verified);
  vi.mocked(useSandboxControlDefault).mockReturnValue(["outside", vi.fn()]);
  stack.defer(() => {
    vi.mocked(useSandboxControlPerson).mockReset();
    vi.mocked(useSandboxControlDefault).mockReset();
  });
  stack.use(vi.spyOn(enrolmentRpc, "pool")).mockResolvedValue({
    ok: true,
    value: {
      ...poolExample,
      bookings: [{ id: "outside-booking", hostId: "dev" }],
      me: { workspaces: [] },
      hosts: poolExample.hosts.map((host) => ({
        ...host,
        needsTemporaryAccount: true,
        workspaces: "off",
        policy: host.policy && { ...host.policy, control: ["inside", "outside"] },
      })),
    },
  });
  const book = stack.use(vi.spyOn(enrolmentRpc, "sandbox")).mockResolvedValue({
    ok: true,
    value: {
      id: "outside-booking",
      state: "running",
      control: "outside",
      temporaryAccount: true,
      taskId: null,
      place: null,
      waitSeconds: null,
      machineId: "sandbox",
      endsAt: null,
      reason: null,
    },
  });
  const { emit, screen } = await openTeam(stack, "/pool", null);
  await emit(state(["pool"], null));
  return { screen, book };
}

forEachViewport("Pool offers outside control when a temporary account is required", async (at) => {
  using stack = new DisposableStack();
  const { screen } = await openOutsidePool(stack, true);
  await using _screen = screen;
  await expect.element(page.getByText("No sign-ins in this sandbox")).toBeVisible();
  await expect.element(page.getByText(/Runs under a temporary account/)).toBeVisible();
  const choice = page.getByRole("combobox", { name: "Control mode" });
  await expect.element(choice).toHaveTextContent("From this machine");
  await expect
    .element(choice)
    .toHaveAccessibleDescription(
      "You have no seat on this machine, so the agent runs from your machine.",
    );
  await userEvent.click(choice);
  await expect
    .element(page.getByRole("option", { name: "Inside sandbox" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await at.screenshot();
});

it("shows the Pool default as text and omits the mode on an unconfirmed booking", async () => {
  using stack = new DisposableStack();
  const { screen, book } = await openOutsidePool(stack, false);
  await using _screen = screen;
  await expect.element(page.getByText("Control mode · From this machine")).toBeVisible();
  await expect
    .element(page.getByRole("combobox", { name: "Control mode" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Book sandbox" }).click();
  const launches = book.mock.calls
    .map(([, action]) => action)
    .filter((action) => action.kind === "launch");
  expect(launches).toEqual([
    { kind: "launch", hostId: "dev", size: "gpu", image: expect.any(String) },
  ]);
});

forEachViewport("a team room whose board posts to a private channel says so", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team", null);
  await using _screen = screen;
  stack.use(vi.spyOn(chatRpc, "run")).mockResolvedValue({ items: [], nextCursor: null });
  await emit({
    ...state([...ALL, "chat"], teamRead(TEAM())),
    chatFlags: ["channels"],
    boardChannels: { platform: null },
  });
  await page.getByRole("button", { name: "Platform menu" }).click();
  const note = page.getByText("A private channel").first();
  await expect.element(note).toBeVisible();
  expectUnclipped(note.element(), "the private channel note");
  await at.screenshot();
});

forEachViewport("the Team office lays out its map", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office", null);
  await using _screen = screen;
  const { people, sessions, agents } = crowd(12);
  vi.mocked(feedRpc.room).mockImplementation(async (_target, board) => ({
    sessions: board === "platform" ? sessions : [],
    nextCursor: null,
  }));
  await emit(
    state(
      ALL,
      teamRead({
        people,
        office: {
          ...office,
          summary: {
            ...office.summary,
            rooms: [{ board: "platform", active: 12, desks: 12, counts }],
            agents,
          },
        },
      }),
    ),
  );
  const map = page.getByRole("group", { name: /Office map/ });
  // Six sizes on a loaded runner: the first paint can take longer than the default second.
  await vi.waitFor(() => expect(deskLabels(map.element()).length).toBe(12), { timeout: 5000 });
  const main = document.querySelector('[role="main"]')!;
  const column = main.querySelector('[data-layout="team-wide"]')!;
  expectCentred(column, main, "the Team page");
  expectUnclipped(map.element(), "the office map");
  // The canvas frame lines up with the header's column, and the canvas fills the frame.
  const header = column.querySelector("header")!;
  expect(map.element().getBoundingClientRect().left).toBeCloseTo(
    header.getBoundingClientRect().left,
    0,
  );
  expect(map.element().getBoundingClientRect().right).toBeCloseTo(
    header.getBoundingClientRect().right,
    0,
  );
  const canvas = map.element().querySelector("canvas")!;
  await vi.waitFor(() => {
    const frame = map.element();
    expect(canvas.getBoundingClientRect().width).toBeCloseTo(frame.clientWidth, 0);
    expect(canvas.getBoundingClientRect().height).toBeCloseTo(frame.clientHeight, 0);
    const ratio = Math.min(
      at.deviceScaleFactor,
      4096 / Math.max(frame.clientWidth, frame.clientHeight),
    );
    expect(canvas.width).toBe(Math.floor(frame.clientWidth * ratio));
    expect(canvas.height).toBe(Math.floor(frame.clientHeight * ratio));
  });
  const context = canvas.getContext("2d")!;
  // What is painted fills the frame: the rooms use at least half its height or width, centred.
  await vi.waitFor(() => {
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    let left = width,
      right = 0,
      top = height,
      bottom = 0;
    for (let y = 0; y < height; y += 2)
      for (let x = 0; x < width; x += 2) {
        if (data[(y * width + x) * 4 + 3] === 0) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    const scale = width / canvas.clientWidth;
    expect(Math.abs(left - (width - right)) / scale, "rooms are centred").toBeLessThanOrEqual(48);
    expect(
      Math.max((right - left) / width, (bottom - top) / height),
      "the rooms scale with the canvas",
    ).toBeGreaterThan(0.5);
  });
  // Nothing on the stage touches anything it should not: room names, labels and the people they name.
  const stage = map.element();
  const labels = deskLabels(stage);
  const chips = chipsOf(stage);
  expectNoOverlap({ ...numbered("a label", labels), ...numbered("a room name", chips) });
  const zoom = page.getByRole("group", { name: "Zoom" }).element();
  expectNoOverlap({ ...numbered("a room name", chips), "the zoom group": zoom });
  for (const label of labels)
    for (const sprite of spritesOf(stage))
      expectNoOverlap({
        [`label ${label.getAttribute("aria-label")}`]: label,
        [`a ${sprite.dataset.officeSprite}`]: sprite,
      });
  for (const sprite of spritesOf(stage))
    for (const chip of chips)
      expectNoOverlap({ "a room name": chip, [`a ${sprite.dataset.officeSprite}`]: sprite });
  for (const control of [
    ...labels,
    ...chips.flatMap((c) => Array.from(c.querySelectorAll("button"))),
  ])
    expectUnclipped(control, "a stage control");
  expectClickable(page.getByRole("button", { name: "Zoom in" }).element(), "Zoom in");
  expectClickable(
    page.getByRole("button", { name: "List", exact: true }).element(),
    "the List switch",
  );
  await at.screenshot();
});

forEachViewport("the Team office opens with a small company", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office", null);
  await using _screen = screen;
  await emit(state(ALL, teamRead(TEAM())));
  const map = page.getByRole("group", { name: /Office map/ });
  await vi.waitFor(() => expect(deskLabels(map.element()).length).toBeGreaterThan(0), {
    timeout: 5000,
  });
  const main = document.querySelector('[role="main"]')!;
  expectCentred(main.querySelector('[data-layout="team-wide"]')!, main, "the Team page");
  expectUnclipped(map.element(), "the office map");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("the Team list lays out its card", async (at) => {
  using stack = new DisposableStack();
  const { screen } = await openCrowd(stack, "/team?view=list", 9);
  await using _screen = screen;
  const list = page.getByRole("list", { name: "Team members" });
  await vi.waitFor(() => expect(list.getByRole("listitem").elements().length).toBe(9));
  const main = document.querySelector('[role="main"]')!;
  const column = main.querySelector('[data-layout="page"]')!;
  expectCentred(column, main, "the Team page");
  const card = list.element().closest("section")!;
  expectUnclipped(card, "the list card");
  // The card stops at its content: nine rows and a header, not the height of the window.
  expect(card.getBoundingClientRect().height).toBeLessThan(48 * 9 + 41 + 4);
  expect(column.getBoundingClientRect().width).toBeLessThanOrEqual(1200 + 1);
  for (const row of list.getByRole("listitem").elements())
    expectUnclipped(row, "a person row", "x");
  await page.getByRole("switch", { name: "Group by room" }).click();
  await vi.waitFor(() => expect(list.element().textContent, "DEBUG grouped").toContain("Platform"));
  expectUnclipped(card, "the grouped list card");
  await at.screenshot();
});

forEachViewport(
  "the person panel opens beside the office, or over it in a narrow window",
  async (at) => {
    using stack = new DisposableStack();
    const { emit, screen } = await openCrowd(stack, "/team?view=office", 12);
    await using _screen = screen;
    const map = page.getByRole("group", { name: /Office map/ });
    await vi.waitFor(() => expect(deskLabels(map.element()).length).toBe(12), { timeout: 5000 });
    const before = map.element().getBoundingClientRect().width;
    await userEvent.click(map.getByRole("button", { name: /^Bo Brandt/ }));
    const panel = page.getByTestId("person-panel");
    await expect.element(panel.getByRole("heading", { name: /Bo Brandt/ })).toBeVisible();
    await expect.element(panel.getByText("Reviewing the invites")).toBeVisible();
    const docked = window.innerWidth > 980;
    const frame = panel.element().getBoundingClientRect();
    expect(frame.width).toBeGreaterThan(0);
    expectUnclipped(panel.element(), "the person panel", "x");
    if (docked) {
      // The canvas refits to what the panel leaves, and the panel does not cover it.
      await vi.waitFor(() =>
        expect(map.element().getBoundingClientRect().right).toBeLessThanOrEqual(frame.left + 1),
      );
      expect(map.element().getBoundingClientRect().width).toBeLessThanOrEqual(before);
    }
    expectNoPageScroll();
    await at.screenshot();
    await userEvent.keyboard("{Escape}");
    await expect.element(panel).not.toBeInTheDocument();
    await emit(state(ALL, teamRead(TEAM())));
  },
);

forEachViewport("the Team empty states lay out above the canvas", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openTeam(stack, "/team?view=office", null);
  await using _screen = screen;
  const me = { ...TEAM().people[0]!, machines: [], sessions: [] };
  await emit(
    state(
      ALL,
      teamRead({
        people: [me],
        office: { ...office, summary: { ...office.summary, people: { total: 1 } } },
      }),
    ),
  );
  const line = page.getByText("Only you so far.");
  await expect.element(line).toBeVisible();
  const quiet = line.element().closest('[data-slot="quiet-line"]')!;
  const map = page.getByRole("group", { name: /Office map/ }).element();
  expectNoOverlap({ "the empty-state line": quiet, "the office map": map });
  expectUnclipped(quiet, "the empty-state line");
  await page.getByRole("button", { name: "Invite people" }).click();
  await expect.element(page.getByText("Relay address")).toBeVisible();
  expectUnclipped(page.getByText("Relay address").element(), "the invite popover");
  await at.screenshot();
});
