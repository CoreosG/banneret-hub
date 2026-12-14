import appCss from "../index.css?inline";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BanneretBoardCard,
  type BanneretEnrolmentView,
  type BanneretFeedState,
  type BanneretMapEntry,
  type BanneretMapItem,
  type BanneretTask,
  type BanneretTaskRead,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../test/render";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useProjects, useServerConfigs } from "../state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { TaskDialogHost } from "./TaskDialog";
import { chatRpc } from "./chat/client";
import { TaskPanel } from "./TaskPanel";
import { openTaskDialog, taskRpc } from "./taskStore";
import {
  expectCentred,
  expectClickable,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
} from "./test/viewports";
import { keepBrowserStorage } from "./test/browserStorage";
import { taskSurface } from "./taskSurface";
import { useOpenTask } from "./useOpenTask";
import { singleBoard } from "./boards.testkit";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("../state/entities", { spy: true });
// Upstream's issue panel needs a live tracker; the stub shows which issue the tab embedded.
vi.mock("../components/issue/IssueDetailPanel", () => ({
  IssueDetailPanel: (props: { reference: { tracker: string; scope: string; key: string } }) => (
    <div data-testid="issue-thread">
      {`${props.reference.tracker} ${props.reference.scope} ${props.reference.key}`}
    </div>
  ),
}));

const LOCAL = EnvironmentId.make("local");
/** The relay the tests' tasks belong to, on this environment. */
const RELAY = { environmentId: LOCAL, relayOrigin: "https://relay.example.com" };
const HOSTILE = '<img src=x onerror="window.__pwned=1">';
const MINUTE = 60_000;

/** The fixtures' clock, on a minute boundary. A test that reads relative times pins the page's clock here. */
const NOW = Date.parse("2026-11-26T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
/** Holds the page's clock at `NOW`, so "12 min ago" cannot turn into "13 min ago" mid-test. */
const pinClock = () => fakeTimers({ now: NOW });

const founder: BanneretEnrolmentView = {
  state: "configured",
  workspaceId: "ent-0123456789abcdef",
  relayOrigin: "https://relay.example.com",
  displayName: "Example Company",
  me: {
    login: "ada-example",
    id: "p_me",
    permissions: ["relay.admin"],
    role: { id: "founder", name: "Founder" },
    admission: "member" as const,
  },
};

const ref = (key: string, tracker = "github") => ({
  tracker,
  host: "github.com",
  scope: "example-org/example-app",
  key,
  url: `https://github.com/example-org/example-app/issues/${key}`,
});

const card = (key: string, title: string, extra: Partial<BanneretBoardCard> = {}) =>
  ({
    task: {
      id: `t_${key}`,
      title,
      ref: ref(key),
      openedAt: "2026-11-20T09:00:00.000Z",
      closedAt: null,
    },
    kind: "issue",
    column: "taken",
    status: "needs_you",
    statusWhy: "Required checks are failing.",
    lease: {
      holder: { login: "bo-example" },
      state: "active",
      since: ago(60 * MINUTE),
      lastSignalAt: ago(12 * MINUTE),
      staleAt: ago(-6 * 60 * MINUTE),
      expiresAt: ago(-24 * 60 * MINUTE),
    },
    prs: [
      {
        number: 77,
        url: "https://github.com/example-org/example-app/pull/77",
        state: "open",
        checks: { state: "failing" },
      },
    ],
    assignees: [],
    restsOn: [],
    ...extra,
  }) satisfies BanneretBoardCard;

const state = (sections: string[], cards: BanneretBoardCard[] | null): BanneretFeedState => ({
  joined: true,
  live: true,
  since: "2026-11-26T09:59:00.000Z",
  sectionsKnown: true,
  sections,
  needsCount: null,
  revision: 1,
  board:
    cards === null
      ? null
      : {
          value: singleBoard({ state: "ok", notMeasured: [], columns: [], cards }),
          fetchedAt: "2026-11-26T10:00:00.000Z",
          atWork: [],
          leases: true,
          checked: true,
        },
  map: null,
  feed: null,
  graveyard: null,
  team: null,
});

const withMap = (
  feed: BanneretFeedState,
  item: BanneretMapItem,
  others: BanneretMapItem[] = [],
): BanneretFeedState => ({
  ...feed,
  map: {
    value: {
      state: "ok",
      notMeasured: [],
      stages: [{ id: item.stageId, title: "Stage one", order: 1 }],
      items: [item, ...others],
      counters: {
        byStatus: { [item.status]: 1 },
        byStage: { [item.stageId]: { [item.status]: 1 } },
      },
    },
    fetchedAt: "2026-11-26T10:00:00.000Z",
    atWork: [],
    restsOn: true,
    checked: true,
  },
});

const found = (task: BanneretTask): BanneretTaskRead => ({
  joined: true,
  value: task,
  fetchedAt: "2026-11-26T10:00:00.000Z",
});

const project = {
  id: ProjectId.make("example-app"),
  workspaceRoot: "/workspace/example-app",
  environmentId: LOCAL,
  repositoryIdentity: {
    provider: "github",
    displayName: "example-org/example-app",
    canonicalKey: "github.com/example-org/example-app",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/example-org/example-app.git",
    },
  },
} as unknown as EnvironmentProject;

function setup(options: { issues?: boolean; enrolment?: BanneretEnrolmentView } = {}) {
  useRelayFeedStore.setState({ feeds: {} });
  useEnrolmentStore.setState({ views: {} });
  storeEnrolmentView(LOCAL, options.enrolment ?? founder);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [LOCAL, { environment: { capabilities: { issues: options.issues === true } } }],
    ]) as unknown as ReturnType<typeof useServerConfigs>,
  );
  vi.mocked(useProjects).mockReturnValue(options.issues === true ? [project] : []);
  const listeners = new Set<(event: BanneretFeedState) => void>();
  const nothing = { joined: true, value: null, fetchedAt: null };
  vi.spyOn(feedRpc, "today").mockResolvedValue(nothing);
  vi.spyOn(feedRpc, "needs").mockResolvedValue(nothing);
  vi.spyOn(feedRpc, "subscribe").mockImplementation((_id, listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  const read = vi.spyOn(taskRpc, "read");
  const emit = (event: BanneretFeedState) =>
    act(() => {
      for (const listener of listeners) listener(event);
    });
  return { emit, read };
}

async function openPanel(surface: unknown) {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  const screen = await render(<TaskPanel surface={surface} threadRef={null} />);
  return {
    screen,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      style.remove();
    },
  };
}

// The header and its facts: everything above the thread or the link row.
const header = () => document.querySelector("[data-task-panel]") as HTMLElement;
const linkOut = () => document.querySelector<HTMLAnchorElement>('[data-testid="task-link-out"] a');
const headerLinkOut = () =>
  document.querySelector<HTMLAnchorElement>('[data-testid="task-link-out-icon"]');

describe("Task tab", () => {
  it("names each repository when linked pull requests share a number", async () => {
    const { emit } = setup();
    const shown = card("2", "Roll out workspace plugins", {
      prs: ["platform", "operations"].map((name, i) => ({
        number: 17,
        url: "https://github.com/acme/" + name + "/pull/17",
        state: "open" as const,
        headSha: (i ? "b" : "a").repeat(40),
        checks: { state: i ? "failing" : "passing" },
      })),
    });
    using _rpc = vi.spyOn(chatRpc, "run").mockResolvedValue({ items: [], nextCursor: null });
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit({
      ...state(["board"], [shown]),
      chatFlags: ["reviews"],
      team: {
        fetchedAt: null,
        value: { people: [{ ...founder.me!, machines: [], sessions: [] }] },
      },
    });
    await expect.element(page.getByText("Roll out workspace plugins").first()).toBeVisible();
    expect(page.getByText(/A self-check never counts/).elements()).toHaveLength(1);
    for (const name of ["platform", "operations"]) {
      const ref = "acme/" + name + "#17";
      expect(
        header().querySelector('a[href="https://github.com/acme/' + name + '/pull/17"]')
          ?.textContent,
      ).toContain(ref);
      await expect.element(page.getByRole("button", { name: "Self-check " + ref })).toBeVisible();
      expect(header().textContent).toContain(ref + " · Approval rules unavailable");
    }
  });
  it("labels the solo review as a self-check and keeps it separate from merge approvals", async () => {
    const { emit } = setup();
    const shown = card("2", "Review", {
      prs: [
        {
          number: 17,
          url: "https://github.com/acme/app/pull/17",
          state: "open",
          headSha: "a".repeat(40),
        },
      ],
    });
    using _rpc = vi.spyOn(chatRpc, "run").mockResolvedValue({ items: [], nextCursor: null });
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit({
      ...state(["board"], [shown]),
      chatFlags: ["reviews"],
      team: {
        fetchedAt: null,
        value: { people: [{ ...founder.me!, machines: [], sessions: [] }] },
      },
    });
    await expect.element(page.getByRole("button", { name: "Self-check #17" })).toBeVisible();
    await expect
      .element(page.getByText(/A self-check never counts as a second approval/))
      .toBeVisible();
  });

  it("says so when a task can have no chat thread, and keeps other failures as errors", async () => {
    const { emit } = setup();
    const shown = card("2", "Guild invites");
    using rpc = vi
      .spyOn(chatRpc, "run")
      .mockRejectedValue(
        Object.assign(new Error("This task has no chat thread."), { code: "not_found" }),
      );
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit({ ...state(["board"], [shown]), chatFlags: ["task_links"] });
    await page.getByRole("button", { name: "Discuss this task" }).click();
    await expect
      .element(page.getByText(/This task has no chat thread you can open\./))
      .toBeVisible();
    expect(page.getByRole("alert").elements()).toHaveLength(0);
    rpc.mockRejectedValue(new Error("Cannot reach this machine."));
    await page.getByRole("button", { name: "Discuss this task" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Error: Cannot reach this machine.");
    expect(page.getByText(/This task has no chat thread/).elements()).toHaveLength(0);
  });

  it("draws the header from the board card, with the preview and sign-off from the task read", async () => {
    using _clock = pinClock();
    const { emit, read } = setup();
    const shown = card("2", "Guild invites", {
      restsOn: ["t_1", "t_gone"],
      prs: [
        { number: 70, url: "https://github.com/example-org/example-app/pull/70", state: "closed" },
        {
          number: 77,
          url: "https://github.com/example-org/example-app/pull/77",
          state: "open",
          checks: { state: "failing" },
        },
      ],
    });
    read.mockResolvedValue(
      found({
        ...shown,
        preview: { state: "ready", url: "https://preview.example.com/t_2" },
        checked: { by: { login: "cy-example" }, at: "2026-11-26T09:30:00.000Z", valid: true },
      }),
    );
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(state(["board", "task"], [shown, card("1", "Rate limits")]));

    await expect.element(page.getByRole("heading", { name: "Guild invites" })).toBeVisible();
    await vi.waitFor(() => expect(header().textContent).toContain("Preview"));
    expect(read).toHaveBeenCalledWith(RELAY, "t_2");
    const text = header().textContent!;
    expect(header().querySelector("[data-status]")?.textContent).toContain("Needs you");
    expect(header().querySelector('[data-testid="task-ref"]')?.textContent).toBe("example-app#2");
    expect(text).toContain("Required checks are failing.");
    // Every linked pull request with its checks, and the issue's dates.
    expect([...header().querySelectorAll("[data-pr]")].map((pr) => pr.textContent)).toEqual([
      "#70 closed",
      "#77 openChecks failing",
    ]);
    expect(
      header().querySelector('[data-testid="task-opened"] time')?.getAttribute("datetime"),
    ).toBe("2026-11-20T09:00:00.000Z");
    expect(header().querySelector('[data-testid="task-closed"]')).toBeNull();
    expect(header().querySelector('[data-slot="lease-chip"]')?.textContent).toBe("bo-examplelive");
    const links = [...header().querySelectorAll("a")].map((link) => [
      link.textContent,
      link.getAttribute("href"),
    ]);
    expect(links).toContainEqual([
      "#77 open",
      "https://github.com/example-org/example-app/pull/77",
    ]);
    expect(links).toContainEqual([
      "#70 closed",
      "https://github.com/example-org/example-app/pull/70",
    ]);
    expect(links).toContainEqual(["Open preview", "https://preview.example.com/t_2"]);
    expect(header().querySelector("[data-preview]")?.textContent).toBe("ready");
    // Rests on: the board's title where it holds the task, else the id.
    expect(header().querySelector('[data-rests-on="t_1"]')?.textContent).toContain("Rate limits");
    expect(header().querySelector('[data-rests-on="t_gone"]')?.textContent).toContain("t_gone");
    // A valid sign-off shows who checked it; a founder needs no sign-off link then.
    const checked = header().querySelector('[data-checked="valid"]')!;
    expect(checked.textContent).toContain("Checked by cy-example");
    expect(checked.querySelector("time")).toBeNull();
    expect(text).not.toContain("Sign off on");
  });

  it("draws the header from the task read when the board does not hold the task", async () => {
    const { emit, read } = setup();
    const relayTask = card("8", "Search", { statusWhy: "Open and nobody has taken it yet." });
    read.mockResolvedValue(found({ ...relayTask, status: "planned" }));
    await using _panel = await openPanel(taskSurface(RELAY, relayTask.task));
    await emit(state(["task"], null));

    await vi.waitFor(() =>
      expect(header().textContent).toContain("Open and nobody has taken it yet."),
    );
    expect(header().querySelector("[data-status]")?.textContent).toContain("Not built yet");
    expect(header().textContent).toContain("#77 open");
  });

  it("keeps its title and link out with a neutral line when the relay has no details", async () => {
    const { emit, read } = setup();
    read.mockResolvedValue({ joined: true, value: null, fetchedAt: null, notFound: true });
    await using _panel = await openPanel(taskSurface(RELAY, card("9", "Gone").task));
    await emit(state(["task"], null));
    await expect.element(page.getByText("Details from the relay aren't available.")).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Gone" })).toBeVisible();
    expect(headerLinkOut()?.getAttribute("href")).toBe(
      "https://github.com/example-org/example-app/issues/9",
    );
    expect(linkOut()?.textContent).toBe("Open on GitHub");
  });

  it("shows the map item's status for a task the relay does not serve", async () => {
    const { emit, read } = setup({ issues: true });
    read.mockResolvedValue({ joined: true, value: null, fetchedAt: null, notFound: true });
    const closed = { ...card("12", "Closed delivery").task, closedAt: "2026-11-25T16:00:00.000Z" };
    await using _panel = await openPanel(taskSurface(RELAY, closed));
    await emit(
      withMap(state(["map", "task"], null), {
        id: "i_12",
        stageId: "s_1",
        title: "Closed delivery",
        status: "built",
        statusWhy: "The issue was closed as completed.",
        task: closed,
        restsOn: [],
        blockedBy: [],
      }),
    );
    await expect.element(page.getByText("Details from the relay aren't available.")).toBeVisible();
    expect(header().querySelector("[data-status]")?.textContent).toContain("Built, needs a check");
    expect(header().querySelector('[data-testid="task-status-why"]')?.textContent).toBe(
      "From the build map. The issue was closed as completed.",
    );
    expect(header().textContent).toContain("Stage one");
    expect(header().textContent).not.toContain("does not know");
    // The map's task carries the issue's dates, even with no board card.
    expect(
      header().querySelector('[data-testid="task-closed"] time')?.getAttribute("datetime"),
    ).toBe("2026-11-25T16:00:00.000Z");
    // The issue's own state comes from upstream's embedded issue panel.
    await expect
      .element(page.getByTestId("issue-thread"))
      .toHaveTextContent("github example-org/example-app 12");
  });

  it("names the blocker of a blocked map item the board does not hold", async () => {
    const { emit, read } = setup();
    read.mockResolvedValue({ joined: true, value: null, fetchedAt: null, notFound: true });
    const waiting = card("13", "Guild chat").task;
    await using _panel = await openPanel(taskSurface(RELAY, waiting));
    await emit(
      withMap(
        state(["map", "task"], null),
        {
          id: "i_13",
          stageId: "s_1",
          title: "Guild chat",
          status: "blocked",
          statusWhy: 'Blocked by "Rate limits", which is blocked.',
          task: waiting,
          restsOn: ["i_rate"],
          blockedBy: ["i_rate"],
        },
        [
          {
            id: "i_rate",
            stageId: "s_1",
            title: "Rate limits",
            status: "blocked",
            statusWhy: 'Blocked by "Profile blocks", which needs you.',
            restsOn: ["i_profile"],
            blockedBy: ["i_profile"],
          },
        ],
      ),
    );
    await vi.waitFor(() =>
      expect(header().querySelector("[data-status]")?.textContent).toContain(
        "Blocked by Rate limits",
      ),
    );
  });

  it("opens the map neighbourhood from the Rests on and Stage facts", async () => {
    const { emit, read } = setup();
    read.mockResolvedValue({ joined: true, value: null, fetchedAt: null, notFound: false });
    const shown = card("2", "Guild invites", { restsOn: ["t_1", "t_gone"] });
    const blocker = card("1", "Rate limits");
    await using panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(
      withMap(
        state(["board", "map"], [shown, blocker]),
        {
          id: "i_2",
          stageId: "s_1",
          title: "Guild invites",
          status: "needs_you",
          statusWhy: "Open.",
          task: shown.task,
          restsOn: ["i_1"],
          blockedBy: [],
        },
        [
          {
            id: "i_1",
            stageId: "s_1",
            title: "Rate limits",
            status: "planned",
            statusWhy: "Open.",
            task: blocker.task,
            restsOn: [],
            blockedBy: [],
          },
        ],
      ),
    );
    const link = () => header().querySelector<HTMLButtonElement>('[data-map-link="i_1"]');
    await vi.waitFor(() => expect(link()?.textContent).toBe("Rate limits"));
    // A task the map lacks stays text.
    expect(header().querySelector('[data-rests-on="t_gone"] button')).toBeNull();
    expect(header().querySelector('[data-map-link="i_2"]')?.textContent).toBe("Stage one");
    await userEvent.click(link()!);
    const router = panel.screen.router!;
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/map"));
    expect(router.state.location.search).toEqual({ view: "neighbourhood", item: "i_1" });
  });

  it.each(["single map", "different plans"] as const)(
    "opens a prerequisite's map neighbourhood in %s",
    async (mode) => {
      const { emit } = setup();
      const shown = card("2", "Guild invites", { restsOn: ["t_1"] });
      const blocker = card("1", "Rate limits");
      const mapItem = (card: BanneretBoardCard, id: string): BanneretMapItem => ({
        id,
        stageId: "s_1",
        title: card.task.title,
        status: "planned",
        statusWhy: "Open.",
        task: card.task,
        restsOn: [],
        blockedBy: [],
      });
      const feed = withMap(state(["board", "map"], [shown, blocker]), mapItem(blocker, "i_1"));
      let shownFeed = feed;
      if (mode === "different plans") {
        const shownMap = withMap(feed, mapItem(shown, "i_2")).map!;
        const plan = (id: string, map: BanneretMapEntry["map"]): BanneretMapEntry => ({
          id,
          title: id,
          location: { source: "file", path: `/plans/${id}.json` },
          map,
        });
        shownFeed = {
          ...feed,
          map: {
            ...feed.map!,
            value: null,
            maps: [plan("invites", shownMap.value), plan("limits", feed.map!.value)],
          },
        };
      }
      await using panel = await openPanel(taskSurface(RELAY, shown.task));
      await emit(shownFeed);
      const link = () => header().querySelector<HTMLButtonElement>('[data-map-link="i_1"]');
      await vi.waitFor(() => expect(link()?.textContent).toBe("Rate limits"));
      await userEvent.click(link()!);
      const router = panel.screen.router!;
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/map"));
      expect(router.state.location.search).toEqual({
        view: "neighbourhood",
        item: "i_1",
        ...(mode === "different plans" && { plan: "limits" }),
      });
    },
  );

  it("does not read a relay that does not offer the task section", async () => {
    const { emit, read } = setup();
    const shown = card("2", "Guild invites");
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(state(["board"], [shown]));
    await expect.element(page.getByRole("heading", { name: "Guild invites" })).toBeVisible();
    expect(header().textContent).toContain("Required checks are failing.");
    expect(read).not.toHaveBeenCalled();
  });

  it("explains the base branch review rule in the task facts", async () => {
    const { emit, read } = setup();
    const shown = card("3", "Review me", {
      prs: [
        {
          number: 3,
          url: "https://example.com/pr/3",
          state: "open",
          rules: {
            baseBranch: "main",
            approvals: {
              required: 1,
              have: 0,
              codeOwners: { required: true, owners: ["org/team"] },
              lastPushApproval: false,
              lastPushSatisfied: true,
              stale: false,
            },
            canApprove: [],
            youCanApprove: true,
          },
        },
      ],
    });
    read.mockResolvedValue(found(shown));
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(state(["board", "task"], [shown]));
    await expect
      .element(
        page.getByText("Branch rule on main: 1 approval, code owners · You can approve", {
          exact: false,
        }),
      )
      .toBeVisible();
  });

  it("shows an ignored sign-off with its reason, and gives founders a sign-off link", async () => {
    const { emit, read } = setup();
    const shown = card("3", "Profile blocks", { status: "built" });
    read.mockResolvedValue(
      found({
        ...shown,
        checked: {
          by: { login: "di-example" },
          at: "2026-11-26T09:30:00.000Z",
          valid: false,
          ignoredReason: "di-example does not hold the sign-off role.",
        },
      }),
    );
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(state(["board", "task"], [shown]));

    await vi.waitFor(() =>
      expect(header().querySelector('[data-checked="ignored"]')).not.toBeNull(),
    );
    const notice = header().querySelector('[data-checked="ignored"]')!;
    expect(notice.textContent).toContain(
      "di-example added the checked label, but it does not count.",
    );
    expect(notice.textContent).toContain("di-example does not hold the sign-off role.");
    expect(header().querySelector('[data-checked="valid"]')).toBeNull();
    expect(header().querySelector("[data-status]")?.textContent).toContain("Built, needs a check");
    const signOff = [...header().querySelectorAll("a")].find(
      (link) => link.textContent === "Sign off on GitHub",
    );
    expect(signOff?.getAttribute("href")).toBe(
      "https://github.com/example-org/example-app/issues/3",
    );
    expect(signOff?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("gives staff no sign-off link", async () => {
    const { emit, read } = setup({
      enrolment: {
        ...founder,
        me: {
          login: "bo-example",
          id: "p_me",
          permissions: [],
          role: { id: "staff", name: "Staff" },
          admission: "member" as const,
        },
      },
    });
    const shown = card("3", "Profile blocks", { status: "built" });
    read.mockResolvedValue(found(shown));
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(state(["board", "task"], [shown]));
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await expect.element(page.getByRole("heading", { name: "Profile blocks" })).toBeVisible();
    expect(header().textContent).not.toContain("Sign off on");
  });

  it("links out when no project here is on the task's tracker", async () => {
    const { emit } = setup({ issues: false });
    const shown = card("2", "Guild invites");
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(state(["board"], [shown]));
    expect(document.querySelector('[data-testid="task-link-out"]')?.textContent).toContain(
      "No local project for example-app",
    );
    const link = linkOut()!;
    expect(link.textContent).toBe("Open on GitHub");
    expect(link.getAttribute("href")).toBe("https://github.com/example-org/example-app/issues/2");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(document.querySelector('[data-testid="issue-thread"]')).toBeNull();
  });

  it("links out for a tracker upstream does not support, even with issues on", async () => {
    const { emit } = setup({ issues: true });
    const odd = {
      id: "t_5",
      title: "Odd tracker",
      ref: {
        tracker: "youtrack",
        host: "youtrack.example.com",
        scope: "EX",
        key: "EX-5",
        url: "https://youtrack.example.com/issue/EX-5",
      },
    };
    await using _panel = await openPanel(taskSurface(RELAY, odd));
    await emit(state([], null));
    expect(document.querySelector('[data-testid="task-link-out"]')).not.toBeNull();
    expect(linkOut()?.textContent).toBe("Open on youtrack");
    expect(headerLinkOut()?.getAttribute("aria-label")).toBe("Open on youtrack");
    expect(document.querySelector('[data-testid="task-thread-help"]')).toBeNull();
    expect(document.querySelector('[data-testid="issue-thread"]')).toBeNull();
  });

  it("embeds upstream's issue thread when a project here is on the task's repository", async () => {
    const { emit } = setup({ issues: true });
    const shown = card("2", "Guild invites");
    await using _panel = await openPanel(taskSurface(RELAY, shown.task));
    await emit(state(["board"], [shown]));
    await expect
      .element(page.getByTestId("issue-thread"))
      .toHaveTextContent("github example-org/example-app 2");
    expect(document.querySelector('[data-testid="task-link-out"]')).toBeNull();
    expect(document.querySelector('[data-testid="task-thread-help"]')?.textContent).toBe(
      "Edits here are made on GitHub as you; the board's rules for claims and sign-off still apply.",
    );
  });

  it("renders a hostile title and reason as inert text and never links a javascript: url", async () => {
    const { emit, read } = setup();
    const evil = card("9", HOSTILE, { statusWhy: HOSTILE });
    const evilTask = {
      ...evil.task,
      ref: { ...evil.task.ref, url: "javascript:window.__pwned=1" },
    };
    read.mockResolvedValue(
      found({
        ...evil,
        task: evilTask,
        prs: [{ number: 1, url: "javascript:window.__pwned=1", state: "open" }],
        preview: { state: HOSTILE, url: "javascript:window.__pwned=1" },
        checked: {
          by: { login: HOSTILE },
          at: "2026-11-26T09:30:00.000Z",
          valid: false,
          ignoredReason: HOSTILE,
        },
      }),
    );
    await using _panel = await openPanel(taskSurface(RELAY, evilTask));
    await emit(state(["task"], null));
    await vi.waitFor(() =>
      expect(header().querySelector('[data-checked="ignored"]')).not.toBeNull(),
    );
    expect(header().querySelector("h2")?.textContent).toBe(HOSTILE);
    const panel = document.querySelector("[data-task-panel]")!;
    expect(panel.querySelector("img")).toBeNull();
    expect(panel.querySelector("a")).toBeNull();
    expect(panel.textContent).toContain(HOSTILE);
    expect((window as { __pwned?: unknown }).__pwned).toBeUndefined();
  });

  it("says so for a saved surface that is not a task", async () => {
    setup();
    await using _panel = await openPanel({ id: "task:x", kind: "task" });
    await expect.element(page.getByText("This task can no longer be shown.")).toBeVisible();
  });
});

describe("Task tab in a thread's right panel", () => {
  it("keeps a saved task tab when the app reloads", async () => {
    const surface = taskSurface(RELAY, card("2", "Guild invites").task);
    const key = scopedThreadKey(scopeThreadRef(LOCAL, ThreadId.make("thread-1")));
    const saved = { isOpen: true, activeSurfaceId: surface.id, surfaces: [surface] };
    const storageKey = "t3code:right-panel-state:v2";
    using own = new DisposableStack();
    own.use(keepBrowserStorage());
    own.defer(() => useRightPanelStore.setState({ byThreadKey: {} }));
    useRightPanelStore.setState({ byThreadKey: {} });
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        state: { byThreadKey: { [key]: saved }, threadPanelVisibilityByThreadKey: {} },
        version: useRightPanelStore.persist.getOptions().version,
      }),
    );
    await useRightPanelStore.persist.rehydrate();
    expect(useRightPanelStore.getState().byThreadKey[key]?.surfaces).toEqual([surface]);
  });

  it("opens as a tab beside a routed thread", async () => {
    using own = new DisposableStack();
    own.use(keepBrowserStorage());
    own.defer(() => useRightPanelStore.setState({ byThreadKey: {} }));
    setup();
    useRightPanelStore.setState({ byThreadKey: {} });
    const task = card("2", "Guild invites").task;
    function Opener() {
      const open = useOpenTask(RELAY);
      return (
        <button type="button" onClick={() => open(task)}>
          Open task
        </button>
      );
    }
    const root = createRootRoute();
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({
          getParentRoute: () => root,
          path: "/$environmentId/$threadId",
          component: Opener,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/local/thread-1"] }),
      disableGlobalCatchBoundary: true,
    });
    await using _screen = await render(<RouterProvider router={router} />, { router: false });
    await userEvent.click(page.getByRole("button", { name: "Open task" }));
    const ref = scopeThreadRef(LOCAL, ThreadId.make("thread-1"));
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
    expect(panel.isOpen).toBe(true);
    expect(panel.surfaces).toEqual([taskSurface(RELAY, task)]);
    expect(panel.activeSurfaceId).toBe(taskSurface(RELAY, task).id);
  });
});

describe("Task dialog", () => {
  async function openDialog(issues: boolean) {
    const { emit } = setup({ issues });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    const shown = card("2", "Guild invites");
    const screen = await render(<TaskDialogHost />);
    await act(async () => openTaskDialog(taskSurface(RELAY, shown.task)));
    await emit(state(["board"], [shown]));
    await expect.element(page.getByRole("heading", { name: "Guild invites" })).toBeVisible();
    const popup = () => document.querySelector('[data-slot="dialog-popup"]') as HTMLElement;
    return {
      popup,
      height: () => popup().getBoundingClientRect().height,
      [Symbol.asyncDispose]: async () => {
        await act(async () => openTaskDialog(null));
        await screen[Symbol.asyncDispose]();
        style.remove();
      },
    };
  }

  /** The dialog sits in the middle of the window, whole, with its close button on top. */
  async function expectDialogPlaced(popup: HTMLElement) {
    await vi.waitFor(() => {
      expectCentred(popup, document.documentElement, "the dialog", 2);
      expectUnclipped(popup, "the dialog");
      expectClickable(
        page.getByRole("dialog").getByRole("button", { name: "Close" }).element(),
        "the close button",
      );
    });
    expectReadableLines(popup, "the dialog");
  }

  forEachViewport("the Task dialog fits its content without an issue thread", async (at) => {
    await using dialog = await openDialog(false);
    expect(linkOut()?.textContent).toBe("Open on GitHub");
    expect(headerLinkOut()?.getAttribute("aria-label")).toBe("Open on GitHub");
    await expectDialogPlaced(dialog.popup());
    // Short content: it does not stretch toward the tall height an embedded thread takes.
    expect(dialog.height()).toBeLessThan(Math.max(400, at.height * 0.5));
    await at.screenshot();
  });

  forEachViewport("the Task dialog takes the tall height with an issue thread", async (at) => {
    await using dialog = await openDialog(true);
    await expect.element(page.getByTestId("issue-thread")).toBeVisible();
    await expectDialogPlaced(dialog.popup());
    expect(dialog.height()).toBeGreaterThan(at.height * 0.7);
    await at.screenshot();
  });
});
