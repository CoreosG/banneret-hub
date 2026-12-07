import {
  BANNERET_RELAY_WS_METHODS,
  EnvironmentId,
  PoolResources,
  type BanneretWorkspace,
  type PersonalPoolStatus,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import appCss from "../index.css?inline";
import { act, render } from "../../test/render";
import { Sidebar, SidebarContent, SidebarProvider } from "../components/ui/sidebar";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import rawPool from "../../../../docs/banneret/relay-v1/examples/pool.json";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentScope, useEnvironmentSessionId } from "../state/session";
import { PeerGrants } from "./BackgroundServiceRow";
import { enrolmentRpc, storeEnrolmentView, useEnrolmentStore } from "./enrolmentStore";
import { storeFeatureSettings, useFeatureChoices } from "./featuresStore";
import { askDevices } from "./PairedDevices";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { PersonalRows } from "./PersonalRows";
import { PoolPage } from "./PoolPage";
import { SandboxControlSettings } from "./SandboxControlSettings";
import { useWorkspacesStore } from "./workspacesStore";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  expectClickable,
  expectNoPageScroll,
  expectUnclipped,
  forEachViewport,
} from "./test/viewports";

vi.mock("../state/session", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("./PairedDevices", { spy: true });
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  const Effect = await import("effect/Effect");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag === BANNERET_RELAY_WS_METHODS.sandboxControl
        ? {
            label: args[1].label,
            permissionAtom: () => Atom.make(true),
            run: () => Effect.succeed("outside"),
          }
        : original.createEnvironmentRpcCommand(...args),
  };
});
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("./SandboxControlSettings", async (original) => ({
  ...(await original<typeof import("./SandboxControlSettings")>()),
  useSandboxControlDefault: () => ["outside", () => undefined] as const,
}));

const env = EnvironmentId.make("local-fixture");
const device = (canConfirm: boolean) => ({
  canConfirm,
  firstDeviceAvailable: false,
  firstDeviceCode: null,
  unconfirmed: 0,
  unused: 0,
  devices: [],
});
const example = Schema.decodeUnknownSync(PoolResources)(rawPool);
const host = {
  ...example.hosts[0]!,
  hostId: "personal-local",
  kind: "personal" as const,
  personalLabel: "Linux desktop",
  workspaces: "off" as const,
  showNames: "off" as const,
  policy: { ...example.hosts[0]!.policy!, control: ["inside", "outside"] as const },
};

const fixture = (
  state: "online" | "offline" | "removed",
  signInsUnavailable = true,
): typeof PersonalPoolStatus.Type => ({
  configured: true,
  registered: state !== "removed",
  removed: state === "removed",
  allowlist: ["10.0.0.9/32", "192.168.10.0/24"],
  signInsUnavailable,
  pool: {
    ...example,
    personal: "on",
    bookings: [],
    me: { workspaces: [] },
    hosts: state === "removed" ? [] : [{ ...host, reporting: state === "online" }],
  },
});

function Shell() {
  return (
    <SidebarProvider>
      <Sidebar collapsible="none" className="w-45 shrink-0">
        <SidebarContent>
          <div className="p-2">
            <WorkspaceSwitcher homeLabel="Personal" onBackdrop={false}>
              Personal
            </WorkspaceSwitcher>
          </div>
          <PersonalRows />
        </SidebarContent>
      </Sidebar>
      <Outlet />
    </SidebarProvider>
  );
}

async function open(
  stack: DisposableStack,
  status: typeof PersonalPoolStatus.Type,
  path = "/pool",
) {
  stack.use(keepBrowserStorage());
  const previous = useWorkspacesStore.getState();
  useWorkspacesStore.setState({ local: [], byEnvironment: {}, activeId: null });
  stack.defer(() => useWorkspacesStore.setState(previous));
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(env);
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useEnvironmentSessionId).mockReturnValue("person-session");
  vi.mocked(askDevices).mockResolvedValue(device(true));
  stack.defer(() => {
    vi.mocked(useEnvironmentSessionId).mockReset();
    vi.mocked(askDevices).mockReset();
  });
  vi.spyOn(enrolmentRpc, "personalSettings").mockResolvedValue({ ok: true, value: status });
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const root = createRootRoute({ component: Shell });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/pool", component: PoolPage }),
      createRoute({
        getParentRoute: () => root,
        path: "/settings/connections",
        component: () => (
          <main className="h-dvh min-w-0 flex-1 overflow-y-auto">
            <SettingsPageContainer>
              <PeerGrants />
            </SettingsPageContainer>
          </main>
        ),
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    disableGlobalCatchBoundary: true,
  });
  return { router, screen: await render(<RouterProvider router={router} />, { router: false }) };
}

it("selects the safe mode before launching against Personal Pool", async () => {
  using stack = new DisposableStack();
  const booking = vi.spyOn(enrolmentRpc, "personalBooking").mockResolvedValue({
    ok: true,
    value: {
      id: "local-booking",
      taskId: null,
      state: "running",
      control: "outside",
      place: null,
      waitSeconds: null,
      endsAt: null,
      machineId: "local-sandbox",
      reason: null,
    },
  });
  const relay = vi.spyOn(enrolmentRpc, "sandbox");
  const { screen } = await open(stack, fixture("online"));
  await using _screen = screen;
  await expect
    .element(page.getByRole("combobox", { name: "Control mode" }))
    .toHaveTextContent("From this machine");
  await expect.element(page.getByText(/cannot safely mount sign-ins/)).toBeVisible();
  await page.getByRole("button", { name: "Book sandbox" }).click();
  await expect.element(page.getByText("Sandbox on Linux desktop: running")).toBeVisible();
  expect(booking).toHaveBeenCalledWith(
    env,
    expect.objectContaining({ kind: "launch", control: "outside" }),
  );
  expect(relay).not.toHaveBeenCalled();
});

it("opens the allowlist setting and preselects the person's mode when both are offered", async () => {
  using stack = new DisposableStack();
  const { router, screen } = await open(stack, fixture("online", false));
  await using _screen = screen;
  const select = page.getByRole("combobox", { name: "Control mode" });
  await expect.element(select).toHaveTextContent("From this machine");
  await select.click();
  await expect.element(page.getByRole("option", { name: "Inside sandbox" })).toBeVisible();
  await page.getByRole("option", { name: "Inside sandbox" }).click();
  await expect.element(select).toHaveTextContent("Inside sandbox");
  await expect.element(page.getByText(/Network: outbound only · Allowlist \(2\)/)).toBeVisible();
  await page.getByRole("link", { name: "Edit network allowlist" }).click();
  expect(router.state.location.pathname).toBe("/settings/connections");
  await expect
    .element(page.getByRole("textbox", { name: "Network allowlist" }))
    .toHaveValue("10.0.0.9/32\n192.168.10.0/24");
});

it("keeps an offline host visible and removes its booking form", async () => {
  using stack = new DisposableStack();
  const { screen } = await open(stack, fixture("offline"));
  await using _screen = screen;
  await expect.element(page.getByText("Offline", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Book sandbox" })).not.toBeInTheDocument();
});

it("keeps company Settings separate while enrolment, Pool and runtime readings arrive", async () => {
  using stack = new DisposableStack();
  const workspace: BanneretWorkspace = {
    id: "ent-0123456789abcdef",
    name: "Example Company",
    kind: "enterprise",
    updatedAt: "2030-01-01T22:00:00Z",
    projectKeys: [],
    relay: { origin: "https://relay.example.com", displayName: "Example Company" },
  };
  const previousEnrolment = useEnrolmentStore.getState();
  const previousFeatures = useFeatureChoices.getState();
  stack.defer(() => {
    useEnrolmentStore.setState(previousEnrolment);
    useFeatureChoices.setState(previousFeatures, true);
  });
  const pool = Promise.withResolvers<Awaited<ReturnType<typeof enrolmentRpc.pool>>>();
  const runtime = Promise.withResolvers<Awaited<ReturnType<typeof enrolmentRpc.personalRuntime>>>();
  const poolRead = vi.spyOn(enrolmentRpc, "pool").mockReturnValue(pool.promise);
  const runtimeRead = vi.spyOn(enrolmentRpc, "personalRuntime").mockReturnValue(runtime.promise);
  const { screen } = await open(stack, fixture("online"), "/settings/connections");
  await using _screen = screen;
  await page.getByRole("button", { name: "Remove…" }).click();
  await expect
    .element(page.getByRole("button", { name: "Remove host", exact: true }))
    .toBeVisible();

  await act(() => useWorkspacesStore.setState({ local: [workspace], activeId: workspace.id }));
  await expect
    .element(page.getByRole("button", { name: "Remove host", exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "Network allowlist" }))
    .not.toBeInTheDocument();
  expect(poolRead).not.toHaveBeenCalled();

  const relayOrigin = workspace.relay!.origin;
  await act(() => {
    storeFeatureSettings(env, {
      choices: [{ workspaceId: workspace.id, feature: "sharedMachines", enabled: true }],
    });
    storeEnrolmentView(env, {
      state: "configured",
      workspaceId: workspace.id,
      relayOrigin,
      displayName: workspace.name,
      machineId: "company-machine",
      me: {
        login: "person-a",
        id: "person-a",
        role: { id: "member", name: "Member" },
        permissions: ["hub.pool"],
        admission: "member",
      },
    });
  });
  await vi.waitFor(() =>
    expect(poolRead).toHaveBeenCalledWith({ environmentId: env, relayOrigin }),
  );
  await expect
    .element(page.getByRole("button", { name: "Register personal host" }))
    .not.toBeInTheDocument();
  const companyHostId = "personal-company-machine";
  pool.resolve({
    ok: true,
    value: { ...fixture("online").pool!, hosts: [{ ...host, hostId: companyHostId }] },
  });
  await vi.waitFor(() =>
    expect(runtimeRead).toHaveBeenCalledWith({ environmentId: env, relayOrigin }),
  );
  await expect
    .element(page.getByRole("textbox", { name: "Network allowlist" }))
    .not.toBeInTheDocument();
  runtime.resolve({
    ok: true,
    value: { hostId: companyHostId, allowlist: ["10.1.1.1/32"], signInsUnavailable: true },
  });
  await expect
    .element(page.getByRole("textbox", { name: "Network allowlist" }))
    .toHaveValue("10.1.1.1/32");
  await expect.element(page.getByRole("button", { name: "Remove…" })).not.toBeInTheDocument();
  expect(
    vi
      .mocked(enrolmentRpc.personalSettings)
      .mock.calls.every(([, action]) => action.kind === "read"),
  ).toBe(true);
});

it("shows the saved mode as text when Settings switches to an unverified session", async () => {
  const sessionId = vi.mocked(useEnvironmentSessionId);
  const devices = vi.mocked(askDevices);
  using stack = new DisposableStack();
  stack.defer(() => {
    sessionId.mockReset();
    devices.mockReset();
  });
  sessionId.mockReturnValue("person-session");
  devices.mockResolvedValueOnce(device(true)).mockResolvedValueOnce(device(false));
  await using screen = await render(<SandboxControlSettings environmentId={env} />);
  const select = page.getByRole("combobox", { name: "Default sandbox control mode" });
  await expect.element(select).toHaveTextContent("From this machine");
  sessionId.mockReturnValue("unverified-session");
  await screen.rerender(<SandboxControlSettings environmentId={env} />);
  await expect.element(select).not.toBeInTheDocument();
  await expect.element(page.getByText("From this machine", { exact: true })).toBeVisible();
  expect(devices).toHaveBeenCalledTimes(2);
});

forEachViewport("Personal Pool shows the network and safe booking choice", async (at) => {
  using stack = new DisposableStack();
  const status = fixture("online");
  vi.spyOn(enrolmentRpc, "personalBooking").mockResolvedValue({
    ok: true,
    value: {
      id: "local-booking",
      taskId: null,
      state: "running",
      control: "outside",
      place: null,
      waitSeconds: null,
      endsAt: "2030-01-01T22:00:00Z",
      machineId: "local-sandbox",
      reason: null,
    },
  });
  const { screen } = await open(stack, {
    ...status,
    pool: { ...status.pool!, bookings: [{ id: "local-booking", hostId: "personal-local" }] },
  });
  await using _screen = screen;
  const book = page.getByRole("button", { name: "Book sandbox" });
  const control = page.getByRole("combobox", { name: "Control mode" });
  await expect.element(control).toBeVisible();
  await expect.element(page.getByText("Sandbox on Linux desktop: running")).toBeVisible();
  expectUnclipped(control.element(), "Control mode");
  expectClickable(book.element(), "Book sandbox");
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("Personal Pool shows the removed host state", async (at) => {
  using stack = new DisposableStack();
  const { screen } = await open(stack, fixture("removed"));
  await using _screen = screen;
  await expect.element(page.getByText(/This machine was removed from Pool/)).toBeVisible();
  expectClickable(
    page.getByRole("link", { name: "Open Environments" }).element(),
    "Open Environments",
  );
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("Environments shows the personal host allowlist", async (at) => {
  using stack = new DisposableStack();
  const { screen } = await open(
    stack,
    fixture("online"),
    "/settings/connections#personal-sandbox-network",
  );
  await using _screen = screen;
  const allowlist = page.getByRole("textbox", { name: "Network allowlist" });
  await expect.element(allowlist).toBeVisible();
  expectUnclipped(allowlist.element(), "Network allowlist");
  expectNoPageScroll();
  await at.screenshot();
});
