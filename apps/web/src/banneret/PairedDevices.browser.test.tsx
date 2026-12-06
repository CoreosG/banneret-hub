import "../index.css";

import {
  AuthSessionId,
  EnvironmentId,
  PERSON_DEVICE_WS_METHOD,
  type PersonDeviceRequest,
  type PersonDeviceStates,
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
import { PairedDevicesSection } from "./PairedDevices";
import { keepBrowserStorage } from "./test/browserStorage";
import { expectClickable, expectNoPageScroll, forEachViewport } from "./test/viewports";
import { UNCONFIRMED_NOTICE_KEY, UnconfirmedDevicesNotice } from "./UnconfirmedDevicesNotice";

const respond = vi.hoisted(() => vi.fn());
const canRead = vi.hoisted(() => ({ value: true }));
vi.mock("@t3tools/client-runtime/state/runtime", async (load) => {
  const original = await load<typeof import("@t3tools/client-runtime/state/runtime")>();
  const Atom = await import("effect/reactivity/Atom");
  return {
    ...original,
    createEnvironmentRpcCommand: (
      ...args: Parameters<typeof original.createEnvironmentRpcCommand>
    ) =>
      args[1].tag === "server.banneretPersonDevices"
        ? { tag: args[1].tag, permissionAtom: () => Atom.make(canRead.value) }
        : original.createEnvironmentRpcCommand(...args),
    runAtomCommand: respond,
  };
});
vi.mock("../state/environments", async (load) => ({
  ...(await load<typeof import("../state/environments")>()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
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
type State = { canConfirm: boolean; devices: Array<PersonDeviceStates["devices"][number]> };

function machine(canConfirm: boolean) {
  const state: State = {
    canConfirm,
    devices: [
      device("desk", "Desktop app", "Desktop · macOS", {
        counts: true,
        confirmable: false,
        current: canConfirm,
      }),
      device("phone", "Pixel 9", "Mobile · Android · Chrome"),
      device("tablet", "Studio iPad", "Tablet · iOS · Safari"),
    ],
  };
  respond.mockReset();
  respond.mockImplementation(async (_registry, command, { input }) => {
    if (command.tag === PERSON_DEVICE_WS_METHOD) {
      const request = input as PersonDeviceRequest;
      if (request.action === "confirm") {
        const target = state.devices.find((row) => row.sessionId === request.sessionId);
        if (target) Object.assign(target, { counts: true, confirmable: false });
      }
      return { _tag: "Success", value: structuredClone(state) };
    }
    // Revoke: the device leaves the list.
    state.devices = state.devices.filter((row) => row.sessionId !== input.sessionId);
    return { _tag: "Success", value: undefined };
  });
  return state;
}

forEachViewport("a device that does not count yet offers Confirm and Revoke", async (at) => {
  machine(true);
  canRead.value = true;
  await using _screen = await render(<PairedDevicesSection environmentId={environmentId} />);
  await expect.element(page.getByText("Pixel 9")).toBeVisible();
  await expect.element(page.getByText("Studio iPad")).toBeVisible();
  // A device that already counts is not listed.
  expect(document.body.textContent).not.toContain("Desktop app");
  expect(
    page.getByText("Not confirmed: can't approve or change settings.").elements(),
  ).toHaveLength(2);
  const confirm = page.getByRole("button", { name: "Confirm" }).first();
  await vi.waitFor(() => expectClickable(confirm.element(), "Confirm"));
  await vi.waitFor(() =>
    expectClickable(page.getByRole("button", { name: "Revoke" }).first().element(), "Revoke"),
  );
  expectNoPageScroll();
  await at.screenshot();

  await userEvent.click(confirm);
  await expect.element(page.getByText("Pixel 9")).not.toBeInTheDocument();
  expect(respond).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ tag: PERSON_DEVICE_WS_METHOD }),
    { environmentId, input: { action: "confirm", sessionId: id("phone"), confirmed: true } },
  );
  await expect.element(page.getByText("Studio iPad")).toBeVisible();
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

it("a device that is not confirmed itself cannot confirm another, and says where to do it", async () => {
  machine(false);
  canRead.value = true;
  await using _screen = await render(<PairedDevicesSection environmentId={environmentId} />);
  await expect.element(page.getByText("Pixel 9")).toBeVisible();
  expect(page.getByRole("button", { name: "Confirm" }).elements()).toHaveLength(0);
  await expect.element(page.getByRole("button", { name: "Revoke" }).first()).toBeVisible();
  await expect
    .element(page.getByText("This device isn't confirmed either. Confirm from one that is."))
    .toBeVisible();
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
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/settings/access", component: () => null }),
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
});

it("raises no notice again once seen, and none when every device counts", async () => {
  using _storage = keepBrowserStorage();
  using _toasts = closeToasts();
  machine(true);
  globalThis.localStorage.setItem(UNCONFIRMED_NOTICE_KEY, "1");
  {
    await using _screen = await render(appWithNotice().view);
    // Seen once, so the machine is not even asked.
    expect(respond).not.toHaveBeenCalled();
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
