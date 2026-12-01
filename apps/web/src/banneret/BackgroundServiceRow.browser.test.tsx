import type { ServerConfig } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { SettingsPageContainer, SettingsSection } from "../components/settings/settingsLayout";
import { BackgroundServiceRow, ownsBackend } from "./BackgroundServiceRow";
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
