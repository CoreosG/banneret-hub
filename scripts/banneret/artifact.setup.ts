import { expect, vi } from "vite-plus/test";

if (
  expect
    .getState()
    .testPath?.replaceAll("\\", "/")
    .endsWith("/scripts/build-desktop-artifact.test.ts")
) {
  vi.doMock(import("./desktopIdentity.ts"), async (original) => ({
    ...(await original()),
    DESKTOP_APP_ID: "com.t3tools.t3code",
  }));
}
