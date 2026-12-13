import { HandoffCards } from "./chat/HandoffCards";
import { chatRpc } from "./chat/client";
import { useEnvironmentFeed } from "./relayFeedStore";
import appCss from "../index.css?inline";
import { minuteTick } from "@t3tools/client-runtime/clock";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type BanneretBoardCard,
  type BanneretFeedState,
  type TaskLeaseResult,
  type TaskLeaseStatus,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { useProjects, useServerConfigs } from "../state/entities";
import { useConnectedEnvironmentIds } from "../state/environments";
import * as orchestrators from "./orchestratorStore";
import { enrolmentRpc, storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { useFeatureChoices } from "./featuresStore";
import { LeaseConfirmHost, ReleaseDialogHost } from "./LeaseControls";
import { useLeaseMachineStore } from "./leaseMachineStore";
import {
  leaseRpc,
  openLeaseConfirm,
  openReleaseDialog,
  useLeaseStore,
  type LeaseCall,
} from "./leaseStore";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { TaskPanel } from "./TaskPanel";
import { taskRpc } from "./taskStore";
import { taskSurface } from "./taskSurface";
import { singleBoard } from "./boards.testkit";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  expectClickable,
  expectInside,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
  windowRect,
} from "./test/viewports";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("./orchestratorStore", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../components/issue/IssueDetailPanel", () => ({
  IssueDetailPanel: () => <div data-testid="issue-thread" />,
}));

const LOCAL = EnvironmentId.make("local");
/** The relay the tests' tasks belong to, on this environment. */
const RELAY = { environmentId: LOCAL, relayOrigin: "https://relay.example.com" };
const ME = "member-a";
const MINUTE = 60_000;
const minuteStart = () => Date.parse(`${minuteTick.getSnapshot()}:00.000Z`);
const ago = (ms: number) => new Date(minuteStart() - ms).toISOString();

const project = {
  id: ProjectId.make("example-app"),
  title: "example-app",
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

const card = (extra: Partial<BanneretBoardCard> = {}): BanneretBoardCard => ({
  task: {
    id: "t_2",
    title: "Guild invites",
    ref: {
      tracker: "github",
      host: "github.com",
      scope: "example-org/example-app",
      key: "2",
      url: "https://github.com/example-org/example-app/issues/2",
    },
    openedAt: "2026-11-20T09:00:00.000Z",
    closedAt: null,
  },
  kind: "issue",
  column: "free",
  status: "planned",
  statusWhy: "Open and nobody has taken it yet.",
  prs: [],
  assignees: [],
  restsOn: [],
  ...extra,
});

const feed = (cards: BanneretBoardCard[], leases = true): BanneretFeedState => ({
  joined: true,
  live: true,
  since: "2026-11-26T09:59:00.000Z",
  sectionsKnown: true,
  sections: ["board", "map"],
  needsCount: null,
  revision: 1,
  board: {
    value: singleBoard({ state: "ok", notMeasured: [], columns: [], cards }),
    fetchedAt: "2026-11-26T10:00:00.000Z",
    atWork: [],
    leases,
    checked: true,
  },
  map: {
    value: {
      state: "ok",
      notMeasured: [],
      stages: [{ id: "s_1", title: "Stage 1: Identity core", order: 1 }],
      items: [
        {
          id: "i_2",
          stageId: "s_1",
          title: "Guild invites",
          status: "planned",
          statusWhy: "Open.",
          task: card().task,
          restsOn: [],
          blockedBy: [],
        },
      ],
      counters: { byStatus: {}, byStage: {} },
    },
    fetchedAt: "2026-11-26T10:00:00.000Z",
    atWork: [],
    restsOn: true,
    checked: true,
  },
  feed: null,
  graveyard: null,
  team: null,
});

const NO_ACTIONS = { take: false, release: false, finish: false, withdraw: false };

const leaseStatus = (extra: Partial<TaskLeaseStatus> = {}): TaskLeaseStatus => ({
  availability: "available",
  viewer: ME,
  lease: null,
  lastRelease: null,
  actions: { ...NO_ACTIONS, take: true },
  busy: false,
  ...extra,
});

const heldByMe = leaseStatus({
  lease: { holder: ME, state: "active", since: ago(MINUTE), claimants: [ME] },
  actions: { ...NO_ACTIONS, release: true },
});

const ok = <A,>(value: A): LeaseCall<A> => ({ ok: true, value });

/** A call the test answers when it chooses. */
function deferred<A>() {
  let resolve: (value: LeaseCall<A>) => void = () => {};
  const promise = new Promise<LeaseCall<A>>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A linked server: its relay person (null: not joined) and whether it has the task's repository. */
interface LinkedServer {
  readonly me: string | null;
  readonly hasRepo: boolean;
}

const SERVER = EnvironmentId.make("dev-server-env");
const serverProject = {
  ...project,
  id: ProjectId.make("example-app-on-server"),
  environmentId: SERVER,
} as unknown as EnvironmentProject;

function setup(options: { issues?: boolean; localRepo?: boolean; server?: LinkedServer } = {}) {
  vi.spyOn(enrolmentRpc, "resources").mockResolvedValue({
    ok: false,
    message: "No resource sample",
  });
  vi.mocked(orchestrators.selectOrchestrator).mockResolvedValue(null);
  useRelayFeedStore.setState({ feeds: {} });
  useEnrolmentStore.setState({ views: {} });
  useLeaseStore.setState({ entries: {} });
  useLeaseMachineStore.setState({ choices: {} });
  openReleaseDialog(null);
  openLeaseConfirm(null);
  storeEnrolmentView(LOCAL, {
    state: "configured",
    workspaceId: "ent-0123456789abcdef",
    relayOrigin: "https://relay.example.com",
    displayName: "Example Company",
    label: "desk",
    me: {
      login: ME,
      id: "p_me",
      permissions: [],
      role: { id: "staff", name: "Staff" },
      admission: "member" as const,
    },
  });
  const issues = options.issues !== false;
  const server = options.server;
  if (server?.me != null) {
    storeEnrolmentView(SERVER, {
      state: "configured",
      workspaceId: "ent-0123456789abcdef",
      relayOrigin: "https://relay.example.com",
      displayName: "Example Company",
      label: "dev-server",
      me: {
        login: server.me,
        id: "p_me",
        permissions: [],
        role: { id: "staff", name: "Staff" },
        admission: "member" as const,
      },
    });
  } else if (server !== undefined) {
    // It answered: no relay joined.
    useEnrolmentStore.setState((state) => ({ views: { ...state.views, [SERVER]: [] } }));
  }
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map<EnvironmentId, unknown>([
      [LOCAL, { environment: { label: "Desktop", capabilities: { issues } } }],
      ...(server === undefined
        ? []
        : [
            [
              SERVER,
              { environment: { label: "dev-server", capabilities: { issues: true } } },
            ] as const,
          ]),
    ]) as unknown as ReturnType<typeof useServerConfigs>,
  );
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue(
    server === undefined ? [LOCAL] : [LOCAL, SERVER],
  );
  vi.mocked(useProjects).mockReturnValue([
    ...(issues && options.localRepo !== false ? [project] : []),
    ...(server?.hasRepo === true ? [serverProject] : []),
  ]);
  const listeners = new Set<(event: BanneretFeedState) => void>();
  const nothing = { joined: true, value: null, fetchedAt: null };
  vi.spyOn(feedRpc, "today").mockResolvedValue(nothing);
  vi.spyOn(feedRpc, "needs").mockResolvedValue(nothing);
  vi.spyOn(feedRpc, "subscribe").mockImplementation((_id, listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  vi.spyOn(taskRpc, "read").mockResolvedValue(nothing);
  const rpc = {
    check: vi.spyOn(leaseRpc, "check"),
    take: vi.spyOn(leaseRpc, "take"),
    release: vi.spyOn(leaseRpc, "release"),
    finish: vi.spyOn(leaseRpc, "finish"),
    withdraw: vi.spyOn(leaseRpc, "withdraw"),
    // Nothing was chosen before: the dialog opens on Send to my orchestrator.
    takeChoice: vi
      .spyOn(leaseRpc, "takeChoice")
      .mockResolvedValue({ ok: true, value: { person: true, last: null } }),
  };
  const emit = (event: BanneretFeedState) =>
    act(() => {
      for (const listener of listeners) listener(event);
    });
  return { emit, rpc };
}

async function openTask(shown: BanneretBoardCard, options: { keepViewport?: true } = {}) {
  if (!options.keepViewport) await page.viewport(1280, 900);
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  const screen = await render(
    <>
      <TaskPanel surface={taskSurface(RELAY, shown.task)} threadRef={null} />
      <ReleaseDialogHost />
      <LeaseConfirmHost />
    </>,
  );
  return {
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      style.remove();
    },
  };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const result = (
  outcome: TaskLeaseResult["outcome"],
  status: TaskLeaseStatus,
  detail?: string,
): LeaseCall<TaskLeaseResult> =>
  ok({ outcome, status, ...(detail === undefined ? {} : { detail }) });

describe("Take", () => {
  it.each(["send", "start"] as const)("accepts a hand-off with %s", async (action) => {
    const { rpc } = setup(action === "start" ? { server: { me: ME, hasRepo: true } } : {});
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    vi.mocked(taskRpc.read).mockResolvedValue({ joined: true, fetchedAt: null, value: card() });
    const calls = vi.spyOn(chatRpc, "run").mockImplementation(async (_target, action) =>
      action.kind === "handoffs"
        ? {
            nextCursor: null,
            items: [
              {
                id: "h1",
                fromMachineId: "desk",
                receipts: [],
                taskId: "t_2",
                state: "offered",
                from: { id: "p_from", login: "leo" },
                to: { id: "p_me", login: ME },
                note: { goal: "Fix invites", done: "Unit tests pass", next: "Integration test" },
                branch: "work/invites",
                headSha: "a".repeat(40),
                createdAt: ago(MINUTE),
                expiresAt: ago(-MINUTE),
              },
            ],
          }
        : {},
    );
    function Screen() {
      const company = useEnvironmentFeed(RELAY);
      return (
        <>
          <HandoffCards
            id="h1"
            enterprise={{
              target: RELAY,
              environmentId: LOCAL,
              enrolment: useEnrolmentStore.getState().views[LOCAL]![0]!,
              feed: company,
              workspace: {
                id: "ent-0123456789abcdef",
                kind: "enterprise",
                name: "Company",
                updatedAt: ago(MINUTE),
                projectKeys: [],
              },
            }}
          />
          <LeaseConfirmHost />
        </>
      );
    }
    await using screen = await render(
      <>
        <style>{appCss}</style>
        <Screen />
      </>,
    );
    await expect.element(screen.getByText("Unit tests pass")).toBeVisible();
    await userEvent.click(button("Accept"));
    // The note shows above the three choices.
    await expect.element(page.getByRole("region", { name: "Hand-off note" })).toBeVisible();
    if (action === "start") {
      const start = page.getByRole("radio", { name: /Start working here/ });
      await start.click();
      await page.getByLabelText("Where").selectOptions(project.id);
      await page.getByRole("radio", { name: "dev-server" }).click();
      await start.click();
      await expect.element(button("Accept and start")).toBeDisabled();
      await page.getByLabelText("Where").selectOptions(serverProject.id);
      await expect
        .element(page.getByText(/branch work\/invites and context already loaded/))
        .toBeVisible();
      await button("Accept and start").click();
      expect(calls).toHaveBeenCalledWith(
        { ...RELAY, environmentId: SERVER },
        {
          kind: "acceptHandoff",
          id: "h1",
          choice: {
            kind: "start_here",
            place: { kind: "project", projectId: serverProject.id },
            machine: SERVER,
          },
        },
      );
    } else {
      await button("Accept and send").click();
      expect(calls).toHaveBeenCalledWith(RELAY, {
        kind: "acceptHandoff",
        id: "h1",
        choice: { kind: "send_to_orchestrator" },
      });
    }
    await expect.element(page.getByTestId("lease-confirm-dialog")).not.toBeInTheDocument();
    expect(rpc.take).not.toHaveBeenCalled();
  });
  it("hands a new sandbox request to the orchestrator without writing a claim", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    vi.spyOn(enrolmentRpc, "pool").mockResolvedValue({ ok: false, message: "Waiting for pool" });
    vi.mocked(orchestrators.sandboxHandoff).mockResolvedValue(null);
    await using _task = await openTask(card());
    await emit({ ...feed([card()]), sections: ["board", "pool"] });
    await userEvent.click(button("Take on desk"));
    await userEvent.click(button("A new sandbox"));
    expect(orchestrators.sandboxHandoff).toHaveBeenCalledWith(RELAY, "t_2", expect.any(String));
    expect(rpc.take).not.toHaveBeenCalled();
  });

  it("offers only a sandbox when the company requires one", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    vi.mocked(orchestrators.sandboxHandoff).mockResolvedValue(null);
    await using _task = await openTask(card());
    const pool = { sandboxes: { required: "on" as const } };
    await emit({ ...feed([card()]), sections: ["board", "pool"], pool });
    await userEvent.click(button("Take…"));
    const dialog = page.getByTestId("lease-confirm-dialog");
    await expect.element(dialog.getByTestId("lease-machine-picker")).not.toBeInTheDocument();
    await expect
      .element(dialog.getByRole("button", { name: "Take on desk" }))
      .not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "A new sandbox" }));
    expect(orchestrators.sandboxHandoff).toHaveBeenCalledWith(RELAY, "t_2", expect.any(String));
    expect(rpc.take).not.toHaveBeenCalled();
    await emit({ ...feed([card()]), sections: ["board"], pool });
    await expect.element(dialog.getByText(/sandbox booking is unavailable/)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "A new sandbox" }))
      .not.toBeInTheDocument();
  });

  it("shows the read-back while the take confirms, then the task as taken by you", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    const take = deferred<TaskLeaseResult>();
    rpc.take.mockReturnValue(take.promise);
    await using _task = await openTask(card());
    await emit(feed([card()]));

    await userEvent.click(button("Take on desk"));
    await userEvent.click(
      page.getByTestId("lease-confirm-dialog").getByRole("button", { name: "Send", exact: true }),
    );
    expect(rpc.check).toHaveBeenCalledWith(RELAY, expect.objectContaining({ key: "2" }));
    // The claim names the machine it was taken on.
    expect(rpc.take).toHaveBeenCalledWith(RELAY, expect.objectContaining({ key: "2" }), "desk", {
      taskId: "t_2",
      choice: { kind: "send_to_orchestrator" },
    });
    await expect
      .element(page.getByTestId("lease-progress"))
      .toHaveTextContent("Taking… confirming who claimed first.");
    expect(document.querySelector('[data-slot="read-back-bar"]')).not.toBeNull();
    await expect.element(button("Taking…")).toBeDisabled();

    await act(() => take.resolve(result("taken", heldByMe)));
    await expect.element(page.getByText("Taken by you.")).toBeVisible();
    await expect.element(button("Release…")).toBeVisible();
    expect(document.querySelector('[data-testid="lease-progress"]')).toBeNull();
    // The board's snapshot lags the take; the owner fact follows the tracker's answer.
    await expect.element(page.getByTestId("owner-from-tracker")).toBeVisible();
    expect(page.getByTestId("task-status-why").elements()).toHaveLength(0);
    expect(page.getByTestId("owner-from-tracker").element().textContent).toContain(ME);
  });

  it("names who claimed first when the take loses, with Withdraw only while the claim stands", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    rpc.take.mockResolvedValueOnce(
      result(
        "lost",
        leaseStatus({
          lease: {
            holder: "member-b",
            state: "active",
            since: ago(MINUTE),
            claimants: ["member-b"],
          },
          actions: NO_ACTIONS,
        }),
        "member-b took it first.",
      ),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    await userEvent.click(
      page.getByTestId("lease-confirm-dialog").getByRole("button", { name: "Send", exact: true }),
    );
    await expect.element(page.getByText("member-b took it first.")).toBeVisible();
    expect(document.querySelector('[data-testid="lease-buttons"] button')).toBeNull();
    expect(rpc.withdraw).not.toHaveBeenCalled();
  });

  it("offers Withdraw when the losing claim could not be withdrawn", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    const conflict = leaseStatus({
      lease: {
        holder: "member-b",
        state: "conflict",
        since: ago(MINUTE),
        claimants: ["member-b", ME],
      },
      actions: { ...NO_ACTIONS, withdraw: true },
    });
    rpc.take.mockResolvedValue(
      result(
        "incomplete",
        conflict,
        "member-b took it first. Withdrawing your claim failed: The tracker refused the change: The comment was refused.",
      ),
    );
    rpc.withdraw.mockResolvedValue(result("withdrawn", leaseStatus({ actions: NO_ACTIONS })));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    await userEvent.click(
      page.getByTestId("lease-confirm-dialog").getByRole("button", { name: "Send", exact: true }),
    );

    await expect
      .element(page.getByText("member-b took it first. Withdraw your claim."))
      .toBeVisible();
    await userEvent.click(button("Withdraw"));
    expect(rpc.withdraw).toHaveBeenCalledWith(RELAY, expect.objectContaining({ key: "2" }));
    await expect.element(page.getByText("Your claim is withdrawn.")).toBeVisible();
  });

  it("lets the loser clear a leftover assignment while the winner stays visible", async () => {
    const { emit, rpc } = setup();
    const winner = leaseStatus({
      lease: { holder: "member-b", state: "active", since: ago(MINUTE), claimants: ["member-b"] },
      actions: NO_ACTIONS,
    });
    rpc.check.mockResolvedValue(ok({ ...winner, actions: { ...NO_ACTIONS, withdraw: true } }));
    rpc.withdraw.mockResolvedValue(result("withdrawn", winner));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await expect
      .element(
        page.getByText("member-b holds this task. You withdrew your claim but are still assigned."),
      )
      .toBeVisible();
    await userEvent.click(button("Unassign me"));
    await expect.element(page.getByText("Your claim is withdrawn.")).toBeVisible();
    expect(button("Unassign me").elements()).toHaveLength(0);
    expect(page.getByTestId("owner-from-tracker").element().textContent).toContain("member-b");
    expect(rpc.withdraw).toHaveBeenCalledTimes(1);
    expect(rpc.release).not.toHaveBeenCalled();
  });

  it("shows why take and release are off, and a failed call in plain words", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValueOnce(
      ok(
        leaseStatus({
          availability: "no-permission",
          detail: "Needs triage access to example-org/example-app.",
          actions: NO_ACTIONS,
        }),
      ),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await expect
      .element(page.getByText("Needs triage access to example-org/example-app."))
      .toBeVisible();
    expect(document.querySelector('[data-testid="lease-buttons"] button')).toBeNull();
  });

  it("says the rate limit stopped a take and reads the lease again", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    rpc.take.mockResolvedValue({
      ok: false,
      message: "The tracker's rate limit is used up. Try again in a few minutes.",
    });
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    await userEvent.click(
      page.getByTestId("lease-confirm-dialog").getByRole("button", { name: "Send", exact: true }),
    );
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The tracker's rate limit is used up. Try again in a few minutes.");
    await vi.waitFor(() => expect(rpc.check).toHaveBeenCalledTimes(2));
    await expect.element(button("Take on desk")).toBeEnabled();
  });

  it("does not show an old failure again when the task is opened later", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    rpc.take.mockResolvedValue({
      ok: false,
      message: "The tracker's rate limit is used up. Try again in a few minutes.",
    });
    {
      await using _task = await openTask(card());
      await emit(feed([card()]));
      await userEvent.click(button("Take on desk"));
      await userEvent.click(
        page.getByTestId("lease-confirm-dialog").getByRole("button", { name: "Send", exact: true }),
      );
      await expect.element(page.getByRole("alert")).toBeVisible();
    }
    await using _again = await openTask(card());
    await emit(feed([card()]));
    await vi.waitFor(() => expect(rpc.check).toHaveBeenCalledTimes(3));
    await expect.element(button("Take on desk")).toBeEnabled();
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("asks nothing of the tracker without the leases flag or a local project", async () => {
    const off = setup();
    off.rpc.check.mockResolvedValue(ok(leaseStatus()));
    {
      await using _task = await openTask(card());
      await off.emit(feed([card()], false));
      await expect.element(page.getByRole("heading", { name: "Guild invites" })).toBeVisible();
      expect(off.rpc.check).not.toHaveBeenCalled();
      expect(document.querySelector('[data-testid="lease-buttons"]')).toBeNull();
    }
    const away = setup({ issues: false });
    away.rpc.check.mockResolvedValue(ok(leaseStatus()));
    await using _task = await openTask(card());
    await away.emit(feed([card()]));
    await expect
      .element(page.getByTestId("task-link-out"))
      .toHaveTextContent("No local project for example-appOpen on GitHub");
    expect(away.rpc.check).not.toHaveBeenCalled();
  });
});

describe("Take choices", () => {
  const openDialog = async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    return { emit, rpc };
  };

  it("opens on the choice used last and says so", async () => {
    const { emit, rpc } = await openDialog();
    rpc.takeChoice.mockResolvedValue(ok({ person: true, last: { kind: "claim_only" } }));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    const claim = page.getByRole("radio", { name: /Just claim it/ });
    await expect.element(claim).toHaveAttribute("aria-checked", "true");
    await expect.element(page.getByText("Last used")).toBeVisible();
    await expect
      .element(page.getByRole("radio", { name: /Send to my orchestrator/ }))
      .toHaveAttribute("aria-checked", "false");
    await userEvent.click(button("Claim"));
    expect(rpc.take).toHaveBeenCalledWith(RELAY, expect.anything(), "desk", {
      taskId: "t_2",
      choice: { kind: "claim_only" },
    });
  });

  it("starts working in a project of the machine, and names where", async () => {
    const { emit, rpc } = await openDialog();
    rpc.take.mockResolvedValue(
      ok({
        outcome: "taken" as const,
        status: heldByMe,
        destination: {
          kind: "started" as const,
          threadId: ThreadId.make("chat-1"),
          title: "Chat",
          projectId: project.id,
          projectTitle: "example-app",
        },
      }),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    await userEvent.click(page.getByRole("radio", { name: /Start working here/ }));
    // Needs a place first.
    await expect.element(button("Start")).toBeDisabled();
    await page.getByLabelText("Where").selectOptions(project.id);
    await expect.element(page.getByText("A new chat in example-app")).toBeVisible();
    await expect.element(page.getByText("The first turn starts now")).toBeVisible();
    await userEvent.click(button("Start"));
    expect(rpc.take).toHaveBeenCalledWith(RELAY, expect.anything(), "desk", {
      taskId: "t_2",
      choice: {
        kind: "start_here",
        place: { kind: "project", projectId: project.id },
        machine: LOCAL,
      },
    });
    await expect.element(page.getByText(/^Started in example-app/)).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Open the chat" })).toBeVisible();
  });

  it("makes a new folder from a valid name only", async () => {
    const { emit, rpc } = await openDialog();
    rpc.take.mockResolvedValue(result("taken", heldByMe));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    await userEvent.click(page.getByRole("radio", { name: /Start working here/ }));
    await page.getByLabelText("Where").selectOptions("__new__");
    await expect.element(button("Start")).toBeDisabled();
    await userEvent.fill(page.getByLabelText("Folder name"), "a/b");
    await expect.element(button("Start")).toBeDisabled();
    await userEvent.fill(page.getByLabelText("Folder name"), "web notes");
    await userEvent.click(button("Start"));
    expect(rpc.take).toHaveBeenCalledWith(RELAY, expect.anything(), "desk", {
      taskId: "t_2",
      choice: {
        kind: "start_here",
        place: { kind: "new_folder", name: "web notes" },
        machine: LOCAL,
      },
    });
  });

  it("reads the last choice from the selected machine, and again when another is picked", async () => {
    const { emit, rpc } = setup({ server: { me: ME, hasRepo: true } });
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    // Each machine keeps its own last choice.
    rpc.takeChoice.mockImplementation(async ({ environmentId }) =>
      ok({ person: true, last: environmentId === SERVER ? { kind: "claim_only" } : null }),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take…"));
    await expect.element(page.getByRole("radio", { name: "desk" })).toBeChecked();
    expect(rpc.takeChoice).toHaveBeenCalledWith(expect.objectContaining({ environmentId: LOCAL }));
    await expect
      .element(page.getByRole("radio", { name: /Send to my orchestrator/ }))
      .toHaveAttribute("aria-checked", "true");
    await expect.element(page.getByText("Last used")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("radio", { name: "dev-server" }));
    await vi.waitFor(() =>
      expect(rpc.takeChoice).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: SERVER }),
      ),
    );
    await expect
      .element(page.getByRole("radio", { name: /Just claim it/ }))
      .toHaveAttribute("aria-checked", "true");
    await expect.element(page.getByText("Last used")).toBeVisible();
  });

  it("offers no choices to a session that is not the person's, and takes with none", async () => {
    const { emit, rpc } = await openDialog();
    rpc.takeChoice.mockResolvedValue(ok({ person: false, last: null }));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    const dialog = page.getByTestId("lease-confirm-dialog");
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByRole("radiogroup", { name: "What to do with the task" }))
      .not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Take on desk", exact: true }));
    expect(rpc.take).toHaveBeenCalledWith(RELAY, expect.anything(), "desk", undefined);
  });

  it("is a radio group: the arrow keys move the choice and the focus, and one radio is tabbable", async () => {
    const { emit } = await openDialog();
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    const send = page.getByRole("radio", { name: /Send to my orchestrator/ });
    const start = page.getByRole("radio", { name: /Start working here/ });
    const claim = page.getByRole("radio", { name: /Just claim it/ });
    await expect.element(send).toHaveAttribute("aria-checked", "true");
    await expect.element(send).toHaveAttribute("tabindex", "0");
    await expect.element(start).toHaveAttribute("tabindex", "-1");
    await expect.element(claim).toHaveAttribute("tabindex", "-1");
    send.element().focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(start).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(start.element());
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(claim).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(send).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(claim).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(claim.element());
    await expect.element(claim).toHaveAttribute("tabindex", "0");
    await expect.element(send).toHaveAttribute("tabindex", "-1");
  });

  it("says what each choice left behind, including why nothing was sent", async () => {
    const { emit, rpc } = await openDialog();
    rpc.take.mockResolvedValueOnce(
      ok({
        outcome: "taken" as const,
        status: heldByMe,
        handoffFailure: "no_orchestrator" as const,
      }),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take on desk"));
    await userEvent.click(button("Send"));
    await expect
      .element(
        page.getByText(/You have no orchestrator in this workspace yet\. Nothing was sent\./),
      )
      .toBeVisible();
  });
});

describe("Release", () => {
  async function openRelease(releaseReasons?: BanneretFeedState["releaseReasons"]) {
    const harness = setup();
    harness.rpc.check.mockResolvedValue(ok(heldByMe));
    const shown = card({
      column: "taken",
      lease: {
        holder: { login: ME },
        state: "active",
        since: ago(MINUTE),
        lastSignalAt: ago(MINUTE),
        staleAt: ago(-6 * 60 * MINUTE),
        expiresAt: ago(-24 * 60 * MINUTE),
      },
    });
    const task = await openTask(shown);
    await harness.emit({ ...feed([shown]), ...(releaseReasons && { releaseReasons }) });
    await userEvent.click(button("Release…"));
    await expect.element(page.getByRole("dialog", { name: "Release task" })).toBeVisible();
    return { ...harness, task };
  }

  const radio = (name: string) => page.getByRole("radio", { name });
  const toggle = () => page.getByRole("switch", { name: "Free to continue" });
  const release = () => button("Release");

  it("turns Free to continue on by default only for handing over, out of usage and blocked", async () => {
    const { task } = await openRelease();
    await using _task = task;
    await expect.element(release()).toBeDisabled();
    const defaults: Array<[string, boolean]> = [
      ["Done", false],
      ["Blocked", true],
      ["Handing over", true],
      ["Out of usage", true],
      ["Wrong approach", false],
      ["Duplicate", false],
      ["Deprioritised", false],
      ["Other", false],
    ];
    for (const [reason, on] of defaults) {
      await userEvent.click(radio(reason));
      await expect.element(toggle()).toHaveAttribute("aria-checked", String(on));
    }
    // A person can still change it.
    await userEvent.click(radio("Done"));
    await userEvent.click(toggle());
    await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
  });

  it("offers the company's reasons with their labels exactly as given, then Other", async () => {
    const { rpc, task } = await openRelease([
      { id: "waiting_on_vendor", label: "Waiting on vendor", freeToContinueDefault: true },
      { id: "qa_rejected", label: "QA rejected", freeToContinueDefault: false },
    ]);
    await using _task = task;
    rpc.release.mockResolvedValue(result("released", leaseStatus()));
    const radios = page.getByRole("dialog", { name: "Release task" }).getByRole("radio");
    await expect.element(radios.nth(0)).toHaveAccessibleName("Waiting on vendor");
    await expect.element(radios.nth(1)).toHaveAccessibleName("QA rejected");
    await expect.element(radios.nth(2)).toHaveAccessibleName("Other");
    expect(radios.elements()).toHaveLength(3);
    await userEvent.click(radio("Waiting on vendor"));
    await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
    await userEvent.click(release());
    expect(rpc.release).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({ reason: "waiting_on_vendor", freeToContinue: true }),
    );
  });

  it("caps Other's text at 200 characters and sends it with the reason", async () => {
    const { rpc, task } = await openRelease();
    await using _task = task;
    rpc.release.mockResolvedValue(result("released", leaseStatus()));
    await userEvent.click(radio("Other"));
    await expect.element(release()).toBeDisabled();
    await expect
      .element(page.getByTestId("release-problem"))
      .toHaveTextContent("Say why when the reason is Other.");
    const why = page.getByLabelText("Why");
    await userEvent.fill(why, "é".repeat(201));
    await expect
      .element(page.getByTestId("counter-characters"))
      .toHaveTextContent("201 / 200 characters");
    await expect.element(release()).toBeDisabled();
    await userEvent.fill(why, "not needed after the redesign");
    await expect.element(release()).toBeEnabled();
    await userEvent.click(release());
    expect(rpc.release).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({
        key: "2",
        reason: "other",
        reasonText: "not needed after the redesign",
        freeToContinue: false,
      }),
    );
    expect(rpc.release.mock.calls[0]?.[1]).not.toHaveProperty("note");
    await expect
      .element(page.getByRole("dialog", { name: "Release task" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Released.")).toBeVisible();
    await expect.element(page.getByText("Nobody holds it")).toBeVisible();
    expect(page.getByTestId("task-status-why").elements()).toHaveLength(0);
  });

  it("caps the note at 2 KB with a live counter and sends Goal, Done and Next as plain lines", async () => {
    const { rpc, task } = await openRelease();
    await using _task = task;
    rpc.release.mockResolvedValue(result("released", leaseStatus()));
    await userEvent.click(radio("Out of usage"));
    const goal = page.getByLabelText("Goal");
    await userEvent.fill(goal, "a".repeat(2050));
    await expect.element(page.getByTestId("counter-bytes")).toHaveTextContent("2056 / 2048 bytes");
    await expect.element(release()).toBeDisabled();
    await expect
      .element(page.getByTestId("release-problem"))
      .toHaveTextContent("The note is longer than 2048 bytes.");
    await userEvent.fill(goal, "Limit invites per guild.");
    await userEvent.fill(page.getByLabelText("Next"), "Return 429 from the invite route.");
    await expect.element(page.getByTestId("counter-bytes")).toHaveTextContent("70 / 2048 bytes");
    await userEvent.click(release());
    expect(rpc.release).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({
        reason: "out_of_usage",
        freeToContinue: true,
        note: "Goal: Limit invites per guild.\nNext: Return 429 from the invite route.",
      }),
    );
  });

  it("keeps the dialog open with the reason when the release fails", async () => {
    const { rpc, task } = await openRelease();
    await using _task = task;
    rpc.release.mockResolvedValue({
      ok: false,
      message: "This device may not change tasks on this server. Ask its owner for operate access.",
    });
    await userEvent.click(radio("Done"));
    await userEvent.click(release());
    await expect
      .element(page.getByRole("dialog", { name: "Release task" }).getByRole("alert"))
      .toHaveTextContent(
        "This device may not change tasks on this server. Ask its owner for operate access.",
      );
  });

  forEachViewport("a company's 32 release reasons with 80-character labels", async (at) => {
    using _storage = keepBrowserStorage();
    const harness = setup();
    harness.rpc.check.mockResolvedValue(ok(heldByMe));
    const shown = card({
      column: "taken",
      lease: {
        holder: { login: ME },
        state: "active",
        since: ago(MINUTE),
        lastSignalAt: ago(MINUTE),
        staleAt: ago(-6 * 60 * MINUTE),
        expiresAt: ago(-24 * 60 * MINUTE),
      },
    });
    const releaseReasons = Array.from({ length: 32 }, (_, i) => ({
      id: `reason_${i}`,
      label: `${i + 1}. Waiting on the vendor's security review of the signed release candidate`
        .padEnd(80, ".")
        .slice(0, 80),
      freeToContinueDefault: i % 2 === 0,
    }));
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    try {
      await using _screen = await render(
        <div style={{ height: "100vh" }}>
          <TaskPanel surface={taskSurface(RELAY, shown.task)} threadRef={null} />
          <ReleaseDialogHost />
        </div>,
      );
      await harness.emit({ ...feed([shown]), releaseReasons });
      await userEvent.click(button("Release…"));
      const dialog = page.getByTestId("release-dialog");
      await expect.element(dialog).toBeVisible();
      const radios = dialog.getByRole("radio");
      expect(radios.elements()).toHaveLength(33);
      await userEvent.click(radios.nth(31));
      expectInside(dialog.element(), windowRect(), "the release dialog");
      for (const name of ["Cancel", "Release"]) expectClickable(button(name).element(), name);
      const last = dialog.getByText(releaseReasons[31]!.label, { exact: true }).element();
      last.scrollIntoView({ block: "nearest" });
      expectUnclipped(last, "the last reason", "x");
      expectNoPageScroll();
      await at.screenshot();
    } finally {
      style.remove();
    }
  });
});

describe("Incomplete", () => {
  it("posts a takeover notice after confirmation and shows the pending deadline", async () => {
    const { emit, rpc } = setup();
    const held = { holder: "holder", state: "stale", since: ago(MINUTE), claimants: ["holder"] };
    rpc.check.mockResolvedValue(
      ok(
        leaseStatus({
          lease: held,
          actions: { ...NO_ACTIONS, takeover: true },
        }),
      ),
    );
    rpc.take.mockResolvedValue(
      result(
        "takeover_pending",
        leaseStatus({
          lease: held,
          actions: NO_ACTIONS,
          takeover: { by: ME, deadline: ago(-60 * MINUTE) },
        }),
      ),
    );
    await using _task = await openTask(card());
    await emit({ ...feed([card()]), leaseTakeover: true });

    await userEvent.click(button("Request takeover…"));
    await expect
      .element(page.getByText("The current holder can end the request", { exact: false }))
      .toBeVisible();
    expect(rpc.take).not.toHaveBeenCalled();
    await userEvent.click(button("Post notice"));
    expect(rpc.take).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({ key: "2" }),
      "desk",
      undefined,
      true,
    );
    await expect.element(page.getByText("Takeover notice posted.")).toBeVisible();
    await expect.element(page.getByText(/requested a takeover. It transfers after/)).toBeVisible();
    await expect.element(button("Request takeover…")).not.toBeInTheDocument();
  });

  it("removes the cached takeover action and cancels deadline reads when switched off", async () => {
    const now = Date.UTC(2026, 2, 20);
    vi.setSystemTime(now);
    const { emit, rpc } = setup();
    const timeout = vi.spyOn(window, "setTimeout");
    const clear = vi.spyOn(window, "clearTimeout");
    const deadline = ago(-60 * MINUTE);
    const view = card({
      lease: {
        holder: { login: "holder" },
        claim: "holder/private",
        state: "stale",
        since: ago(MINUTE),
        lastSignalAt: ago(MINUTE),
        staleAt: ago(MINUTE),
        expiresAt: deadline,
      },
    });
    rpc.check.mockResolvedValue(
      ok(
        leaseStatus({
          lease: { holder: "holder", state: "stale", since: ago(MINUTE), claimants: ["holder"] },
          actions: { ...NO_ACTIONS, takeover: true },
          takeover: { by: "requester", deadline },
        }),
      ),
    );
    try {
      await using _task = await openTask(view);
      await emit({ ...feed([view]), leaseTakeover: true });
      await expect.element(button("Request takeover…")).toBeVisible();
      const scheduled = timeout.mock.calls.findIndex(
        ([, delay]) =>
          typeof delay === "number" && Math.abs(delay - (Date.parse(deadline) - now)) < 5000,
      );
      expect(scheduled).toBeGreaterThanOrEqual(0);
      const timer = timeout.mock.results[scheduled]?.value;
      const reads = rpc.check.mock.calls.length;
      await act(async () => {
        useFeatureChoices.setState({
          [LOCAL]: [
            { workspaceId: "ent-0123456789abcdef", feature: "leaseTakeover", enabled: false },
          ],
        });
      });
      await expect.element(button("Request takeover…")).not.toBeInTheDocument();
      expect(clear).toHaveBeenCalledWith(timer);
      await emit({
        ...feed([{ ...view, lease: { ...view.lease!, state: "expired" } }]),
        leaseTakeover: true,
      });
      expect(rpc.check).toHaveBeenCalledTimes(reads);
    } finally {
      useFeatureChoices.setState({ [LOCAL]: undefined });
      timeout.mockRestore();
      clear.mockRestore();
      vi.useRealTimers();
    }
  });

  it("retries a recorded release without asking for a second reason", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(
      ok(
        leaseStatus({
          lease: { holder: ME, state: "incomplete", since: ago(5 * MINUTE), claimants: [] },
          actions: { ...NO_ACTIONS, finish: true, withdraw: true },
        }),
      ),
    );
    rpc.finish.mockResolvedValue(result("released", leaseStatus()));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await expect
      .element(
        page.getByText("Your release was recorded. Retry to clear the assignment and claim label."),
      )
      .toBeVisible();
    await userEvent.click(button("Retry release"));
    await expect.element(page.getByText("Released.")).toBeVisible();
    expect(rpc.finish).toHaveBeenCalledTimes(1);
    expect(rpc.release).not.toHaveBeenCalled();
  });

  it("retries a partial claim without marking the task complete", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(
      ok(
        leaseStatus({
          lease: { holder: ME, state: "incomplete", since: ago(5 * MINUTE), claimants: [ME] },
          actions: { ...NO_ACTIONS, finish: true, withdraw: true },
        }),
      ),
    );
    rpc.finish.mockResolvedValue(result("taken", heldByMe));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await expect
      .element(
        page.getByText(
          "The tracker only saved part of your claim. Retry to keep it, or withdraw it.",
        ),
      )
      .toBeVisible();
    await expect.element(button("Withdraw")).toBeVisible();
    expect(page.getByTestId("task-status-why").elements()).toHaveLength(0);
    await userEvent.click(button("Retry claim"));
    expect(rpc.finish).toHaveBeenCalledWith(RELAY, expect.objectContaining({ key: "2" }));
    await expect.element(page.getByText("Taken by you.")).toBeVisible();
    expect(rpc.withdraw).not.toHaveBeenCalled();
  });
});

describe("Task dialog facts", () => {
  it("shows the owner, stage and every pull request with its checks", async () => {
    const { emit, rpc } = setup();
    rpc.check.mockResolvedValue(
      ok(
        leaseStatus({
          lease: {
            holder: "member-b",
            state: "stale",
            since: ago(3 * 24 * 60 * MINUTE),
            claimants: ["member-b"],
          },
          actions: NO_ACTIONS,
        }),
      ),
    );
    const shown = card({
      column: "taken",
      lease: {
        holder: { login: "member-b" },
        state: "stale",
        since: ago(3 * 24 * 60 * MINUTE),
        lastSignalAt: ago(7 * 60 * MINUTE),
        staleAt: ago(MINUTE),
        expiresAt: ago(-17 * 60 * MINUTE),
      },
      prs: [
        { number: 57, url: "https://github.com/example-org/example-app/pull/57", state: "merged" },
        {
          number: 60,
          url: "https://github.com/example-org/example-app/pull/60",
          state: "open",
          checks: { state: "passing" },
        },
      ],
    });
    await using _task = await openTask(shown);
    await emit(feed([shown]));
    const panel = () => document.querySelector("[data-task-panel]")!;
    await vi.waitFor(() => expect(panel().textContent).toContain("Stage 1: Identity core"));
    const facts = [...panel().querySelectorAll("dt")].map((term) => term.textContent);
    // Every row stays, so each task's facts have the same shape; a missing one says so. Check is
    // left out only because this relay has no sign-off rule.
    expect(facts).toEqual([
      "Owner",
      "Opened",
      "Closed",
      "Pull requests",
      "Merge approvals",
      "Stage",
      "Preview",
      "Rests on",
      "Last release",
    ]);
    const empty = (label: string) =>
      [...panel().querySelectorAll("dt")]
        .find((term) => term.textContent === label)
        ?.nextElementSibling?.querySelector("[data-fact-empty]")?.textContent;
    expect(panel().textContent).toContain("#60 · Approval rules unavailable");
    expect(empty("Closed")).toBe("Still open");
    // The relay served no task read here, so it has not said whether there is a preview.
    expect(empty("Preview")).toBe("Not known");
    expect(empty("Rests on")).toBe("None");
    expect(panel().querySelector('[data-slot="lease-chip"]')?.textContent).toBe("member-bquiet");
    expect(panel().textContent).not.toContain("claimed 3 d ago");
    expect([...panel().querySelectorAll("[data-pr]")].map((pr) => pr.textContent)).toEqual([
      "#57 merged",
      "#60 openChecks passing",
    ]);
  });

  it("shows the last release: who, when, why and the note as plain text", async () => {
    const { emit, rpc } = setup();
    const lastRelease = {
      by: "member-b",
      at: ago(2 * 60 * MINUTE),
      reason: "other",
      reasonText: "**moved** to <b>v2</b>",
      freeToContinue: true,
      note: "Goal: Limit invites.\nNext: Return 429.",
    };
    rpc.check.mockResolvedValue(ok(leaseStatus({ lastRelease })));
    const shown = card({
      lastRelease: { ...lastRelease, by: { login: "member-b" } },
    });
    await using _task = await openTask(shown);
    await emit(feed([shown]));
    const release = page.getByTestId("task-last-release");
    await expect.element(release).toBeVisible();
    const text = release.element().textContent;
    expect(text).toContain("member-b");
    expect(text).toContain("Other: **moved** to <b>v2</b>");
    expect(release.element().querySelector("time")).toBeNull();
    expect(text).toContain("Free to continue");
    expect(release.element().querySelector("b")).toBeNull();
    expect(page.getByTestId("task-last-release-note").element().textContent).toBe(
      "Goal: Limit invites.\nNext: Return 429.",
    );
    // The last holder left it free to continue, so Take reads Continue.
    await expect.element(button("Continue on desk")).toBeVisible();
  });
});

describe("Machines", () => {
  const ON_SERVER = { environmentId: SERVER, relayOrigin: RELAY.relayOrigin };

  it("can claim from a linked machine without a checkout and skip the hand-off", async () => {
    const { emit, rpc } = setup({ localRepo: false, server: { me: ME, hasRepo: false } });
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    rpc.take.mockResolvedValue(result("taken", heldByMe));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take…"));
    await userEvent.click(page.getByRole("radio", { name: "dev-server" }));
    await userEvent.click(page.getByRole("radio", { name: /Just claim it/ }));
    await userEvent.click(button("Claim"));
    expect(rpc.take).toHaveBeenCalledWith(
      ON_SERVER,
      expect.objectContaining({ key: "2" }),
      "dev-server",
      { taskId: "t_2", choice: { kind: "claim_only" } },
    );
    await expect.element(page.getByText("Taken by you.")).toBeVisible();

    // Release goes to the machine that took it, and says so.
    rpc.release.mockResolvedValue(result("released", leaseStatus()));
    await userEvent.click(button("Release…"));
    await expect
      .element(page.getByTestId("release-machine"))
      .toHaveTextContent("Releases on dev-server.");
    await userEvent.click(page.getByRole("radio", { name: "Done" }));
    await userEvent.click(button("Release"));
    expect(rpc.release).toHaveBeenCalledWith(
      ON_SERVER,
      expect.objectContaining({ reason: "done" }),
    );
  });

  it("names each tracker account in Take and explains a linked machine's mismatch", async () => {
    const { emit, rpc } = setup({ server: { me: ME, hasRepo: true } });
    rpc.check.mockImplementation(async (target) =>
      ok(
        target.environmentId === SERVER
          ? leaseStatus({
              viewer: "other",
              availability: "wrong-account",
              detail: "The tracker is signed in as other, but the relay knows you as member-a.",
            })
          : leaseStatus(),
      ),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await userEvent.click(button("Take…"));
    const dialog = page.getByTestId("lease-confirm-dialog");
    await vi.waitFor(() => {
      const text = dialog.element().textContent;
      expect(text).toContain("Claims as member-a on desk");
      expect(text).toContain("Claims as other on dev-server");
      expect(text).toContain("the relay knows you as member-a");
    });
  });

  it("asks which machine when two have the repository, and routes the take to the one picked", async () => {
    const { emit, rpc } = setup({ server: { me: ME, hasRepo: true } });
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    rpc.take.mockResolvedValue(
      ok({
        outcome: "taken",
        status: heldByMe,
        destination: {
          kind: "sent",
          threadId: ThreadId.make("routing"),
          title: "Project planning",
        },
        detail: "Taken. Sent to Project planning.",
      }),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));

    // The page's own machine is the default; the check runs there only.
    await vi.waitFor(() => expect(rpc.check).toHaveBeenCalledTimes(1));
    expect(rpc.check).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({ scope: "example-org/example-app" }),
    );
    await userEvent.click(button("Take…"));
    const dialog = page.getByTestId("lease-confirm-dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(page.getByRole("radio", { name: "desk" })).toBeChecked();
    expect(rpc.take).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("radio", { name: "dev-server" }));
    await userEvent.click(button("Send"));
    expect(rpc.take).toHaveBeenCalledWith(
      ON_SERVER,
      expect.objectContaining({ scope: "example-org/example-app" }),
      "dev-server",
      { taskId: "t_2", choice: { kind: "send_to_orchestrator" } },
    );
    await expect
      .element(page.getByTestId("lease-notice"))
      .toHaveTextContent("Taken. Sent to Project planning. Open the chat");
    await expect
      .element(page.getByRole("link", { name: "Open the chat", exact: true }))
      .toHaveAttribute("href", "/dev-server-env/routing");
    // This task remembers the selected machine.
    expect(Object.values(useLeaseMachineStore.getState().choices)).toContain(SERVER);
  });

  it("keeps the machine switch when the default machine cannot be reached", async () => {
    const { emit, rpc } = setup({ server: { me: ME, hasRepo: true } });
    rpc.check.mockImplementation(async (where) =>
      where.environmentId === LOCAL
        ? {
            ok: false,
            message: "The Hub server is not reachable. Check the task before trying again.",
          }
        : ok(leaseStatus()),
    );
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await expect.element(page.getByRole("alert")).toBeVisible();
    await userEvent.click(page.getByTestId("lease-machine-switcher"));
    await userEvent.click(page.getByRole("menuitem", { name: /dev-server/ }));
    await vi.waitFor(() =>
      expect(rpc.check).toHaveBeenLastCalledWith(
        ON_SERVER,
        expect.objectContaining({ scope: "example-org/example-app" }),
      ),
    );
    await expect.element(button("Take…")).toBeEnabled();
  });

  it("ignores a linked server that belongs to someone else", async () => {
    const { emit, rpc } = setup({
      localRepo: false,
      server: { me: "member-b", hasRepo: true },
    });
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    // The link row says no project here has it; the other person's server adds nothing.
    await expect
      .element(page.getByTestId("task-link-out"))
      .toHaveTextContent("No local project for example-appOpen on GitHub");
    expect(rpc.check).toHaveBeenCalledWith(RELAY, expect.objectContaining({ key: "2" }));
    await expect.element(button("Take on desk")).toBeVisible();
  });

  it("says a server with the repository has not joined the company, and writes nothing", async () => {
    const { emit, rpc } = setup({ localRepo: false, server: { me: null, hasRepo: true } });
    rpc.check.mockResolvedValue(ok(leaseStatus()));
    await using _task = await openTask(card());
    await emit(feed([card()]));
    await expect.element(button("Take on desk")).toBeVisible();
    expect(rpc.check).toHaveBeenCalledTimes(1);
    expect(rpc.take).not.toHaveBeenCalled();
  });
});

describe("A company's own tracker", () => {
  const TITLE = "Example Jira";
  const external = card({
    task: {
      id: "t_2",
      title: "Guild invites",
      ref: {
        tracker: "fixture_jira",
        host: "jira.example.test",
        scope: "PLAT",
        key: "PLAT-2",
        url: "https://jira.example.test/browse/PLAT-2",
      },
      openedAt: "2026-11-20T09:00:00.000Z",
      closedAt: null,
    },
  });
  /** For the layout: a card whose words agree with a held task. */
  const heldCard: BanneretBoardCard = {
    ...external,
    status: "built",
    statusWhy: "Someone holds it at the company's tracker.",
  };
  /** The relay's board for external tasks: no Banneret leases, and a source that owns the claims. */
  const companyFeed = (
    owner: { title?: string; leases?: "unsupported" } = {},
    shown = external,
  ): BanneretFeedState => ({
    ...feed([shown], false),
    elsewhere: {
      tasks: { owner: "external", source: "fixture-jira", title: TITLE, prefix: "", ...owner },
    },
  });
  const sourceStatus = (extra: Partial<TaskLeaseStatus> = {}) =>
    leaseStatus({ viewer: null, ...extra });
  const held = (holder: string) =>
    sourceStatus({
      lease: { holder, state: "active", since: null, claimants: [holder] },
      actions: { ...NO_ACTIONS, release: true },
    });

  it("takes and releases at the source, and can just claim it", async () => {
    const { emit, rpc } = setup({ issues: false });
    rpc.check.mockResolvedValue(ok(sourceStatus()));
    const take = deferred<TaskLeaseResult>();
    rpc.take.mockReturnValue(take.promise);
    rpc.release.mockResolvedValue(result("released", sourceStatus()));
    await using _task = await openTask(external);
    await emit(companyFeed());

    await expect
      .element(page.getByTestId("lease-source"))
      .toHaveTextContent("Take and release use your sign-in to Example Jira on desk.");
    await expect
      .element(page.getByTestId("owner-from-source"))
      .toHaveTextContent("Nobody holds it, says Example Jira");
    await userEvent.click(button("Take on desk"));
    const dialog = page.getByTestId("lease-confirm-dialog");
    await dialog.getByRole("radio", { name: /Just claim it/ }).click();
    await dialog.getByRole("button", { name: "Claim" }).click();
    expect(rpc.take).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({ taskId: "t_2" }),
      "desk",
      { taskId: "t_2", choice: { kind: "claim_only" } },
    );
    await expect
      .element(page.getByTestId("lease-progress"))
      .toHaveTextContent("Waiting for Example Jira…");
    expect(document.querySelector('[data-slot="read-back-bar"]')).toBeNull();

    await act(() => take.resolve(result("taken", held("member-a"))));
    await expect
      .element(page.getByTestId("owner-from-source"))
      .toHaveTextContent("member-a, says Example Jira");
    await expect.element(button("Hand off…")).not.toBeInTheDocument();
    await expect.element(page.getByText("Open on Example Jira")).toBeVisible();

    await userEvent.click(button("Release…"));
    await userEvent.click(page.getByRole("radio", { name: "Done" }));
    await userEvent.click(button("Release"));
    expect(rpc.release).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({ taskId: "t_2", reason: "done" }),
    );
    await expect.element(page.getByText("Released.")).toBeVisible();
  });

  const delegated = (claim: string) => ({
    ...held("member-b"),
    actions: { ...NO_ACTIONS, delegatedRelease: { claim, holderId: "user-b" } },
  });

  it("names the holder, cancels without a write and releases only the displayed claim", async () => {
    const { emit, rpc } = setup({ issues: false });
    rpc.check.mockResolvedValue(ok(delegated("claim-7")));
    rpc.release.mockResolvedValue(result("released", sourceStatus()));
    await using _task = await openTask(external);
    await emit(companyFeed());
    await userEvent.click(button("Release for member-b…"));
    const dialog = page.getByTestId("release-dialog");
    await expect
      .element(dialog.getByText("member-b holds this task. Releasing it ends their claim."))
      .toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect.element(dialog).not.toBeInTheDocument();
    expect(rpc.release).not.toHaveBeenCalled();
    await userEvent.click(button("Release for member-b…"));
    await userEvent.click(dialog.getByRole("radio", { name: "Done" }));
    await userEvent.click(button("Release"));
    expect(rpc.release).toHaveBeenCalledWith(
      RELAY,
      expect.objectContaining({
        taskId: "t_2",
        reason: "done",
        delegatedRelease: { claim: "claim-7", holderId: "user-b" },
      }),
    );
    await expect.element(page.getByText("Released.")).toBeVisible();
  });

  it("stops offering a stale release after the same person claims again", async () => {
    const { emit, rpc } = setup({ issues: false });
    rpc.check.mockResolvedValue(ok(delegated("claim-7")));
    rpc.release.mockResolvedValue({
      ok: false,
      message: "Example Jira says that claim has changed. Open the task again.",
    });
    await using _task = await openTask(external);
    await emit(companyFeed());
    await userEvent.click(button("Release for member-b…"));
    const dialog = page.getByTestId("release-dialog");
    await userEvent.click(dialog.getByRole("radio", { name: "Done" }));
    await userEvent.fill(page.getByLabelText("Goal"), "Verify the invitation email");
    rpc.check.mockResolvedValue(ok(delegated("claim-8")));
    await userEvent.click(button("Release"));
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent(
        "You can no longer release this claim for member-b. Check the current owner before trying again.",
      );
    await expect.element(dialog.getByText("Goal: Verify the invitation email")).toBeVisible();
    expect(button("Release").elements()).toHaveLength(0);
    expect(rpc.release).toHaveBeenCalledTimes(1);
    await userEvent.click(dialog.getByRole("button", { name: "Close", exact: true }).last());
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(button("Release for member-b…")).toBeVisible();
  });

  it("keeps the same claim retryable when the source did not answer", async () => {
    const { emit, rpc } = setup({ issues: false });
    rpc.check.mockResolvedValue(ok(delegated("claim-7")));
    rpc.release
      .mockResolvedValueOnce({ ok: false, message: "Example Jira did not answer. Try again." })
      .mockResolvedValueOnce(result("released", sourceStatus()));
    await using _task = await openTask(external);
    await emit(companyFeed());
    await userEvent.click(button("Release for member-b…"));
    await userEvent.click(page.getByRole("radio", { name: "Done" }));
    await userEvent.click(button("Release"));
    await expect
      .element(page.getByTestId("release-dialog").getByRole("alert"))
      .toHaveTextContent("Example Jira did not answer. Try again.");
    await userEvent.click(button("Release"));
    await expect.element(page.getByText("Released.")).toBeVisible();
    expect(rpc.release.mock.calls[1]).toEqual(rpc.release.mock.calls[0]);
  });

  it("hides Release for another member's plugin claim", async () => {
    const { emit, rpc } = setup({ issues: false });
    rpc.check.mockResolvedValue(
      ok({
        ...held("member-b"),
        actions: NO_ACTIONS,
      }),
    );
    await using _task = await openTask(external);
    await emit(companyFeed());
    await expect
      .element(page.getByTestId("owner-from-source"))
      .toHaveTextContent("member-b, says Example Jira");
    await expect.element(button("Release…")).not.toBeInTheDocument();
    await expect.element(button("Release for member-b…")).not.toBeInTheDocument();
  });

  it("takes on a second joined machine without a checkout", async () => {
    const { emit, rpc } = setup({ issues: false, server: { me: ME, hasRepo: false } });
    rpc.check.mockResolvedValue(ok(sourceStatus()));
    rpc.take.mockResolvedValue(result("taken", held(ME)));
    await using _task = await openTask(external);
    await emit(companyFeed());
    await userEvent.click(button("Take…"));
    const dialog = page.getByTestId("lease-confirm-dialog");
    await dialog.getByRole("radio", { name: "dev-server" }).click();
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    expect(rpc.check).toHaveBeenCalledWith(
      { ...RELAY, environmentId: SERVER },
      expect.objectContaining({ taskId: "t_2" }),
    );
    expect(rpc.take).toHaveBeenCalledWith(
      { ...RELAY, environmentId: SERVER },
      expect.objectContaining({ taskId: "t_2" }),
      "dev-server",
      { taskId: "t_2", choice: { kind: "send_to_orchestrator" } },
    );
  });

  it("shows the source's refusal and a silent source by name", async () => {
    const { emit, rpc } = setup({ issues: false });
    rpc.check.mockResolvedValue(ok(sourceStatus()));
    rpc.take.mockResolvedValue({
      ok: false,
      message: "Example Jira did not answer. Your claim may have gone through. Try again.",
    });
    await using _task = await openTask(external);
    await emit(companyFeed());
    await userEvent.click(button("Take on desk"));
    await page
      .getByTestId("lease-confirm-dialog")
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "Example Jira did not answer. Your claim may have gone through. Try again.",
      );
  });

  it("offers nothing, and says why, when the relay does not leave claims to the source", async () => {
    const { emit, rpc } = setup({ issues: false });
    await using _task = await openTask(external);
    await emit(companyFeed({ leases: "unsupported" }));
    await expect
      .element(page.getByTestId("lease-source-off"))
      .toHaveTextContent(
        "Example Jira owns tasks, but the relay does not leave claims to it, so take and release are off.",
      );
    await expect.element(button("Take on desk")).not.toBeInTheDocument();
    expect(rpc.check).not.toHaveBeenCalled();
  });

  forEachViewport("company tracker take and release", async (at) => {
    using _storage = keepBrowserStorage();
    const { emit, rpc } = setup({ issues: false });
    const title = "Example organization engineering programme issue tracking service";
    rpc.check.mockResolvedValue(ok(held("member-a-platform-engineering-rotation")));
    rpc.release.mockResolvedValue({
      ok: false,
      message: `${title} says you do not hold this task. An earlier try may have released it.`,
    });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    try {
      await using screen = await render(
        <div style={{ height: "100vh" }}>
          <TaskPanel surface={taskSurface(RELAY, external.task)} threadRef={null} />
          <ReleaseDialogHost />
        </div>,
      );
      await emit(companyFeed({ title }, heldCard));
      await expect.element(screen.getByTestId("lease-source")).toBeVisible();
      await userEvent.click(button("Release…"));
      await userEvent.click(page.getByRole("radio", { name: "Done" }));
      await userEvent.click(button("Release"));
      await expect.element(page.getByTestId("release-dialog").getByRole("alert")).toBeVisible();
      await userEvent.click(button("Cancel"));
      await expect.element(page.getByTestId("release-dialog")).not.toBeInTheDocument();
      expectClickable(button("Release…").element(), "Release");
      for (const id of ["lease-source", "owner-from-source", "lease-notice"])
        expectUnclipped(page.getByTestId(id).element(), id, "x");
      expectNoPageScroll();
      await at.screenshot();
    } finally {
      style.remove();
    }
  });
});

forEachViewport("takeover notice", async (at) => {
  using _storage = keepBrowserStorage();
  const { emit, rpc } = setup();
  rpc.check.mockResolvedValue(
    ok(
      leaseStatus({
        lease: { holder: "holder", state: "stale", since: ago(MINUTE), claimants: ["holder"] },
        actions: { ...NO_ACTIONS, takeover: true },
      }),
    ),
  );
  await using _task = await openTask(card(), { keepViewport: true });
  await emit({ ...feed([card()]), leaseTakeover: true });
  await userEvent.click(button("Request takeover…"));
  const dialog = page.getByTestId("lease-confirm-dialog");
  await expect.element(dialog).toBeVisible();
  expectUnclipped(dialog.element(), "takeover dialog", "x");
  expectClickable(button("Post notice").element(), "Post notice");
  expectNoPageScroll();
  await at.screenshot();
});
