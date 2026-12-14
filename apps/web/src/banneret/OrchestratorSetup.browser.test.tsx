import "../index.css";
import "./tabs/tabsFrame.css";

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  TaskLeaseError,
  ThreadId,
  type OrchestratorDesignations,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { readProject, readThreadShells, useProject, useQuietThreadShell } from "../state/entities";

import { act, render } from "../../test/render";
import {
  Sidebar as SidebarFrame,
  SidebarGroup,
  SidebarMenu,
  SidebarProvider,
} from "../components/ui/sidebar";
import { ToastProvider, toastManager } from "../components/ui/toast";
import { leaseRpc, runLease } from "./leaseStore";
import { MainOrchestratorRow } from "./MainOrchestratorRow";
import { QuestionDialog } from "./ThreadMoveHost";
import { memorySetting } from "./MemorySettings";
import { MainOrchestratorSettings } from "./orchestratorSurface/MainOrchestratorSettings";
import { SurfaceSection } from "./orchestratorSurface/SurfaceSection";
import {
  lendOrchestratorOpeningProject,
  showOrchestratorSetup,
} from "./orchestratorSurface/surface";
import { useSurfaceState } from "./orchestratorSurface/surfaceState";
import { useRightPanelStore } from "../rightPanelStore";
import { OrchestratorSetupHost } from "./OrchestratorSetup";
import { openSetupCard, showNoOrchestratorToast, useSetupCard } from "./orchestratorSetupStore";
import { orchestratorUpdates, PERSONAL_ORIGIN, useOrchestrators } from "./orchestratorStore";
import { chatRpc } from "./chat/client";
import { relayKey, useEnrolmentStore } from "./enrolmentStore";
import { useFeatureChoices } from "./featuresStore";
import { useRelayFeedStore } from "./relayFeedStore";
import { useWithoutShownOrchestrators } from "./sidebarOrchestrators";
import { useWorkspacesStore } from "./workspacesStore";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  expectClickable,
  expectInside,
  expectNoPageScroll,
  forEachViewport,
  windowRect,
} from "./test/viewports";
import { toolLevelCommands } from "./toolLevelCommands";
import type { Scope } from "./threadMenu";

vi.mock("@t3tools/client-runtime/state/runtime", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("./useRouteProject", () => ({ useRouteProject: () => routed.value }));
const routed: { value: { key: string; project: unknown } | null } = { value: null };

const env = EnvironmentId.make("setup-test");
const provider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: "codex",
  displayName: "Codex",
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-01T00:00:00Z",
  version: "1.0.0",
  models: [{ slug: "codex-default", name: "Codex default", isCustom: false, isDefault: true }],
  slashCommands: [],
  skills: [],
} as unknown as ServerProvider;
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useEnvironmentProviders: () => new Map([[env, [provider]]]),
}));

const personal: Scope = {
  workspaceId: null,
  name: "Default",
  target: { environmentId: env, relayOrigin: PERSONAL_ORIGIN },
};
const company = (name: string): Scope => ({
  workspaceId: "guild",
  name,
  target: { environmentId: env, relayOrigin: "https://relay.example.com" },
});
const empty: OrchestratorDesignations = { main: null, projects: {} };

/** The machine the card talks to: the slot, the calls it saw, and one result to fail with. */
function machine() {
  const calls: Array<Record<string, unknown>> = [];
  const state = { slot: empty as OrchestratorDesignations, fail: null as TaskLeaseError | null };
  const slots = new Map<string, OrchestratorDesignations>();
  const memory = { on: false, writes: [] as boolean[] };
  vi.spyOn(orchestratorUpdates, "subscribe").mockImplementation((_target, refresh) => {
    refresh();
    return () => undefined;
  });
  vi.mocked(runAtomCommand).mockImplementation((async (
    _registry: unknown,
    cmd: unknown,
    args: { input: Record<string, unknown> },
  ) => {
    const ok = (value: unknown) => AsyncResult.success(value);
    if (cmd === memorySetting.read) return ok(memory.on);
    if (cmd === memorySetting.write) {
      memory.on = args.input.enabled as boolean;
      memory.writes.push(memory.on);
      return ok(memory.on);
    }
    if (cmd === toolLevelCommands.list) return ok([{ source: "banneret", level: "read_write" }]);
    const input = args.input;
    if (input.action === "get") return ok(slots.get(String(input.relayOrigin ?? "")) ?? state.slot);
    calls.push(input);
    if (state.fail) return AsyncResult.failure(Cause.fail(state.fail));
    if (input.action === "set" && input.threadId === null)
      state.slot = { ...empty, choice: "deferred" };
    if (input.action === "create") state.slot = { main: ThreadId.make("made"), projects: {} };
    if (input.action === "choose")
      state.slot = { main: null, projects: {}, choice: input.choice as "deferred" | "declined" };
    return ok(state.slot);
  }) as never);
  return {
    calls,
    state,
    slots,
    memory,
  };
}

function app(setup?: Scope) {
  const root = createRootRoute({
    component: () => (
      <ToastProvider timeout={0}>
        <OrchestratorSetupHost />
        {setup ? (
          <aside className="ml-auto h-dvh w-full max-w-96 overflow-y-auto border-l">
            <SurfaceSection
              id="agent-settings"
              title="Agent settings"
              folded={false}
              onToggle={() => {}}
            >
              <MainOrchestratorSettings
                threadRef={{ environmentId: env, threadId: ThreadId.make("held") }}
                scope={setup}
              />
            </SurfaceSection>
          </aside>
        ) : null}
        <Outlet />
      </ToastProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({
        getParentRoute: () => root,
        path: "/$environmentId/$threadId",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return { router, view: <RouterProvider router={router as never} /> };
}

const cleanUp = (): Disposable => ({
  [Symbol.dispose]: () => {
    toastManager.close();
    useSetupCard.setState({ card: null });
    useOrchestrators.setState({ byRelay: {} });
    useEnrolmentStore.setState({ views: {} });
    useFeatureChoices.setState({});
    useRelayFeedStore.setState({ feeds: {} });
    useWorkspacesStore.setState({ local: [], byEnvironment: {}, activeId: null });
    routed.value = null;
    vi.mocked(readThreadShells).mockRestore();
    vi.mocked(useQuietThreadShell).mockRestore();
    vi.mocked(readProject).mockRestore();
    vi.mocked(useProject).mockRestore();
    vi.mocked(orchestratorUpdates.subscribe).mockRestore();
  },
});

/** A joined company with agent chat, and the project on screen that belongs to it. */
function joinedCompany(projectEnvironment = env) {
  const scope = company("Guild");
  useEnrolmentStore.setState({
    views: {
      [env]: [
        {
          state: "configured",
          relayOrigin: scope.target.relayOrigin,
          workspaceId: scope.workspaceId,
        },
      ] as never,
    },
  });
  useRelayFeedStore.setState({
    feeds: { [relayKey(scope.target)]: { chatFlags: ["agents"] } as never },
  });
  useWorkspacesStore.setState({
    byEnvironment: {},
    activeId: null,
    local: [
      {
        id: "guild",
        name: "Guild",
        kind: "enterprise",
        projectKeys: [`path:${projectEnvironment}:/co/platform`],
        updatedAt: "2026-12-01T00:00:00Z",
        relay: { origin: scope.target.relayOrigin, displayName: "Guild" },
      },
    ],
  });
  routed.value = {
    key: "route",
    project: {
      environmentId: projectEnvironment,
      id: "platform",
      title: "Guild platform",
      workspaceRoot: "/co/platform",
      repositoryIdentity: null,
    },
  };
  return scope;
}

/** Three active threads of Default and No project. */
function someThreads() {
  const shell = (id: string, title: string) => ({
    environmentId: env,
    id,
    title,
    projectId: "scratch",
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    // Default, so the thread waits for no workspace list from its machine.
    source: { scratchWorkspaceId: null },
  });
  vi.mocked(readThreadShells).mockReturnValue([
    shell("a", "Plan the weekly menu"),
    shell("b", "Shopping list and the pantry check for the whole of next month"),
    shell("c", "Loose ideas"),
  ] as never);
  vi.mocked(readProject).mockReturnValue({
    environmentId: env,
    id: "scratch",
    isScratch: true,
    title: "No project",
    workspaceRoot: "/scratch",
    repositoryIdentity: null,
  } as never);
}

/** The card and its footer fit the window, and nothing makes the page scroll. */
function expectCardFits(buttons: ReadonlyArray<string>, resting: ReadonlyArray<string> = []) {
  expectInside(card().element(), windowRect(), "the card");
  for (const name of [...buttons, ...resting]) {
    // The dialog's own close button is also named "Close": the footer's comes last.
    const button = page.getByRole("button", { name }).last().element();
    expectInside(button, windowRect(), name);
    if (!resting.includes(name)) expectClickable(button, name);
  }
  expectNoPageScroll();
}
const card = () => page.getByTestId("orchestrator-setup");
const changes = (calls: ReadonlyArray<Record<string, unknown>>) =>
  calls.filter((call) => call.action !== "get");

it("Escape and the close button record nothing", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await expect.element(card()).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(card()).not.toBeInTheDocument();

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: "Close" }).click();
  await expect.element(card()).not.toBeInTheDocument();

  expect(changes(server.calls)).toEqual([]);
  expect(server.memory.writes).toEqual([]);
});

it("opens the setup model picker with a pointer and keeps the setup card open", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  await using _screen = await render(
    <>
      <div className="drag-region fixed inset-x-0 top-0 h-12" data-testid="desktop-titlebar" />
      {app().view}
    </>,
  );
  const region = () =>
    getComputedStyle(page.getByTestId("desktop-titlebar").element()).getPropertyValue(
      "-webkit-app-region",
    );
  expect(region()).toBe("drag");
  openSetupCard({ kind: "setup", scope: personal });

  const model = card().getByRole("button", { name: "Model", exact: true });
  await expect.element(model).toBeVisible();
  expect(region()).not.toBe("drag");
  const modelButton = model.element();
  modelButton.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  expectClickable(modelButton, "the setup model control");
  await model.click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  await page.getByRole("option", { name: /Codex default/i }).click();
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await expect.element(model).toBeVisible();
});

it("Create makes one thread with the values on the card and opens it", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  const { router, view } = app();
  await using _screen = await render(view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByLabelText("Tool access").selectOptions("read");
  await page.getByRole("switch", { name: "Use Banneret memory on this machine" }).click();
  await page.getByRole("button", { name: "Create my main orchestrator" }).click();

  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/${env}/made`));
  expect(changes(server.calls)).toEqual([{ action: "create", toolLevel: "read" }]);
  expect(server.memory.writes).toEqual([true]);
  await expect.element(card()).not.toBeInTheDocument();
});

it("I don't want one and Not now each record their answer and make no thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: "Not now" }).click();
  await expect.element(card()).not.toBeInTheDocument();
  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: "I don't want one" }).click();
  await expect.element(card()).not.toBeInTheDocument();

  expect(changes(server.calls)).toEqual([
    { action: "choose", choice: "deferred" },
    { action: "choose", choice: "declined" },
  ]);
});

it("a failed Create keeps the card open with the reason and records nothing else", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.fail = new TaskLeaseError({ reason: "no_model", detail: "No model is available." });
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: "Create my main orchestrator" }).click();

  await vi.waitFor(() =>
    expect(page.getByRole("alert").element().textContent).toContain("No model is available."),
  );
  await expect.element(card()).toBeVisible();
  expect(server.memory.writes).toEqual([]);
});

it("a machine that has not joined the company is told so, with one way forward", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  useEnrolmentStore.setState({ views: { [env]: [] } });
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: company("Guild") });

  await vi.waitFor(() =>
    expect(card().element().textContent).toContain("Join this company on this machine first."),
  );
  await expect.element(page.getByRole("button", { name: "Join on this machine…" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Create my main orchestrator" }))
    .not.toBeInTheDocument();
  expect(changes(server.calls)).toEqual([]);
});

it("the card does not say the machine has not joined while the enrolments are still loading", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: company("Guild") });

  await expect.element(page.getByRole("button", { name: "Not now" })).toBeVisible();
  expect(card().element().textContent).not.toContain("Join this company on this machine first.");
});

it("a Create that finds a main already set says so and does nothing else", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.fail = new TaskLeaseError({
    reason: "unavailable",
    detail: "You already have a main orchestrator for Default.",
  });
  const { router, view } = app();
  await using _screen = await render(view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("switch", { name: "Use Banneret memory on this machine" }).click();
  await page.getByRole("button", { name: "Create my main orchestrator" }).click();

  await vi.waitFor(() =>
    expect(page.getByRole("alert").element().textContent).toContain(
      "Could not create the main orchestrator. You already have a main orchestrator for Default.",
    ),
  );
  await expect.element(card()).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
  expect(server.memory.writes).toEqual([]);
  await expect.element(page.getByText("Main orchestrator ready")).not.toBeInTheDocument();
});

it("a failed answer says what failed", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.fail = new TaskLeaseError({ reason: "unavailable", detail: "No luck." });
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: "Not now" }).click();
  await vi.waitFor(() =>
    expect(page.getByRole("alert").element().textContent).toBe(
      "Could not save your answer. No luck.",
    ),
  );
});

it("keeps the edited tool access available to retry after a save fails", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.slot = { main: ThreadId.make("held"), projects: {} };
  server.state.fail = new TaskLeaseError({ reason: "unavailable", detail: "No luck." });
  useOrchestrators.setState({ byRelay: { [relayKey(personal.target)]: server.state.slot } });
  await using _screen = await render(app(personal).view);

  const toolAccess = page.getByLabelText("Tool access");
  await toolAccess.selectOptions("none");
  const save = page.getByRole("button", { name: "Save changes" });
  await save.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("No luck.");
  await expect.element(toolAccess).toHaveValue("none");
  await expect.element(save).toBeEnabled();
});

it("saving who can wake it sends the chat name back as it is", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  const scope = joinedCompany();
  const held = ThreadId.make("held");
  server.state.slot = { main: held, projects: {} };
  useOrchestrators.setState({ byRelay: { [relayKey(scope.target)]: server.state.slot } });
  using rpc = vi
    .spyOn(chatRpc, "run")
    .mockImplementation(async (_, action) =>
      "settings" in action ? {} : { wake: "owner", shortName: "chief" },
    );
  await using _screen = await render(app(scope).view);

  await page.getByLabelText("Who can wake it").selectOptions("everyone");
  await page.getByRole("button", { name: "Save changes" }).click();

  await expect.element(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  expect(rpc.mock.calls.map(([, action]) => action).filter((a) => "settings" in a)).toEqual([
    { kind: "threadChat", thread: held, settings: { name: "chief", wake: "everyone" } },
  ]);
});

it("the project section explains project orchestrators even with no project open", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });

  await expect.element(page.getByText("Also check: Project orchestrator")).toBeVisible();
  await expect.element(page.getByText("Each project can have its own orchestrator.")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Designate one for/ }))
    .not.toBeInTheDocument();
});

it.each([env, EnvironmentId.make("project-machine")])(
  "Setup keeps its opening project on %s when the main orchestrator is in No project",
  async (projectEnvironment) => {
    using _storage = keepBrowserStorage();
    using _clean = cleanUp();
    const server = machine();
    const scope = joinedCompany(projectEnvironment);
    useFeatureChoices.setState({
      [projectEnvironment]: [{ workspaceId: "guild", feature: "orchestrators", enabled: true }],
    });
    const threadRef = { environmentId: env, threadId: ThreadId.make("held") };
    server.state.slot = { ...empty, main: threadRef.threadId };
    const projectId = ProjectId.make("platform");
    const project = routed.value?.project as NonNullable<ReturnType<typeof useProject>>;
    vi.mocked(useQuietThreadShell).mockReturnValue(
      mainShell({ projectId: ProjectId.make("scratch") }),
    );
    vi.mocked(useProject).mockImplementation((ref) =>
      ref?.projectId === projectId && ref.environmentId === projectEnvironment ? project : null,
    );
    const previous = useSurfaceState.getState();
    using _surface = {
      [Symbol.dispose]() {
        useRightPanelStore.getState().removeThread(threadRef);
        useSurfaceState.setState(previous, true);
      },
    };
    await using _screen = await render(app(scope).view);

    await act(() => showOrchestratorSetup(threadRef, scope.target));
    // The navigation to the main thread has replaced the route's project.
    lendOrchestratorOpeningProject(null);
    await page.getByRole("button", { name: "Designate one for Guild platform" }).click();
    expect(useSetupCard.getState().card).toMatchObject({
      project: { id: projectId, title: "Guild platform" },
      scope: { target: { environmentId: projectEnvironment } },
    });
  },
);

it("Use an existing thread offers one Back, and an empty list one action", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: /Use an existing thread/ }).click();

  await expect.element(page.getByText("No active threads here yet.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Create one instead" })).toBeVisible();
  expect(page.getByRole("button", { name: "Back" }).elements()).toHaveLength(1);
  await expect
    .element(page.getByRole("button", { name: "Make my main orchestrator for Default" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Back" }).click();
  await expect.element(page.getByRole("button", { name: "Not now" })).toBeVisible();
  expect(changes(server.calls)).toEqual([]);
});

it("the Setup tab starts from the current values and saves only what changed", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.slot = { main: ThreadId.make("held"), projects: {} };
  useOrchestrators.setState({ byRelay: { [relayKey(personal.target)]: server.state.slot } });
  await using _screen = await render(app(personal).view);

  const save = page.getByRole("button", { name: "Save changes" });
  await expect.element(save).toBeDisabled();
  // Memory is the machine's, shown as a fact: the card has no switch for it.
  await expect.element(page.getByRole("link", { name: "Change it in Settings" })).toBeVisible();
  await expect
    .element(page.getByRole("switch", { name: "Use Banneret memory on this machine" }))
    .not.toBeInTheDocument();
  await page.getByLabelText("Tool access").selectOptions("none");
  await save.click();

  await expect.element(save).toBeDisabled();
  expect(changes(server.calls)).toEqual([{ action: "configure", toolLevel: "none" }]);
  expect(server.memory.writes).toEqual([]);
});

it("a Take with no orchestrator says so, offers the setup, and makes no thread", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  using take = vi.spyOn(leaseRpc, "take");
  take.mockResolvedValue({
    ok: true,
    value: {
      outcome: "taken",
      handoffFailure: "no_orchestrator",
      detail: "Taken. No orchestrator to send it to.",
      status: {
        availability: "available",
        viewer: "octocat",
        lease: null,
        lastRelease: null,
        actions: { take: false, release: true, finish: false, withdraw: false },
        busy: false,
      },
    },
  });
  await using _screen = await render(app().view);

  await runLease(
    company("Guild").target,
    "task-7",
    {
      environmentId: env,
      label: "build server",
      ref: { tracker: "github" as never, host: "github.com", scope: "example/app", key: "#7" },
    },
    "take",
    undefined,
    { taskId: "task-7", choice: { kind: "send_to_orchestrator" } },
  );

  await expect
    .element(page.getByText("Taken. No orchestrator to send it to.").first())
    .toBeVisible();
  expect(changes(server.calls)).toEqual([]);
  showNoOrchestratorToast(company("Guild").target);
  const action = page.getByRole("button", { name: "Set up orchestrator" });
  await expect.element(action.first()).toBeVisible();
  expect(useOrchestrators.getState().byRelay[relayKey(company("Guild").target)]).toBeUndefined();
});

// Layout tests come last: they give back the shared browser storage.
const LONG = "The Wandering Guild of Cartographers and Other Remarkable Makers of Maps";
const TWO_LINES =
  "Choose an active thread in this workspace, or move the thread you picked into it before you make it your main orchestrator.";

forEachViewport("the setup card with a long workspace name and a two-line error", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.fail = new TaskLeaseError({ reason: "unavailable", detail: TWO_LINES });
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: "Create my main orchestrator" }).click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  openSetupCard({ kind: "setup", scope: { ...personal, name: LONG } });
  await page.getByRole("button", { name: "Create my main orchestrator" }).click();
  await expect.element(page.getByRole("alert")).toBeVisible();

  const popup = card().element();
  expectInside(popup, windowRect(), "the card");
  for (const name of ["I don't want one", "Not now", "Create my main orchestrator"])
    expectClickable(page.getByRole("button", { name }).element(), name);
  expectInside(page.getByRole("alert").element(), popup.getBoundingClientRect(), "the error");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport(
  "the setup card fits a long title and model with Memory on the screen",
  async (at) => {
    using _storage = keepBrowserStorage();
    using _clean = cleanUp();
    machine();
    const modelName = "Long model name for dependable work across a broad range of projects";
    const modelEntry = provider.models[0]!;
    using _modelName = {
      [Symbol.dispose]: () => Object.assign(modelEntry, { name: "Codex default" }),
    };
    Object.assign(modelEntry, { name: modelName });
    await using _screen = await render(app().view);
    openSetupCard({ kind: "setup", scope: { ...personal, name: LONG } });

    const title = card().getByRole("heading", { name: new RegExp(LONG) });
    const model = card().getByRole("button", { name: "Model", exact: true });
    const memory = card().getByRole("switch", { name: "Use Banneret memory on this machine" });
    await expect.element(model).toHaveTextContent(modelName);
    const popup = card().element();
    for (const control of [title, model, memory]) {
      expectInside(
        control.element(),
        popup.getBoundingClientRect(),
        control.element().textContent ?? "",
      );
    }
    expect(popup.scrollWidth).toBeLessThanOrEqual(popup.clientWidth);
    expectNoPageScroll();
    expectClickable(memory.element(), "the Memory switch");
    await at.screenshot();
  },
  [{ id: "400x700", width: 400, height: 700, deviceScaleFactor: 1 }],
);

it.each(["archive", "delete", "remount"] as const)(
  "shows the Default main's status after %s",
  async (event) => {
    using _storage = keepBrowserStorage();
    using _clean = cleanUp();
    const server = machine();
    const target = personal.target;
    const main = ThreadId.make("my-main");
    const shell = { title: "My main" } as NonNullable<ReturnType<typeof useQuietThreadShell>>;
    const key = relayKey(target);
    server.state.slot = event === "remount" ? { ...empty, choice: "deferred" } : { ...empty, main };
    useOrchestrators.setState({ byRelay: { [key]: { ...empty, main } } });
    vi.mocked(useQuietThreadShell).mockReturnValue(shell);
    try {
      const row = () => (
        <SidebarProvider>
          <SidebarMenu>
            <MainOrchestratorRow target={{ ...target }} />
          </SidebarMenu>
        </SidebarProvider>
      );
      await using screen = await render(row());
      if (event !== "remount")
        await expect
          .element(page.getByRole("button", { name: "Orchestrator", exact: false }))
          .toBeVisible();
      if (event === "archive" || event === "delete") {
        server.state.slot = { ...empty, choice: "deferred", mainOffline: true };
        vi.mocked(useQuietThreadShell).mockReturnValue(
          event === "archive" ? { ...shell, archivedAt: "2026-12-01" as never } : null,
        );
        await screen.rerender(row());
      }
      if (event === "remount") {
        await expect
          .element(page.getByRole("button", { name: "Set up orchestrator" }))
          .toBeVisible();
      } else {
        await expect.element(page.getByTestId("orchestrator-status")).toHaveTextContent("Offline");
      }
      await vi.waitFor(() => expect(useOrchestrators.getState().byRelay[key]?.main).toBeNull());
    } finally {
      vi.mocked(useQuietThreadShell).mockRestore();
    }
  },
);

it("shows a conflict when the relay names another main and this machine still holds MAIN", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  const target = company("Company workspace").target;
  const key = relayKey(target);
  const main = ThreadId.make("local-main");
  server.state.slot = {
    ...empty,
    main,
    elsewhere: [
      {
        role: "main",
        slot: "main",
        environmentId: EnvironmentId.make("peer"),
        threadId: ThreadId.make("peer-main"),
        machineId: "peer-device",
        machine: "Laptop",
        online: true,
      },
    ],
  };
  useOrchestrators.setState({ byRelay: { [key]: server.state.slot } });
  vi.mocked(useQuietThreadShell).mockReturnValue({ title: "Local main" } as NonNullable<
    ReturnType<typeof useQuietThreadShell>
  >);
  try {
    await using _screen = await render(
      <SidebarProvider>
        <SidebarMenu>
          <MainOrchestratorRow target={target} />
        </SidebarMenu>
      </SidebarProvider>,
    );
    await expect.element(page.getByTestId("orchestrator-status")).toHaveTextContent("Conflict");
    expect(useOrchestrators.getState().byRelay[key]?.main).toBe(main);
  } finally {
    vi.mocked(useQuietThreadShell).mockRestore();
  }
});

forEachViewport("the main orchestrator row says what a click does", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  // Three workspaces in one list: nothing asked yet, Deferred and Declined.
  const targets = ["", "https://a.example.com", "https://b.example.com"].map((relayOrigin) => ({
    environmentId: env,
    relayOrigin,
  }));
  const answers = [undefined, "deferred", "declined"] as const;
  for (const [index, target] of targets.entries()) {
    const choice = answers[index];
    server.slots.set(target.relayOrigin, { ...empty, ...(choice ? { choice } : {}) });
  }
  useOrchestrators.setState({
    byRelay: Object.fromEntries(
      targets.map((target, index) => [
        relayKey(target),
        { ...empty, ...(answers[index] ? { choice: answers[index] } : {}) },
      ]),
    ),
  });
  await using _screen = await render(
    <SidebarProvider>
      <SidebarFrame side="left" collapsible="offcanvas">
        <SidebarGroup>
          <SidebarMenu aria-label="Workspaces">
            {targets.map((target) => (
              <MainOrchestratorRow key={target.relayOrigin} target={target} />
            ))}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarFrame>
    </SidebarProvider>,
  );
  await expect
    .element(page.getByRole("button", { name: "Orchestrator", exact: true }))
    .toBeVisible();
  const quiet = page.getByRole("button", { name: "Set up orchestrator" }).elements();
  expect(quiet).toHaveLength(2);
  const main = page.getByRole("button", { name: "Orchestrator", exact: true }).element();
  for (const row of [main, ...quiet]) {
    expectInside(row, windowRect(), "a row");
    expectClickable(row, "a row");
  }
  await at.screenshot();
});

forEachViewport(
  "the tallest setup card: a company with every row and a two-line error",
  async (at) => {
    using _storage = keepBrowserStorage();
    using _clean = cleanUp();
    const server = machine();
    server.state.fail = new TaskLeaseError({ reason: "unavailable", detail: TWO_LINES });
    const scope = joinedCompany();
    await using _screen = await render(app().view);

    openSetupCard({ kind: "setup", scope: { ...scope, name: LONG } });
    await expect.element(page.getByLabelText("Who can wake it")).toBeVisible();
    await expect.element(page.getByText("Also check: Project orchestrator")).toBeVisible();
    await page.getByRole("button", { name: "Create my main orchestrator" }).click();
    await expect.element(page.getByRole("alert")).toBeVisible();

    expectCardFits(["I don't want one", "Not now", "Create my main orchestrator"]);
    await at.screenshot();
  },
);

forEachViewport("the thread picker with threads to pick", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  someThreads();
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: /Use an existing thread/ }).click();
  await page.getByRole("button", { name: "Loose ideas" }).click();
  await expect
    .element(page.getByRole("button", { name: "Make my main orchestrator for Default" }))
    .toBeEnabled();

  expectCardFits(["Back", "Make my main orchestrator for Default"]);
  await at.screenshot();
});

forEachViewport("the thread picker with nothing to pick", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: personal });
  await page.getByRole("button", { name: /Use an existing thread/ }).click();
  await expect.element(page.getByRole("button", { name: "Create one instead" })).toBeVisible();

  expectCardFits(["Back", "Create one instead"]);
  await at.screenshot();
});

forEachViewport("Orchestrator Setup shows the migrated agent settings", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  const scope = joinedCompany();
  using _wake = vi.spyOn(chatRpc, "run").mockResolvedValue({ wake: "owner", shortName: "chief" });
  vi.mocked(useQuietThreadShell).mockReturnValue(
    mainShell({
      modelSelection: { instanceId: provider.instanceId, model: "codex-default" },
    }),
  );
  await using _screen = await render(app(scope).view);

  await expect.element(page.getByRole("link", { name: "Change it in Settings" })).toBeVisible();
  for (const control of [
    page.getByRole("button", { name: "Model", exact: true }),
    page.getByLabelText("Who can wake it"),
    page.getByLabelText("Tool access"),
  ]) {
    expectInside(control.element(), windowRect(), "the settings control");
    expectClickable(control.element(), "the settings control");
  }
  await expect.element(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await expect.element(page.getByText("Each project can have its own orchestrator.")).toBeVisible();
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("the setup card on a machine that has not joined the company", async (at) => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  useEnrolmentStore.setState({ views: { [env]: [] } });
  await using _screen = await render(app().view);

  openSetupCard({ kind: "setup", scope: company(LONG) });
  await expect.element(page.getByRole("button", { name: "Join on this machine…" })).toBeVisible();

  expectCardFits(["Join on this machine…", "Close"]);
  await at.screenshot();
});

it("shows the archived-locally notice only when mainArchivedLocally is set", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  const target = personal.target;
  const key = relayKey(target);
  useOrchestrators.setState({
    byRelay: { [key]: { ...empty, mainOffline: true, mainArchivedLocally: true as const } },
  });
  const { router, view } = app();
  await using _screen = await render(view);
  openSetupCard({ kind: "setup", scope: personal });
  await expect
    .element(page.getByText("Your previous main orchestrator is archived."))
    .toBeVisible();
  await page.getByRole("button", { name: "Go to Settings → Archived" }).click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/archived"));
  await expect.element(card()).not.toBeInTheDocument();
});

it("does not show the archived-locally notice when mainOffline has no archived cause", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  const target = personal.target;
  const key = relayKey(target);
  useOrchestrators.setState({ byRelay: { [key]: { ...empty, mainOffline: true } } });
  await using _screen = await render(app().view);
  openSetupCard({ kind: "setup", scope: personal });
  await expect.element(card()).toBeVisible();
  await expect
    .element(page.getByText("Your previous main orchestrator is archived."))
    .not.toBeInTheDocument();
});

it("[layout] the archived-locally card at 390px keeps its notice and does not scroll the page", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  const target = personal.target;
  const key = relayKey(target);
  server.state.slot = { ...empty, mainOffline: true, mainArchivedLocally: true as const };
  useOrchestrators.setState({ byRelay: { [key]: server.state.slot } });
  await page.viewport(390, 844);
  try {
    await using _screen = await render(app().view);
    openSetupCard({ kind: "setup", scope: personal });
    await expect.element(card()).toBeVisible();
    expectInside(card().element(), windowRect(), "the card");
    if (import.meta.env.VITE_LAYOUT_SHOTS)
      await page.screenshot({ path: "../../../../.vitest-viewports/archived-main/390x844.png" });
    for (const name of [
      "Go to Settings → Archived",
      "I don't want one",
      "Not now",
      "Create my main orchestrator",
    ])
      expectInside(page.getByRole("button", { name }).element(), windowRect(), name);
    expectNoPageScroll();
  } finally {
    await page.viewport(1280, 720);
  }
});

it("[layout] the setup card at a narrow width keeps its buttons and does not scroll the page", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  machine();
  await page.viewport(390, 844);
  try {
    await using _screen = await render(app().view);
    openSetupCard({ kind: "setup", scope: { ...personal, name: LONG } });
    await expect.element(card()).toBeVisible();
    expectInside(card().element(), windowRect(), "the card");
    for (const name of ["I don't want one", "Not now", "Create my main orchestrator"])
      expectInside(page.getByRole("button", { name }).element(), windowRect(), name);
    expectNoPageScroll();
  } finally {
    await page.viewport(1280, 720);
  }
});

type Shell = NonNullable<ReturnType<typeof useQuietThreadShell>>;
const mainShell = (extra: Partial<Shell> = {}) =>
  ({ id: ThreadId.make("my-main"), environmentId: env, title: "Planning desk", ...extra }) as Shell;

/** The thread list under the row, read through the same filter the sidebar uses. */
function Listed({ threads }: { threads: ReadonlyArray<Shell> }) {
  return (
    <ul aria-label="Threads">
      {useWithoutShownOrchestrators(threads).map((thread) => (
        <li key={thread.id}>{thread.title}</li>
      ))}
    </ul>
  );
}

function sidebarWithMain(shell: Shell | null, withRow = true, framed = false) {
  const other = { ...mainShell(), id: ThreadId.make("other"), title: "Loose ideas" } as Shell;
  const group = (
    <SidebarGroup>
      <SidebarMenu aria-label="Default">
        {withRow && <MainOrchestratorRow target={personal.target} />}
      </SidebarMenu>
      <Listed threads={[...(shell ? [shell] : []), other]} />
    </SidebarGroup>
  );
  return (
    <SidebarProvider>
      {framed ? (
        <SidebarFrame side="left" collapsible="offcanvas">
          {group}
        </SidebarFrame>
      ) : (
        group
      )}
    </SidebarProvider>
  );
}

function designateMain(shell: Shell | null) {
  const main = ThreadId.make("my-main");
  useOrchestrators.setState({ byRelay: { [relayKey(personal.target)]: { ...empty, main } } });
  vi.mocked(useQuietThreadShell).mockReturnValue(shell);
  return main;
}

it("reads Orchestrator, keeps the thread title in its tooltip and shows its status", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.slot = { ...empty, main: designateMain(mainShell()) };
  try {
    await using screen = await render(sidebarWithMain(mainShell()));
    const row = page.getByRole("button", { name: /^Orchestrator/ });
    await expect.element(row).toBeVisible();
    expect(row.element().textContent).not.toContain("Planning desk");
    await expect.element(screen.getByTestId("orchestrator-status")).toHaveTextContent("Waiting");
    await row.hover();
    await expect.element(page.getByText("Planning desk", { exact: true })).toBeVisible();

    vi.mocked(useQuietThreadShell).mockReturnValue(
      mainShell({ runtime: { status: "running" } as never }),
    );
    await screen.rerender(sidebarWithMain(mainShell()));
    await expect.element(screen.getByTestId("orchestrator-status")).toHaveTextContent("Working");

    vi.mocked(useQuietThreadShell).mockReturnValue(mainShell({ hasPendingApprovals: true }));
    await screen.rerender(sidebarWithMain(mainShell()));
    await expect.element(screen.getByTestId("orchestrator-status")).toHaveTextContent("Needs you");

    // Its own run ended; its task still runs on another machine.
    vi.mocked(useQuietThreadShell).mockReturnValue(
      mainShell({ remoteWorking: true, archivedAt: null }),
    );
    await screen.rerender(sidebarWithMain(mainShell()));
    await expect.element(screen.getByTestId("orchestrator-status")).toHaveTextContent("Working");
  } finally {
    vi.mocked(useQuietThreadShell).mockRestore();
  }
});

it("sets the row apart with its own icon and a divider below it", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.slot = { ...empty, main: designateMain(mainShell()) };
  try {
    await using _screen = await render(sidebarWithMain(mainShell()));
    const row = page.getByRole("button", { name: /^Orchestrator/ });
    await expect.element(row).toBeVisible();
    const icon = row.element().querySelector("svg");
    expect(icon?.getAttribute("class")).toContain("lucide-workflow");
    expect(icon?.getAttribute("class")).not.toContain("lucide-users");
    const item = row.element().closest("[data-banneret-orchestrator-row]")!;
    const divider = item.firstElementChild!;
    expect(getComputedStyle(divider).borderBottomWidth).toBe("1px");
    expect(getComputedStyle(divider.firstElementChild!).backgroundColor).not.toBe(
      "rgba(0, 0, 0, 0)",
    );
  } finally {
    vi.mocked(useQuietThreadShell).mockRestore();
  }
});

it("lists the main orchestrator only in its row, and in the list again once the row goes", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  server.state.slot = { ...empty, main: designateMain(mainShell()) };
  try {
    await using screen = await render(sidebarWithMain(mainShell()));
    const list = page.getByRole("list", { name: "Threads" });
    await expect.element(list.getByText("Loose ideas")).toBeVisible();
    await expect.element(list.getByText("Planning desk")).not.toBeInTheDocument();
    // No row shows it (the feature off, another workspace): the list shows it again.
    await screen.rerender(sidebarWithMain(mainShell(), false));
    await expect.element(list.getByText("Planning desk")).toBeVisible();
    // An archived designation is not shown by the row, so it is not hidden either.
    vi.mocked(useQuietThreadShell).mockReturnValue(
      mainShell({ archivedAt: "2026-12-01" as never }),
    );
    await screen.rerender(sidebarWithMain(mainShell()));
    await expect.element(list.getByText("Planning desk")).toBeVisible();
  } finally {
    vi.mocked(useQuietThreadShell).mockRestore();
  }
});

for (const theme of ["light", "dark"] as const) {
  forEachViewport(
    `the orchestrator row above the thread list in ${theme} mode`,
    async (at) => {
      using _storage = keepBrowserStorage();
      using _clean = cleanUp();
      using resources = new DisposableStack();
      const root = document.documentElement;
      const before = root.className;
      resources.defer(() => {
        root.className = before;
      });
      root.classList.toggle("dark", theme === "dark");
      root.classList.toggle("light", theme === "light");
      const server = machine();
      const shell = mainShell({ runtime: { status: "running" } as never });
      server.state.slot = { ...empty, main: designateMain(shell) };
      try {
        await using _screen = await render(
          <div className="h-dvh bg-background text-foreground">
            {sidebarWithMain(shell, true, true)}
          </div>,
        );
        const row = page.getByRole("button", { name: /^Orchestrator/ });
        await expect.element(row).toBeVisible();
        expectInside(row.element(), windowRect(), "the orchestrator row");
        expectClickable(row.element(), "the orchestrator row");
        await at.screenshot();
      } finally {
        vi.mocked(useQuietThreadShell).mockRestore();
      }
    },
    [{ id: "1920x1080", width: 1920, height: 1080, deviceScaleFactor: 1 }],
  );
}

/** The company's sidebar row on its own, in a router that can open a thread. */
function companyRow(target: Scope["target"]) {
  const root = createRootRoute({
    component: () => (
      <ToastProvider timeout={0}>
        <OrchestratorSetupHost />
        <QuestionDialog />
        <SidebarProvider>
          <SidebarMenu aria-label="Company">
            <MainOrchestratorRow target={target} />
          </SidebarMenu>
        </SidebarProvider>
      </ToastProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return <RouterProvider router={router as never} />;
}

const away = (online: boolean) => ({
  role: "main" as const,
  slot: "main",
  environmentId: EnvironmentId.make("office"),
  threadId: ThreadId.make("office-main"),
  machineId: "m_office",
  machine: "Office desktop",
  online,
});

it.each([
  { online: true, line: "Main orchestrator · on Office desktop" },
  { online: false, line: "Main orchestrator · on Office desktop · offline" },
])(
  "says where the main orchestrator is when another machine holds it ($line)",
  async ({ online, line }) => {
    using _storage = keepBrowserStorage();
    using _clean = cleanUp();
    const server = machine();
    const { target } = joinedCompany();
    server.slots.set(target.relayOrigin, { ...empty, elsewhere: [away(online)] });
    await using _screen = await render(companyRow(target));
    await expect.element(page.getByText(line, { exact: true })).toBeVisible();
    // The row does not offer a thread it cannot open, and nothing replaces it by itself.
    await expect
      .element(page.getByRole("button", { name: "Orchestrator", exact: true }))
      .not.toBeInTheDocument();
    expect(changes(server.calls)).toEqual([]);
  },
);

it.each([
  { button: "Keep both", replace: "keep" },
  { button: "Settle", replace: "settle" },
])(
  "Set up here instead asks before it replaces the other machine's main ($button)",
  async ({ button, replace }) => {
    using _storage = keepBrowserStorage();
    using _clean = cleanUp();
    const server = machine();
    const { target } = joinedCompany();
    server.slots.set(target.relayOrigin, { ...empty, elsewhere: [away(false)] });
    useFeatureChoices.setState({
      [env]: [{ workspaceId: "guild", feature: "orchestrators", enabled: true }],
    });
    useEnrolmentStore.setState({
      views: {
        [env]: [
          { state: "configured", relayOrigin: target.relayOrigin, workspaceId: "guild" },
        ] as never,
      },
    });
    await using _screen = await render(companyRow(target));
    await page.getByRole("button", { name: "Set up here instead" }).click();
    await expect.element(card()).toBeVisible();
    expect(changes(server.calls)).toEqual([]);
    // Creating the main asks first; nothing is sent until the person answers.
    await page.getByRole("button", { name: "Create my main orchestrator" }).click();
    await expect
      .element(
        page.getByRole("alertdialog").getByText("Settle the main orchestrator on Office desktop?"),
      )
      .toBeVisible();
    expect(changes(server.calls)).toEqual([]);
    await page.getByRole("alertdialog").getByRole("button", { name: button, exact: true }).click();
    await vi.waitFor(() =>
      expect(changes(server.calls)).toContainEqual(
        expect.objectContaining({ action: "create", replace }),
      ),
    );
  },
);

it("keeps the saved wake setting visible during a pending read and lets me change it back", async () => {
  using _storage = keepBrowserStorage();
  using _clean = cleanUp();
  const server = machine();
  const scope = joinedCompany();
  const held = ThreadId.make("held");
  server.state.slot = { main: held, projects: {} };
  useOrchestrators.setState({ byRelay: { [relayKey(scope.target)]: server.state.slot } });
  const pending = Promise.withResolvers<void>();
  const reads = vi.fn();
  const writes: string[] = [];
  using _rpc = vi.spyOn(chatRpc, "run").mockImplementation(async (_, action) => {
    if (action.kind !== "threadChat") throw new Error("unexpected");
    if (action.settings) {
      writes.push(action.settings.wake);
      return {};
    }
    reads();
    if (writes.length) await pending.promise;
    return { wake: writes.at(-1) ?? "everyone", shortName: "chief" };
  });
  await using _screen = await render(app(scope).view);
  const wake = page.getByLabelText("Who can wake it");
  const save = page.getByRole("button", { name: "Save changes" });
  await expect.element(wake).toHaveValue("everyone");
  await wake.selectOptions("nobody");
  await save.click();
  await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
  expect((wake.element() as HTMLSelectElement).value).toBe("nobody");
  await expect.element(save).toBeDisabled();
  await wake.selectOptions("everyone");
  await expect.element(save).toBeEnabled();
  pending.resolve();
  await save.click();
  await vi.waitFor(() => expect(writes).toEqual(["nobody", "everyone"]));
});
