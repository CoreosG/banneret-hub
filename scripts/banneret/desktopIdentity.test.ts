// oxlint-disable effecttsgo/node-builtin-import -- reads the build script to check its hook.
// Banneret Hub: what the packaged desktop app says about itself, on upstream's real build config.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";

import { createBuildConfig } from "../build-desktop-artifact.ts";
import { brandStagePackage } from "./desktopIdentity.ts";

const UPSTREAM_IDENTITY =
  /com\.t3tools\.|pingdotgg|"t3code(-v2|-dev)?"|T3-Code|t3\.codes|doc\/t3code/;

const stagePackage = (platform: "mac" | "linux" | "win", target: string, version: string) =>
  createBuildConfig(platform, target, version, false, false, undefined, undefined).pipe(
    Effect.map((build) => {
      const pkg = {
        name: "t3code",
        description: "T3 Code is an open-source desktop app for coding agents.",
        homepage: "https://t3.codes",
        author: "T3 Tools",
        build,
      };
      brandStagePackage(pkg);
      return pkg;
    }),
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "pingdotgg/t3code" } }),
      ),
    ),
  );

it.layer(NodeServices.layer)("packaged desktop identity", (it) => {
  it.effect("ships no upstream identity on any platform or channel", () =>
    Effect.gen(function* () {
      for (const [platform, target] of [
        ["mac", "dmg"],
        ["linux", "AppImage"],
        ["win", "nsis"],
      ] as const) {
        for (const version of ["0.1.1300", "0.1.1300-nightly.20261201.1"]) {
          const { description: _namesUpstreamOnPurpose, ...shipped } = yield* stagePackage(
            platform,
            target,
            version,
          );
          assert.notMatch(JSON.stringify(shipped), UPSTREAM_IDENTITY);
        }
      }
    }),
  );

  it.effect("names our releases, launcher and window class", () =>
    Effect.gen(function* () {
      const linux = yield* stagePackage("linux", "AppImage", "0.1.1300");
      assert.deepInclude(linux, { name: "banneret-hub", author: "CoreosG" });
      assert.deepStrictEqual(linux.build.publish, [
        { provider: "github", owner: "CoreosG", repo: "banneret-hub", releaseType: "release" },
      ]);
      assert.nestedPropertyVal(linux.build, "linux.executableName", "banneret-hub");
      assert.nestedPropertyVal(
        linux.build,
        "linux.maintainer",
        "Banneret Hub <noreply@github.com>",
      );
      assert.nestedPropertyVal(
        linux.build,
        "linux.desktop.entry.StartupWMClass",
        "com.coreosg.BanneretHub",
      );
      assert.nestedPropertyVal(linux.build, "appImage.artifactName", "Banneret-Hub-${arch}.${ext}");
      const mac = yield* stagePackage("mac", "dmg", "0.1.1300");
      assert.deepNestedInclude(mac.build, {
        "mac.protocols[0]": { name: "Banneret Hub", schemes: ["banneret", "banneret-dev"] },
      });
      assert.include(JSON.stringify(mac.build.mac), "Banneret Hub captures the active window");
      assert.notInclude(JSON.stringify(mac.build.mac), "T3 Code");
    }),
  );

  // The identity check reads upstream's literals in the build script, so it cannot see this call go.
  it("is applied to the package.json the desktop build writes", () => {
    const source = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../build-desktop-artifact.ts"),
      "utf8",
    );
    assert.match(
      source,
      /brandStagePackage\(stagePackageJson\);\s+const stagePackageJsonString = yield\* encodeJsonString\(stagePackageJson\);/,
    );
  });
});
