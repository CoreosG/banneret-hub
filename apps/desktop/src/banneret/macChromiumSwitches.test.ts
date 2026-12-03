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

import * as MacChromiumSwitches from "./macChromiumSwitches.ts";

const build = (platform: NodeJS.Platform) =>
  Effect.scoped(
    Layer.build(
      MacChromiumSwitches.layer.pipe(Layer.provide(Layer.succeed(HostProcess.Platform, platform))),
    ),
  );

describe("MacChromiumSwitches", () => {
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

  it.effect.each(["linux", "win32"] as const)("leaves Chromium switches alone on %s", (platform) =>
    Effect.gen(function* () {
      yield* build(platform);
      assert.deepEqual(appendSwitchMock.mock.calls, []);
    }),
  );
});
