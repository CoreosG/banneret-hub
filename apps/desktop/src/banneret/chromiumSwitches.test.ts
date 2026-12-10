import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const { appendSwitchMock, getSwitchValueMock } = vi.hoisted(() => ({
  appendSwitchMock: vi.fn(),
  getSwitchValueMock: vi.fn<(name: string) => string>(),
}));

vi.mock("electron", () => ({
  app: { commandLine: { appendSwitch: appendSwitchMock, getSwitchValue: getSwitchValueMock } },
}));

import * as ChromiumSwitches from "./chromiumSwitches.ts";

const build = (platform: NodeJS.Platform) =>
  Effect.scoped(
    Layer.build(
      ChromiumSwitches.layer.pipe(Layer.provide(Layer.succeed(HostProcess.Platform, platform))),
    ),
  );

describe("ChromiumSwitches", () => {
  beforeEach(() => {
    appendSwitchMock.mockReset();
    getSwitchValueMock.mockReset().mockReturnValue("");
  });

  it.effect("keeps the macOS renderer out of Chromium soft navigation detection", () =>
    Effect.gen(function* () {
      yield* build("darwin");
      assert.deepEqual(appendSwitchMock.mock.calls, [
        ["use-mock-keychain"],
        ["disable-features", "SoftNavigationDetection"],
      ]);
    }),
  );

  it.effect("keeps other disabled Chromium features and adds the workaround once", () =>
    Effect.gen(function* () {
      getSwitchValueMock.mockReturnValue("ExistingFeature,SoftNavigationDetection");
      yield* build("darwin");
      assert.deepEqual(appendSwitchMock.mock.calls, [
        ["use-mock-keychain"],
        ["disable-features", "ExistingFeature,SoftNavigationDetection"],
      ]);
    }),
  );

  it.effect.each([
    { current: "", merged: "CalculateNativeWinOcclusion" },
    { current: "ExistingFeature", merged: "ExistingFeature,CalculateNativeWinOcclusion" },
  ])("turns off native window occlusion on Windows, keeping '$current'", ({ current, merged }) =>
    Effect.gen(function* () {
      getSwitchValueMock.mockReturnValue(current);
      yield* build("win32");
      assert.deepEqual(appendSwitchMock.mock.calls, [["disable-features", merged]]);
    }),
  );

  it.effect("leaves Chromium switches alone on Linux", () =>
    Effect.gen(function* () {
      yield* build("linux");
      assert.deepEqual(appendSwitchMock.mock.calls, []);
    }),
  );
});
