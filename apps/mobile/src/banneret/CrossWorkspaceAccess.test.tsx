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
    canRevoke: true,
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
  createEnvironmentRpcCommand: (_runtime: unknown, options: { tag: string }) => ({
    tag: options.tag,
    permissionAtom: () =>
      Atom.make(options.tag === "server.banneretPeerGrantRevoke" ? mocks.canRevoke : true),
  }),
  runAtomCommand: (_registry: unknown, command: { tag: string }, value: unknown) =>
    command.tag === "server.banneretPeerGrantRevoke" ? mocks.revoke(value) : mocks.list(value),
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
  mocks.canRevoke = true;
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
  it("lists each grant with its thread, link and environment", async () => {
    mocks.list.mockResolvedValue(AsyncResult.success([grant]));
    await render();
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith({ environmentId, input: {} });
    expect(container.textContent).toContain("Fix the build");
    expect(container.textContent).toContain("Laptop link · Laptop · link link-1 · thread-1");
    expect(revokeButton()).toBeTruthy();
  });

  it("explains how to grant when the list is empty", async () => {
    mocks.list.mockResolvedValue(AsyncResult.success([]));
    await render();
    expect(container.textContent).toContain(
      "No thread on another machine has cross-workspace access here",
    );
    expect(container.textContent).toContain("t3 thread cross-workspace grant --from");
    expect(container.querySelector("button")).toBeNull();
  });

  it("hides Revoke without the access write scope", async () => {
    mocks.canRevoke = false;
    mocks.list.mockResolvedValue(AsyncResult.success([grant]));
    await render();
    expect(container.textContent).toContain("Fix the build");
    expect(container.querySelector("button")).toBeNull();
  });

  it("removes the row after a successful revoke", async () => {
    mocks.list.mockResolvedValue(AsyncResult.success([grant]));
    mocks.revoke.mockResolvedValue(AsyncResult.success(undefined));
    await render();
    await act(async () => revokeButton().click());
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { linkId: "link-1", threadId: "thread-1" },
    });
    expect(container.textContent).not.toContain("Fix the build");
    expect(container.textContent).toContain(
      "No thread on another machine has cross-workspace access here",
    );
  });

  it("keeps the row and shows the refusal when the session is not a person's", async () => {
    const message = "Only a person can revoke a grant, from the Hub on their device.";
    mocks.list.mockResolvedValue(AsyncResult.success([grant]));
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
    mocks.list.mockResolvedValue(AsyncResult.success([grant]));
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
