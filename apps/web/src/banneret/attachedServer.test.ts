import type { ServerConfig } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { localBackendRows } from "./attachedServer";

const server = (serverSelfUpdate: string | undefined) =>
  ({
    environment: {
      serverVersion: "1.2.3",
      capabilities: serverSelfUpdate === undefined ? {} : { serverSelfUpdate },
    },
  }) as unknown as ServerConfig;

const inDesktopApp = () =>
  vi.stubGlobal("window", { desktopBridge: { getLocalEnvironmentEnabled: () => true } });

describe("Settings' rows for this computer's backends", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["the app's own server", "desktop-managed", "controls"],
    ["the background service", "boot-service", "disabled"],
    ["another server on this computer", undefined, "disabled"],
  ] as const)("keeps the WSL row with %s", (_, selfUpdate, network) => {
    inDesktopApp();
    expect(localBackendRows(true, server(selfUpdate))).toEqual({ network, wsl: true });
  });

  it("offers no WSL row in a browser, or without the right to manage", () => {
    vi.stubGlobal("window", {});
    expect(localBackendRows(true, server("boot-service"))).toEqual({
      network: "disabled",
      wsl: false,
    });
    inDesktopApp();
    expect(localBackendRows(false, server("boot-service"))).toEqual({
      network: null,
      wsl: false,
    });
  });
});
