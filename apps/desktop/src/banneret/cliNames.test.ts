import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { launcherPath } from "../app/DesktopCliShim.ts";

it.effect.each([
  { platform: "linux", name: "banneret" },
  { platform: "win32", name: "banneret.cmd" },
] as const)("names the desktop shell launcher for $platform", ({ platform, name }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const baseDir = path.resolve(".banneret");
    const environment = { baseDir, platform, path } as Parameters<typeof launcherPath>[0];
    expect(launcherPath(environment)).toBe(path.join(baseDir, "bin", name));
  }).pipe(Effect.provide(NodeServices.layer)),
);
