import { RegistryContext } from "@effect/atom-react";
import {
  BanneretCrossWorkspaceError,
  type BanneretPeerGrant,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    list: vi.fn(),
    revoke: vi.fn(),
    devices: vi.fn(),
    canRevoke: true,
    canSeeDevices: true,
  },
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../components/ui/ListActionRow", () => ({
  ListActionRow: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../features/settings/components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
// The environment screen around the section, for where it sits.
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../features/settings/components/SettingsScreen", () => ({
  SettingsScreen: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../features/connection/ConnectionEnvironmentRow", () => ({
  ConnectionEnvironmentRow: () => null,
}));
vi.mock("../features/settings/EnvironmentRoutesSection", () => ({
  EnvironmentRoutesSection: () => null,
}));
vi.mock("../features/settings/OutdatedServerUpdateSection", () => ({
  OutdatedServerUpdateSection: () => null,
}));
vi.mock("../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: async () => {} }));
vi.mock("../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../state/presentation", () => ({
  environmentPresentations: { presentationAtom: () => Atom.make(null) },
}));
vi.mock("../state/server", () => ({
  serverEnvironment: {
    configValueAtom: () => Atom.make(null),
    updateStateAtom: () => Atom.make({ status: "idle" }),
  },
}));
vi.mock("../state/session", () => ({
  environmentSession: {
    sessionStateValueAtom: () => Atom.make(null),
    sessionStateAtom: () => Atom.make(AsyncResult.success(null)),
  },
  useEnvironmentScope: () => false,
  readEnvironmentScope: () => false,
}));
vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../state/use-remote-environment-registry", () => ({
  useRemoteConnections: () => ({
    connectedEnvironments: [
      {
        environmentId: "environment",
        environmentLabel: "Desk",
        isEnabled: true,
        connectionState: "connected",
      },
    ],
  }),
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createEnvironmentRpcSubscriptionAtomFamily: (() => {
    const initial = Atom.make(AsyncResult.initial());
    return () => () => initial;
  })(),
  createEnvironmentRpcCommand: (_runtime: unknown, options: { tag: string }) => ({
    tag: options.tag,
    permissionAtom: () =>
      Atom.make(
        options.tag === "server.banneretPeerGrantAct"
          ? mocks.canRevoke
          : options.tag === "server.banneretPersonDevices"
            ? mocks.canSeeDevices
            : true,
      ),
  }),
  runAtomCommand: (_registry: unknown, command: { tag: string }, value: unknown) =>
    command.tag === "server.banneretPeerGrantAct"
      ? mocks.revoke(value)
      : command.tag === "server.banneretPersonDevices"
        ? mocks.devices(value)
        : mocks.list(value),
}));

import { appAtomRegistry } from "../state/atom-registry";
import { CrossWorkspaceAccess } from "./CrossWorkspaceAccess";
import { SettingsEnvironmentDetailRouteScreen } from "../features/settings/SettingsEnvironmentDetailRouteScreen";

const environmentId = EnvironmentId.make("environment");
const grant: BanneretPeerGrant = {
  linkId: "link-1",
  linkLabel: "Laptop link",
  environmentId: EnvironmentId.make("laptop"),
  environmentLabel: "Laptop",
  threadId: ThreadId.make("thread-1"),
  title: "Fix the build",
};

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.list.mockReset();
  mocks.revoke.mockReset();
  mocks.devices.mockReset();
  mocks.devices.mockResolvedValue(
    AsyncResult.success({ canConfirm: true, unconfirmed: 0, devices: [] }),
  );
  mocks.canRevoke = true;
  mocks.canSeeDevices = true;
});
afterEach(() => {
  act(() => root.unmount());
});

async function render() {
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <CrossWorkspaceAccess environmentId={environmentId} />
      </RegistryContext.Provider>,
    ),
  );
}

const revokeButton = () => {
  const element = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Revoke",
  );
  if (!element) throw new Error("Missing Revoke button");
  return element;
};

describe("CrossWorkspaceAccess", () => {
  it("says how many paired devices wait for a confirmation, and where to confirm them", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    mocks.devices.mockResolvedValue(
      AsyncResult.success({
        canConfirm: false,
        confirmFrom: "the local desktop app",
        firstDeviceAvailable: false,
        firstDeviceCode: "708405",
        unconfirmed: 2,
        devices: [],
      }),
    );
    await render();
    expect(mocks.devices).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { action: "list" },
    });
    expect(container.textContent).toContain("2 paired devices aren't confirmed.");
    expect(container.textContent).toContain(
      "Open Sharing & access from the local desktop app for Desk.",
    );
    expect(container.textContent).toContain("Device confirmation code 708405");
    // Read-only: the only button is the grant's Revoke, never a Confirm.
    expect(Array.from(container.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "Revoke",
    ]);
  });

  const grantsOff = () =>
    mocks.list.mockResolvedValue(
      AsyncResult.success({ grantsEnabled: false, person: true, grants: [], waiting: 0 }),
    );

  it("is hidden while policy leaves grants off", async () => {
    grantsOff();
    await render();
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(container.textContent).toBe("");
  });

  it("still says a device waits for confirmation while grants are off", async () => {
    grantsOff();
    mocks.devices.mockResolvedValue(
      AsyncResult.success({ canConfirm: false, unconfirmed: 1, devices: [] }),
    );
    await render();
    expect(container.querySelector('section[aria-label="Device confirmation"]')).not.toBeNull();
    expect(container.textContent).toContain("1 paired device isn't confirmed.");
    expect(container.textContent).not.toContain("cross-workspace");
  });

  it("keeps the way to remove a device confirmation while grants are off", async () => {
    grantsOff();
    mocks.devices.mockResolvedValue(
      AsyncResult.success({
        canConfirm: true,
        unconfirmed: 0,
        devices: [{ sessionId: "tablet", label: "Tablet", confirmedOn: "Laptop" }],
      }),
    );
    await render();
    expect(Array.from(container.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "Remove confirmation",
    ]);
  });

  it("says nothing when no device waits", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    await render();
    expect(mocks.devices).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("aren't confirmed");
  });

  it("says nothing when the count cannot be read", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    mocks.devices.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("down"))));
    await render();
    expect(container.textContent).toContain("Fix the build");
    expect(container.textContent).not.toContain("aren't confirmed");
  });

  it("does not ask without the access read scope", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    mocks.canSeeDevices = false;
    await render();
    expect(mocks.devices).not.toHaveBeenCalled();
  });

  it("lists each grant with its thread title and host", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    await render();
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith({ environmentId, input: {} });
    expect(container.textContent).toContain("Fix the build");
    expect(container.textContent).toContain("Laptop");
    expect(container.textContent).not.toContain("thread-1");
    expect(revokeButton()).toBeTruthy();
  });

  it("explains how to grant when the list is empty", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [],
        requests: [],
        waiting: 0,
      }),
    );
    await render();
    expect(container.textContent).toContain(
      "No thread on another machine has cross-workspace access here",
    );
    expect(container.textContent).toContain("t3 thread cross-workspace grant --link");
    expect(container.querySelector("button")).toBeNull();
  });

  it("says how many requests wait for a confirmed device", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 2,
      }),
    );
    await render();
    expect(container.textContent).toContain("2 requests waiting for a confirmed device");
  });

  it("names no grant to a session that is not a person's", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: false,
        grants: [],
        requests: [],
        waiting: 1,
      }),
    );
    await render();
    expect(container.textContent).toContain("1 request waiting for a confirmed device");
    expect(container.textContent).toContain("show on a device the person has confirmed");
    expect(container.textContent).not.toContain("No thread on another machine");
    expect(container.querySelector("button")).toBeNull();
  });

  it("hides Revoke without the access write scope", async () => {
    mocks.canRevoke = false;
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    await render();
    expect(container.textContent).toContain("Fix the build");
    expect(container.querySelector("button")).toBeNull();
  });

  it("refreshes the grants after a successful revoke", async () => {
    mocks.list
      .mockResolvedValueOnce(
        AsyncResult.success({
          grantsEnabled: true,
          person: true,
          grants: [grant],
          requests: [],
          waiting: 0,
        }),
      )
      .mockResolvedValue(
        AsyncResult.success({
          grantsEnabled: true,
          person: true,
          grants: [],
          requests: [],
          waiting: 0,
        }),
      );
    mocks.revoke.mockResolvedValue(AsyncResult.success(undefined));
    await render();
    await act(async () => revokeButton().click());
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { kind: "revoke", linkId: "link-1", threadId: "thread-1" },
    });
    expect(container.textContent).not.toContain("Fix the build");
    expect(container.textContent).toContain(
      "No thread on another machine has cross-workspace access here",
    );
  });

  it("keeps the row and shows the refusal when the session is not a person's", async () => {
    const message = "Only a person can revoke a grant, from the Hub on their device.";
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    mocks.revoke.mockResolvedValue(
      AsyncResult.failure(Cause.fail(new BanneretCrossWorkspaceError({ message }))),
    );
    await render();
    await act(async () => revokeButton().click());
    expect(container.textContent).toContain("Fix the build");
    expect(container.textContent).toContain(message);
    expect(revokeButton().disabled).toBe(false);
  });

  it("shows on the environment screen without orchestration read or server config", async () => {
    mocks.list.mockResolvedValue(
      AsyncResult.success({
        grantsEnabled: true,
        person: true,
        grants: [grant],
        requests: [],
        waiting: 0,
      }),
    );
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <SettingsEnvironmentDetailRouteScreen route={{ params: { environmentId } }} />
        </RegistryContext.Provider>,
      ),
    );
    expect(container.querySelector('section[aria-label="Cross-workspace access"]')).not.toBeNull();
    expect(container.textContent).toContain("Fix the build");
  });
});
