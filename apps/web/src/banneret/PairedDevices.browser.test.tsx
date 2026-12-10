import "../index.css";

import {
  AuthSessionId,
  BANNERET_RELAY_WS_METHODS,
  EnvironmentId,
  PERSON_DEVICE_WS_METHOD,
  type PersonDeviceRequest,
  type PersonDeviceStates,
  type PoolControlMode,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { ToastProvider, toastManager } from "../components/ui/toast";
import { AccessDevices, PairedDevices, PairedDevicesSection } from "./PairedDevices";
import { SandboxControlSettings } from "./SandboxControlSettings";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectClickable, expectNoPageScroll, forEachViewport } from "./test/viewports";
import { UNCONFIRMED_NOTICE_KEY, UnconfirmedDevicesNotice } from "./UnconfirmedDevicesNotice";

const respond = vi.hoisted(() => vi.fn());
const canRead = vi.hoisted(() => ({ value: true }));
const deviceStatus = vi.hoisted(() => ({
  value: null as {
    firstDeviceAvailable: boolean;
    confirmedAt: null;
    challenge: string | null;
  } | null,
  byEnvironment: new Map<
    string,
    { firstDeviceAvailable: boolean; confirmedAt: null; challenge: string | null }
  >(),
}));
vi.mock("./firstDeviceStatus", async (load) => ({
  ...(await load<typeof import("./firstDeviceStatus")>()),
  useFirstDeviceStatus: (environmentId: string) =>
    deviceStatus.byEnvironment.get(environmentId) ?? deviceStatus.value,
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag === PERSON_DEVICE_WS_METHOD ||
      args[1].tag === BANNERET_RELAY_WS_METHODS.sandboxControl
        ? { tag: args[1].tag, permissionAtom: () => Atom.make(canRead.value) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: respond,
  };
});
vi.mock("../state/session", async (load) => ({
  ...(await load<typeof import("../state/session")>()),
  useEnvironmentSessionId: () => "settings-session",
}));

const access = vi.hoisted(() => ({ connected: true, remote: false }));
vi.mock("../components/settings/useAccessEnvironment", () => ({
  useAccessEnvironment: () => ({
    candidates: [
      {
        environmentId: "local",
        connection: { phase: access.connected ? "connected" : "connecting" },
      },
      ...(access.remote
        ? [
            {
              environmentId: "remote",
              label: "Studio Mac",
              entry: { source: "manual" },
              connection: { phase: "connected" },
            },
          ]
        : []),
    ],
    environment: null,
    label: null,
  }),
}));

const environmentId = EnvironmentId.make("local");
const id = (value: string) => AuthSessionId.make(value);
const device = (
  sessionId: string,
  label: string,
  detail: string,
  patch: Partial<PersonDeviceStates["devices"][number]> = {},
): PersonDeviceStates["devices"][number] => ({
  sessionId: id(sessionId),
  label,
  detail,
  counts: false,
  confirmable: true,
  current: false,
  ...patch,
});

/** The machine's devices, which a test may change. */
type State = {
  canConfirm: boolean;
  confirmFrom?: string;
  confirmationHost?: string;
  firstDeviceAvailable: boolean;
  firstDeviceCode: string | null;
  unconfirmed: number;
  unused: number;
  devices: Array<PersonDeviceStates["devices"][number]>;
};

function machine(canConfirm: boolean, stale = false) {
  const state: State = {
    canConfirm,
    ...(canConfirm ? {} : { confirmFrom: "the local desktop app" }),
    firstDeviceAvailable: false,
    firstDeviceCode: null,
    unconfirmed: 2,
    unused: canConfirm && stale ? 1 : 0,
    devices: [
      device("desk", "Desktop app", "Desktop · macOS", {
        counts: true,
        confirmable: false,
        current: canConfirm,
      }),
      device("phone", "Pixel 9", "Mobile · Android · Chrome · 192.0.2.50", {
        lastSeen: 1735689600000,
      }),
      device("tablet", "Studio iPad", "Tablet · iOS · Safari"),
    ],
  };
  let control: PoolControlMode = "inside";
  respond.mockReset();
  respond.mockImplementation(async (_registry, command, { input }) => {
    if (command.tag === BANNERET_RELAY_WS_METHODS.sandboxControl) {
      if (input.kind === "set") control = input.control;
      return { _tag: "Success", value: control };
    }
    if (command.tag === PERSON_DEVICE_WS_METHOD) {
      const request = input as PersonDeviceRequest;
      if (request.action === "confirm") {
        const target = state.devices.find((row) => row.sessionId === request.sessionId);
        if (target)
          Object.assign(target, {
            counts: request.confirmed,
            confirmable: !request.confirmed,
            ...(request.confirmed ? {} : { confirmedOn: undefined }),
          });
      }
      if (request.action === "remove-unused") {
        state.devices = state.devices.filter((row) => row.sessionId !== id("tablet"));
        state.unused = 0;
      }
      if (request.action === "remove-duplicates")
        state.devices = state.devices.filter((row) => !row.desktopDuplicate);
      const waiting = state.devices.filter((row) => row.confirmable).length;
      // A device that does not count is told how many wait, not who.
      return {
        _tag: "Success",
        value: structuredClone({
          ...state,
          unconfirmed: waiting,
          devices: state.canConfirm ? state.devices : [],
        }),
      };
    }
    // Revoke: the device leaves the list.
    state.devices = state.devices.filter((row) => row.sessionId !== input.sessionId);
    return { _tag: "Success", value: undefined };
  });
  return state;
}

forEachViewport("an unconfirmed device sees the default sandbox mode as text", async (at) => {
  machine(false);
  canRead.value = true;
  await using screen = await render(<SandboxControlSettings environmentId={environmentId} />);
  const chooser = screen.getByRole("combobox", { name: "Default sandbox control mode" });
  await expect.element(screen.getByText("Inside sandbox", { exact: true })).toBeVisible();
  await expect.element(chooser).not.toBeInTheDocument();
  await expect.element(screen.getByText("Providers that support outside control")).toBeVisible();
  await expect.element(screen.getByText("Claude", { exact: true })).toBeVisible();
  await at.screenshot();
});

forEachViewport("a confirmed device can change the default sandbox mode", async (at) => {
  machine(true);
  canRead.value = true;
  await using screen = await render(<SandboxControlSettings environmentId={environmentId} />);
  const chooser = screen.getByRole("combobox", { name: "Default sandbox control mode" });
  await expect.element(chooser).toHaveTextContent("Inside sandbox");
  await expect.element(chooser).toBeEnabled();
  await chooser.click();
  await screen.getByRole("option", { name: "From this machine" }).click();
  await expect.element(chooser).toHaveTextContent("From this machine");
  expect(respond).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: BANNERET_RELAY_WS_METHODS.sandboxControl }),
    { environmentId, input: { kind: "set", control: "outside" } },
  );
  expectNoPageScroll();
  await at.screenshot();
});

forEachViewport("a device that does not count yet offers Confirm and Revoke", async (at) => {
  const local = machine(true, true);
  local.devices.push(
    device("old-desktop", "Desktop app on this computer", "Desktop · macOS · 127.0.0.1", {
      lastSeen: 1735689600000,
    }),
    device("older-desktop", "Desktop app on this computer", "Desktop · macOS · 127.0.0.1", {
      lastSeen: 1735603200000,
    }),
  );
  canRead.value = true;
  using _toasts = closeToasts();
  await using _screen = await render(
    <ToastProvider timeout={0}>
      <PairedDevicesSection environmentId={environmentId} />
    </ToastProvider>,
  );
  await expect.element(page.getByText("Pixel 9")).toBeVisible();
  await expect.element(page.getByText("Studio iPad")).toBeVisible();
  await expect.element(page.getByText(/Android.*192\.0\.2\.50.*Last seen/)).toBeVisible();
  // A device that already counts is not listed.
  await expect.element(page.getByText("Desktop app", { exact: true })).not.toBeInTheDocument();
  const desktopGroup = page.getByText("Desktop app on this computer (2 pairings)", { exact: true });
  await expect.element(desktopGroup).toBeVisible();
  await expect.element(page.getByText(/macOS.*127\.0\.0\.1/).first()).not.toBeVisible();
  const confirm = page.getByRole("button", { name: "Confirm" }).first();
  await vi.waitFor(() => expectClickable(confirm.element(), "Confirm"));
  await vi.waitFor(() =>
    expectClickable(page.getByRole("button", { name: "Revoke" }).first().element(), "Revoke"),
  );
  await vi.waitFor(() =>
    expectClickable(page.getByRole("button", { name: "Revoke stale" }).element(), "Revoke stale"),
  );
  expectNoPageScroll();
  await at.screenshot();

  await userEvent.click(confirm);
  await expect.element(page.getByText("Pixel 9")).not.toBeInTheDocument();
  await expect.element(page.getByText("Pixel 9 confirmed")).toBeVisible();
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: PERSON_DEVICE_WS_METHOD }),
    { environmentId, input: { action: "confirm", sessionId: id("phone"), confirmed: true } },
  );
  await expect.element(page.getByText("Studio iPad")).toBeVisible();
  await userEvent.click(desktopGroup);
  await expect.element(page.getByText(/macOS.*127\.0\.0\.1/).first()).toBeVisible();
});

forEachViewport(
  "automatically delivers the signed confirmation to another verified host",
  async (at) => {
    const state = machine(true);
    state.confirmationHost = "Local host";
    const phone = state.devices.find((row) => row.sessionId === id("phone"));
    if (!phone) throw new Error("Missing test pairing");
    Object.assign(phone, { confirmationIdentity: "device:phone-key" });
    access.remote = true;
    using _toasts = closeToasts();
    try {
      await using screen = await render(
        <ToastProvider timeout={0}>
          <PairedDevicesSection environmentId={environmentId} />
        </ToastProvider>,
      );
      await screen.getByRole("button", { name: "Confirm" }).first().click();
      await expect.element(screen.getByText("Pixel 9 confirmed")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Apply to all my hosts" }))
        .not.toBeInTheDocument();
      await at.screenshot();
      const local = respond.mock.calls.find(
        ([, , request]) =>
          request.environmentId === environmentId && request.input.action === "confirm",
      );
      expect(local?.[2].input.decision).toMatchObject({
        signer: "device",
        signature: expect.any(String),
        payload: expect.stringContaining('"identity":"device:phone-key"'),
      });
      await vi.waitFor(() =>
        expect(respond).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ tag: PERSON_DEVICE_WS_METHOD }),
          {
            environmentId: EnvironmentId.make("remote"),
            input: { action: "apply-confirmation", decision: local?.[2].input.decision },
          },
        ),
      );
    } finally {
      access.remote = false;
    }
  },
);

it("removes unused pairings through the selected environment", async () => {
  machine(true, true);
  canRead.value = true;
  await using _screen = await render(<PairedDevicesSection environmentId={environmentId} />);
  await userEvent.click(page.getByRole("button", { name: "Revoke stale" }));
  const dialog = page.getByRole("alertdialog", { name: "Revoke stale pairings?" });
  await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await expect.element(page.getByText("Studio iPad")).toBeVisible();
  expect(respond).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: PERSON_DEVICE_WS_METHOD }),
    { environmentId, input: { action: "remove-unused" } },
  );
  await userEvent.click(page.getByRole("button", { name: "Revoke stale" }));
  await userEvent.click(dialog.getByRole("button", { name: "Revoke pairings" }));
  await expect.element(page.getByText("Studio iPad")).not.toBeInTheDocument();
  await expect.element(page.getByText("Pixel 9")).toBeVisible();
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: PERSON_DEVICE_WS_METHOD }),
    { environmentId, input: { action: "remove-unused" } },
  );
});

it("revokes a device that has not been confirmed", async () => {
  machine(true);
  canRead.value = true;
  await using _screen = await render(<PairedDevicesSection environmentId={environmentId} />);
  await expect.element(page.getByText("Pixel 9")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Revoke" }).first());
  await expect.element(page.getByText("Pixel 9")).not.toBeInTheDocument();
  await expect.element(page.getByText("Studio iPad")).toBeVisible();
});

it("a device that is not confirmed itself is told how many wait, with no names or buttons", async () => {
  machine(false);
  canRead.value = true;
  await using _screen = await render(<PairedDevicesSection environmentId={environmentId} />);
  await expect.element(page.getByText("2 paired devices aren't confirmed.")).toBeVisible();
  await expect
    .element(page.getByText("Open Sharing & access from the local desktop app", { exact: false }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Pixel 9");
  await expect.element(page.getByRole("button", { name: "Revoke stale" })).not.toBeInTheDocument();
  expect(page.getByRole("button", { name: "Confirm" }).elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "Revoke" }).elements()).toHaveLength(0);
});

it("shows nothing when every device counts or the person may not read access", async () => {
  const state = machine(true);
  state.devices = state.devices.map((row) => ({ ...row, counts: true, confirmable: false }));
  canRead.value = true;
  {
    await using screen = await render(<PairedDevicesSection environmentId={environmentId} />);
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(screen.container.textContent).toBe("");
  }
  machine(true);
  canRead.value = false;
  await using screen = await render(<PairedDevicesSection environmentId={environmentId} />);
  expect(screen.container.textContent).toBe("");
  expect(respond).not.toHaveBeenCalled();
});

function appWithNotice() {
  const root = createRootRoute({
    component: () => (
      <ToastProvider timeout={0}>
        <UnconfirmedDevicesNotice />
        <Outlet />
      </ToastProvider>
    ),
  });
  const accessRoute = createRoute({
    getParentRoute: () => root,
    path: "/settings/access",
    validateSearch: (search: Record<string, unknown>) => ({
      machine: typeof search.machine === "string" ? search.machine : undefined,
    }),
    // What Settings → Access mounts for the environment it shows.
    component: function AccessPage() {
      const { machine: machineId } = accessRoute.useSearch();
      return <PairedDevices environmentId={machineId ? EnvironmentId.make(machineId) : null} />;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      accessRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return { router, view: <RouterProvider router={router as never} /> };
}
const closeToasts = (): Disposable => ({ [Symbol.dispose]: () => toastManager.close() });

it("tells a person once, after an update, and links to the devices", async () => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  machine(true);
  canRead.value = true;
  const { router, view } = appWithNotice();
  await using _screen = await render(view);
  await expect.element(page.getByText("Some paired devices aren't confirmed")).toBeVisible();
  await expect
    .element(page.getByText("Until you confirm them, they can't approve or change settings."))
    .toBeVisible();
  expect(globalThis.localStorage.getItem(UNCONFIRMED_NOTICE_KEY)).toBe("1");
  await userEvent.click(page.getByRole("button", { name: "Review devices" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/settings/access"));
  expect(router.state.location.hash).toBe("paired-devices-to-confirm");
  // The link lands on the environment that has the devices, where Confirm is there to press.
  expect(router.state.location.search).toMatchObject({ machine: "local" });
  await expect.element(page.getByRole("button", { name: "Confirm" }).first()).toBeVisible();
  await expect.element(page.getByText("Pixel 9")).toBeVisible();
});

it("raises no notice while no environment is connected", async () => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  machine(true);
  access.connected = false;
  try {
    await using _screen = await render(appWithNotice().view);
    expect(respond).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Some paired devices aren't confirmed");
  } finally {
    access.connected = true;
  }
});

it("raises no notice again once seen, and none when every device counts", async () => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  machine(true);
  globalThis.localStorage.setItem(UNCONFIRMED_NOTICE_KEY, "1");
  {
    await using _screen = await render(appWithNotice().view);
    // Reconnect can identify an existing pairing without showing another notice.
    expect(respond).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ tag: PERSON_DEVICE_WS_METHOD }),
      { environmentId, input: { action: "list" } },
    );
    expect(document.body.textContent).not.toContain("Some paired devices aren't confirmed");
  }
  globalThis.localStorage.removeItem(UNCONFIRMED_NOTICE_KEY);
  const state = machine(true);
  state.devices = state.devices.map((row) => ({ ...row, counts: true, confirmable: false }));
  await using _screen = await render(appWithNotice().view);
  await vi.waitFor(() => expect(respond).toHaveBeenCalled());
  // Let the machine's answer land before looking for a notice that must not come.
  await respond.mock.results[0]?.value;
  await Promise.resolve();
  expect(document.body.textContent).not.toContain("Some paired devices aren't confirmed");
  expect(globalThis.localStorage.getItem(UNCONFIRMED_NOTICE_KEY)).toBeNull();
});

it("guides a first device to the host terminal and shows the code returned for it", async () => {
  const local = machine(false);
  local.firstDeviceAvailable = true;
  local.firstDeviceCode = "004729";
  access.connected = true;
  canRead.value = true;
  const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    await using _screen = await render(<PairedDevicesSection environmentId={environmentId} />);
    await expect.element(page.getByText("No confirmed device on this machine.")).toBeVisible();
    await expect.element(page.getByText("004729")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Copy command" }));
    expect(clipboard).toHaveBeenCalledWith("banneret device confirm-first");
  } finally {
    clipboard.mockRestore();
  }
});

it("shows the terminal hint in open Settings after the last confirmation expires", async () => {
  const local = machine(false);
  deviceStatus.value = { firstDeviceAvailable: false, confirmedAt: null, challenge: null };
  const settings = () => <PairedDevicesSection environmentId={environmentId} />;
  try {
    await using screen = await render(settings());
    await expect.element(page.getByText("2 paired devices aren't confirmed.")).toBeVisible();

    local.firstDeviceAvailable = true;
    deviceStatus.value = { firstDeviceAvailable: true, confirmedAt: null, challenge: null };
    await screen.rerender(settings());
    await expect.element(page.getByText("No confirmed device on this machine.")).toBeVisible();
  } finally {
    deviceStatus.value = null;
  }
});

it("shows a terminal confirmation code even when another device already counts", async () => {
  const local = machine(false);
  local.firstDeviceCode = "708405";
  canRead.value = true;
  await using _screen = await render(<PairedDevicesSection environmentId={environmentId} />);
  await expect.element(page.getByText("708405")).toBeVisible();
  await expect
    .element(page.getByText(/Open Sharing & access from the local desktop app/))
    .toBeVisible();
});

it("shows an open code for a connected host while another machine's access is selected", async () => {
  const local = machine(true);
  const remote = EnvironmentId.make("remote");
  access.remote = true;
  const idle = {
    firstDeviceAvailable: false,
    confirmedAt: null,
    challenge: null,
  };
  deviceStatus.byEnvironment.set(remote, idle);
  const respondLocal = respond.getMockImplementation()!;
  respond.mockImplementation((...params) =>
    params[2].environmentId === remote
      ? Promise.resolve({ _tag: "Success", value: { ...local, firstDeviceCode: "008315" } })
      : respondLocal(...params),
  );
  const settings = () => <AccessDevices environmentId={environmentId} primary={environmentId} />;
  try {
    await using screen = await render(settings());
    await expect.element(page.getByText("008315")).not.toBeInTheDocument();

    deviceStatus.byEnvironment.set(remote, { ...idle, challenge: "open" });
    await screen.rerender(settings());
    await expect.element(page.getByText("Code to confirm this device on Studio Mac")).toBeVisible();
    await expect.element(page.getByText("008315")).toBeVisible();

    deviceStatus.byEnvironment.set(remote, idle);
    await screen.rerender(settings());
    await expect.element(page.getByText("008315")).not.toBeInTheDocument();
  } finally {
    access.remote = false;
    deviceStatus.byEnvironment.delete(remote);
  }
});

forEachViewport(
  "imported confirmations and duplicate desktop pairings have a local action",
  async (at) => {
    const local = machine(true);
    local.devices.push(
      device("inherited", "Phone", "Mobile", {
        counts: true,
        confirmable: false,
        confirmedOn: "Laptop",
      }),
      device("old", "Desktop app on this computer", "Desktop · 127.0.0.1", {
        desktopDuplicate: true,
      }),
      device("older", "Desktop app on this computer", "Desktop · 127.0.0.1", {
        desktopDuplicate: true,
      }),
    );
    canRead.value = true;
    using _toasts = closeToasts();
    await using screen = await render(
      <ToastProvider timeout={0}>
        <PairedDevicesSection environmentId={environmentId} />
      </ToastProvider>,
    );
    await expect.element(screen.getByText("Confirmed on Laptop, applied here")).toBeVisible();
    const bulk = screen.getByRole("button", { name: "Revoke all unconfirmed duplicates" });
    await vi.waitFor(() => expectClickable(bulk.element(), "Revoke all unconfirmed duplicates"));
    await at.screenshot();
    await bulk.click();
    await screen.getByRole("button", { name: "Revoke pairings" }).click();
    await expect.element(bulk).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Remove confirmation" }).click();
    await expect
      .element(screen.getByText("Confirmed on Laptop, applied here"))
      .not.toBeInTheDocument();
    expect(respond).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: PERSON_DEVICE_WS_METHOD }),
      { environmentId, input: { action: "confirm", sessionId: id("inherited"), confirmed: false } },
    );
  },
);
