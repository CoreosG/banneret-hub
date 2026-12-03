import { expect, vi } from "vite-plus/test";

const testPath = expect.getState().testPath?.replaceAll("\\", "/");
if (testPath?.endsWith("/src/components/desktopUpdate.logic.test.ts")) {
  vi.doMock("../releaseRepository", () => ({
    DEFAULT_DESKTOP_RELEASE_REPOSITORY: "pingdotgg/t3code",
  }));
}
if (testPath?.endsWith("/src/hooks/useThreadActionMenu.test.ts")) {
  vi.doMock("../sidebarSeams");
}
