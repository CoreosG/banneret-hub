import "../index.css";
import {
  type BanneretFeature,
  type BanneretFeaturePolicy,
  EnvironmentId,
  type BanneretSafeguards,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { SidebarProvider } from "../components/ui/sidebar";
import { FeatureSettings } from "./FeatureSettings";
import {
  storeFeatureSettings,
  useActiveFeature,
  useFeatureChoices,
  useFeaturePolicies,
  useFeatureProblems,
  WorkspaceFeaturePage,
} from "./featuresStore";
import { EnterpriseSidebarRows } from "./EnterpriseSidebarRows";
import { storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { useWorkspacesStore } from "./workspacesStore";
import { feedRpc, useRelayFeedStore } from "./relayFeedStore";
import { PersonalRows } from "./PersonalRows";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectClickable, expectNoPageScroll, forEachViewport } from "./test/viewports";

const environmentId = EnvironmentId.make("local");
const save = vi.hoisted(() => vi.fn());

vi.mock("../state/environments", async (load) => ({
  ...(await load<typeof import("../state/environments")>()),
  usePrimaryEnvironmentId: () => environmentId,
}));

vi.mock(import("~/environments/primary/target"), async (load) => ({
  ...(await load()),
  readPrimaryEnvironmentTarget: () => null,
}));

vi.mock("./featuresStore", async (load) => {
  const actual = await load<typeof import("./featuresStore")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...actual,
    setFeatureCommand: { permissionAtom: () => Atom.make(true) },
    saveFeature: save,
  };
});

function fixture() {
  const cleanup = new DisposableStack();
  cleanup.use(keepBrowserStorage());
  const before = useFeatureChoices.getState();
  const policies = useFeaturePolicies.getState();
  cleanup.defer(() => {
    useFeatureChoices.setState(before, true);
    useFeaturePolicies.setState(policies, true);
  });
  storeFeatureSettings(environmentId, { choices: [] });
  save.mockClear();
  save.mockImplementation(async (_id, choice) => {
    useFeatureChoices.setState((state) => ({
      [environmentId]: [
        ...(state[environmentId] ?? []).filter(
          (entry) => entry.workspaceId !== choice.workspaceId || entry.feature !== choice.feature,
        ),
        choice,
      ],
    }));
    return true;
  });
  return cleanup;
}

it("hides and restores the Personal orchestrator from its Settings switch", async () => {
  using _fixture = fixture();
  await using screen = await render(
    <SidebarProvider>
      <nav className="w-56 shrink-0">
        <PersonalRows />
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">
        <FeatureSettings />
      </main>
    </SidebarProvider>,
  );
  const row = screen.getByRole("button", { name: "Orchestrator", exact: true });
  const control = screen.getByRole("switch", { name: "Orchestrators" });
  await expect.element(row).toBeVisible();
  await control.click();
  await expect.element(row).not.toBeInTheDocument();
  expect(save).toHaveBeenLastCalledWith(environmentId, {
    workspaceId: null,
    feature: "orchestrators",
    enabled: false,
  });
  await control.click();
  await expect.element(row).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Today" })).toBeDisabled();
  await expect.element(screen.getByText(/Today needs a relay with a Today view/)).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Pause" })).toBeEnabled();
});

it("shows a recoverable settings error while leaving the switches editable", async () => {
  using resources = fixture();
  const before = useFeatureProblems.getState();
  resources.defer(() => useFeatureProblems.setState(before, true));
  useFeatureProblems.setState({
    [environmentId]: "Damaged feature settings were saved separately.",
  });
  await using screen = await render(<FeatureSettings />);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Damaged feature settings were saved separately.");
  await expect.element(screen.getByRole("switch", { name: "Orchestrators" })).toBeEnabled();
});

const workspaceId = "workspace-a";
const origin = "https://relay.example.test";

function companyFixture(
  resources: DisposableStack,
  featurePolicy?: BanneretFeaturePolicy,
  safeguards?: BanneretSafeguards,
) {
  const workspaces = useWorkspacesStore.getState();
  const enrolment = useEnrolmentStore.getState();
  const feed = useRelayFeedStore.getState();
  resources.defer(() => {
    useWorkspacesStore.setState(workspaces, true);
    useEnrolmentStore.setState(enrolment, true);
    useRelayFeedStore.setState(feed, true);
  });
  useWorkspacesStore.setState({
    activeId: workspaceId,
    local: [
      {
        id: workspaceId,
        name: "Workspace A",
        kind: "enterprise",
        updatedAt: "2026-12-01T00:00:00Z",
        projectKeys: [],
        relay: { origin, displayName: "Workspace A" },
      },
    ],
  });
  storeEnrolmentView(environmentId, {
    state: "configured",
    relayOrigin: origin,
    workspaceId,
    ...(featurePolicy !== undefined && { featurePolicy }),
    ...(safeguards !== undefined && { safeguards }),
    me: {
      id: "member",
      login: "member",
      admission: "member",
      permissions: ["hub.pool", "hub.team", "hub.health"],
      role: { id: "member", name: "Member" },
    },
  });
  const subscribe = vi.spyOn(feedRpc, "subscribe").mockImplementation((_, onState) => {
    onState({
      joined: true,
      live: true,
      since: null,
      sectionsKnown: true,
      revision: 1,
      sections: [
        "board",
        "map",
        "needs",
        "feed",
        "chat",
        "team",
        "pool",
        "today",
        "health",
        "usage",
      ],
      chatFlags: ["channels", "pins", "agents", "agent_asks", "handoffs", "reviews"],
      board: null,
      map: null,
      feed: null,
      graveyard: null,
      team: null,
      needsCount: null,
    });
    return () => {};
  });
  resources.defer(() => subscribe.mockRestore());
}

const off: BanneretSafeguards = {
  approvals: { expiryMinutes: 10, tools: {} },
  deviceConfirmation: false,
  crossWorkspaceGrants: false,
};

it("tells a member in one line what their company turned on, in that workspace only", async () => {
  using resources = fixture();
  companyFixture(resources, undefined, {
    approvals: {
      expiryMinutes: 5,
      tools: {
        banneret_thread_move: "ask",
        banneret_chat_post: "ask",
        "mcp:tracker": "ask",
        "mcp:tracker/search_issues": "auto",
      },
    },
    deviceConfirmation: true,
    crossWorkspaceGrants: false,
  });
  await using screen = await render(<FeatureSettings />);
  const scope = screen.getByText(/They don’t apply to Default/);
  await expect.element(scope).toBeVisible();
  const line = screen.getByText(/^Your company turned on:/);
  await expect
    .element(line)
    .toHaveTextContent("Your company turned on: 3 tools ask first (5 min), Device confirmation.");
  const picker = screen.getByRole("combobox", { name: "Workspace" });
  await picker.selectOptions("");
  await expect.element(line).not.toBeInTheDocument();
  await expect.element(scope).not.toBeInTheDocument();
  await picker.selectOptions(workspaceId);
  await expect.element(line).toBeVisible();
});

it("says nothing to a member whose role turns nothing on", async () => {
  using resources = fixture();
  companyFixture(resources, undefined, off);
  await using screen = await render(<FeatureSettings />);
  await expect.element(screen.getByRole("switch", { name: "Orchestrators" })).toBeVisible();
  await expect.element(screen.getByText(/^Your company turned on:/)).not.toBeInTheDocument();
});

it.each([
  ["Boards", "Tasks and leases", "Board"],
  ["Maps", "Tasks and leases", "Map"],
  ["Needs you", "Today", "Needs you"],
  ["Feed", "Today", "Feed"],
  ["Shared machines", "Team office", "Pool"],
] as const)("hides and restores the %s sidebar entry", async (label, group, entry) => {
  using resources = fixture();
  companyFixture(resources);
  await using screen = await render(
    <SidebarProvider>
      <nav className="w-56 shrink-0">
        <EnterpriseSidebarRows />
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">
        <FeatureSettings />
      </main>
    </SidebarProvider>,
  );
  const destination = screen.getByRole("button", { name: entry, exact: true });
  const control = screen.getByRole("switch", { name: label, exact: true });
  await expect.element(destination).toBeVisible();
  const summary = screen.getByText("More " + group + " settings", { exact: true });
  expect(summary.element().closest("details")?.open).toBe(false);
  await summary.click();
  await control.click();
  await expect.element(destination).not.toBeInTheDocument();
  await control.click();
  await expect.element(destination).toBeVisible();
});

function FeatureConsumer({ feature }: { feature: BanneretFeature }) {
  return useActiveFeature(feature) ? <p data-testid="feature-consumer">Feature available</p> : null;
}

it.each([
  ["memory", "Memory", null],
  ["tasksAndLeases", "Tasks and leases", null],
  ["asks", "Asks", null],
  ["providerIntegrations", "Provider integrations", null],
  ["more", "More", null],
  ["teamChat", "Team chat", "More"],
  ["handoffs", "Hand-offs", "Tasks and leases"],
  ["reviewRequests", "Review requests", "Asks"],
  ["skills", "Skills", "Memory"],
  ["knowledgeSearch", "Knowledge search", "Memory"],
  ["plugins", "Plugins", "Provider integrations"],
  ["workspaceTabs", "Workspace tabs", "More"],
  ["threadTransfer", "Move and copy threads", "More"],
  ["worktreeHousekeeping", "Worktree housekeeping", "More"],
  ["companySearch", "Company search", "More"],
  ["portsPanel", "Ports panel", "More"],
  ["workspaceFileTransfer", "Workspace file transfer", "More"],
  ["health", "Health", "Today"],
  ["usageDisplay", "Usage display", "Team office"],
] as const)("propagates %s off and on to workspace consumers", async (feature, label, parent) => {
  using resources = fixture();
  companyFixture(resources);
  await using screen = await render(
    <>
      <FeatureSettings />
      <FeatureConsumer feature={feature} />
    </>,
  );
  if (parent)
    await screen
      .getByText(parent === "More" ? "More workspace settings" : "More " + parent + " settings", {
        exact: true,
      })
      .click();
  const control = screen.getByRole("switch", { name: label, exact: true });
  await expect.element(screen.getByTestId("feature-consumer")).toBeVisible();
  await control.click();
  await expect.element(screen.getByTestId("feature-consumer")).not.toBeInTheDocument();
  await control.click();
  await expect.element(screen.getByTestId("feature-consumer")).toBeVisible();
});

it("retains a saved Ask choice while Team chat is off", async () => {
  using resources = fixture();
  companyFixture(resources);
  await using screen = await render(<FeatureSettings />);
  const asks = screen.getByRole("switch", { name: "Asks", exact: true });
  await expect.element(asks).toHaveAttribute("aria-checked", "true");
  await screen.getByText("More workspace settings", { exact: true }).click();
  const chat = screen.getByRole("switch", { name: "Team chat", exact: true });
  await chat.click();
  await expect.element(asks).toBeDisabled();
  await expect.element(asks).toHaveAccessibleDescription("Requires Team chat.");
  await chat.click();
  await expect.element(asks).toHaveAttribute("aria-checked", "true");
  await expect.element(screen.getByRole("link", { name: "Agent setup sync" })).toBeVisible();
});

it("shows company locks, explains a locked prerequisite and restores the member choice", async () => {
  using resources = fixture();
  companyFixture(resources);
  const choices = [{ workspaceId, feature: "orchestrators", enabled: false }] as const;
  storeFeatureSettings(environmentId, {
    choices,
    policies: {
      [workspaceId]: {
        orchestrators: { enabled: true },
        teamChat: { enabled: false },
        asks: { enabled: true },
      },
    },
  });
  await using screen = await render(<FeatureSettings />);
  const orchestrators = screen.getByRole("switch", { name: "Orchestrators", exact: true });
  const asks = screen.getByRole("switch", { name: "Asks", exact: true });
  await expect.element(orchestrators).toBeDisabled();
  await expect.element(orchestrators).toHaveAttribute("aria-checked", "true");
  await expect.element(orchestrators).toHaveAccessibleDescription("Locked by your company");
  await expect.element(asks).toBeDisabled();
  await expect
    .element(asks)
    .toHaveAccessibleDescription(
      "Locked by your company. Requires Team chat, which your company locked off.",
    );
  expect(save).not.toHaveBeenCalled();
  storeFeatureSettings(environmentId, { choices });
  await expect.element(orchestrators).toBeEnabled();
  await expect.element(orchestrators).toHaveAttribute("aria-checked", "false");
});

it("waits for the first policy snapshot on a direct company page visit", async () => {
  using resources = fixture();
  companyFixture(resources, null);
  const renderBoard = vi.fn(() => <h1>Company board</h1>);
  function Board() {
    return renderBoard();
  }
  await using screen = await render(
    <WorkspaceFeaturePage feature="boards">
      <Board />
    </WorkspaceFeaturePage>,
    { router: "/board" },
  );
  await expect.element(screen.getByRole("status")).toHaveTextContent("Loading workspace settings…");
  expect(renderBoard).not.toHaveBeenCalled();
  await act(() =>
    storeFeatureSettings(environmentId, {
      choices: [],
      policies: { [workspaceId]: { boards: { enabled: false } } },
    }),
  );
  await expect.element(screen.getByText("Locked by your company")).toBeVisible();
  expect(renderBoard).not.toHaveBeenCalled();
  await act(() =>
    storeFeatureSettings(environmentId, { choices: [], policies: { [workspaceId]: {} } }),
  );
  await expect.element(screen.getByRole("heading", { name: "Company board" })).toBeVisible();
});

for (const theme of ["light", "dark"]) {
  forEachViewport(`Banneret settings in ${theme} mode`, async (at) => {
    using resources = fixture();
    companyFixture(resources);
    storeFeatureSettings(environmentId, {
      choices: [],
      policies: {
        [workspaceId]: { orchestrators: { enabled: true }, teamChat: { enabled: false } },
      },
    });
    const before = document.documentElement.className;
    resources.defer(() => {
      document.documentElement.className = before;
    });
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("light", theme === "light");
    await using screen = await render(
      <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
        <FeatureSettings />
      </div>,
    );
    const workspace = screen.getByRole("combobox", { name: "Workspace" });
    await expect.element(workspace).toBeVisible();
    expectClickable(workspace.element(), "Workspace");
    const locked = screen.getByRole("switch", { name: "Orchestrators" });
    await expect.element(locked).toBeDisabled();
    await expect.element(locked).toHaveAttribute("aria-checked", "true");
    const setting = page.elementLocator(screen.container.querySelector("#orchestrators")!);
    await expect
      .element(setting.getByText("Locked by your company", { exact: true }))
      .toBeVisible();
    const row = locked.element().getBoundingClientRect();
    expect(row.right).toBeLessThanOrEqual(window.innerWidth);
    const more = screen.getByText("More workspace settings", { exact: true });
    expect(more.element().closest("details")?.open).toBe(false);
    expectNoPageScroll();
    await at.screenshot();
  });
}
