// oxlint-disable effecttsgo/node-builtin-import -- both fixtures are local throwaway files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { readPointer } from "./pointer.ts";
import { scanMemory } from "./files.ts";

vi.mock(import("node:fs/promises"), { spy: true });
afterEach(() => {
  vi.resetAllMocks();
});

const platform = HostProcess.Platform.defaultValue();

it.skipIf(platform !== "linux")(
  "checks Linux's opened descriptor path even when the named file identity matches",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pointer-fd-"));
    try {
      const root = NodePath.join(directory, "project");
      await NodeFSP.mkdir(root);
      await NodeFSP.writeFile(NodePath.join(root, "note.txt"), "fixture");
      vi.mocked(NodeFSP.readlink).mockResolvedValueOnce(NodePath.join(directory, "outside.txt"));
      await expect(readPointer(root, "note.txt", scanMemory, platform)).rejects.toThrow(
        "inside this project",
      );
      expect(NodeFSP.readlink).toHaveBeenCalledWith(
        expect.stringMatching(/^\/proc\/self\/fd\/\d+$/),
      );
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

it("refuses a path that changes containment during the read", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pointer-post-read-"));
  try {
    const root = NodePath.join(directory, "project");
    await NodeFSP.mkdir(root);
    const file = NodePath.join(root, "note.txt");
    await NodeFSP.writeFile(file, "fixture");
    const fs = await vi.importActual<typeof NodeFSP>("node:fs/promises");
    const canonicalRoot = await fs.realpath(root);
    const canonicalFile = await fs.realpath(file);
    vi.mocked(NodeFSP.realpath)
      .mockResolvedValueOnce(canonicalRoot)
      .mockResolvedValueOnce(canonicalFile)
      .mockResolvedValueOnce(canonicalFile)
      .mockResolvedValueOnce(NodePath.join(NodePath.dirname(canonicalRoot), "outside.txt"));
    await expect(readPointer(root, "note.txt", scanMemory, platform)).rejects.toThrow(
      "inside this project",
    );
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

it("refuses a handle that does not identify the checked in-scope file", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pointer-identity-"));
  try {
    const root = NodePath.join(directory, "project");
    await NodeFSP.mkdir(root);
    const file = NodePath.join(root, "note.txt");
    await NodeFSP.writeFile(file, "expected file");
    const other = NodePath.join(root, "other.txt");
    await NodeFSP.writeFile(other, "different fixture");
    const fs = await vi.importActual<typeof NodeFSP>("node:fs/promises");
    vi.mocked(NodeFSP.open).mockImplementationOnce(() => fs.open(other, "r"));
    // Isolate file identity from Linux's separate descriptor-path check.
    if (platform === "linux")
      vi.mocked(NodeFSP.readlink).mockResolvedValueOnce(await fs.realpath(file));
    await expect(readPointer(root, "note.txt", scanMemory, platform)).rejects.toThrow(
      "changed while it was being opened",
    );
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
