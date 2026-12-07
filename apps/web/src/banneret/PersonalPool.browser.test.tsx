import { EnvironmentId, PoolResources, type PersonalPoolStatus } from "@t3tools/contracts";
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
import { render } from "../../test/render";
import { Sidebar, SidebarContent, SidebarProvider } from "../components/ui/sidebar";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import rawPool from "../../../../docs/banneret/relay-v1/examples/pool.json";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { PeerGrants } from "./BackgroundServiceRow";
import { enrolmentRpc } from "./enrolmentStore";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { PersonalRows } from "./PersonalRows";
import { PoolPage } from "./PoolPage";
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
vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock("./SandboxControlSettings", async (original) => ({
  ...(await original<typeof import("./SandboxControlSettings")>()),
  useSandboxControlDefault: () => ["outside", () => undefined] as const,
}));

const env = EnvironmentId.make("local-fixture");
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
