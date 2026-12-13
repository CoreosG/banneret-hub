import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { useFileDownload } from "../components/files/useFileDownload";
import { uploadFiles } from "../components/files/workspaceFileTransfers";
import { useFileOps } from "../components/files/useWorkspaceFileOperations";
import { render } from "../../test/render";
import { saveThroughTransfer, workspaceRelativePath } from "./fileDownload";
import { readOwnTransferSwitch } from "./transferSwitch";

const CWD_FOR_MOCKS = vi.hoisted(() => "/home/me/repo");
const LINKED_SCRATCH = vi.hoisted(() => ({
  environmentId: "linked-machine",
  threadId: "no-project-thread",
  projectId: "scratch-project",
  cwd: "/home/remote/.banneret/scratch",
}));
const state = vi.hoisted(() => ({
  /** The person's own switch (Personal's choice). */
  transfer: true,
  /** The company's choice for its workspace, with its lock folded in. */
  companyTransfer: true,
  activeWorkspace: null as string | null,
  downloadEntry: vi.fn(async (_options: unknown) => undefined),
  createUrl: vi.fn(),
  toast: vi.fn(),
}));

vi.mock(import("./featuresStore"), async (original) => ({
  ...(await original()),
  useActiveWorkspaceId: () => state.activeWorkspace,
  readActiveWorkspaceId: () => state.activeWorkspace,
  useFeature: (_environment, workspace, feature) => featureOn(workspace, feature),
  readFeature: (_environment, workspace, feature) => featureOn(workspace, feature),
}));
const companyWorkspace = {
  id: "company",
  name: "Company",
  kind: "enterprise",
  projectKeys: [],
  updatedAt: "",
} as const;
vi.mock(import("./workspacesStore"), async (original) => ({
  ...(await original()),
  useWorkspaces: () => [companyWorkspace],
  currentWorkspaces: () => [companyWorkspace],
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/components/files/workspaceFileTransfers"), async (original) => ({
  ...(await original()),
  downloadEntry: state.downloadEntry,
}));
// Upstream's direct path signs an asset URL; it must never run.
vi.mock(import("~/state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: () => state.createUrl,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: ({ environmentId, threadId }) =>
    (threadId === LINKED_SCRATCH.threadId
      ? environmentId === LINKED_SCRATCH.environmentId
        ? { worktreePath: null, projectId: LINKED_SCRATCH.projectId }
        : null
      : { worktreePath: null, projectId: "project-1" }) as never,
  readProject: ({ environmentId, projectId }) =>
    (projectId === LINKED_SCRATCH.projectId
      ? environmentId === LINKED_SCRATCH.environmentId
        ? { workspaceRoot: LINKED_SCRATCH.cwd }
        : null
      : { workspaceRoot: CWD_FOR_MOCKS }) as never,
}));
vi.mock(import("~/components/ui/toast"), async (original) => ({
  ...(await original()),
  toastManager: { ...(await original()).toastManager, add: state.toast },
}));

function featureOn(workspace: string | null, feature: string) {
  if (feature !== "workspaceFileTransfer") return true;
  return workspace === "company" ? state.companyTransfer : state.transfer;
}

const ENVIRONMENT = EnvironmentId.make("environment-1");
const CWD = "/home/me/repo";

type Download = ReturnType<typeof useFileDownload>;

/** Fresh switches and spies for one test. */
function reset(
  switches: Partial<Pick<typeof state, "transfer" | "companyTransfer" | "activeWorkspace">> = {},
) {
  Object.assign(state, { transfer: true, companyTransfer: true, activeWorkspace: null }, switches);
  state.downloadEntry.mockClear();
  state.createUrl.mockClear();
  state.toast.mockClear();
}

async function mountDownload(
  switches?: Parameters<typeof reset>[0],
): Promise<{ download: Download } & AsyncDisposable> {
  reset(switches);
  const seen: { download: Download } = { download: null };
  function Probe() {
    seen.download = useFileDownload(ENVIRONMENT);
    return null;
  }
  const screen = await render(<Probe />, { router: false });
  return Object.assign(seen, { [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() });
}

describe("upstream download entry points", () => {
  it("save a chat file link through the signed workspace transfer", async () => {
    await using mounted = await mountDownload();
    mounted.download!(CWD, Promise.resolve(`${CWD}/src/a.ts`));
    await vi.waitFor(() => expect(state.downloadEntry).toHaveBeenCalledTimes(1));
    expect(state.downloadEntry).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT,
      cwd: CWD,
      relativePath: "src/a.ts",
      isDirectory: false,
    });
    expect(state.createUrl).not.toHaveBeenCalled();
  });

  it("are hidden by the person's own switch", async () => {
    await using mounted = await mountDownload({ transfer: false });
    expect(mounted.download).toBeNull();
  });

  it("stay in a company project when the company's lock is off; its machines refuse", async () => {
    await using mounted = await mountDownload({
      activeWorkspace: "company",
      companyTransfer: false,
    });
    expect(mounted.download).not.toBeNull();
  });

  it("refuse a file outside the workspace without signing anything", async () => {
    await using mounted = await mountDownload();
    mounted.download!(CWD, "/etc/passwd");
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(state.downloadEntry).not.toHaveBeenCalled();
    expect(state.createUrl).not.toHaveBeenCalled();
  });
});

describe("Files panel menu", () => {
  async function menuLabels(isDirectory: boolean) {
    reset();
    const seen: { labels: string[] } = { labels: [] };
    function Probe() {
      const ops = useFileOps({
        environmentId: ENVIRONMENT,
        cwd: CWD,
        hostFolder: false,
        entryKinds: new Set<string>(),
        load: async () => undefined,
        tree: () => ({}) as never,
      });
      seen.labels = ops.menuItems(isDirectory).map((item) => item.label);
      return null;
    }
    await using _screen = await render(<Probe />, { router: false });
    return seen.labels;
  }

  it("leaves a file's download to the one upstream Download item", async () => {
    expect((await menuLabels(false)).filter((label) => /download|save/i.test(label))).toEqual([]);
  });

  it("offers one folder download, as a .zip", async () => {
    expect((await menuLabels(true)).filter((label) => /download|save/i.test(label))).toEqual([
      "Download as .zip",
    ]);
  });
});

describe("the preview's and the media viewer's own Save", () => {
  const draft = (path: string) =>
    ({
      environmentId: ENVIRONMENT,
      resource: { _tag: "draft-workspace-file", cwd: CWD, path },
    }) as const;
  const thread = (path: string) =>
    ({
      environmentId: ENVIRONMENT,
      resource: { _tag: "media-file", threadId: "thread-1", path },
    }) as never;

  it("saves a workspace file through the signed transfer, never the asset URL", async () => {
    reset();
    expect(saveThroughTransfer(draft(`${CWD}/docs/a.pdf`), undefined)).toBe(true);
    await vi.waitFor(() => expect(state.downloadEntry).toHaveBeenCalledTimes(1));
    expect(state.downloadEntry).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT,
      cwd: CWD,
      relativePath: "docs/a.pdf",
      isDirectory: false,
    });
    expect(state.createUrl).not.toHaveBeenCalled();
  });

  it("saves a thread's media file from the thread's own folder", async () => {
    reset();
    expect(saveThroughTransfer(thread(`${CWD}/shot.png`), undefined)).toBe(true);
    await vi.waitFor(() => expect(state.downloadEntry).toHaveBeenCalledTimes(1));
    expect(state.downloadEntry).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: CWD, relativePath: "shot.png" }),
    );
  });

  it("saves a No project preview from the linked machine that owns the thread", async () => {
    reset();
    const environmentId = EnvironmentId.make(LINKED_SCRATCH.environmentId);
    expect(
      saveThroughTransfer(
        {
          environmentId,
          resource: {
            _tag: "workspace-file",
            threadId: ThreadId.make(LINKED_SCRATCH.threadId),
            path: `${LINKED_SCRATCH.cwd}/notes/plan.md`,
          },
        },
        undefined,
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(state.downloadEntry).toHaveBeenCalledExactlyOnceWith({
        environmentId,
        cwd: LINKED_SCRATCH.cwd,
        relativePath: "notes/plan.md",
        isDirectory: false,
      }),
    );
    expect(state.createUrl).not.toHaveBeenCalled();
  });

  it("saves a large file the preview holds, by its thread and path", async () => {
    reset();
    const target = {
      environmentId: ENVIRONMENT,
      threadRef: { environmentId: ENVIRONMENT, threadId: "thread-1" },
      draftCwd: null,
      absolutePath: `${CWD}/big.log`,
    } as never;
    expect(saveThroughTransfer(target, undefined)).toBe(true);
    await vi.waitFor(() =>
      expect(state.downloadEntry).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: CWD, relativePath: "big.log" }),
      ),
    );
  });

  it("refuses when the person's own switch is off, and when the file is outside the folder", async () => {
    reset({ transfer: false });
    expect(saveThroughTransfer(draft(`${CWD}/a.pdf`), undefined)).toBe(true);
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    reset();
    expect(saveThroughTransfer(draft("/etc/passwd"), undefined)).toBe(true);
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(state.downloadEntry).not.toHaveBeenCalled();
  });

  it("leaves a chat attachment, which is not a workspace file, to upstream", () => {
    reset();
    const attachment = {
      environmentId: ENVIRONMENT,
      resource: { _tag: "attachment", attachmentId: "a1" },
    } as never;
    expect(saveThroughTransfer(attachment, undefined)).toBe(false);
    expect(state.downloadEntry).not.toHaveBeenCalled();
  });
});

describe("readOwnTransferSwitch", () => {
  it("lets the transfer run in a company project when only the company's lock is off", () => {
    reset({ activeWorkspace: "company", companyTransfer: false });
    expect(readOwnTransferSwitch(ENVIRONMENT, undefined)).toBe(true);
    reset({ activeWorkspace: "company", transfer: false });
    expect(readOwnTransferSwitch(ENVIRONMENT, undefined)).toBe(false);
  });
});

describe("workspaceRelativePath", () => {
  it("keeps paths inside the workspace and refuses the rest", () => {
    expect(workspaceRelativePath(CWD, `${CWD}/src/a.ts`)).toBe("src/a.ts");
    expect(workspaceRelativePath(`${CWD}/`, CWD)).toBe("");
    expect(workspaceRelativePath(CWD, "src/a.ts")).toBe("src/a.ts");
    expect(workspaceRelativePath(CWD, "/home/me/repository/a.ts")).toBeNull();
    expect(workspaceRelativePath("C:\\work\\repo", "C:\\work\\repo\\src\\a.ts")).toBe("src/a.ts");
  });
});

it("reports a refused folder even if the drop contains no files", async () => {
  reset({ transfer: false });
  try {
    const report = await uploadFiles({
      environmentId: ENVIRONMENT,
      cwd: CWD,
      workspace: undefined,
      targetDirectory: "",
      files: [],
      directories: ["empty"],
      chooseConflict: async () => null,
      onProgress: () => {},
    });
    expect(report.failed).toEqual([
      { relativePath: "empty", message: "Workspace file transfer is off in this workspace." },
    ]);
  } finally {
    reset();
  }
});
