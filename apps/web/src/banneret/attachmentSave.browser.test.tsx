// Banneret Hub: the attachment viewer's own Save button. A workspace file it was opened on saves through
// the signed transfer, like the preview panel's Save; upstream's direct file route stays for a chat
// attachment and for a file held in memory.
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../test/render";
import { AttachmentFilePreview } from "../components/files/AttachmentFilePreview";

const { refresh, assetUrlState, transferred } = vi.hoisted(() => ({
  refresh: vi.fn<() => Promise<string | null>>(),
  assetUrlState: vi.fn<() => import("~/assets/assetUrls").AssetUrlState>(),
  transferred: vi.fn(async (_options: unknown) => undefined),
}));

vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => refresh,
  useAssetUrlState: assetUrlState,
}));
vi.mock(import("~/components/files/ReadOnlySourcePreview"), () => ({
  default: ({ text }: { text: string }) => <pre>{text}</pre>,
}));
// The signed transfer, as fileDownload.browser.test.tsx stands it in: the person's own switch is on.
vi.mock(import("./transferSwitch"), async (original) => ({
  ...(await original()),
  readOwnTransferSwitch: () => true,
}));
vi.mock(import("~/components/files/workspaceFileTransfers"), async (original) => ({
  ...(await original()),
  downloadEntry: transferred,
}));

const environmentId = EnvironmentId.make("test");

function preview(props: Partial<Parameters<typeof AttachmentFilePreview>[0]>) {
  return <AttachmentFilePreview name="notes.txt" mimeType="text/plain" sizeBytes={5} {...props} />;
}

it("saves a workspace file through the signed transfer, never the direct file route", async () => {
  const url = URL.createObjectURL(new Blob(["hello"], { type: "text/plain" }));
  assetUrlState.mockReturnValue({ _tag: "Success", url, expiresAt: 0 });
  transferred.mockClear();
  refresh.mockReset().mockResolvedValue(url);
  try {
    const asset = {
      environmentId,
      resource: { _tag: "draft-workspace-file" as const, cwd: "/repo", path: "/repo/notes.txt" },
    };
    await using screen = await render(preview({ asset }));
    const before = refresh.mock.calls.length;
    await screen.getByRole("button", { name: "Save file" }).click();
    await vi.waitFor(() =>
      expect(transferred).toHaveBeenCalledWith({
        environmentId,
        cwd: "/repo",
        relativePath: "notes.txt",
        isDirectory: false,
      }),
    );
    // Upstream's route signs and fetches a URL when Save is pressed; that did not start.
    expect(refresh.mock.calls.length).toBe(before);
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("keeps upstream's route for a chat attachment", async () => {
  const url = URL.createObjectURL(new Blob(["hello"], { type: "text/plain" }));
  assetUrlState.mockReturnValue({ _tag: "Success", url, expiresAt: 0 });
  transferred.mockClear();
  refresh.mockReset().mockResolvedValue(url);
  try {
    await using screen = await render(preview({ asset: { environmentId, attachmentId: "a1" } }));
    const before = refresh.mock.calls.length;
    await screen.getByRole("button", { name: "Save file" }).click();
    await vi.waitFor(() => expect(refresh.mock.calls.length).toBeGreaterThan(before));
    expect(transferred).not.toHaveBeenCalled();
  } finally {
    URL.revokeObjectURL(url);
  }
});
