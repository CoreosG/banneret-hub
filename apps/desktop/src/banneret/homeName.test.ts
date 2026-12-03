import { expect, it } from "vite-plus/test";
import * as Option from "effect/Option";

import { resolveDesktopBaseDir } from "../app/DesktopStatePaths.ts";

it("keeps the default desktop state under Banneret's own home", () => {
  expect(
    resolveDesktopBaseDir({
      homeDirectory: "/home/alice",
      joinPath: (...segments) => segments.join("/"),
      t3Home: Option.none(),
    }),
  ).toBe("/home/alice/.banneret");
});
