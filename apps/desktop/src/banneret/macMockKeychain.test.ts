import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const { appendSwitchMock } = vi.hoisted(() => ({ appendSwitchMock: vi.fn() }));

vi.mock("electron", () => ({
  app: { commandLine: { appendSwitch: appendSwitchMock } },
}));

import * as MacMockKeychain from "./macMockKeychain.ts";

const build = (platform: NodeJS.Platform) =>
  Effect.scoped(
    Layer.build(
      MacMockKeychain.layer.pipe(Layer.provide(Layer.succeed(HostProcess.Platform, platform))),
    ),
  );

describe("MacMockKeychain", () => {
  beforeEach(() => {
    appendSwitchMock.mockReset();
  });

  it.effect("tells Chromium to use its mock keychain on macOS", () =>
    Effect.gen(function* () {
      yield* build("darwin");
      assert.deepEqual(appendSwitchMock.mock.calls, [["use-mock-keychain"]]);
    }),
  );

  it.effect.each(["linux", "win32"] as const)("leaves %s on its own secret storage", (platform) =>
    Effect.gen(function* () {
      yield* build(platform);
      assert.deepEqual(appendSwitchMock.mock.calls, []);
    }),
  );
});
