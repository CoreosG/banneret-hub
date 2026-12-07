import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import FilePreviewPanel from "../components/files/FilePreviewPanel";
import { render } from "../../test/render";
import "~/index.css";

const sign = vi.hoisted(() => vi.fn());
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (load) => ({
  ...(await load()),
  runAtomCommand: ((_registry: unknown, _command: unknown, request: unknown) =>
    sign(request)) as never,
}));
vi.mock(import("~/environments/primary/target"), async (load) => ({
  ...(await load()),
  readPrimaryEnvironmentTarget: () => null,
}));
vi.mock(import("~/state/session"), async (load) => ({
  ...(await load()),
  readEnvironmentScope: () => true,
  readPreparedConnection: () => ({ httpBaseUrl: "http://environment.test" }) as never,
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/state/filesystem"), async (load) => ({
  ...(await load()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("../components/files/projectFilesQueryState"), async (load) => ({
  ...(await load()),
  useProjectFileQuery: () => ({
    data: { relativePath: "tasks.md", contents: "# Tasks", byteLength: 7, truncated: false },
    readError: null,
    error: null,
    isPending: false,
    isNotFile: false,
    isFile: true,
    refresh: () => {},
  }),
}));
vi.mock(import("../components/files/FileBreadcrumbs"), () => ({ FileBreadcrumbs: () => <></> }));
vi.mock(import("../components/files/FileBrowserPanel"), () => ({ default: () => <></> }));
vi.mock(import("../components/files/OfficeFilePreview"), () => ({
  OfficeFilePreview: () => <></>,
}));
vi.mock(import("../components/files/ReadOnlySourcePreview"), () => ({ default: () => <></> }));

const environmentId = EnvironmentId.make("personal-preview");
const thread = { environmentId, threadId: ThreadId.make("thread") };
function preview() {
  return (
    <FilePreviewPanel
      environmentId={environmentId}
      cwd="/workspace"
      projectName="Project"
      relativePath="tasks.md"
      threadRef={thread}
      composerDraftTarget={thread}
      keybindings={[]}
      availableEditors={[]}
      openInShortcutEnabled={false}
      revealLine={null}
      revealRequestId={0}
      onOpenFile={() => {}}
      onNavigateFolder={() => {}}
      folderTrail={undefined}
      onPendingChange={() => {}}
      selectedFilePending={false}
      workspaceMutationId={null}
    />
  );
}

it("saves a Personal file preview through a signed download", async () => {
  using cleanup = new DisposableStack();
  const write = vi.fn();
  const writable = new WritableStream<Uint8Array>({ write });
  const picker = vi.fn(async () => ({ createWritable: async () => writable }));
  vi.stubGlobal("showSaveFilePicker", picker);
  cleanup.defer(() => vi.unstubAllGlobals());
  const relativeUrl = "/api/workspace-files/download/test-signature/tasks.md";
  sign.mockResolvedValue(
    AsyncResult.success({ relativeUrl, fileName: "tasks.md", expiresAt: Number.MAX_SAFE_INTEGER }),
  );
  await using screen = await render(preview());
  const signedUrl = `http://environment.test${relativeUrl}`;
  const realFetch = globalThis.fetch;
  using _fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input, init) =>
      input === signedUrl ? Promise.resolve(new Response("saved bytes")) : realFetch(input, init),
    );
  await screen.getByRole("button", { name: "Save file" }).click();
  await vi.waitFor(() =>
    expect(write.mock.calls[0]?.[0]).toEqual(new TextEncoder().encode("saved bytes")),
  );
  expect(picker).toHaveBeenCalledWith({ suggestedName: "tasks.md" });
  expect(sign).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { cwd: "/workspace", relativePath: "tasks.md", workspaceId: null },
  });
});
