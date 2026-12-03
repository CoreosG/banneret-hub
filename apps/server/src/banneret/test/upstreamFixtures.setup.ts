import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { expect, vi } from "vite-plus/test";

const testPath = expect.getState().testPath?.replaceAll("\\", "/");
const launcherTests = [
  "/src/cli/install.test.ts",
  "/src/cli/invocation.test.ts",
  "/src/cli/update.test.ts",
  "/src/cloud/pinnedRuntime.test.ts",
];
if (launcherTests.some((path) => testPath?.endsWith(path))) {
  vi.doMock("../service/launcherNames.ts", () => import("./launcher.ts"));
}
if (testPath?.endsWith("/src/cloud/bootService.test.ts")) {
  vi.doMock("../service/identity.ts", () => import("../service/test/identity.ts"));
  vi.doMock(import("../service/startAtSignIn.ts"), async (original) => {
    const actual = await original();
    return {
      ...actual,
      forgetStartAtSignIn: (systemRoot) => ({
        step: actual.forgetStartAtSignIn(systemRoot).step,
        run: Effect.void,
      }),
    };
  });
}
if (testPath?.endsWith("/src/cloud/servicePreflight.test.ts")) {
  vi.doMock("../service/installerUrls.ts", () => ({
    POSIX_INSTALLER_URL: "https://t3.codes/install.sh",
  }));
}
if (testPath?.endsWith("/src/device/sshDeviceScript.test.ts")) {
  vi.doMock("../deviceHome.ts", () => ({ DEVICE_DATA_HOME: ".t3" }));
}
if (testPath?.endsWith("/src/storageCleanup.test.ts")) {
  vi.doMock(import("../worktrees/guard.ts"), async (original) => {
    const actual = await original();
    return {
      ...actual,
      AutomaticRemovalGuard: Context.Reference<typeof actual.UPSTREAM_TEST_GUARD>(
        actual.AutomaticRemovalGuard.key,
        { defaultValue: () => actual.UPSTREAM_TEST_GUARD },
      ),
      cleanBeforeRemoval: (git, clean) => {
        const run = actual.cleanBeforeRemoval(git, clean);
        return (cwd, rules, submodules) =>
          run(cwd, rules, submodules).pipe(
            Effect.provideService(actual.AutomaticRemovalGuard, actual.UPSTREAM_TEST_GUARD),
          );
      },
    };
  });
}

if (testPath?.endsWith("/src/cli/app.test.ts")) {
  vi.doMock(import("../../os-jank.ts"), async (original) => {
    const actual = await original();
    return {
      ...actual,
      resolveBaseDir: (raw) =>
        raw?.trim()
          ? actual.resolveBaseDir(raw)
          : Effect.gen(function* () {
              const { join } = yield* Path.Path;
              return join(yield* HostProcess.HomeDirectory, ".t3");
            }),
    };
  });
}
