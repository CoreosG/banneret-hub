import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Electron from "electron";
import { vi } from "vite-plus/test";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPrimaryPaste from "../app/DesktopPrimaryPaste.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopRendererHistory from "../telemetry/DesktopRendererHistory.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";

vi.mock("electron", async (importOriginal) => ({
  ...(await importOriginal<typeof import("electron")>()),
  screen: { getAllDisplays: () => [] },
}));

it.effect("uses the default first-click behavior for splash and main windows on macOS", () =>
  Effect.gen(function* () {
    const createdWindowOptions: Electron.BrowserWindowConstructorOptions[] = [];
    const settings = {
      ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
      localEnvironmentEnabled: false,
    };
    const constructorReached = new Error("window constructor reached");
    const { showConnectingSplash, createMainIfBackendReady, activate, dispatchMenuAction } =
      yield* DesktopWindow.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            DesktopEnvironment.layer({
              dirname: "/app/dist-electron",
              homeDirectory: "/Users/test",
              platform: "darwin",
              processArch: "arm64",
              appVersion: "1.2.3",
              appPath: "/app",
              isPackaged: false,
              resourcesPath: "/app/resources",
              runningUnderArm64Translation: false,
            }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({})))),
            Layer.mock(DesktopAssets.DesktopAssets)({
              iconPaths: Effect.succeed({
                ico: Option.none(),
                icns: Option.none(),
                png: Option.none(),
              }),
            }),
            DesktopState.layer,
            DesktopAppSettings.layerTest(settings),
            Layer.mock(DesktopClientSettings.DesktopClientSettings)({}),
            Layer.succeed(DesktopPrimaryPaste.DesktopPrimaryPaste, { enabled: false }),
            Layer.mock(ElectronApp.ElectronApp)({}),
            Layer.mock(ElectronMenu.ElectronMenu)({}),
            Layer.mock(ElectronShell.ElectronShell)({}),
            Layer.mock(ElectronTheme.ElectronTheme)({ shouldUseDarkColors: Effect.succeed(false) }),
            Layer.mock(ElectronWindow.ElectronWindow)({
              main: Effect.succeedNone,
              currentMainOrFirst: Effect.succeedNone,
              create: (options) =>
                Effect.sync(() => {
                  createdWindowOptions.push(options);
                }).pipe(Effect.andThen(Effect.die(constructorReached))),
            }),
            Layer.mock(PreviewManager.PreviewManager)({
              getBrowserSession: () => Effect.succeed({} as Electron.Session),
              isBrowserPartition: () => false,
            }),
            Layer.mock(PreviewPasskeys.PreviewPasskeys)({
              bridgeEnabled: false,
              installSessionHandlers: () => {},
              attachGuest: () => () => {},
            }),
            Layer.mock(DesktopRendererHistory.DesktopRendererHistory)({}),
          ),
        ),
      );
    for (const open of [
      showConnectingSplash,
      createMainIfBackendReady,
      activate,
      dispatchMenuAction("new-thread"),
    ]) {
      yield* Effect.catchDefect(open, (defect) =>
        Effect.sync(() => assert.strictEqual(defect, constructorReached)),
      );
    }
    assert.lengthOf(createdWindowOptions, 4);
    for (const options of createdWindowOptions) {
      assert.isFalse(options.acceptFirstMouse ?? false);
    }
  }),
);
