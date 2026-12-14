import { feedRpc } from "./relayFeedStore";
import { useTrackerLogins } from "./accountIdentity";
import appCss from "../index.css?inline";
import {
  CALM_HOST_PRESSURE,
  EnvironmentId,
  mergeBanneretWorkspaces,
  ProjectId,
  type BanneretEnrolmentView,
  type BanneretWorkspace,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import {
  useConnectedEnvironmentIds,
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  useDelegatedUnderParent,
  useProject,
  useProjects,
  useQuietThreadShells,
  useThreadShell,
  useServerConfigs,
} from "../state/entities";
import type { Project } from "../types";
import { enrolmentRpc, refreshEnrolment, useEnrolmentStore } from "./enrolmentStore";
import {
  expectClickable,
  expectNoOverlap,
  expectNoPageScroll,
  expectReadableLines,
  forEachViewport,
} from "./test/viewports";
import { WorkspacesHost } from "./WorkspacesHost";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import {
  loadEnvironmentWorkspaces,
  openWorkspaceDialog,
  useWorkspacesStore,
  workspacesRpc,
} from "./workspacesStore";

const state = vi.hoisted(() => ({ openExternal: vi.fn() }));

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("./accountIdentity", async (load) => ({
  ...(await load<typeof import("./accountIdentity")>()),
  useTrackerLogins: vi.fn(() => []),
}));
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () => ({ shell: { openExternal: state.openExternal } }) as never,
}));

const LOCAL = EnvironmentId.make("local");
// A Tailscale relay on a non-default port, as the live relay runs.
const ORIGIN = "https://relay-host.tail0000.ts.net:10000";
const WORKSPACE_ID = "ent-0123456789abcdef";
const TARGET = { environmentId: LOCAL, relayOrigin: ORIGIN };
/** A second company's relay, joined from the same machine. */
const OTHER_ORIGIN = "https://oss-relay.example.org";
const OTHER_ID = "ent-fedcba9876543210";

/** A `none` view of a relay, with the last result. */
const none = (reason?: string, origin = ORIGIN): BanneretEnrolmentView => ({
  state: "none",
  workspaceId: origin === ORIGIN ? WORKSPACE_ID : OTHER_ID,
  relayOrigin: origin,
  ...(reason === undefined ? {} : { reason }),
});
const HOSTILE = '<img src=x onerror="window.__pwned=1">';

function project(id: string, remoteUrl: string | null): Project {
  return {
    id: ProjectId.make(id),
    environmentId: LOCAL,
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity:
      remoteUrl === null
        ? null
        : {
            canonicalKey: `github.com/example-org/${id}`,
            locator: { source: "git-remote", remoteName: "origin", remoteUrl },
            displayName: `example-org/${id}`,
          },
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

const projects = [
  project("alpha", "git@github.com:example-org/alpha.git"),
  project("beta", "git@github.com:other-org/beta.git"),
];

/** A stubbed environment: what the server would answer, driven by the test. */
function setup(displayName = "Example Company") {
  vi.spyOn(enrolmentRpc, "resources").mockResolvedValue({
    ok: false,
    message: "No resource sample",
  });
  const nothing = { joined: true, value: null, fetchedAt: null };
  vi.spyOn(feedRpc, "today").mockResolvedValue(nothing);
  vi.spyOn(feedRpc, "needs").mockResolvedValue(nothing);
  useWorkspacesStore.setState({
    byEnvironment: {},
    local: [],
    activeId: null,
    dialog: null,
  });
  useEnrolmentStore.setState({ views: {}, machines: {}, missingStatusRpc: {} });
  vi.mocked(useTrackerLogins).mockReturnValue([]);
  state.openExternal.mockReset().mockResolvedValue(undefined);
  let stored: BanneretWorkspace[] = [];
  vi.spyOn(workspacesRpc, "list").mockImplementation(async () => ({ workspaces: stored }));
  vi.spyOn(workspacesRpc, "put").mockImplementation(async (_environmentId, workspaces) => {
    stored = mergeBanneretWorkspaces(stored, workspaces);
    return { workspaces: stored };
  });
  // What the server knows, per relay; `view` is the relay under test's.
  const views = new Map<string, BanneretEnrolmentView>();
  let view: BanneretEnrolmentView = none();
  const pending: BanneretEnrolmentView = {
    state: "requested",
    workspaceId: WORKSPACE_ID,
    relayOrigin: ORIGIN,
    displayName,
    label: "Ada laptop",
    confirmCode: "ABCD2345",
    browserUrl: `${ORIGIN}/admin/hub/enroll/pr_1`,
    expiresAt: "2099-01-01T00:10:00.000Z",
    pairingId: "pr_1",
  };
  const spies = {
    status: vi.spyOn(enrolmentRpc, "status").mockImplementation(async () => ({
      ok: true,
      value: {
        enrolments: [...views.values()]
          .filter((entry) => entry.relayOrigin !== ORIGIN)
          .concat(view.state === "none" && view.reason === undefined ? [] : [view])
          .toSorted((a, b) => a.relayOrigin.localeCompare(b.relayOrigin)),
        machine: { environmentId: "local", hostname: "ada-laptop", hubVersion: "0.1.1225" },
      },
    })),
    probe: vi.spyOn(enrolmentRpc, "probe").mockImplementation(async () => ({
      ok: true,
      value: { origin: ORIGIN, displayName },
    })),
    start: vi.spyOn(enrolmentRpc, "start").mockImplementation(async () => {
      view = pending;
      return { ok: true, value: view };
    }),
    cancel: vi.spyOn(enrolmentRpc, "cancel").mockImplementation(async () => {
      view = none("cancelled");
      return { ok: true, value: view };
    }),
    leave: vi.spyOn(enrolmentRpc, "leave"),
    machines: vi.spyOn(enrolmentRpc, "machines").mockImplementation(async () => ({
      ok: true,
      value: {
        items: [
          {
            id: "m_1",
            label: "Ada laptop",
            kind: "laptop",
            hostname: "ada",
            os: "Linux",
            ownerLogin: "ada-example",
            connected: true,
            lastHeardAt: null,
            revocable: true,
            thisMachine: true,
          },
          {
            id: "m_2",
            label: HOSTILE,
            kind: "server",
            hostname: "box",
            os: "Linux",
            ownerLogin: "grace-example",
            connected: false,
            lastHeardAt: null,
            revocable: false,
            thisMachine: false,
          },
        ],
        nextCursor: null,
      },
    })),
    revokeMachine: vi.spyOn(enrolmentRpc, "revokeMachine"),
    matchProjects: vi.spyOn(enrolmentRpc, "matchProjects").mockImplementation(async () => ({
      ok: true,
      value: {
        repositories: ["example-org/alpha"],
        matched: ["git@github.com:example-org/alpha.git"],
      },
    })),
  };
  vi.mocked(useProjects).mockReturnValue(projects);
  vi.mocked(useQuietThreadShells).mockReturnValue([]);
  vi.mocked(useDelegatedUnderParent).mockReturnValue(new Set());
  vi.mocked(useConnectedEnvironmentIds).mockReturnValue([LOCAL]);
  vi.mocked(useEnvironmentIdentities).mockReturnValue([]);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(LOCAL);
  vi.mocked(useThreadShell).mockReturnValue(null);
  vi.mocked(useProject).mockReturnValue(null);
  return {
    spies,
    setView: async (next: BanneretEnrolmentView) => {
      if (next.relayOrigin === ORIGIN) view = next;
      else views.set(next.relayOrigin, next);
      await act(async () => {
        await refreshEnrolment(LOCAL);
      });
    },
    serverWritesWorkspace: (origin = ORIGIN, name = displayName) => {
      stored = mergeBanneretWorkspaces(stored, [
        {
          id: origin === ORIGIN ? WORKSPACE_ID : OTHER_ID,
          name,
          kind: "enterprise",
          projectKeys: [],
          relay: { origin, displayName: name },
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ]);
    },
    stored: () => stored,
    pending,
  };
}

function appStyles(stack: DisposableStack) {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
}

async function prepareScreen(stack: DisposableStack) {
  await page.viewport(1280, 800);
  appStyles(stack);
}

const SIGN_IN_HINT =
  "If the sign-in page shows 404, switch to the account that belongs to this company and try again.";

/** What the server shows once the relay says the code lapsed before sign-in. */
const expiredCode = (pending: BanneretEnrolmentView): BanneretEnrolmentView => ({
  ...none("code_expired"),
  displayName: pending.displayName!,
  label: pending.label!,
  kind: "server",
});

function Harness() {
  return (
    <>
      <WorkspaceSwitcher homeLabel="T3 Code home" onBackdrop={false}>
        <span>Brand</span>
      </WorkspaceSwitcher>
      <WorkspacesHost />
    </>
  );
}

describe("EnterpriseWizard", () => {
  it("lets a person explicitly remove a saved join while its repair is pending", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    server.spies.status.mockResolvedValue({
      ok: true,
      value: {
        enrolments: [server.pending],
        unreadableWorkspaces: [WORKSPACE_ID],
        machine: { environmentId: LOCAL, hostname: "desk", hubVersion: "1.0" },
      },
    });
    server.spies.leave.mockImplementation(async () => {
      const removed = none("forgotten");
      server.spies.status.mockResolvedValue({
        ok: true,
        value: {
          enrolments: [removed],
          machine: { environmentId: LOCAL, hostname: "desk", hubVersion: "1.0" },
        },
      });
      return { ok: true, value: removed };
    });
    await using _screen = await render(<Harness />);
    await act(async () => {
      await refreshEnrolment(LOCAL);
      openWorkspaceDialog({ kind: "enterprise", origin: ORIGIN });
    });
    await page.getByRole("button", { name: "Remove saved join" }).click();
    expect(server.spies.leave).toHaveBeenCalledWith(TARGET, "forget", false);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("says what a Windows machine cannot do in the Machines dialog", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    const gib = 1024 ** 3;
    const unread = { cpu: null, io: null, memory: null };
    vi.mocked(enrolmentRpc.resources).mockResolvedValue({
      ok: true,
      value: {
        machine: { pressure: CALM_HOST_PRESSURE, memoryTotalBytes: 16 * gib },
        recentOomKill: false,
        cpuCores: 1,
        coreLimit: 8,
        own: {
          measuredAt: "2026-12-10T00:00:00.000Z",
          notMeasured: "windows",
          // A nearly full drive is what offers the largest folders.
          disk: { used: 95 * gib, limit: 100 * gib, warn: true },
          inodes: null,
          memory: null,
          cpu: null,
          pids: null,
          pressure: unread,
        },
        host: {
          pressure: unread,
          busy: false,
          memAvailableBytes: 6 * gib,
          poolMemoryUsedBytes: null,
          poolMemoryLimitBytes: null,
        },
      },
    });
    server.serverWritesWorkspace();
    await using _screen = await render(<Harness />);
    await server.setView({
      ...server.pending,
      state: "configured",
      machineId: "m_1",
      me: {
        login: "ada-example",
        id: "p_me",
        permissions: [],
        role: { id: "member", name: "Member" },
        admission: "member",
      },
    });
    await act(() => openWorkspaceDialog({ kind: "machines", origin: ORIGIN }));

    await expect
      .element(page.getByRole("button", { name: "Show largest folders: Not available on Windows" }))
      .toBeDisabled();
    await expect.element(page.getByText("CPU throttling: Not available on Windows")).toBeVisible();
    // Processes and inodes.
    expect(page.getByText("Not available on Windows", { exact: true }).elements()).toHaveLength(2);
  });

  it("manages each connected machine on the selected company's relay", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    const remote = EnvironmentId.make("banneret-old");
    const pending = EnvironmentId.make("banneret-dev");
    const revoked = EnvironmentId.make("removed-server");
    const legacy = EnvironmentId.make("older-mac");
    const missing = EnvironmentId.make("missing-rpc");
    const connected = [LOCAL, remote, pending, revoked, legacy, missing];
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[legacy, { environment: { serverVersion: "0.1.1218" } }]]) as unknown as ReturnType<
        typeof useServerConfigs
      >,
    );
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue(connected);
    const joined = { ...server.pending, state: "configured" } as const;
    const records = new Map<EnvironmentId, BanneretEnrolmentView[]>([
      [LOCAL, [joined]],
      [remote, [{ ...joined, relayOrigin: OTHER_ORIGIN }]],
      [pending, [server.pending]],
      [revoked, [{ ...joined, state: "revoked" }]],
    ]);
    server.serverWritesWorkspace();
    server.spies.status.mockImplementation(async (id) =>
      id === missing
        ? { ok: false, message: "Unknown request tag: banneretRelay.status" }
        : {
            ok: true,
            value: {
              machine: { environmentId: id, hostname: id, hubVersion: "1.0" },
              enrolments: records.get(id) ?? [],
            },
          },
    );
    await using _screen = await render(<Harness />);
    const machines = async () => {
      await act(() => openWorkspaceDialog({ kind: "machines", origin: ORIGIN }));
    };
    await machines();
    await expect
      .element(page.getByRole("listitem", { name: legacy }))
      .toHaveTextContent(
        "older-macUpdate needed to read its status (v0.1.1218)Update Banneret Hub on older-mac.",
      );
    await expect
      .element(page.getByRole("listitem", { name: missing }))
      .toHaveTextContent(
        "missing-rpcUpdate needed to read its statusUpdate Banneret Hub on missing-rpc.",
      );
    const row = page.getByRole("listitem", { name: pending });
    await expect.element(row.getByText(/ABCD2345/)).toBeVisible();
    const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    stack.defer(() => copied.mockRestore());
    await userEvent.click(row.getByRole("button", { name: "Copy details" }));
    expect(copied).toHaveBeenCalledWith(expect.stringContaining("Environment: banneret-dev"));
    await expect
      .element(page.getByRole("listitem", { name: remote }).getByText("Not joined"))
      .toBeVisible();
    await expect
      .element(page.getByRole("listitem", { name: LOCAL }).getByText("Joined"))
      .toBeVisible();
    await expect
      .element(page.getByRole("listitem", { name: revoked }).getByText("Revoked"))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Join banneret-old…" }));
    const picker = page.getByRole("combobox", { name: "Machine" });
    await expect.element(picker).toHaveTextContent(remote);
    await expect.element(page.getByText("Joining banneret-old to Example Company")).toBeVisible();
    await userEvent.click(picker);
    await userEvent.click(page.getByRole("option", { name: pending }));
    await expect.element(page.getByLabelText("Confirm code")).toHaveTextContent("ABCD2345");
    await userEvent.click(picker);
    await userEvent.click(page.getByRole("option", { name: remote }));
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await userEvent.click(page.getByRole("button", { name: "Join Example Company" }));
    expect(server.spies.start).toHaveBeenCalledWith(
      remote,
      expect.objectContaining({ origin: ORIGIN }),
    );
    records.set(remote, [joined]);
    await act(async () => {
      await refreshEnrolment(remote);
    });
    await machines();
    await userEvent.click(page.getByRole("button", { name: "Leave banneret-old…" }));
    server.spies.leave.mockResolvedValue({ ok: true, value: none("left") });
    await userEvent.click(page.getByRole("button", { name: "Leave", exact: true }));
    expect(server.spies.leave).toHaveBeenCalledWith(
      { environmentId: remote, relayOrigin: ORIGIN },
      "revoke",
      true,
    );
  });

  it("walks address, Join, code, approval and projects, and opens sign-in without the code", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);

    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(page.getByRole("menuitem", { name: "New workspace…" }));
    await userEvent.click(page.getByRole("button", { name: "Enterprise" }));
    await userEvent.fill(page.getByLabelText("Relay address"), "relay-host.tail0000.ts.net:10000");
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    expect(server.spies.probe).toHaveBeenCalledWith(LOCAL, "relay-host.tail0000.ts.net:10000");

    await userEvent.fill(page.getByLabelText("Name for this machine"), "Ada laptop");
    await userEvent.click(page.getByRole("button", { name: "Server" }));
    await userEvent.click(page.getByRole("button", { name: "Join Example Company" }));
    expect(server.spies.start).toHaveBeenCalledWith(LOCAL, {
      origin: ORIGIN,
      label: "Ada laptop",
      kind: "server",
    });

    await expect.element(page.getByLabelText("Confirm code")).toHaveTextContent("ABCD2345");
    // The relay's own URL, verbatim: its origin check compares the exact host and port.
    expect(state.openExternal.mock.calls[0]?.[0]).toBe(
      "https://relay-host.tail0000.ts.net:10000/admin/hub/enroll/pr_1",
    );
    for (const [url] of state.openExternal.mock.calls) expect(url).not.toContain("ABCD2345");
    await userEvent.click(page.getByRole("button", { name: "Open sign-in page" }));
    expect(state.openExternal).toHaveBeenCalledTimes(2);

    await server.setView({ ...server.pending, state: "awaiting_approval" });
    await expect.element(page.getByText(/Waiting for an approver/)).toBeVisible();

    await server.setView({
      state: "approved",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
    });
    await expect.element(page.getByText("Finishing setup…")).toBeVisible();

    server.serverWritesWorkspace();
    await server.setView({
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
      me: {
        login: "ada-example",
        id: "p_me",
        permissions: ["relay.admin"],
        role: { id: "founder", name: "Founder" },
        admission: "member" as const,
      },
      replacedLabel: "Old laptop",
      health: "healthy",
    });
    await expect.element(page.getByText("Signed in as ada-example · Founder")).toBeVisible();
    await expect.element(page.getByText("This replaced Old laptop")).toBeVisible();
    // The project whose remote is in the company's list comes pre-ticked; the other does not.
    await expect
      .element(page.getByText("Ticked: projects in Example Company's repository list."))
      .toBeVisible();
    expect(server.spies.matchProjects).toHaveBeenCalledWith(
      TARGET,
      expect.arrayContaining(["git@github.com:example-org/alpha.git"]),
    );
    const alpha = page.getByRole("checkbox").first();
    const beta = page.getByRole("checkbox").last();
    await expect.element(alpha).toBeChecked();
    await expect.element(beta).not.toBeChecked();
    await userEvent.click(page.getByRole("button", { name: "Save projects" }));
    await vi.waitFor(() =>
      expect(server.stored().find((entry) => entry.id === WORKSPACE_ID)?.projectKeys).toEqual([
        expect.stringMatching(/^path:.*\/projects\/alpha$/),
        "repo:github.com/example-org/alpha",
      ]),
    );
    expect(useWorkspacesStore.getState().activeId).toBe(WORKSPACE_ID);

    vi.mocked(useTrackerLogins).mockReturnValue([{ label: "GitLab", login: "tracker-example" }]);
    // The switcher row shows this machine's status.
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await expect
      .element(page.getByRole("menu").getByText("Signed in as ada-example · Founder"))
      .toBeVisible();
    await expect.element(page.getByText("· GitLab: tracker-example")).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Machines…" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Leave…" })).toBeVisible();
  });

  it("leaves a company repository unticked while another workspace holds it", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await workspacesRpc.put(LOCAL, [
      {
        id: "solo",
        name: "Mine",
        kind: "solo",
        projectKeys: ["repo:github.com/example-org/alpha"],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await using _screen = await render(<Harness />);
    await act(() => openWorkspaceDialog({ kind: "enterprise" }));
    await userEvent.fill(page.getByLabelText("Relay address"), ORIGIN);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await userEvent.click(page.getByRole("button", { name: "Join Example Company" }));
    await expect.element(page.getByLabelText("Confirm code")).toBeVisible();
    server.serverWritesWorkspace();
    await server.setView({
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
    });
    await expect
      .element(page.getByText("Ticked: projects in Example Company's repository list."))
      .toBeVisible();
    await expect.element(page.getByText("Moves from Mine")).toBeVisible();
    const alpha = page.getByRole("checkbox").first();
    await expect.element(alpha).not.toBeChecked();
    await userEvent.click(alpha);
    await expect.element(alpha).toBeChecked();
  });

  it("shares a project held only by its repository when Share is chosen, never by Save alone", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    useWorkspacesStore.setState({
      local: [
        {
          id: WORKSPACE_ID,
          name: "Example Company",
          kind: "enterprise",
          projectKeys: ["repo:github.com/example-org/alpha"],
          relay: { origin: ORIGIN, displayName: "Example Company" },
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    await using _screen = await render(<Harness />);
    await server.setView({
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
    });
    const manage = () =>
      act(() => openWorkspaceDialog({ kind: "manage", workspaceId: WORKSPACE_ID }));
    const notice = page.getByText("Not shared with the company", { exact: true });
    const save = () => userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    await manage();
    await expect.element(notice).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
    await userEvent.fill(page.getByLabelText("Name", { exact: true }), "Renamed company");
    await save();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(useWorkspacesStore.getState().local[0]?.name).toBe("Renamed company");
    expect(useWorkspacesStore.getState().local[0]?.projectKeys).toEqual([
      "repo:github.com/example-org/alpha",
    ]);
    await manage();
    await userEvent.click(page.getByRole("button", { name: /^Share / }));
    await expect.element(page.getByText("Shared when you save")).toBeVisible();
    await save();
    await vi.waitFor(() =>
      expect(useWorkspacesStore.getState().local[0]?.projectKeys).toEqual([
        "path:local:/projects/alpha",
        "repo:github.com/example-org/alpha",
      ]),
    );
    await manage();
    await expect.element(page.getByRole("checkbox").first()).toBeChecked();
    await expect.element(notice).not.toBeInTheDocument();
  });

  it.each([
    ["declined", "An approver declined this machine. Relay sign-in: Not available."],
    ["code_expired", "The code expired before it was confirmed. Join again."],
    [
      "outside_identity_mismatch",
      "Signed in as rosa-dev. Access refused. Your network account does not match the registered account. Ask a company admin.",
    ],
  ])("returns to the address with the reason after %s", async (reason, message) => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    await act(() => openWorkspaceDialog({ kind: "enterprise" }));
    await userEvent.fill(page.getByLabelText("Relay address"), ORIGIN);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await userEvent.click(page.getByRole("button", { name: "Join Example Company" }));
    await expect.element(page.getByLabelText("Confirm code")).toBeVisible();
    await server.setView({
      ...none(reason),
      ...(reason.startsWith("outside_") && { refusedLogin: "rosa-dev" }),
    });
    await expect.element(page.getByRole("status")).toHaveTextContent(message);
    await expect.element(page.getByLabelText("Relay address")).toHaveValue(ORIGIN);
  });

  it("drops the last result as soon as a new Join starts", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    await server.setView(none("cancelled"));
    // The last result belongs to that relay: it shows when the wizard opens for it.
    await act(() => openWorkspaceDialog({ kind: "enterprise", origin: ORIGIN }));
    await expect.element(page.getByRole("status")).toHaveTextContent("Joining was cancelled.");

    await userEvent.fill(page.getByLabelText("Relay address"), ORIGIN);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await expect.element(page.getByText("Joining was cancelled.")).not.toBeInTheDocument();

    // While the start is in flight, and after it fails, the old result stays gone.
    let finish: (value: { ok: false; message: string }) => void = () => {};
    server.spies.start.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    await userEvent.click(page.getByRole("button", { name: "Join Example Company" }));
    await expect.element(page.getByRole("button", { name: "Join Example Company" })).toBeDisabled();
    await expect.element(page.getByText("Joining was cancelled.")).not.toBeInTheDocument();
    await act(async () => finish({ ok: false, message: "The relay is unavailable." }));
    await expect.element(page.getByRole("alert")).toHaveTextContent("The relay is unavailable.");
    await expect.element(page.getByText("Joining was cancelled.")).not.toBeInTheDocument();
  });

  it("renders hostile relay strings as text and never fetches an icon", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup(HOSTILE);
    const fetched: string[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) fetched.push(entry.name);
    });
    observer.observe({ type: "resource", buffered: false });
    stack.defer(() => observer.disconnect());
    await using _screen = await render(<Harness />);

    await act(() => openWorkspaceDialog({ kind: "enterprise" }));
    await userEvent.fill(page.getByLabelText("Relay address"), ORIGIN);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await expect
      .element(page.getByRole("button", { name: `Join ${HOSTILE}`, exact: true }))
      .toBeVisible();

    server.serverWritesWorkspace();
    await server.setView({
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: HOSTILE,
      machineId: "m_1",
      label: "Ada laptop",
      me: {
        login: "ada-example",
        id: "p_me",
        permissions: ["relay.admin"],
        role: { id: "founder", name: "Founder" },
        admission: "member" as const,
      },
      health: "healthy",
    });
    await act(() => openWorkspaceDialog({ kind: "machines", origin: ORIGIN }));
    await expect.element(page.getByText(HOSTILE, { exact: true })).toBeVisible();
    await expect.element(page.getByText("This machine")).toBeVisible();

    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
    expect(fetched.filter((name) => name.endsWith("/x"))).toEqual([]);
  });

  it("reads the machine list again once an unreachable relay answers", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    server.serverWritesWorkspace();
    const configured: BanneretEnrolmentView = {
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
      me: {
        login: "ada-example",
        id: "p_me",
        permissions: ["relay.admin"],
        role: { id: "founder", name: "Founder" },
        admission: "member" as const,
      },
      health: "healthy",
    };
    await server.setView(configured);
    await act(() => openWorkspaceDialog({ kind: "machines", origin: ORIGIN }));
    const list = page.getByRole("list", { name: "Machines", exact: true });
    const row = (status: string) => list.getByText(`ada-example · laptop · ada · ${status}`);
    await expect.element(row("Connected")).toBeVisible();

    await server.setView({ ...configured, health: "unreachable" });
    await expect.element(row("Unknown: relay unreachable")).toBeVisible();

    const before = await enrolmentRpc.machines(TARGET);
    if (!before.ok) throw new Error(before.message);
    const next = Promise.withResolvers<typeof before>();
    server.spies.machines.mockClear().mockImplementation(() => next.promise);
    await server.setView(configured);
    await vi.waitFor(() => expect(server.spies.machines).toHaveBeenCalledWith(TARGET));
    // The relay answers again, but the list from before the outage is still not current.
    await expect.element(row("Unknown: relay unreachable")).toBeVisible();

    await act(async () =>
      next.resolve({
        ok: true,
        value: {
          ...before.value,
          items: before.value.items.map((machine) => ({ ...machine, connected: false })),
        },
      }),
    );
    await expect.element(row("Not heard from")).toBeVisible();
  });

  it("says why a refusing relay lists no machines, and lists them once it stops", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    const list = server.spies.machines.getMockImplementation()!;
    server.spies.machines.mockResolvedValue({ ok: false, message: "Refused." });
    await using _screen = await render(<Harness />);
    server.serverWritesWorkspace();
    const refused: BanneretEnrolmentView = {
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
      health: "refused",
    };
    await server.setView(refused);
    await act(() => openWorkspaceDialog({ kind: "machines", origin: ORIGIN }));
    await expect
      .element(page.getByText("Company machines can't be listed: the relay refused this machine."))
      .toBeVisible();
    await expect
      .element(page.getByRole("dialog").getByText("Loading…", { exact: true }))
      .not.toBeInTheDocument();

    server.spies.machines.mockImplementation(list);
    await server.setView({ ...refused, health: "healthy" });
    await expect.element(page.getByText("ada-example · laptop · ada · Connected")).toBeVisible();
    await expect
      .element(page.getByText(/Company machines can't be listed/))
      .not.toBeInTheDocument();

    // A new state reads the list again. When that read fails, the old rows stay and the panel says why.
    server.spies.machines.mockResolvedValue({ ok: false, message: "Forbidden." });
    await server.setView({ ...refused, health: "forbidden" });
    await expect
      .element(page.getByText("This list can't be updated: the relay does not allow this machine."))
      .toBeVisible();
    await expect.element(page.getByText("ada-example · laptop · ada · Connected")).toBeVisible();
  });

  it("lets a stuck setup be cancelled or forgotten, and shows why it is stuck", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    server.spies.leave.mockImplementation(async () => ({
      ok: true,
      value: none("forgotten"),
    }));
    await using _screen = await render(<Harness />);
    const approved: BanneretEnrolmentView = {
      state: "approved",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
    };
    await server.setView(approved);
    await act(() => openWorkspaceDialog({ kind: "enterprise", origin: ORIGIN }));
    await expect.element(page.getByText("Finishing setup…")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(page.getByRole("button", { name: "Forget this machine here" }).query()).toBeNull();

    await server.setView({ ...approved, health: "forbidden" });
    await expect
      .element(
        page.getByText("The relay does not allow this machine. Relay account: Not available."),
      )
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Forget this machine here" }));
    expect(server.spies.leave).toHaveBeenCalledWith(TARGET, "forget", false);
    // The stub's leave does not change what status answers; make the server agree.
    await server.setView(none("forgotten"));
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(
        "This machine was forgotten here. A company admin must still remove it on the relay.",
      );

    await server.setView({ ...approved, health: "unreachable" });
    await expect
      .element(page.getByText(/^Cannot reach relay-host\.tail0000\.ts\.net:10000/))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(server.spies.cancel).toHaveBeenCalledWith(TARGET);
    await expect.element(page.getByLabelText("Relay address")).toBeVisible();
  });

  it("offers Join again in the switcher after a 401, and keeps the view when a read fails", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    server.serverWritesWorkspace();
    await act(async () => {
      await loadEnvironmentWorkspaces(LOCAL);
      useWorkspacesStore.setState({ activeId: WORKSPACE_ID });
    });
    const refused: BanneretEnrolmentView = {
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
      me: {
        login: "ada-example",
        id: "p_me",
        permissions: ["relay.admin"],
        role: { id: "founder", name: "Founder" },
        admission: "member" as const,
      },
      health: "refused",
    };
    await server.setView(refused);
    await act(() => openWorkspaceDialog({ kind: "leave", origin: ORIGIN }));
    await expect
      .element(page.getByText(/The relay refused this machine, so it cannot confirm/))
      .toBeVisible();
    await act(() => useWorkspacesStore.setState({ dialog: null }));

    server.spies.status.mockImplementation(async () => ({ ok: false, message: "Lost." }));
    await act(async () => {
      await refreshEnrolment(LOCAL);
    });
    expect(useEnrolmentStore.getState().views[LOCAL]).toEqual([refused]);

    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Join again…" }));
    await expect.element(page.getByLabelText("Relay address")).toHaveValue(ORIGIN);
    await expect
      .element(
        page.getByText(
          "The relay refused this machine. Join again to replace it. Relay account: ada-example.",
        ),
      )
      .toBeVisible();
  });

  it.each(["without a company", "with a linked company"])(
    "creates a Solo workspace %s",
    async (connection) => {
      using stack = new DisposableStack();
      await prepareScreen(stack);
      const server = setup();
      await using _screen = await render(<Harness />);

      if (connection === "with a linked company") {
        server.serverWritesWorkspace();
        await server.setView({ ...server.pending, state: "configured" });
        await act(() =>
          openWorkspaceDialog({ kind: "enterprise", origin: ORIGIN, environmentId: LOCAL }),
        );
        await expect.element(page.getByRole("button", { name: "Save projects" })).toBeVisible();
      } else {
        await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
        await userEvent.click(page.getByRole("menuitem", { name: "New workspace…" }));
      }

      const company = server.stored().find((workspace) => workspace.id === WORKSPACE_ID);
      const { status, ...relaySpies } = server.spies;
      const relayCalls = Object.values(relaySpies).map((spy) => spy.mock.calls.length);
      const chooser = page.getByRole("group", { name: "Workspace type" });
      await expect.element(chooser.getByRole("button", { name: "Enterprise" })).toBeVisible();
      await userEvent.click(chooser.getByRole("button", { name: "Solo (no company)" }));
      await expect
        .element(page.getByText("Unassigned projects stay in Default.", { exact: false }))
        .toBeVisible();
      await userEvent.fill(page.getByLabelText("Name"), "Client work");
      await userEvent.click(page.getByRole("button", { name: "Create workspace" }));
      await vi.waitFor(() => {
        const solo = server.stored().find((workspace) => workspace.name === "Client work");
        expect(solo).toMatchObject({ kind: "solo", projectKeys: [] });
        expect(solo).not.toHaveProperty("relay");
        expect(useWorkspacesStore.getState().activeId).toBe(solo?.id);
        expect(server.stored().find((workspace) => workspace.id === WORKSPACE_ID)).toEqual(company);
      });
      expect(Object.values(relaySpies).map((spy) => spy.mock.calls.length)).toEqual(relayCalls);
      if (company === undefined) expect(status).not.toHaveBeenCalled();
    },
  );

  it("joins a second company from the address step, and each workspace keeps its own status", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    // This machine already belongs to Example Company.
    server.serverWritesWorkspace();
    const configured: BanneretEnrolmentView = {
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
      me: {
        login: "ada-example",
        id: "p_me",
        permissions: ["relay.admin"],
        role: { id: "founder", name: "Founder" },
        admission: "member" as const,
      },
      health: "healthy",
    };
    await server.setView(configured);
    await act(async () => {
      await loadEnvironmentWorkspaces(LOCAL);
      useWorkspacesStore.setState({ activeId: WORKSPACE_ID });
    });

    // New workspace, Enterprise: the address step, not the joined company's projects.
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(page.getByRole("menuitem", { name: "New workspace…" }));
    await userEvent.click(page.getByRole("button", { name: "Enterprise" }));
    await expect.element(page.getByLabelText("Relay address")).toHaveValue("");
    expect(page.getByText("Signed in as ada-example · Founder").query()).toBeNull();

    server.spies.probe.mockImplementation(async () => ({
      ok: true,
      value: { origin: OTHER_ORIGIN, displayName: "OSS Project" },
    }));
    server.spies.start.mockImplementation(async () => ({
      ok: true,
      value: {
        state: "requested",
        workspaceId: OTHER_ID,
        relayOrigin: OTHER_ORIGIN,
        displayName: "OSS Project",
        label: "Ada laptop",
        confirmCode: "WXYZ6789",
        browserUrl: `${OTHER_ORIGIN}/admin/hub/enroll/pr_2`,
        expiresAt: "2099-01-01T00:10:00.000Z",
      },
    }));
    await userEvent.fill(page.getByLabelText("Relay address"), "oss-relay.example.org");
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await userEvent.click(page.getByRole("button", { name: "Join OSS Project" }));
    await expect.element(page.getByLabelText("Confirm code")).toHaveTextContent("WXYZ6789");

    server.serverWritesWorkspace(OTHER_ORIGIN, "OSS Project");
    await server.setView({
      state: "awaiting_approval",
      workspaceId: OTHER_ID,
      relayOrigin: OTHER_ORIGIN,
      displayName: "OSS Project",
      label: "Ada laptop",
    });
    await expect.element(page.getByText("Waiting for an approver.", { exact: true })).toBeVisible();
    await act(async () => {
      useWorkspacesStore.setState({ dialog: null });
      await loadEnvironmentWorkspaces(LOCAL);
    });

    // Each Enterprise row has its own status line; Machines acts on the active workspace's relay.
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    const menu = page.getByRole("menu");
    await expect.element(menu.getByText("Signed in as ada-example · Founder")).toBeVisible();
    await expect.element(menu.getByText("Waiting for an approver")).toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: "Machines…" }));
    await vi.waitFor(() => expect(server.spies.machines).toHaveBeenCalledWith(TARGET));
  });

  it("lists each pending join in the switcher with its own code, and copies a join's details", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    // Two joins started one after the other; neither has a workspace until it completes.
    await server.setView(server.pending);
    await server.setView({
      state: "awaiting_approval",
      workspaceId: OTHER_ID,
      relayOrigin: OTHER_ORIGIN,
      displayName: "OSS Project",
      label: "Ada laptop",
      confirmCode: "WXYZ6789",
      pairingId: "pr_2",
      expiresAt: "2099-01-01T00:10:00.000Z",
    });

    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    const oss = page.getByRole("menuitem", { name: /OSS Project/ });
    await expect
      .element(oss)
      .toHaveTextContent("OSS ProjectWaiting for an approver · code WXYZ6789");
    await expect
      .element(page.getByRole("menuitem", { name: /Example Company/ }))
      .toHaveTextContent("Example CompanyWaiting for sign-in · code ABCD2345");

    await userEvent.click(oss);
    await expect.element(page.getByText(/Waiting for an approver \(until/)).toBeVisible();
    // Closing the join screen leaves the join running; the other one is still a pick away.
    await userEvent.keyboard("{Escape}");
    await userEvent.click(page.getByRole("button", { name: "Switch workspace" }));
    await userEvent.click(page.getByRole("menuitem", { name: /Example Company/ }));
    await expect.element(page.getByLabelText("Confirm code")).toHaveTextContent("ABCD2345");

    const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    stack.defer(() => copied.mockRestore());
    await userEvent.click(page.getByRole("button", { name: "Copy details" }));
    await vi.waitFor(() =>
      expect(copied).toHaveBeenCalledWith(
        [
          `Relay: ${ORIGIN}`,
          "Pairing: pr_1",
          "Environment: local",
          "Hostname: ada-laptop",
          "Hub version: 0.1.1225",
        ].join("\n"),
      ),
    );
    await expect.element(page.getByRole("button", { name: "Copied" })).toBeVisible();
  });

  it("an address this machine already joined opens that workspace instead of joining again", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    server.serverWritesWorkspace();
    await server.setView({
      state: "configured",
      workspaceId: WORKSPACE_ID,
      relayOrigin: ORIGIN,
      displayName: "Example Company",
      machineId: "m_1",
      label: "Ada laptop",
      me: {
        login: "ada-example",
        id: "p_me",
        permissions: ["relay.admin"],
        role: { id: "founder", name: "Founder" },
        admission: "member" as const,
      },
      health: "healthy",
    });
    await act(async () => {
      await loadEnvironmentWorkspaces(LOCAL);
    });
    expect(useWorkspacesStore.getState().activeId).toBeNull();

    await act(() => openWorkspaceDialog({ kind: "enterprise" }));
    await userEvent.fill(page.getByLabelText("Relay address"), ORIGIN);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(
        "This machine has already joined Example Company. Its workspace is now open.",
      );
    expect(useWorkspacesStore.getState().activeId).toBe(WORKSPACE_ID);
    expect(page.getByRole("button", { name: "Join Example Company" }).query()).toBeNull();
    expect(server.spies.start).not.toHaveBeenCalled();
  });

  it("shows the sign-in hint, and an expired code gets a new one without leaving the wizard", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    await act(() => openWorkspaceDialog({ kind: "enterprise" }));
    await userEvent.fill(page.getByLabelText("Relay address"), ORIGIN);
    await userEvent.click(page.getByRole("button", { name: "Continue" }));
    await userEvent.click(page.getByRole("button", { name: "Server" }));
    await userEvent.click(page.getByRole("button", { name: "Join Example Company" }));
    await expect.element(page.getByLabelText("Confirm code")).toHaveTextContent("ABCD2345");
    await expect.element(page.getByText(SIGN_IN_HINT)).toBeVisible();

    await server.setView(expiredCode(server.pending));
    await expect.element(page.getByRole("status")).toHaveTextContent("This code expired.");
    expect(page.getByLabelText("Relay address").query()).toBeNull();

    const renewed = { ...server.pending, confirmCode: "EFGH6789", pairingId: "pr_2" };
    server.spies.start.mockImplementationOnce(async () => ({ ok: true, value: renewed }));
    await userEvent.click(page.getByRole("button", { name: "Get a new code" }));
    expect(server.spies.start).toHaveBeenLastCalledWith(LOCAL, {
      origin: ORIGIN,
      label: "Ada laptop",
      kind: "server",
    });
    await expect.element(page.getByLabelText("Confirm code")).toHaveTextContent("EFGH6789");
    await expect.element(page.getByText(SIGN_IN_HINT)).toBeVisible();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(page.getByText("This code expired.").query()).toBeNull();
  });

  it("discards the renewal response when switching to Solo", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    const expired = expiredCode(server.pending);
    await server.setView(expired);
    await act(() => openWorkspaceDialog({ kind: "enterprise", origin: ORIGIN }));
    const renewal = Promise.withResolvers<Awaited<ReturnType<typeof enrolmentRpc.start>>>();
    server.spies.start.mockReturnValueOnce(renewal.promise);

    await userEvent.click(page.getByRole("button", { name: "Get a new code" }));
    expect(server.spies.start).toHaveBeenCalledOnce();
    await userEvent.click(page.getByRole("button", { name: "Solo (no company)" }));
    await expect.element(page.getByRole("button", { name: "Create workspace" })).toBeVisible();

    await act(async () => {
      renewal.resolve({
        ok: true,
        value: { ...server.pending, confirmCode: "EFGH6789", pairingId: "pr_2" },
      });
      await renewal.promise;
    });

    expect(state.openExternal).not.toHaveBeenCalled();
    expect(useEnrolmentStore.getState().views[LOCAL]).toEqual([expired]);
  });

  it("keeps the expired screen and says why when a new code cannot be had", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = setup();
    await using _screen = await render(<Harness />);
    await server.setView(expiredCode(server.pending));
    await act(() => openWorkspaceDialog({ kind: "enterprise", origin: ORIGIN }));
    server.spies.start.mockImplementationOnce(async () => ({
      ok: false,
      message: "The relay is unavailable.",
    }));
    await userEvent.click(page.getByRole("button", { name: "Get a new code" }));
    await expect.element(page.getByRole("alert")).toHaveTextContent("The relay is unavailable.");
    await expect.element(page.getByText("This code expired.")).toBeVisible();
    // The step's own Close, not the dialog's corner button.
    await userEvent.click(page.getByText("Close", { exact: true }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  for (const screen of ["code", "expired"] as const) {
    forEachViewport(`join wizard ${screen} screen`, async (at) => {
      using stack = new DisposableStack();
      appStyles(stack);
      const server = setup();
      await using _screen = await render(<Harness />);
      // A real code's ten minutes, so the countdown reads as a person would see it.
      vi.setSystemTime(Date.parse("2026-12-01T12:00:00.000Z"));
      stack.defer(() => vi.useRealTimers());
      const expiresAt = "2026-12-01T12:10:00.000Z";
      await server.setView(
        screen === "code" ? { ...server.pending, expiresAt } : expiredCode(server.pending),
      );
      await act(() => openWorkspaceDialog({ kind: "enterprise", origin: ORIGIN }));
      const dialog = page.getByRole("dialog");
      await expect.element(dialog).toBeVisible();
      const primary =
        screen === "code"
          ? page.getByRole("button", { name: "Open sign-in page" })
          : page.getByRole("button", { name: "Get a new code" });
      const text =
        screen === "code" ? page.getByText(SIGN_IN_HINT) : page.getByText("This code expired.");
      await expect.element(text).toBeVisible();
      await expect.element(primary).toBeVisible();
      expectClickable(primary.element(), "primary button");
      expectNoOverlap({ text: text.element(), primary: primary.element() });
      expectReadableLines(text.element(), `${screen} text`);
      expectNoPageScroll();
      await at.screenshot();
    });
  }
});

// A copy of workspaces.json with every Solo workspace deleted and one Enterprise entry no machine
// ever started a sign-in for. Only Manage workspaces shows that entry, once, to sign in or remove.
describe("Not signed in workspaces", () => {
  async function staleCopy() {
    const server = setup();
    await workspacesRpc.put(
      LOCAL,
      Array.from({ length: 3 }, (_, index) => ({
        id: `solo-${index}`,
        name: `Old ${index}`,
        kind: "solo" as const,
        projectKeys: [],
        updatedAt: "2026-11-01T00:00:00.000Z",
        deleted: true as const,
      })),
    );
    server.serverWritesWorkspace();
    return server;
  }
  const openManage = (enrolmentsRead = true) =>
    act(async () => {
      await loadEnvironmentWorkspaces(LOCAL);
      if (enrolmentsRead) await refreshEnrolment(LOCAL);
      openWorkspaceDialog({ kind: "manage", workspaceId: null });
    });
  const list = () => page.getByRole("list", { name: "Not signed in" });
  const rows = () => list().getByRole("listitem");
  const entry = (server: ReturnType<typeof setup>) =>
    server.stored().find((workspace) => workspace.id === WORKSPACE_ID);

  it("lists the entry once, signs in at its address, and removes it only after a confirm", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    const server = await staleCopy();
    await using _screen = await render(<Harness />);
    await openManage();
    await expect.element(list().getByText("Example Company · Not signed in")).toBeVisible();
    expect(rows().elements()).toHaveLength(1);
    const picker = page.getByRole("combobox", { name: "Workspace", exact: true });
    await expect.element(picker).toHaveValue("");
    expect(picker.getByRole("option").elements()).toHaveLength(1);
    await expect.element(page.getByRole("button", { name: "New workspace…" })).toBeVisible();

    await userEvent.click(rows().getByRole("button", { name: "Sign in" }));
    await expect.element(page.getByLabelText("Relay address")).toHaveValue(ORIGIN);
    expect(useWorkspacesStore.getState().dialog).toEqual({ kind: "enterprise", origin: ORIGIN });

    await act(() => openWorkspaceDialog({ kind: "manage", workspaceId: null }));
    await userEvent.click(rows().getByRole("button", { name: "Remove" }));
    await expect
      .element(list().getByText("Remove Example Company from your workspaces?"))
      .toBeVisible();
    // Nothing is written until the person confirms.
    expect(entry(server)?.deleted).toBeUndefined();
    await userEvent.click(rows().getByRole("button", { name: "Remove" }));
    await expect.element(list()).not.toBeInTheDocument();
    expect(entry(server)?.deleted).toBe(true);
  });

  it("shows no row before this machine's enrolments are read", async () => {
    using stack = new DisposableStack();
    await prepareScreen(stack);
    await staleCopy();
    vi.spyOn(enrolmentRpc, "status").mockReturnValue(new Promise(() => {}));
    await using _screen = await render(<Harness />);
    await openManage(false);
    // Until then the entry still counts as joined and can be selected from Default.
    await page
      .getByRole("combobox", { name: "Workspace", exact: true })
      .selectOptions(WORKSPACE_ID);
    await expect.element(page.getByLabelText("Name")).toHaveValue("Example Company");
    expect(list().elements()).toHaveLength(0);
  });

  forEachViewport("Not signed in workspace row", async (at) => {
    using stack = new DisposableStack();
    appStyles(stack);
    await staleCopy();
    await using _screen = await render(<Harness />);
    await openManage();
    const row = rows().first();
    await expect.element(row).toBeVisible();
    const signIn = row.getByRole("button", { name: "Sign in" });
    const remove = row.getByRole("button", { name: "Remove" });
    expectClickable(signIn.element(), "Sign in");
    expectClickable(remove.element(), "Remove");
    expectNoOverlap({
      name: row.getByText("Example Company · Not signed in").element(),
      "Sign in": signIn.element(),
      Remove: remove.element(),
    });
    expectNoPageScroll();
    await at.screenshot();
  });
});
