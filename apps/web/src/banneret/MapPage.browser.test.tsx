import appCss from "../index.css?inline";
import {
  EnvironmentId,
  type BanneretEnrolmentView,
  type BanneretFeedMapRead,
  type BanneretFeedState,
  type BanneretMap,
  type BanneretMapItem,
  type BanneretMapEntry,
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

import { act, render } from "../../test/render";
import { Sidebar, SidebarProvider } from "../components/ui/sidebar";
import { usePrimaryEnvironmentId } from "../state/environments";
import { storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { EnterpriseSidebarRows } from "./EnterpriseSidebarRows";
import { MapPage } from "./MapPage";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { setCompanySearchAvailable, useCompanySearchStore } from "./companySearchStore";
import { FILTER_MEMORY_KEY } from "./filterMemory";
import { TaskDialogHost } from "./TaskDialog";
import { openTaskDialog } from "./taskStore";
import { useWorkspacesStore } from "./workspacesStore";
import {
  expectCentred,
  expectClickable,
  expectNoOverlap,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
} from "./test/viewports";
import { keepBrowserStorage } from "./test/browserStorage";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../state/environments", { spy: true });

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

const task = (id: string, title: string, key: string) => ({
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
});

const item = (
  id: string,
  stageId: string,
  title: string,
  status: string,
  statusWhy: string,
  extra: Partial<BanneretMapItem> = {},
): BanneretMapItem => ({
  id,
  stageId,
  title,
  status,
  statusWhy,
  restsOn: [],
  blockedBy: [],
  ...extra,
});

/** One item per status; stages listed out of order, and one stage with nothing in it. */
const MAP = (): BanneretMap => ({
  state: "ok",
  notMeasured: [],
  stages: [
    { id: "s2", title: "Social", order: 20 },
    { id: "s3", title: "Later", order: 30 },
    { id: "s1", title: "Foundations", order: 10 },
  ],
  items: [
    item("sign-in", "s1", "Sign-in page", "checked", "A founder checked it after the merge.", {
      task: task("t_signin", "Sign-in page", "39"),
    }),
    item("search", "s1", "Search", "built", "The pull request merged.", {
      task: task("t_search", "Search", "40"),
    }),
    item("old-idea", "s1", "Old idea", "ruled_dead", "The issue was closed as not planned."),
    item("invites", "s2", "Guild invites", "sent_back", "Review asked for changes.", {
      task: task("t_invites", "Guild invites", "42"),
      restsOn: ["sign-in"],
    }),
    item("profile", "s2", "Profile blocks", "needs_you", "bo-example has been quiet for 7 hours.", {
      task: task("t_profile", "Profile blocks", "47"),
    }),
    item(
      "rate-limits",
      "s2",
      "Rate limits",
      "blocked",
      'Blocked by "Profile blocks", which needs you.',
      { restsOn: ["profile"], blockedBy: ["profile"] },
    ),
    // Propagation: Polish names the blocked item it rests on, not the root cause.
    item("polish", "s2", "Polish", "blocked", 'Blocked by "Rate limits", which is blocked.', {
      restsOn: ["rate-limits", "sign-in"],
      blockedBy: ["rate-limits"],
    }),
    item("docs", "s2", "Docs", "planned", "In the stage plan."),
  ],
  counters: {
    byStatus: {
      checked: 1,
      built: 1,
      ruled_dead: 1,
      sent_back: 1,
      needs_you: 1,
      blocked: 2,
      planned: 1,
    },
    byStage: {
      s1: { checked: 1, built: 1, ruled_dead: 1 },
      s2: { sent_back: 1, needs_you: 1, blocked: 2, planned: 1 },
      s3: {},
    },
  },
});

const mapRead = (
  value: BanneretMap | null,
  extra: Partial<BanneretFeedMapRead> = {},
): BanneretFeedMapRead => ({
  value,
  fetchedAt: "2026-11-26T10:00:00.000Z",
  atWork: [],
  restsOn: true,
  checked: true,
  ...extra,
});

const state = (sections: string[], map: BanneretFeedMapRead | null): BanneretFeedState => ({
  joined: true,
  live: true,
  since: "2026-11-26T09:59:00.000Z",
  sectionsKnown: true,
  sections,
  needsCount: null,
  revision: 1,
  board: null,
  map,
  feed: null,
  graveyard: null,
  team: null,
});

function setup() {
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [enterprise],
    activeId: WORKSPACE_ID,
    dialog: null,
  });
  useEnrolmentStore.setState({ views: {} });
  useRelayFeedStore.setState({ feeds: {} });
  sessionStorage.removeItem(FILTER_MEMORY_KEY);
  openTaskDialog(null);
  storeEnrolmentView(LOCAL, configured);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(LOCAL);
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

function Shell({ layout = false }: { readonly layout?: boolean }) {
  const links = (
    <nav aria-label="Sidebar">
      <EnterpriseSidebarRows />
    </nav>
  );
  return (
    <SidebarProvider>
      {layout ? (
        <Sidebar collapsible="none" className="shrink-0">
          {links}
        </Sidebar>
      ) : (
        links
      )}
      <Outlet />
      <TaskDialogHost />
    </SidebarProvider>
  );
}

/** `size: null` keeps the window as it is, for a layout test at its matrix size. */
async function openMap(
  stack: DisposableStack,
  path = "/map",
  size: { readonly width: number; readonly height: number } | null = { width: 1600, height: 900 },
) {
  if (size) await page.viewport(size.width, size.height);
  // The page saves its view and filters.
  stack.use(keepBrowserStorage());
  if (size === null) {
    const { available } = useCompanySearchStore.getState();
    setCompanySearchAvailable(true);
    stack.defer(() => setCompanySearchAvailable(available));
  }
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const harness = setup();
  const root = createRootRoute({ component: () => <Shell layout={size === null} /> });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Home</p> }),
      createRoute({ getParentRoute: () => root, path: "/map", component: MapPage }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    disableGlobalCatchBoundary: true,
  });
  const screen = await render(<RouterProvider router={router} />, { router: false });
  await vi.waitFor(() => expect(harness.subscribe).toHaveBeenCalled());
  return { ...harness, router, screen };
}

const sidebar = () => page.getByRole("navigation", { name: "Sidebar" });
const itemRow = (id: string, scope: ParentNode = document) =>
  scope.querySelector<HTMLElement>(`[data-item-id="${id}"]`);
const cardOf = (id: string) => itemRow(id)?.querySelector<HTMLElement>("[data-slot=map-item]");
const legend = () => document.querySelector('[aria-label="Status legend"]')!;
const countIn = (scope: Element, status: string) =>
  scope.querySelector(`li[data-status="${status}"] [data-count]`)?.textContent;
const stageRow = (title: string) =>
  document.querySelector<HTMLElement>(`li[data-stage-id][aria-label="${title}"]`)!;
const viewToggle = (name: string) => page.getByRole("button", { name, exact: true });
const picker = () => page.getByRole("combobox", { name: /^Item:/ });
const node = (id: string) =>
  document.querySelector<HTMLElement>(`[data-slot="graph-node"][data-item-id="${id}"]`);
const centre = () =>
  document.querySelector<HTMLElement>('[data-slot="graph-node"][data-side="centre"]');
const nodeIds = () =>
  [...document.querySelectorAll("[data-slot=graph-node]")]
    .map((entry) => entry.getAttribute("data-item-id")!)
    .toSorted();
const sideIds = (side: string) =>
  [...document.querySelectorAll(`[data-slot=graph-node][data-side="${side}"]`)].map((entry) =>
    entry.getAttribute("data-item-id"),
  );
const edge = (key: string) => {
  const [from, to] = key.split(">");
  return document.querySelector<SVGPathElement>(
    `path[data-slot="graph-edge"][data-from="${from}"][data-to="${to}"]`,
  );
};
const edges = () =>
  Object.fromEntries(
    [...document.querySelectorAll('path[data-slot="graph-edge"][data-from]')].map((path) => [
      `${path.getAttribute("data-from")}>${path.getAttribute("data-to")}`,
      path.getAttribute("data-blocking"),
    ]),
  );
const bubbles = () => [...document.querySelectorAll("[data-slot=stage-bubble]")];
const bubble = (id: string) =>
  document.querySelector<SVGGElement>(`[data-slot="stage-bubble"][data-stage-id="${id}"]`);

async function pick(title: string) {
  await userEvent.click(picker());
  await userEvent.fill(page.getByRole("combobox", { name: "Search items" }), title);
  await userEvent.click(page.getByRole("option", { name: new RegExp(`^${title}`) }));
}

const mapMain = () => document.querySelector('[role="main"]')!;
const mapPage = () => mapMain().querySelector('[data-layout="page"]')!;

describe("Enterprise build map", () => {
  it("narrows the map to the items a text filter matches, kept in the URL", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack, "/map?q=blocks");
    await using _screen = screen;
    await emit(state(["map"], mapRead(MAP())));
    await expect.element(page.getByLabelText("Filter the map")).toHaveValue("blocks");
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll("[data-item-id]")].map((row) =>
          row.getAttribute("data-item-id"),
        ),
      ).toEqual(["profile"]),
    );
    // A stage with no match is hidden.
    expect(
      [...document.querySelectorAll("li[data-stage-id] h2")].map((h) => h.textContent),
    ).toEqual(["Social"]);

    await userEvent.fill(page.getByLabelText("Filter the map"), "nothing like it");
    await vi.waitFor(() => expect(router.state.location.search).toEqual({ q: "nothing like it" }));
    await expect.element(page.getByText("Nothing on the map matches this filter.")).toBeVisible();
    await userEvent.fill(page.getByLabelText("Filter the map"), "");
    await vi.waitFor(() => expect(document.querySelectorAll("[data-item-id]")).toHaveLength(8));
    expect(router.state.location.search).toEqual({});
  });

  it("draws stage rows on a spine with progress, compact items and the counted legend", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack, "/");
    await using _screen = screen;
    await emit(state(["today", "map"], mapRead(MAP())));

    await userEvent.click(sidebar().getByRole("button", { name: "Map" }));
    expect(router.state.location.pathname).toBe("/map");
    await expect.element(page.getByText("Old idea")).toBeVisible();
    await expect.element(page.getByRole("heading", { level: 1, name: "Build map" })).toBeVisible();
    expect(document.querySelector("header p")?.textContent).toBe(
      "8 items in 3 stages · 2 built · 2 blocked",
    );

    const stages = [...document.querySelectorAll("li[data-stage-id] h2")].map(
      (heading) => heading.textContent,
    );
    expect(stages).toEqual(["Foundations", "Social", "Later"]);
    expect(
      [...stageRow("Foundations").querySelectorAll("[data-item-id]")].map((row) =>
        row.getAttribute("data-item-id"),
      ),
    ).toEqual(["sign-in", "search", "old-idea"]);

    // Built plus checked out of every item that is not dropped; the spine marks each stage.
    expect(stageRow("Foundations").querySelector("[data-progress]")?.textContent).toBe("2/2 built");
    expect(stageRow("Social").querySelector("[data-progress]")?.textContent).toBe("0/5 built");
    expect(stageRow("Later").textContent).toContain("Nothing planned in this stage.");
    expect(stageRow("Later").querySelector("[data-progress]")).toBeNull();
    expect(
      [...document.querySelectorAll("li[data-stage-id]")].map((row) =>
        row.getAttribute("data-spine"),
      ),
    ).toEqual(["done", "current", "todo"]);

    // Each card has its status icon and word, but never the relay's reason as text.
    for (const [id, status] of [
      ["old-idea", "ruled_dead"],
      ["sign-in", "checked"],
      ["invites", "sent_back"],
      ["profile", "needs_you"],
      ["rate-limits", "blocked"],
      ["search", "built"],
      ["docs", "planned"],
    ] as const) {
      expect(cardOf(id)?.getAttribute("data-status")).toBe(status);
    }
    expect(cardOf("search")!.textContent).toContain("Built, needs a check");
    expect(document.querySelector('[role="main"]')!.textContent).not.toContain(
      "The pull request merged.",
    );
    await userEvent.hover(cardOf("search")!);
    await expect.element(page.getByText("The pull request merged.")).toBeVisible();

    expect(countIn(legend(), "needs_you")).toBe("1");
    expect(countIn(legend(), "blocked")).toBe("2");
    expect(countIn(legend(), "checked")).toBe("1");
    expect(countIn(legend(), "planned")).toBe("1");

    // Without the sign-off rule the legend leaves Checked out.
    await emit(state(["map"], mapRead(MAP(), { checked: false })));
    await vi.waitFor(() => expect(legend().querySelector('[data-status="checked"]')).toBeNull());
  });

  it("keeps the check on a stage built ahead of the current one, with no fill and a hint", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack);
    await using _screen = screen;
    const built = (id: string, stageId: string) => item(id, stageId, id, "built", "Merged.");
    const map: BanneretMap = {
      state: "ok",
      notMeasured: [],
      stages: [
        { id: "a", title: "First", order: 1 },
        { id: "b", title: "Second", order: 2 },
        { id: "c", title: "Third", order: 3 },
      ],
      items: [built("one", "a"), item("two", "b", "two", "planned", "Open."), built("three", "c")],
      counters: {
        byStatus: { built: 2, planned: 1 },
        byStage: { a: { built: 1 }, b: { planned: 1 }, c: { built: 1 } },
      },
    };
    await emit(state(["map"], mapRead(map)));
    await expect.element(page.getByText("three")).toBeVisible();
    expect(
      [...document.querySelectorAll("li[data-stage-id]")].map((row) =>
        row.getAttribute("data-spine"),
      ),
    ).toEqual(["done", "current", "ahead"]);
    // The line fills through the done stage only.
    const line = (title: string) => getComputedStyle(stageRow(title), "::before").backgroundColor;
    expect(line("Third")).toBe(line("Second"));
    expect(line("First")).not.toBe(line("Second"));
    // The node keeps its check, and says why on hover and to a screen reader.
    const node = page.getByRole("img", { name: "Built ahead of an earlier stage" });
    expect(node.element().querySelector("svg")).not.toBeNull();
    expect(stageRow("First").querySelector('[role="img"]')).toBeNull();
    await userEvent.hover(node);
    await expect.element(page.getByText("Built ahead of an earlier stage")).toBeVisible();
  });

  it("says which item blocks a blocked one, and the relay's reason on hover", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack);
    await using _screen = screen;
    const map = MAP();
    const items = map.items.map((entry) =>
      entry.id === "polish" ? { ...entry, blockedBy: ["rate-limits", "profile", "ghost"] } : entry,
    );
    await emit(state(["map"], mapRead({ ...map, items })));
    await expect.element(page.getByText("Rate limits")).toBeVisible();
    const note = (id: string) => itemRow(id)!.querySelector("[data-slot=map-item-note]");
    expect(note("rate-limits")?.textContent).toBe("Blocked by Profile blocks");
    expect(itemRow("rate-limits")!.getAttribute("data-blocked-by")).toBe("profile");
    // The dependant names its direct blocker, not the root cause, and how many more.
    expect(note("polish")?.textContent).toBe("Blocked by Rate limits and 2 more");
    expect(note("profile")).toBeNull();
    await userEvent.hover(cardOf("rate-limits")!);
    await expect
      .element(
        page.getByText('Not on the board yet. Blocked by "Profile blocks", which needs you.'),
      )
      .toBeVisible();
  });

  it("centres the neighbourhood on an item, with blockers left, dependants right and amber blocking arrows", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack);
    await using _screen = screen;
    await emit(state(["map"], mapRead(MAP())));
    await userEvent.click(viewToggle("Neighbourhood"));
    await expect.element(viewToggle("Neighbourhood")).toHaveAttribute("aria-pressed", "true");
    expect(router.state.location.search).toEqual({ view: "neighbourhood" });

    // The first item that rests on something is the default centre.
    await expect.element(picker()).toHaveTextContent("Guild invites");
    expect(centre()?.getAttribute("data-item-id")).toBe("invites");

    await pick("Rate limits");
    await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("rate-limits"));
    expect(router.state.location.search).toEqual({ view: "neighbourhood", item: "rate-limits" });
    expect(sideIds("up")).toEqual(["profile"]);
    expect(sideIds("down")).toEqual(["polish"]);
    // Blocker to dependant; the root cause is amber and solid, the blocked link amber and dashed.
    expect(edges()).toEqual({ "profile>rate-limits": "root", "rate-limits>polish": "chain" });
    const stroke = (key: string) => getComputedStyle(edge(key)!).strokeDasharray;
    expect(stroke("profile>rate-limits")).toBe("none");
    expect(stroke("rate-limits>polish")).not.toBe("none");

    // Polish rests on Rate limits (blocked) and Sign-in page (checked, so not blocking).
    await pick("Polish");
    await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("polish"));
    expect(edges()).toEqual({
      "profile>rate-limits": "root",
      "rate-limits>polish": "chain",
      "sign-in>polish": null,
    });
    expect(getComputedStyle(edge("sign-in>polish")!).stroke).not.toBe(
      getComputedStyle(edge("profile>rate-limits")!).stroke,
    );
    expect(node("profile")?.getAttribute("data-side")).toBe("up");
    expect(Number(node("profile")!.style.getPropertyValue("--x").replace("px", ""))).toBeLessThan(
      Number(node("rate-limits")!.style.getPropertyValue("--x").replace("px", "")),
    );
  });

  it("opens a node one hop further, closes it again, and keeps both in the URL", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack, "/map?view=neighbourhood&item=e");
    await using _screen = screen;
    const chain: BanneretMap = {
      ...MAP(),
      stages: [{ id: "s1", title: "Foundations", order: 1 }],
      items: ["a", "b", "c", "d", "e", "f", "g"].map((id, index, ids) =>
        item(id, "s1", `Step ${id}`, "planned", "Open.", {
          restsOn: index === 0 ? [] : [ids[index - 1]!],
        }),
      ),
    };
    await emit(state(["map"], mapRead(chain)));
    await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("e"));
    expect(nodeIds()).toEqual(["c", "d", "e", "f", "g"]);

    const expander = page.getByRole("button", { name: "Show 1 more that Step c rests on" });
    await userEvent.click(expander);
    await vi.waitFor(() => expect(nodeIds()).toEqual(["b", "c", "d", "e", "f", "g"]));
    expect(router.state.location.search).toEqual({ view: "neighbourhood", item: "e", open: "c" });
    await userEvent.click(page.getByRole("button", { name: "Show 1 more that Step b rests on" }));
    await vi.waitFor(() => expect(nodeIds()).toEqual(["a", "b", "c", "d", "e", "f", "g"]));
    expect(router.state.location.search).toMatchObject({ open: "c,b" });

    await userEvent.click(page.getByRole("button", { name: "Hide what is that Step c rests on" }));
    await vi.waitFor(() => expect(nodeIds()).toEqual(["c", "d", "e", "f", "g"]));
    expect(router.state.location.search).toMatchObject({ open: "b" });

    // The target button centres on a node and starts its neighbourhood afresh.
    await userEvent.click(page.getByRole("button", { name: "Centre on Step g" }));
    await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("g"));
    expect(router.state.location.search).toEqual({ view: "neighbourhood", item: "g" });
    // A node without a task centres on it when clicked.
    await userEvent.click(node("f")!.querySelector("button")!);
    await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("f"));
  });

  it("opens the task of a node that has one, reachable by keyboard", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack, "/map?view=neighbourhood&item=polish");
    await using _screen = screen;
    await emit(state(["map"], mapRead(MAP())));
    await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("polish"));
    const signIn = page.getByRole("button", { name: /^Sign-in page, Checked\./ });
    await expect.element(signIn).toBeVisible();
    expect(signIn.element().getAttribute("aria-label")).toContain("Opens its task");
    (signIn.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("heading", { name: "Sign-in page" })).toBeVisible();
    expect(document.querySelector('[data-task-panel="t_signin"]')).not.toBeNull();
  });

  it("shows stages as bubbles in plan order, sized and ringed by status, and expands one", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack);
    await using _screen = screen;
    const longName = "Later deployment and monitoring across all machines";
    const map = MAP();
    await emit(
      state(
        ["map"],
        mapRead({
          ...map,
          stages: map.stages.map((stage) =>
            stage.id === "s3" ? { ...stage, title: longName } : stage,
          ),
        }),
      ),
    );
    await userEvent.click(viewToggle("Stages"));
    await vi.waitFor(() => expect(bubbles()).toHaveLength(3));
    expect(router.state.location.search).toEqual({ view: "stages" });
    expect(bubbles().map((bubble) => bubble.getAttribute("data-stage-id"))).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
    const radius = (id: string) =>
      Number(bubble(id)!.querySelector("[data-slot=bubble-hull]")!.getAttribute("r"));
    expect(radius("s2")).toBeGreaterThan(radius("s1"));
    expect(radius("s1")).toBeGreaterThan(radius("s3"));
    const ring = (id: string) =>
      [...bubble(id)!.querySelectorAll("[data-slot=bubble-ring]")].map((segment) =>
        segment.getAttribute("data-status"),
      );
    expect(ring("s1")).toEqual(["checked", "built"]);
    expect(ring("s2")).toEqual(["sent_back", "needs_you", "blocked", "planned"]);
    expect(bubble("s2")!.querySelectorAll("[data-slot=bubble-dot]")).toHaveLength(5);
    expect(bubble("s2")!.getAttribute("aria-label")).toContain(
      "Stage 2, Social: 5 items, 0 of 5 built.",
    );
    // The link between Foundations and Social does not block; it is drawn once.
    expect(
      [...document.querySelectorAll("[data-slot=stage-bundle]")].map((path) => [
        path.getAttribute("data-from"),
        path.getAttribute("data-to"),
        path.hasAttribute("data-blocking"),
      ]),
    ).toEqual([["s1", "s2", false]]);

    const inside = bubble("s2")!.querySelectorAll("[data-slot=bubble-title] tspan");
    expect(inside).toHaveLength(2);
    expect(Number(inside[1]!.getAttribute("y"))).toBeLessThan(radius("s2"));
    const lines = bubble("s3")!.querySelectorAll("[data-slot=bubble-title] tspan");
    expect([...lines].map((line) => line.textContent).join(" ")).toBe("3. " + longName);
    (bubble("s3") as unknown as HTMLElement).focus();
    await expect.element(page.getByRole("tooltip")).toHaveTextContent(longName);

    const legend = page.getByRole("list", { name: "Stage legend" });
    await userEvent.click(legend.getByRole("button", { name: /Foundations/ }));
    await vi.waitFor(() =>
      expect(router.state.location.search).toEqual({ view: "stages", stage: "s1" }),
    );
    await act(() => router.navigate({ to: "/" }));
    await userEvent.click(sidebar().getByRole("button", { name: "Map" }));
    await vi.waitFor(() => expect(bubble("s1")?.getAttribute("aria-pressed")).toBe("true"));

    // Keyboard: Enter expands a stage, and its items open their neighbourhood.
    (bubble("s2") as unknown as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(bubble("s2")!.getAttribute("aria-pressed")).toBe("true"));
    expect(router.state.location.search).toEqual({ view: "stages", stage: "s2" });
    const panel = page.getByRole("region", { name: "Social" });
    await expect.element(panel).toBeVisible();
    expect(
      [...panel.element().querySelectorAll("[data-item-id]")].map((row) =>
        row.getAttribute("data-item-id"),
      ),
    ).toEqual(["invites", "profile", "rate-limits", "polish", "docs"]);
    await userEvent.click(panel.element().querySelector('[data-item-id="docs"] button')!);
    await vi.waitFor(() =>
      expect(router.state.location.search).toEqual({
        view: "neighbourhood",
        item: "docs",
        stage: "s2",
      }),
    );
    expect(centre()?.getAttribute("data-item-id")).toBe("docs");
    await expect
      .element(page.getByText("Docs rests on nothing and nothing rests on it."))
      .toBeVisible();

    // Back restores the stage; a second press on the bubble closes it.
    router.history.back();
    await vi.waitFor(() => expect(bubble("s2")?.getAttribute("aria-pressed")).toBe("true"));
    await userEvent.click(page.getByRole("button", { name: "Close stage" }));
    await vi.waitFor(() => expect(router.state.location.search).toEqual({ view: "stages" }));
  });

  it("opens the neighbourhood when an item is picked in the List", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack);
    await using _screen = screen;
    await emit(state(["map"], mapRead(MAP())));
    await userEvent.click(cardOf("polish")!);
    await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("polish"));
    expect(router.state.location.search).toEqual({ view: "neighbourhood", item: "polish" });
    expect(page.getByRole("dialog").elements()).toHaveLength(0);
  });

  it("plays its one entrance only when motion is welcome", async () => {
    using stack = new DisposableStack();
    const real = window.matchMedia.bind(window);
    const reduce = vi.spyOn(window, "matchMedia").mockImplementation((query: string) =>
      query === "(prefers-reduced-motion: reduce)"
        ? ({
            ...real(query),
            matches: true,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          } as MediaQueryList)
        : real(query),
    );
    stack.defer(() => reduce.mockRestore());
    const { emit, screen } = await openMap(stack, "/map?view=stages");
    await using _screen = screen;
    await emit(state(["map"], mapRead(MAP())));
    await vi.waitFor(() => expect(bubbles()).toHaveLength(3));
    const canvas = document.querySelector<SVGElement>('[data-layout="stage-bubbles"]')!;
    expect(canvas.getAttribute("data-motion")).toBe("off");
    expect(getComputedStyle(canvas).animationName).toBe("none");
  });

  it("rings an item whose task has a live agent session in the work file", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack);
    await using _screen = screen;
    await emit(state(["map"], mapRead(MAP(), { atWork: ["t_profile"] })));
    await expect.element(page.getByText("Profile blocks")).toBeVisible();
    const ringed = [...document.querySelectorAll("[data-at-work]")].map((row) =>
      row.getAttribute("data-item-id"),
    );
    expect(ringed).toEqual(["profile"]);
    expect(itemRow("profile")!.querySelector("[data-slot=at-work]")?.className).toContain("ring-2");
    expect(itemRow("profile")!.textContent).toContain("agent at work");
    expect(countIn(legend(), "needs_you")).toBe("1");
    expect(legend().querySelector("[data-slot=legend-at-work] [data-count]")?.textContent).toBe(
      "1",
    );
  });

  it("opens the Task tab from an item when the relay offers no neighbourhood", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack);
    await using _screen = screen;
    await emit(state(["map"], mapRead(MAP(), { restsOn: false })));
    await expect.element(page.getByText("Polish")).toBeVisible();

    expect(itemRow("polish")!.querySelector("button")).toBeNull();
    expect(itemRow("rate-limits")!.querySelector("button")).toBeNull();
    const inert = cardOf("polish")!;
    expect(getComputedStyle(inert).cursor).toBe("auto");
    expect(getComputedStyle(inert).borderStyle).toBe("dashed");
    const clickable = cardOf("invites")!;
    expect(clickable.tagName).toBe("BUTTON");
    expect(getComputedStyle(clickable).cursor).toBe("pointer");
    expect(clickable.textContent).toContain("#42");

    await userEvent.click(clickable);
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("heading", { name: "Guild invites" })).toBeVisible();
    expect(document.querySelector('[data-task-panel="t_invites"]')).not.toBeNull();
  });

  it("gates the row and the view switch, and says when the plan is empty or not measured", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack);
    await using _screen = screen;

    await emit(state(["today"], null));
    await expect.element(sidebar().getByRole("button", { name: "Today" })).toBeVisible();
    expect(sidebar().getByRole("button", { name: "Map" }).elements()).toHaveLength(0);
    await expect
      .element(page.getByText("Example Company does not offer a build map."))
      .toBeVisible();

    await emit(state(["today", "map"], null));
    await expect.element(sidebar().getByRole("button", { name: "Map" })).toBeVisible();
    await expect.element(page.getByText("Loading…")).toBeVisible();

    // Without the rests_on flag there is no Neighbourhood view; Stages needs only the plan.
    await emit(state(["map"], mapRead(MAP(), { restsOn: false })));
    await expect.element(page.getByText("Polish")).toBeVisible();
    expect(viewToggle("Neighbourhood").elements()).toHaveLength(0);
    await expect.element(viewToggle("Stages")).toBeVisible();
    await emit(state(["map"], mapRead(MAP())));
    await expect.element(viewToggle("Neighbourhood")).toBeVisible();

    const empty: BanneretMap = {
      state: "ok",
      notMeasured: [],
      stages: [],
      items: [],
      counters: { byStatus: {}, byStage: {} },
    };
    await emit(state(["map"], mapRead(empty)));
    await expect.element(page.getByText("This relay has no build plan yet.")).toBeVisible();
    expect(
      page.getByText("This relay has no build plan yet.").element().closest("[data-slot]"),
    ).toHaveAttribute("data-slot", "quiet-line");
    expect(viewToggle("Neighbourhood").elements()).toHaveLength(0);
    expect(viewToggle("Stages").elements()).toHaveLength(0);

    await emit(
      state(
        ["map"],
        mapRead({
          ...empty,
          state: "not_measured",
          notMeasured: [
            {
              source: "stage_plan",
              reason: "malformed",
              since: "2026-11-26T10:00:00.000Z",
              detail: `Items a and b rest on each other, so the plan has a cycle. ${HOSTILE}`,
            },
          ],
        }),
      ),
    );
    const note = page.getByTestId("map-not-measured");
    await expect.element(note).toBeVisible();
    expect(note.element().textContent).toContain("the build plan breaks a rule");
    expect(note.element().querySelector("[data-detail]")?.textContent).toBe(
      `Items a and b rest on each other, so the plan has a cycle. ${HOSTILE}`,
    );
    expect(note.element().querySelector("img")).toBeNull();
    expect(page.getByText("This relay has no build plan yet.").elements()).toHaveLength(0);

    // The relay is away: the last good map stays, with its age.
    await emit(
      state(
        ["map"],
        mapRead(MAP(), {
          problem: { message: "Cannot reach Example Company.", since: "2026-11-26T10:05:00.000Z" },
        }),
      ),
    );
    const statusText = () => document.querySelector('[role="status"]')?.textContent ?? "";
    await vi.waitFor(() => expect(statusText()).toContain("Cannot reach Example Company."));
    expect(statusText()).toContain("Showing what Example Company said");
    await expect.element(page.getByText("Polish")).toBeVisible();
  });

  it("renders a hostile title and reason as inert text and never links a javascript: url", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack);
    await using _screen = screen;
    const evil = item("evil", "s1", HOSTILE, "planned", HOSTILE, {
      task: {
        id: "t_evil",
        title: HOSTILE,
        ref: {
          tracker: "github",
          host: "github.com",
          scope: "example-org/example-app",
          key: "9",
          url: "javascript:window.__pwned=1",
        },
        openedAt: "2026-11-20T09:00:00.000Z",
        closedAt: null,
      },
    });
    const map = MAP();
    await emit(
      state(
        ["map"],
        mapRead({
          ...map,
          stages: [{ id: "s1", title: HOSTILE, order: 1 }],
          items: [evil, item("plain", "s1", HOSTILE, "planned", HOSTILE, { restsOn: ["evil"] })],
        }),
      ),
    );
    await vi.waitFor(() => expect(itemRow("evil")).not.toBeNull());
    for (const id of ["evil", "plain"]) {
      const row = itemRow(id)!;
      expect(row.textContent).toContain(HOSTILE);
      expect(row.querySelector("img")).toBeNull();
      expect(row.querySelector("a")).toBeNull();
    }
    expect(document.querySelector('[role="main"] img')).toBeNull();
    await userEvent.click(viewToggle("Neighbourhood"));
    await expect.element(picker()).toBeVisible();
    await userEvent.click(viewToggle("Stages"));
    await vi.waitFor(() => expect(bubbles()).toHaveLength(1));
    expect(document.querySelector('[role="main"] img')).toBeNull();
    expect(document.querySelector('[role="main"] a')).toBeNull();
    expect((window as { __pwned?: unknown }).__pwned).toBeUndefined();
  });
});

const emptyPlan: BanneretMap = {
  state: "ok",
  notMeasured: [],
  stages: [],
  items: [],
  counters: { byStatus: {}, byStage: {} },
};

const planEntries = (): BanneretMapEntry[] => {
  const entry = (id: string, title: string, map: BanneretMap | null): BanneretMapEntry => ({
    id,
    title,
    location: { source: "file", path: `/plans/${id}.json` },
    map,
  });
  const blocker = "accounts:sign-in";
  return [
    entry("accounts", "Accounts", {
      ...emptyPlan,
      stages: [{ id: "s1", title: "Access", order: 1 }],
      items: [item("sign-in", "s1", "Sign-in screen", "needs_you", "Needs a decision.")],
      counters: { byStatus: { needs_you: 1 }, byStage: { s1: { needs_you: 1 } } },
    }),
    entry("reports", "Reports", {
      ...emptyPlan,
      stages: [{ id: "s1", title: "Reports access", order: 1 }],
      items: [
        item("permissions", "s1", "Report permissions", "blocked", "Waiting for sign-in.", {
          restsOn: [blocker],
          blockedBy: [blocker],
        }),
      ],
      counters: { byStatus: { blocked: 1 }, byStage: { s1: { blocked: 1 } } },
    }),
    entry("billing", "Billing", {
      ...emptyPlan,
      state: "not_measured",
      notMeasured: [
        {
          source: "stage_plan",
          reason: "malformed",
          detail: "Item costs rests on accounts:missing.",
          since: "2026-11-26T10:00:00Z",
        },
      ],
    }),
    entry("delivery", "Delivery", null),
    entry("help", "Help", {
      ...emptyPlan,
      state: "partial",
      notMeasured: [
        { source: "tracker_issues", reason: "unreachable", since: "2026-11-26T10:00:00Z" },
      ],
      stages: [{ id: "s1", title: "Help pages", order: 1 }],
      items: [item("guide", "s1", "Quick guide", "planned", "Planned.")],
      counters: { byStatus: { planned: 1 }, byStage: { s1: { planned: 1 } } },
    }),
  ];
};
const multi = (maps: BanneretMapEntry[]) => state(["map"], mapRead(null, { maps }));
const buildPicker = () => page.getByRole("combobox", { name: /^Build plan:/ });

describe("Several build maps", () => {
  it("searches plans with the keyboard, labels health and follows a blocker into the other plan", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack);
    await using _screen = screen;
    await emit(multi(planEntries()));
    await expect.element(buildPicker()).toHaveAccessibleName("Build plan: Accounts");
    await expect.element(buildPicker()).toHaveAccessibleDescription("OK");
    (buildPicker().element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const search = page.getByRole("combobox", { name: "Search plans" });
    await expect.element(search).toHaveFocus();
    const options = page.getByRole("option");
    expect(options.elements().map((option) => option.textContent)).toEqual([
      "Accounts",
      "Reports",
      "Billing",
      "Delivery",
      "Help",
    ]);
    await expect
      .element(page.getByRole("option", { name: /Accounts/ }).getByRole("img", { name: "OK" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /Billing/ }).getByRole("img", { name: "Broken" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /Help/ }).getByRole("img", { name: "Partial" }))
      .toBeVisible();

    await userEvent.keyboard("zz");
    await expect.element(page.getByText("No plans match.")).toBeVisible();
    await userEvent.fill(search, "report");
    await vi.waitFor(() => expect(options.elements()).toHaveLength(1));
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(buildPicker()).toHaveAccessibleName("Build plan: Reports");
    await expect.element(page.getByText("Blocked by Sign-in screen · Accounts")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: /^Report permissions/ }));
    await userEvent.click(
      page.getByRole("button", { name: "Blocked by Sign-in screen · Accounts", exact: true }),
    );
    await expect
      .element(page.getByRole("region", { name: "Neighbourhood of Sign-in screen" }))
      .toBeVisible();
    expect(router.state.location.search).toMatchObject({ plan: "accounts", item: "sign-in" });
    await expect.element(buildPicker()).toHaveAccessibleName("Build plan: Accounts");
  });

  it("keeps the picker available through broken, unreadable and partial reads", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack, "/map?plan=billing");
    await using _screen = screen;
    await emit(multi(planEntries()));
    await expect.element(page.getByText(/accounts:missing/)).toBeVisible();
    expect(document.querySelectorAll("[data-slot=map-item]")).toHaveLength(0);
    const select = async (label: string) => {
      await userEvent.click(buildPicker());
      await userEvent.click(page.getByRole("option", { name: new RegExp(label) }));
    };
    await select("Delivery");
    await expect.element(page.getByText("This build plan could not be read.")).toBeVisible();
    expect(document.querySelectorAll("[data-slot=map-item]")).toHaveLength(0);
    await select("Help");
    await expect
      .element(page.getByText("Some tasks could not be read. The plan is still visible."))
      .toBeVisible();
    await expect.element(page.getByText("Quick guide")).toBeVisible();
    // A repaired file with the same id updates the current plan in place.
    const healthy = planEntries().find(({ id }) => id === "help")!;
    await emit(multi([{ ...healthy, map: { ...healthy.map!, state: "ok", notMeasured: [] } }]));
    await expect.element(page.getByText("Quick guide")).toBeVisible();
    expect(page.getByText(/Some tasks could not be read/).elements()).toHaveLength(0);
    expect(buildPicker().elements()).toHaveLength(0);
  });

  it("shows a partial read with no available cards without calling the plan empty", async () => {
    using stack = new DisposableStack();
    const { emit, screen } = await openMap(stack);
    await using _screen = screen;
    const partial = planEntries().find(({ id }) => id === "help")!;
    await emit(
      multi([
        {
          ...partial,
          map: { ...emptyPlan, state: "partial", notMeasured: partial.map!.notMeasured },
        },
      ]),
    );
    await expect
      .element(page.getByText("Some tasks could not be read. The plan is still visible."))
      .toBeVisible();
    expect(page.getByText("This relay has no build plan yet.").elements()).toHaveLength(0);
  });

  it("restores the plan on return, falls back on removal and shows setup only for an empty index", async () => {
    using stack = new DisposableStack();
    const { emit, router, screen } = await openMap(stack);
    await using _screen = screen;
    const plans = planEntries();
    await emit(multi(plans));
    await userEvent.click(buildPicker());
    await userEvent.click(page.getByRole("option", { name: /Reports/ }));
    await expect.element(page.getByText("Report permissions")).toBeVisible();
    await act(() => router.navigate({ to: "/" }));
    await userEvent.click(sidebar().getByRole("button", { name: "Map" }));
    await expect.element(buildPicker()).toHaveAccessibleName("Build plan: Reports");

    await emit(multi(plans.filter((plan) => plan.id !== "reports")));
    await expect.element(buildPicker()).toHaveAccessibleName("Build plan: Accounts");

    await emit(multi([{ ...plans[0]!, map: emptyPlan }]));
    await expect.element(page.getByText("This relay has no build plan yet.")).toBeVisible();
    expect(buildPicker().elements()).toHaveLength(0);

    await emit(multi([]));
    await expect
      .element(page.getByText("Add a plan file to see the stages of your build here."))
      .toBeVisible();
    await userEvent.click(page.getByText("Set up a plan"));
    const schema = page.getByRole("link", { name: "stage plan schema" });
    await expect.element(schema).toBeVisible();
    expect(schema.element().getAttribute("href")).toMatch(/stage-plan\.schema\.json$/);
    expect(page.getByRole("link", { name: "example plan" }).element().getAttribute("href")).toMatch(
      /stage-plan\.json$/,
    );
    expect(buildPicker().elements()).toHaveLength(0);

    await emit(state([], mapRead(null, { maps: plans })));
    await expect.element(page.getByText(/does not offer a build map/)).toBeVisible();
    expect(buildPicker().elements()).toHaveLength(0);
  });
});

forEachViewport("the Map lays out its stage list", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openMap(stack, "/map", null);
  await using _screen = screen;
  await emit(state(["today", "map"], mapRead(MAP())));
  await expect.element(page.getByText("Old idea")).toBeVisible();
  expectCentred(mapPage(), mapMain(), "the map page");
  expect(mapPage().getBoundingClientRect().width).toBeLessThanOrEqual(1200);
  expectNoOverlap(
    Object.fromEntries(
      [...document.querySelectorAll("li[data-stage-id]")].map((row) => [
        `stage ${row.getAttribute("data-stage-id")}`,
        row,
      ]),
    ),
  );
  expectNoOverlap(
    Object.fromEntries(
      [...document.querySelectorAll("li[data-stage-id] [data-slot=map-item]")].map(
        (card, index) => [`item ${index}`, card],
      ),
    ),
  );
  for (const card of document.querySelectorAll("[data-slot=map-item]")) {
    expectUnclipped(card, `item ${card.textContent}`, "x");
  }
  expectUnclipped(legend(), "the status legend", "x");
  expectClickable(viewToggle("Neighbourhood").element(), "the Neighbourhood switch");
  expectReadableLines(mapPage(), "the map page");
  await at.screenshot();
});

forEachViewport("the Map lays out the neighbourhood", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openMap(stack, "/map?view=neighbourhood&item=rate-limits", null);
  await using _screen = screen;
  await emit(state(["map"], mapRead(MAP())));
  await vi.waitFor(() => expect(centre()?.getAttribute("data-item-id")).toBe("rate-limits"));
  expectCentred(mapPage(), mapMain(), "the map page");
  const nodes = [...document.querySelectorAll("[data-slot=graph-node]")];
  await vi.waitFor(() =>
    expectNoOverlap(
      Object.fromEntries(nodes.map((entry) => [entry.getAttribute("data-item-id")!, entry])),
    ),
  );
  expectClickable(picker().element(), "the item picker");
  expectClickable(centre()!, "the centre node");
  await at.screenshot();
});

forEachViewport("the Map header fits several plans beside the view controls", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openMap(stack, "/map?plan=reports", null);
  await using _screen = screen;
  await emit(multi(planEntries()));
  await expect.element(page.getByText("Blocked by Sign-in screen · Accounts")).toBeVisible();
  expectCentred(mapPage(), mapMain(), "the map page");
  expect(mapPage().getBoundingClientRect().width).toBeLessThanOrEqual(1200);
  const title = page.getByRole("heading", { name: "Build map" }).element();
  const header = title.closest("header")!;
  expectUnclipped(header, "the map header", "x");
  expectClickable(buildPicker().element(), "the plan picker");
  expectUnclipped(
    page.getByText("Blocked by Sign-in screen · Accounts").element(),
    "the cross-plan blocker",
    "x",
  );
  expectClickable(viewToggle("Neighbourhood").element(), "the Neighbourhood switch");
  expectNoOverlap({
    title,
    picker: buildPicker().element(),
    views: viewToggle("Neighbourhood").element(),
  });
  const titleGroup = title.parentElement!.parentElement!.getBoundingClientRect();
  const viewsBox = viewToggle("Neighbourhood").element().getBoundingClientRect();
  expect(viewsBox.top).toBeLessThan(titleGroup.bottom);
  await at.screenshot();
});

forEachViewport("the Map setup guide fits", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openMap(stack, "/map", null);
  await using _screen = screen;
  await emit(multi([]));
  await userEvent.click(page.getByText("Set up a plan"));
  const link = page.getByRole("link", { name: "stage plan schema" });
  await expect.element(link).toBeVisible();
  expectCentred(mapPage(), mapMain(), "the map page");
  expectClickable(link.element(), "the schema link");
  expectReadableLines(mapPage(), "the setup guide");
  await at.screenshot();
});

forEachViewport("the single-map relay without a configured plan", async (at) => {
  using stack = new DisposableStack();
  const { emit, screen } = await openMap(stack, "/map", null);
  await using _screen = screen;
  await emit(state([], null));
  await expect.element(page.getByText(/does not offer a build map/)).toBeVisible();
  expectCentred(mapPage(), mapMain(), "the map page");
  await at.screenshot();
});
