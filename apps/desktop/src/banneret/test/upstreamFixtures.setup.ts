import { expect, vi } from "vite-plus/test";

const testPath = expect.getState().testPath?.replaceAll("\\", "/");
if (testPath?.endsWith("/src/app/DesktopCliCommand.test.ts")) {
  vi.doMock("../cliNames.ts", () => import("./cli.ts"));
}
if (testPath?.endsWith("/src/app/DesktopEnvironment.test.ts")) {
  vi.doMock("../homeName.ts", () => ({ DESKTOP_HOME_NAME: ".t3" }));
}
if (
  testPath?.endsWith("/src/app/DesktopUserData.test.ts") ||
  testPath?.endsWith("/src/app/DesktopAppIdentity.test.ts")
) {
  vi.doMock("../profileNames.ts", () => import("./upstreamProfile.ts"));
}
if (testPath?.endsWith("/src/wsl/DesktopWslEnvironment.test.ts")) {
  vi.doMock("../wslHome.ts", () => ({ WSL_DATA_HOME: ".t3" }));
}
if (testPath?.endsWith("/src/snapShot/GnomeCaptureSetup.test.ts")) {
  vi.doMock("../dataDir.ts", () => ({ DATA_DIR: "t3code" }));
}

if (testPath?.endsWith("/src/app/DesktopAppIdentity.test.ts")) {
  vi.doMock("../desktopBranding.ts", () => ({ APP_BASE_NAME: "T3 Code" }));
}
