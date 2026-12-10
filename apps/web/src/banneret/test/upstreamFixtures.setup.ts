import { expect, vi } from "vite-plus/test";

const testPath = expect.getState().testPath?.replaceAll("\\", "/");
if (testPath?.endsWith("/src/components/desktopUpdate.logic.test.ts")) {
  vi.doMock("../releaseRepository", () => ({
    DEFAULT_DESKTOP_RELEASE_REPOSITORY: "pingdotgg/t3code",
  }));
}
if (testPath?.endsWith("/src/hooks/useThreadActionMenu.test.ts")) {
  vi.doMock("../sidebarSeams");
  // Not the original: the store behind it needs a page.
  vi.doMock(import("../workspaceScope"), () => ({ useWorkspaceBinding: () => undefined }));
}
// This test calls the hook without rendering, so the workspace binding cannot read its context.
if (testPath?.endsWith("/src/components/media/MediaActions.test.tsx")) {
  vi.doMock(import("../workspaceScope"), async (importOriginal) => ({
    ...(await importOriginal()),
    useWorkspaceBinding: () => undefined,
  }));
}

if (testPath?.endsWith("/src/hooks/useHandleNewThread.test.ts")) {
  vi.doMock(import("../scratchOwnership"), async () => {
    const { deriveLogicalProjectKeyFromSettings } =
      await import("@t3tools/client-runtime/state/project-grouping");
    return {
      deriveDraftProjectKey: (project, settings) =>
        deriveLogicalProjectKeyFromSettings(project, settings),
    };
  });
  // No workspaces, so every project is in scope.
  vi.doMock(import("../useWorkspaceScopedProjects"), () => ({
    useWorkspaceScopedProjects: (projects) => projects,
  }));
  vi.doMock(import("../newThreadScope"), () => ({
    inActiveWorkspace: (viewed) => viewed,
  }));
}
