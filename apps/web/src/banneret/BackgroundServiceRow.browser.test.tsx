import type { ServerConfig } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { SettingsPageContainer, SettingsSection } from "../components/settings/settingsLayout";
import { isHostedByThisApp } from "../components/sidebar/useUpdateEverything";
import {
  collectServerUpdateTargets,
  localSwitchBlockReason,
  type UpdateEverythingMachine,
} from "../components/sidebar/updateEverything.logic";
import { localSwitchInventory, ownsBackend } from "./attachedServer";
import { BackgroundServiceRow } from "./BackgroundServiceRow";
import { keepBrowserStorage } from "./test/browserStorage";
import {
  expectNoOverlap,
  expectNoPageScroll,
  expectReadableLines,
  expectUnclipped,
  forEachViewport,
} from "./test/viewports";
import "~/index.css";

vi.mock(import("~/environments/primary/target"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: () => null,
}));

// Read once at import, so it says "desktop app" for the whole file.
vi.mock(import("../env"), async (original) => ({ ...(await original()), isElectron: true }));

const primary = vi.hoisted(() => ({ current: null as unknown }));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironment: () => primary.current as never,
}));

const serverConfig = (serverSelfUpdate: string | undefined) =>
  ({
    environment: {
      serverVersion: "0.1.1308",
      capabilities: serverSelfUpdate === undefined ? {} : { serverSelfUpdate },
    },
  }) as unknown as ServerConfig;

const connectTo = (serverSelfUpdate: string | undefined, phase = "connected") => {
  primary.current = {
    serverConfig: serverConfig(serverSelfUpdate),
    connection: { phase },
  };
};

/** The desktop shell: only its presence matters here. */
function inDesktopApp(): Disposable {
  const before = window.desktopBridge;
  window.desktopBridge = { getLocalEnvironmentEnabled: () => true } as never;
  return {
    [Symbol.dispose]() {
      if (before === undefined) delete window.desktopBridge;
      else window.desktopBridge = before;
    },
  };
}

const page = () => (
  <div className="flex h-screen flex-col">
    <SettingsPageContainer>
      <SettingsSection id="this-app" title="This app">
        <BackgroundServiceRow />
      </SettingsSection>
    </SettingsPageContainer>
  </div>
);

it("names the background service and its version, and says when it is not connected", async () => {
  using _storage = keepBrowserStorage();
  using _desktop = inDesktopApp();
  connectTo("boot-service");
  {
    await using screen = await render(page());
    await expect.element(screen.getByText("Using the background service")).toBeVisible();
    await expect.element(screen.getByText(/Version 0\.1\.1308\. App updates/)).toBeVisible();
  }
  connectTo("boot-service", "reconnecting");
  await using screen = await render(page());
  await expect.element(screen.getByText(/^Not connected\./)).toBeVisible();
});

it("names another server on this computer as one, not as the service", async () => {
  using _storage = keepBrowserStorage();
  using _desktop = inDesktopApp();
  connectTo(undefined);
  await using screen = await render(page());
  await expect
    .element(screen.getByText("Using a server already running on this computer"))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Using the background service");
});

it("shows nothing for the app's own server, or in a browser", async () => {
  using _storage = keepBrowserStorage();
  {
    using _desktop = inDesktopApp();
    connectTo("desktop-managed");
    await using screen = await render(page());
    await expect.element(screen.getByText("This app")).toBeVisible();
    expect(document.getElementById("background-service")).toBeNull();
    expect(ownsBackend(serverConfig("desktop-managed"))).toBe(true);
    expect(ownsBackend(serverConfig("boot-service"))).toBe(false);
  }
  // A browser on a service keeps every control it had.
  connectTo("boot-service");
  await using screen = await render(page());
  await expect.element(screen.getByText("This app")).toBeVisible();
  expect(document.getElementById("background-service")).toBeNull();
  expect(ownsBackend(serverConfig("boot-service"))).toBe(true);
});

const environment = (tag: string, serverSelfUpdate: string) =>
  ({
    entry: { target: { _tag: tag } },
    serverConfig: serverConfig(serverSelfUpdate),
  }) as unknown as Parameters<typeof isHostedByThisApp>[0];

/** The desktop shell listing one local backend: the primary. */
function withOneLocalBackend(): Disposable {
  const desktop = inDesktopApp();
  window.desktopBridge = {
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [{ id: "primary" }],
  } as never;
  return desktop;
}

it("updates an attached service like any machine, not with the app", () => {
  using _desktop = inDesktopApp();
  const attached = environment("PrimaryConnectionTarget", "boot-service");
  expect(isHostedByThisApp(attached)).toBe(false);
  expect(isHostedByThisApp(environment("PrimaryConnectionTarget", "desktop-managed"))).toBe(true);

  const machine = {
    environmentId: "local",
    label: "This machine",
    serverConfig: {
      ...serverConfig("boot-service"),
      environment: {
        serverVersion: "0.1.1307",
        capabilities: { serverSelfUpdate: "boot-service" },
      },
    },
    connected: true,
    connectionError: null,
    turnedOff: false,
    hostedByThisApp: isHostedByThisApp(attached),
    canMaintain: true,
    updateState: { status: "idle" },
  } as unknown as UpdateEverythingMachine;
  expect(collectServerUpdateTargets([machine], "0.1.1308").targets).toMatchObject([
    { selfUpdate: "boot-service", targetVersion: "0.1.1308" },
  ]);
});

it("does not block a release track switch on a server the app does not restart", () => {
  using _desktop = withOneLocalBackend();
  const release = {
    channel: "nightly",
    version: "0.1.1308-nightly.20261201.1",
    databaseMigration: undefined,
  } as const;
  const reason = (tag: string) => {
    const environments = [environment("PrimaryConnectionTarget", tag)];
    return localSwitchBlockReason(
      "0.1.1307",
      release,
      environments.filter(isHostedByThisApp).map(() => ({
        connected: false,
        databaseMigration: undefined,
      })),
      ...localSwitchInventory(environments),
    );
  };
  expect(reason("boot-service")).toBeNull();
  // The app's own server is still checked, as before.
  expect(reason("desktop-managed")).toContain("its server is not connected");
});

forEachViewport("background service row", async (at) => {
  using _storage = keepBrowserStorage();
  using _desktop = inDesktopApp();
  connectTo("boot-service");
  await using screen = await render(page());
  const title = screen.getByText("Using the background service");
  await expect.element(title).toBeVisible();
  const description = screen.getByText(/App updates do not restart it/);
  const heading = screen.getByText("This app");
  expectNoPageScroll();
  for (const [label, element] of [
    ["title", title.element()],
    ["description", description.element()],
  ] as const) {
    expectUnclipped(element, label);
  }
  expectNoOverlap({
    heading: heading.element(),
    title: title.element(),
    description: description.element(),
  });
  expectReadableLines(document.getElementById("background-service")!, "the row");
  await at.screenshot();
});
